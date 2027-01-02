// A goal, over the board. Until it starts: its choices, as a form. After: what it's
// doing, what it's waiting on, its limits, its rounds and their logs.
import { Activity, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { costText } from "@telos/engine/tokens";
import { choiceText, deleteBranch, mergeGoal, loopOf, nameOf, send, useFetched, useGoal, useOnReturn, useRepoParts, works, type BranchChanges, type FileChange, type GoalDetail, type LibraryView, type LimitChanges, type LoopSteps, type Result, type Choice } from "./api.ts";
import { projectSections } from "@telos/builder/project-edit";
import { DeleteGoal } from "./DeleteGoal.tsx";
import { EndGoal } from "./EndGoal.tsx";
import { FileChanges } from "./FileChanges.tsx";
import { MergeGoal } from "./MergeGoal.tsx";
import { formatTokens, latestPart, logLines, timeline, type Part, type StepView } from "./rounds.ts";
import { ago, Errors, Loader, Pushed, restedAs, Status, Tabs, timeOf, Where, YamlTab } from "./ui.tsx";
import { go, href } from "./router.ts";

export function GoalWindow({ id, projectYaml, library, onMerged, onClose }: { projectYaml: string; onMerged: () => Promise<void>; id: string; library: LibraryView | undefined; onClose: () => void }) {
  const goal = useGoal(id);
  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === "Escape" && !(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) && onClose();
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, [onClose]);

  return (
    <>
      <div className="behind-goal" onClick={onClose} />
      <aside className="goal-window" aria-label="Goal">
        {goal === undefined ? (
          <div className="scroll muted">Loading…</div>
        ) : goal === null ? (
          <div className="scroll">
            <p className="muted">This goal is gone.</p>
          </div>
        ) : goal.name === undefined ? (
          <GoalForm goal={goal} projectYaml={projectYaml} library={library} onClose={onClose} />
        ) : (
          <StartedGoal goal={goal} onMerged={onMerged} onClose={onClose} />
        )}
      </aside>
    </>
  );
}

function Header({ goal, onClose, actions }: { goal: GoalDetail; onClose: () => void; actions: React.ReactNode }) {
  return (
    <div className="goal-top">
      <div className="row wrap">
        <h2>{goal.title}</h2>
        <Where goal={goal} />
      </div>
      <div className="row actions">{actions}</div>
      <button className="close" aria-label="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

// ---------- Before it starts ----------

function GoalForm({ goal, projectYaml, library, onClose }: { goal: GoalDetail; projectYaml: string; library: LibraryView | undefined; onClose: () => void }) {
  const [title, setTitle] = useState(goal.title);
  const [objective, setObjective] = useState(goal.objective);
  const [loop, setLoop] = useState(goal.loop);
  const [roles, setRoles] = useState<Record<string, Choice | undefined>>(goal.roles);
  // As typed, and only those that aren't the project's.
  const [limits, setLimits] = useState<LimitTexts>(() => Object.fromEntries(Object.entries(goal.limits ?? {}).map(([name, value]) => [name, String(value ?? "")])));
  const { project, setup } = useMemo(() => {
    const read = projectSections(projectYaml);
    const setup = read.ok ? read.sections.workspace["setup"] : undefined;
    return { project: limitTexts(read.ok ? read.sections.guardrails : {}), setup: typeof setup === "string" ? setup : undefined };
  }, [projectYaml]);
  const repo = useRepoParts(goal.projectId);
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  /** Where what's wrong shows. */
  const toTop = () => scroll.current?.scrollTo({ top: 0 });
  const chosen = loopOf(loop, library, repo.data);
  const changed = title !== goal.title || objective !== goal.objective || JSON.stringify(loop) !== JSON.stringify(goal.loop) || JSON.stringify(roles) !== JSON.stringify(goal.roles) || !sameLimits(limitsFrom(limits), goal.limits ?? {});

  const [tab, setTab] = useState<"goal" | "file">("goal");
  // Only the roles this loop names.
  const kept = Object.fromEntries((chosen?.roles ?? Object.keys(roles)).flatMap((r) => (roles[r] ? [[r, roles[r]]] : [])));
  const choices = { title, objective, loop: loop ?? null, roles: kept, limits: limitsFrom(limits) };

  const save = async (): Promise<boolean> => {
    if (!changed) return true;
    const saved = await send("PATCH", `/api/goals/${goal.id}`, choices);
    setErrors(saved.ok ? undefined : saved.errors);
    if (!saved.ok) toTop();
    return saved.ok;
  };
  const act = async (action: () => Promise<Result | boolean>) => {
    setBusy(true);
    const result = await action();
    setBusy(false);
    if (typeof result !== "boolean") setErrors(result.ok ? undefined : result.errors);
  };
  const start = () => {
    setTab("goal");
    toTop();
    return act(async () => ((await save()) ? send("POST", `/api/goals/${goal.id}/move`, { place: "ready" }) : false));
  };
  // What's missing, from the server, as of what's saved. It stays while you edit, so the form doesn't move under you.
  const problems = goal.column === "ready" && goal.startErrors.length > 0 ? goal.startErrors : goal.problems;

  return (
    <>
      <header>
        <Header
          goal={goal}
          onClose={onClose}
          actions={
            <>
              <button className="btn small danger" onClick={() => (setDeleting(true), toTop())} disabled={busy || deleting}>
                Delete
              </button>
              <button className="btn small" onClick={() => act(save)} disabled={busy || !changed}>
                Save
              </button>
              <button className="btn small primary confirm" onClick={start} disabled={busy}>
                {changed ? "Save and start" : "Start"}
              </button>
            </>
          }
        />
        <Tabs tabs={[["goal", "Goal"], ["file", <YamlTab title="The goal file it would run, as text" />]]} end="file" value={tab} onChange={setTab} />
      </header>
      <div className="scroll" ref={scroll}>
        {deleting && <DeleteGoal goal={goal} onDeleted={onClose} onClose={() => setDeleting(false)} />}
        <Errors errors={errors} />
        {tab === "goal" && problems.length > 0 && (
          <div className="notice stack tight">
            <strong>
              {goal.column === "ready" ? "It couldn't start" : "Before it can start"}
              {changed && ", as last saved"}
            </strong>
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              {problems.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="stack loose">
          {tab === "file" ? (
            <GoalFile goalId={goal.id} choices={choices} />
          ) : (
            <>
              <section className="panel">
                <div className="body stack">
                  <label className="field">
                    <span>Title</span>
                    <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Objective</span>
                    <textarea className="input" rows={7} value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="What it should do, and how you'll know it's done." />
                    <span className="hint">Every agent gets this. Markdown is fine.</span>
                  </label>
                </div>
              </section>

              <section className="panel">
                <header className="spread">
                  <h3>Loop</h3>
                  {loop && "library" in loop && (
                    <a className="small" href={href("library", "loops", loop.library)}>
                      Open in the library
                    </a>
                  )}
                </header>
                <div className="body stack">
                  <Picker
                    label="Loop"
                    none="Choose a loop"
                    value={loop}
                    onChange={setLoop}
                    loaded={Boolean(loop && ("library" in loop ? library : repo.data))}
                    parts={[
                      ...(repo.data?.ok ? repo.data.loops : []).map((l) => ({ choice: { repo: l.name }, dir: ".telos/loops", wrong: l.problems.length > 0 && "has mistakes" })),
                      ...(library?.loops ?? []).map((l) => ({ choice: { library: l.name }, dir: `${library!.shownDir}/loops`, wrong: l.problems.length > 0 && "has mistakes" })),
                    ]}
                  />
                  {chosen?.data && <StepFlow setup={setup} steps={chosen.data.steps} />}
                  {library && library.loops.length === 0 && !(repo.data?.ok && repo.data.loops.length > 0) && (
                    <p className="hint">
                      The library has no loops. <a href={href("library", "loops")}>Add one</a>, or add the starter set.
                    </p>
                  )}
                </div>
              </section>

              {chosen && chosen.roles.length > 0 && (
                <section className="panel">
                  <header>
                    <h3>Who plays each role</h3>
                  </header>
                  <div className="body stack">
                    <p className="hint">
                      The loop names roles. Pick an agent for each: one from the library, or one of the project repo's own, from <span className="mono">.telos/agents</span> or where its coding tools keep theirs. A copy goes into the goal when it starts, so later edits don't change a goal that has started.
                    </p>
                    <div className="tool-grid">
                      {chosen.roles.map((role) => {
                        const choice = roles[role];
                        const fromLibrary = choice && "library" in choice ? library?.agents.find((a) => a.name === choice.library) : undefined;
                        const fromRepo = choice && "repo" in choice && repo.data?.ok ? repo.data.agents.find((a) => a.name === choice.repo) : undefined;
                        return (
                          <div className="tool-line" key={role}>
                            <RoleName role={role} steps={chosen.data?.steps ?? []} />
                            <div className="stack tight">
                              <Picker
                                label={role}
                                none="Choose an agent"
                                value={choice}
                                onChange={(to) => setRoles({ ...roles, [role]: to })}
                                loaded={Boolean(choice && ("library" in choice ? library : repo.data))}
                                parts={[
                                  ...(repo.data?.ok ? repo.data.agents : []).map((a) => ({ choice: { repo: a.name }, dir: a.file.slice(0, a.file.lastIndexOf("/")), wrong: !a.ok && "can't be used" })),
                                  ...(library?.agents ?? []).map((a) => ({ choice: { library: a.name }, dir: `${library!.shownDir}/agents`, wrong: a.problems.length > 0 && "has mistakes" })),
                                ]}
                              />
                              {fromLibrary?.data && <AgentTags fields={fromLibrary.data} />}
                              {fromRepo && (fromRepo.ok ? <AgentTags fields={fromRepo.agent} /> : <Errors errors={fromRepo.errors} />)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {repo.data && !repo.data.ok && <Errors errors={repo.data.errors} />}
                  </div>
                </section>
              )}

              <section className="panel">
                <header className="spread">
                  <h3>Limits</h3>
                  {Object.keys(limits).length > 0 && (
                    <button className="btn small" onClick={() => setLimits({})}>
                      Use the project's
                    </button>
                  )}
                </header>
                <div className="body stack">
                  <LimitFields
                    values={{ ...project, ...limits }}
                    onChange={(name, text) => {
                      const { [name]: _, ...others } = limits;
                      setLimits(text === project[name] ? others : { ...others, [name]: text });
                    }}
                    note={(name) => (limits[name] === undefined ? undefined : `The project has ${project[name] || "no limit"}`)}
                  />
                  <p className="hint">They start as the project's. Change one for this goal, or leave it empty for no limit.</p>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </>
  );
}

const LIMITS = [
  ["maxTokens", "Tokens"],
  ["maxMinutes", "Minutes"],
  ["maxRounds", "Rounds a step"],
  ["maxCostUsd", "Cost in dollars"],
] as const;
type LimitName = (typeof LIMITS)[number][0];
/** As typed. Empty is no limit. */
type LimitTexts = Partial<Record<LimitName, string>>;

const limitTexts = (limits: Partial<Record<LimitName, unknown>>) => Object.fromEntries(LIMITS.map(([name]) => [name, String(limits[name] ?? "")])) as Record<LimitName, string>;
const limitsFrom = (texts: LimitTexts): LimitChanges => Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, text === "" ? null : Number(text)]));
const sameLimits = (a: LimitChanges, b: LimitChanges) => LIMITS.every(([name]) => a[name] === b[name]);

function LimitFields({ values, onChange, note }: { values: LimitTexts; onChange: (name: LimitName, text: string) => void; note?: (name: LimitName) => string | undefined }) {
  return (
    <div className="row wrap" style={{ alignItems: "start" }}>
      {LIMITS.map(([name, label]) => (
        <label className="field" key={name}>
          <span>{label}</span>
          <input className="input" type="number" {...(name === "maxCostUsd" ? { min: 0.01, step: "any" } : { min: 1, step: 1 })} placeholder="No limit" value={values[name] ?? ""} onChange={(e) => onChange(name, e.target.value)} />
          {note?.(name) && <span className="hint">{note(name)}</span>}
        </label>
      ))}
    </div>
  );
}

/** The goal file it would get if it started now, from what's in the form, saved or not. */
function GoalFile({ goalId, choices }: { goalId: string; choices: object }) {
  const [file, setFile] = useState<Result<{ goalText: string; problems: string[] }>>();
  // Read once: the form can't change while this shows instead.
  useEffect(() => {
    let open = true;
    void send<{ goalText: string; problems: string[] }>("POST", `/api/goals/${goalId}/preview`, choices).then((made) => open && setFile(made));
    return () => void (open = false);
  }, [goalId]);
  if (!file) return <Loader />;
  const problems = file.ok ? file.problems : file.errors;
  return (
    <>
      {problems.length > 0 && (
        <div className="notice stack tight">
          <strong>{file.ok ? "It couldn't start with this" : "There's no goal file yet"}</strong>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      {file.ok && (
        <GoalText text={file.goalText}>What the engine will run, if you start it now. It's made again when it starts, so later changes to the project, the loop or the agents reach it until then.</GoalText>
      )}
    </>
  );
}

/** A goal file as text, with what to know about it. */
function GoalText({ text, children }: { text: string; children: string }) {
  return (
    <section className="panel">
      <div className="body stack">
        <div className="spread" style={{ flexWrap: "nowrap", alignItems: "start" }}>
          <p className="hint">{children}</p>
          <CopyButton text={text} label="Copy" />
        </div>
        <pre className="block whole">{text}</pre>
      </div>
    </section>
  );
}

/** A role, in the color of what it does in the loop, as StepFlow has it. */
function RoleName({ role, steps }: { role: string; steps: LoopSteps }) {
  const working = works(role, steps);
  const reviews = steps.some((step) => step.gates?.some((gate) => gate.type === "review" && gate.agent === role));
  return (
    <div className="row wrap small">
      <Status tone={working ? "working" : "reviewing"}>{role}</Status>
      {working && reviews && <Status tone="reviewing">also reviews</Status>}
    </div>
  );
}

interface PickerProps {
  label: string;
  /** What it says when nothing's chosen. */
  none: string;
  value: Choice | undefined;
  onChange: (value: Choice | undefined) => void;
  /** Where the chosen one would be has been read, so it's gone if it isn't in `parts`. */
  loaded: boolean;
  parts: { choice: Choice; dir: string; /** Why it can't be used. */ wrong: string | false }[];
}

/** Picks a loop or an agent by name, from the folders they're in. The chosen one's folder is above it. */
function Picker({ label, none, value, onChange, loaded, parts }: PickerProps) {
  const chosen = value && parts.find((p) => choiceValue(p.choice) === choiceValue(value));
  return (
    <div className="stack tight">
      {chosen && <span className="muted small mono">{chosen.dir}/</span>}
      <select className="input" aria-label={label} value={value ? choiceValue(value) : ""} onChange={(e) => onChange(choiceOf(e.target.value))}>
        <option value="">{none}</option>
        {[...new Set(parts.map((p) => p.dir))].map((dir) => (
          <optgroup key={dir} label={dir}>
            {parts
              .filter((p) => p.dir === dir)
              .map((p) => (
                <option key={choiceValue(p.choice)} value={choiceValue(p.choice)} className={p.wrong ? "wrong" : undefined}>
                  {nameOf(p.choice)}
                  {p.wrong && ` (${p.wrong})`}
                </option>
              ))}
          </optgroup>
        ))}
        {/* One chosen before, that's gone now, or isn't loaded yet. */}
        {value && !chosen && (
          <option value={choiceValue(value)}>
            {choiceText(value)}
            {loaded && " (not there)"}
          </option>
        )}
      </select>
    </div>
  );
}

/** A choice, as a select's value. */
const choiceValue = (choice: Choice) => ("library" in choice ? `library:${choice.library}` : `repo:${choice.repo}`);
const choiceOf = (value: string): Choice | undefined => {
  const [kind, ...name] = value.split(":");
  return kind === "library" ? { library: name.join(":") } : kind === "repo" ? { repo: name.join(":") } : undefined;
};

/** An agent's model, tools and skills. */
export function AgentTags({ fields }: { fields: object }) {
  const { model, tools, skills } = fields as Record<string, unknown>;
  return (
    <div className="row wrap small">
      {typeof model === "string" && <span className="tag">{model}</span>}
      {Array.isArray(tools) &&
        tools.map((tool, i) => (
          <span className="tag tool" key={i}>
            {typeof tool === "string" ? tool : Object.entries(tool as Record<string, unknown>).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : String(value)}`)}
          </span>
        ))}
      {Array.isArray(skills) &&
        skills.map((skill) => (
          <span className="tag" key={String(skill)}>
            skill: {String(skill)}
          </span>
        ))}
    </div>
  );
}

// ---------- After it starts ----------

function StartedGoal({ goal, onMerged, onClose }: { onMerged: () => Promise<void>; goal: GoalDetail; onClose: () => void }) {
  const [tab, setTab] = useState<"goal" | "run" | "workspace" | "file">("run");
  // The tabs share what scrolls, so each one's place is put back when it's shown again.
  const scroll = useRef<HTMLDivElement>(null);
  const places = useRef<Partial<Record<typeof tab, number>>>({});
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = places.current[tab] ?? 0;
  }, [tab]);
  const show = (to: typeof tab) => {
    if (scroll.current) places.current[tab] = scroll.current.scrollTop;
    setTab(to);
  };
  /** Asked for from the notice that a limit ran out: the Goal tab opens on its limits. */
  const [toLimits, setToLimits] = useState(false);
  const [errors, setErrors] = useState<string[]>();
  const live = goal.status === "running" || goal.status === "waiting";
  const view = useMemo(() => timeline(goal.plan?.steps ?? [], goal.events, live, goal.plan?.agents), [goal.plan, goal.events, live]);
  const act = async (action: string) => {
    const done = await send("POST", `/api/goals/${goal.id}/${action}`);
    setErrors(done.ok ? undefined : done.errors);
    // To watch it, as when it first starts.
    if (done.ok && action === "run") (show("run"), setToLimits(false));
  };
  const [ending, setEnding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canEnd = goal.moves.includes("complete");
  const canResume = !live && goal.column !== "complete";
  const started = goal.events[0]?.at;
  // Each start checks again, so only the last one's.
  const sinceStart = goal.events.slice(goal.events.findLastIndex((e) => e.type === "goal_started"));
  // For what shouldn't outlast a start, such as limits you changed but didn't save.
  const starts = goal.events.filter((e) => e.type === "goal_started").length;
  const { waiting } = goal;
  /** A reply that came too late. Here, since what it was to is replaced. */
  const [late, setLate] = useState<LateReply>();
  const warnings = sinceStart.flatMap((e) => (e.type === "warning" ? [e.message] : []));

  return (
    <>
      <header>
        <Header
          goal={goal}
          onClose={onClose}
          actions={
            <>
              {live && (
                <button className="btn small" onClick={() => act("stop")}>
                  Stop
                </button>
              )}
              {!live && (
                <button className="btn small danger" onClick={() => (setDeleting(true), setEnding(false))} disabled={deleting}>
                  Delete
                </button>
              )}
              {canEnd && (
                <button className="btn small" onClick={() => (setEnding(true), setDeleting(false))} disabled={ending}>
                  End goal
                </button>
              )}
              {canResume && (
                <button className="btn small primary" onClick={() => act("run")}>
                  Resume
                </button>
              )}
            </>
          }
        />
        <Tabs
          tabs={[
            ["goal", "Goal"],
            ["run", "Run"],
            ["workspace", "Workspace"],
            ["file", <YamlTab title="The goal file it runs, as text" />],
          ]}
          end="file"
          value={tab}
          onChange={(to) => (show(to), setToLimits(false))}
        />
      </header>
      <div className="scroll" ref={scroll}>
        <Errors errors={errors} />
        {deleting && !live && <DeleteGoal goal={goal} onDeleted={() => (onClose(), void onMerged())} onClose={() => setDeleting(false)} />}
        {ending && canEnd && <EndGoal goal={goal} onClose={() => setEnding(false)} />}
        {/* Hidden, not taken away, so what's typed, picked or opened in a tab is there when you come back. */}
        <Activity mode={tab === "goal" ? "visible" : "hidden"}>
          <WhatItRuns key={starts} goal={goal} toLimits={toLimits} />
        </Activity>
        <Activity mode={tab === "run" ? "visible" : "hidden"}>
          {late && (
            <section className="notice stack tight" aria-label="Your reply wasn't sent">
              <div className="spread">
                <strong>Your reply wasn't sent</strong>
                <div className="row">
                  {late.text && <CopyButton text={late.text} label="Copy it" />}
                  <button className="btn small" onClick={() => setLate(undefined)}>
                    Dismiss
                  </button>
                </div>
              </div>
              <Errors errors={late.errors} />
              {late.text && <p style={{ whiteSpace: "pre-wrap" }}>{late.text}</p>}
            </section>
          )}
          {waiting && <Waiting key={waiting.id} goal={goal} waiting={waiting} onLate={setLate} />}
          {warnings.length > 0 && (
            <section className="notice stack tight">
              <strong>Worth checking</strong>
              {warnings.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </section>
          )}
          {/* For reading once: in the tab, so it scrolls away, after anything waiting for you. */}
          <div className="row small muted wrap">
            {goal.loop && <span>↻ {nameOf(goal.loop)}</span>}
            {goal.plan?.branch && (
              <>
                <span>·</span>
                <span className="mono">{goal.plan.branch}</span>
                {goal.plan.base && <span>from {goal.plan.base}</span>}
              </>
            )}
            {started && (
              <>
                <span>·</span>
                <span title={new Date(started).toLocaleString()}>started {ago(started)}</span>
              </>
            )}
          </div>
          <Outcome goal={goal} onLimits={() => (show("goal"), setToLimits(true))} />
          {/* Until there's a round to watch. After that it's in Workspace. */}
          {live && !sinceStart.some((e) => e.type === "round_started") && <GoalLog goal={goal} events={view.goal} title="Setting up" />}
          <Usage goal={goal} view={view.steps} />
          <Rounds goal={goal} view={view} live={live} />
        </Activity>
        {tab === "file" && goal.goalText !== undefined && <GoalText text={goal.goalText}>The file the engine runs, kept as it was when the goal started. Only its limits change, with Change in the Goal tab.</GoalText>}
        <Activity mode={tab === "workspace" ? "visible" : "hidden"}>
          <Workspace key={starts} goal={goal} live={live} onMerged={onMerged} />
          <GoalLog goal={goal} events={view.goal} title="Log" />
        </Activity>
      </div>
    </>
  );
}

/** What the goal was set up to do, from the goal file it runs. */
function WhatItRuns({ goal, toLimits }: { goal: GoalDetail; toLimits: boolean }) {
  const { plan } = goal;
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  /** Puts one with the same choices in Backlog, and opens it to change them. */
  const again = async () => {
    setBusy(true);
    const { projectId, title, objective, loop, roles, limits } = goal;
    const made = await send<{ id: string }>("POST", "/api/goals", { projectId, title, objective, loop, roles, limits });
    setBusy(false);
    if (made.ok) go("p", projectId, "g", made.id);
    else setErrors(made.errors);
  };
  return (
    <>
      <Errors errors={errors} />
      <section className="panel">
        <header className="spread">
          <h3>Objective</h3>
          <button className="btn small" title="Make a goal in Backlog with this objective, loop and agents, to change before you start it" onClick={() => void again()} disabled={busy}>
            New goal from this
          </button>
        </header>
        <div className="body">
          <Prose text={plan?.objective ?? goal.objective} height={400} />
        </div>
      </section>
      {plan && (
        <>
          <section className="panel">
            <header className="row">
              <h3>Loop</h3>
              {goal.loop && <span className="muted small">{nameOf(goal.loop)}</span>}
            </header>
            <div className="body">
              <StepFlow setup={plan.setup} steps={plan.steps} />
            </div>
          </section>
          <section className="panel">
            <header>
              <h3>Agents</h3>
            </header>
            <div className="body stack">
              <div className="tool-grid">
                {Object.entries(plan.agents).map(([role, { name, runner, model, tools, skills, instructions }]) => (
                  <div className="tool-line" key={role}>
                    <div className="row wrap">
                      <RoleName role={role} steps={plan.steps} />
                      <b>{goal.roles[role] ? choiceText(goal.roles[role]) : name}</b>
                      <span className="muted small">{runner}</span>
                    </div>
                    <AgentTags fields={{ model, skills, tools: Object.entries(tools).flatMap(([tool, allowed]) => (allowed ? [allowed === true ? tool : { [tool]: allowed }] : [])) }} />
                    <Instructions title="Its instructions" texts={instructions} />
                  </div>
                ))}
              </div>
              <Instructions title="The project's instructions, for every agent" texts={plan.instructions} />
            </div>
          </section>
          <Limits goal={goal} limits={plan.guardrails} open={toLimits} />
        </>
      )}
    </>
  );
}

/** The limits it runs with, to change while it isn't running. `open` opens the form. */
function Limits({ goal, limits, open }: { goal: GoalDetail; limits: NonNullable<GoalDetail["plan"]>["guardrails"]; open: boolean }) {
  // Not while it runs, which started with these, nor once it's complete, which won't run again.
  const changeable = goal.status !== "running" && goal.status !== "waiting" && goal.column !== "complete";
  const [editing, setEditing] = useState<LimitTexts>();
  const [errors, setErrors] = useState<string[]>();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) setEditing((had) => had ?? limitTexts(limits));
  }, [open]);
  // Once the form is there, since it's taller.
  const form = editing !== undefined;
  useEffect(() => {
    if (open && form) panel.current?.scrollIntoView({ block: "center" });
  }, [open, form]);
  const close = () => {
    setEditing(undefined);
    setErrors(undefined);
  };
  const save = async () => {
    if (!editing) return;
    const done = await send("PATCH", `/api/goals/${goal.id}/limits`, limitsFrom(editing));
    if (done.ok) close();
    else setErrors(done.errors);
  };
  return (
    <section className="panel" ref={panel}>
      <header className="spread">
        <h3>Limits</h3>
        {changeable && !editing ? (
          <button className="btn small" onClick={() => setEditing(limitTexts(limits))}>
            Change
          </button>
        ) : (
          <span className="hint">What it used is in the Run tab</span>
        )}
      </header>
      <div className="body">
        {editing && changeable ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <LimitFields values={editing} onChange={(name, text) => setEditing({ ...editing, [name]: text })} />
            <Errors errors={errors} />
            <p className="hint">Leave one empty for no limit. What it has used still counts. The goal's file keeps the new limits, and Resume goes on with them.</p>
            <div className="row">
              <button className="btn small primary" type="submit">
                Save
              </button>
              <button className="btn small" type="button" onClick={close}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="stats">
            {LIMITS.map(([name, label]) => (
              <div className={`stat${limits[name] === undefined ? " quiet" : ""}`} key={name}>
                <span className="label">{label}</span>
                <b>{limits[name]?.toLocaleString() ?? "No limit"}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** The loop's steps, one under another, and what each does from left to right: its work, then its gates. Before them, the project's setup command. */
function StepFlow({ setup, steps }: { setup?: string | undefined; steps: LoopSteps }) {
  // As many columns in every step, so they line up.
  const parts = Math.min(4, Math.max(2, ...steps.map((step) => 1 + (step.gates?.length ?? 0))));
  // One step has nothing to be told apart from, so it's only its parts.
  const single = steps.length === 1;
  return (
    <div className={`flow${single ? " single" : ""}`} style={{ "--parts": parts } as React.CSSProperties}>
      {setup && (
        <div className="flow-step setup">
          {!single && <i />}
          <div className="row wrap small">
            <span className="muted">Project setup:</span>
            <code>{setup}</code>
          </div>
        </div>
      )}
      {steps.map((step, i) => (
        <div className="flow-step" key={step.id}>
          {!single && <span className="round-n">{i + 1}</span>}
          <div className="stack tight">
            {!single && <b>{step.id}</b>}
            <div className="flow-parts">
              <FlowPart tone="working" label={`${step.agent} works`}>
                <Prose text={step.prompt} />
              </FlowPart>
              {step.gates?.map((gate, n) =>
                gate.type === "review" ? (
                  <FlowPart key={n} tone="reviewing" label={`review by ${gate.agent}`}>
                    <Prose text={gate.prompt} />
                  </FlowPart>
                ) : gate.type === "check" ? (
                  <FlowPart key={n} tone="validating" label="check">
                    <code>{gate.command}</code>
                  </FlowPart>
                ) : (
                  <FlowPart key={n} tone="waiting" label="your approval">
                    <span className="muted">You approve it, or send it back.</span>
                  </FlowPart>
                ),
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function FlowPart({ tone, label, children }: { tone: "working" | "validating" | "reviewing" | "waiting"; label: string; children: React.ReactNode }) {
  return (
    <div className={`flow-part does ${tone}`}>
      <Status tone={tone}>{label}</Status>
      {children}
    </div>
  );
}

/** Text people wrote, as they wrote it. */
function Prose({ text, height }: { text: string; height?: number }) {
  return (
    <ShowMore {...(height && { height })}>
      <div className="prose">{text.trim()}</div>
    </ShowMore>
  );
}

function Instructions({ title, texts }: { title: string; texts: string[] }) {
  if (texts.length === 0) return null;
  return (
    <details className="small">
      <summary>{title}</summary>
      <div className="stack" style={{ marginTop: 8 }}>
        {texts.map((text, i) => (
          <div className="prose" key={i}>
            {text.trim()}
          </div>
        ))}
      </div>
    </details>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [said, setSaid] = useState<string>();
  const copy = async () => {
    setSaid(await navigator.clipboard.writeText(text).then(() => "Copied", () => "Couldn't copy: select it instead"));
    setTimeout(() => setSaid(undefined), 2000);
  };
  return (
    <button type="button" className="btn small" onClick={() => void copy()}>
      {said ?? label}
    </button>
  );
}

/** Where the goal works, and what it changed there if it has a branch. */
function Workspace({ goal, live, onMerged }: { goal: GoalDetail; live: boolean; onMerged: () => Promise<void> }) {
  const { data, error, reload } = useFetched<Result<{ path: string; terminal: boolean }>>(`/api/goals/${goal.id}/folder`);
  const ready = goal.events.filter((e) => e.type === "workspace_ready").length;
  useEffect(() => void reload(), [ready, reload]);
  useOnReturn(reload);
  const branch = goal.plan?.branch;
  return (
    <>
      <Errors errors={error ? [error] : undefined} />
      {data?.ok && <Folder goalId={goal.id} {...data} live={live} />}
      {/* With a branch, what's below says it was deleted. */}
      {data && !data.ok && !branch && <p className="hint">There's nothing to show: {data.errors.join("; ")}.</p>}
      {/* Deleting the branch there deletes the folder too. */}
      {branch && <Changes goal={goal} onMerged={async () => void (await Promise.all([reload(), onMerged()]))} />}
    </>
  );
}

/** The folder a goal works in, and opening it on this computer. */
function Folder({ goalId, path, terminal, live }: { goalId: string; path: string; terminal: boolean; live: boolean }) {
  const [errors, setErrors] = useState<string[]>();
  const open = async (where: "folder" | "terminal") => {
    const done = await send("POST", `/api/goals/${goalId}/open`, { in: where });
    setErrors(done.ok ? undefined : done.errors);
  };
  return (
    <div className="stack tight">
      <div className="spread">
        <span className="mono small muted" style={{ overflowWrap: "anywhere", flex: "1 1 260px" }}>
          {path}
        </span>
        <div className="row">
          <button className="btn small" title="Open the goal's folder" onClick={() => void open("folder")}>
            Folder
          </button>
          {terminal && (
            <button className="btn small" title="Open a terminal in the goal's folder" onClick={() => void open("terminal")}>
              Terminal
            </button>
          )}
          <CopyButton text={path} label="Copy path" />
        </div>
      </div>
      {live && <span className="hint">The goal isn't done: anything you change there becomes part of its work.</span>}
      <Errors errors={errors} />
    </div>
  );
}

function Changes({ goal, onMerged }: { goal: GoalDetail; onMerged: () => Promise<void> }) {
  const found = useFetched<Result<{ changes: BranchChanges }>>(`/api/goals/${goal.id}/changes`);
  const [merging, setMerging] = useState<{ busy?: boolean; done?: string; link?: string; error?: string; files?: string[] }>({});
  /** Whether it's asking about merging. */
  const [asking, setAsking] = useState(false);
  const { reload } = found;
  // A running goal commits each round.
  useEffect(() => void reload(), [goal.status, goal.events.length, reload]);
  if (!found.data) return found.error ? <Errors errors={[found.error]} /> : <Loader />;
  if (!found.data.ok) {
    if (!("gone" in found.data)) return <Errors errors={found.data.errors} />;
    return (
      <section className="panel">
        <div className="body stack">
          {merging.done && <Pushed text={merging.done} link={undefined} />}
          <p className="hint">There are no changes to show: {found.data.errors.join("; ")}.</p>
        </div>
      </section>
    );
  }
  const { changes } = found.data;
  const merge = async (deleteBranch: boolean) => {
    setMerging({ busy: true });
    const merged = await mergeGoal(goal.id, changes, { deleteBranch });
    await Promise.all([reload(), onMerged()]);
    setAsking(false);
    setMerging(merged.ok ? { done: merged.text } : { error: merged.errors.join("; "), ...(merged.files && { files: merged.files }) });
  };
  const push = async () => {
    if (!confirm(`Push ${changes.branch} to the repo's remote?`)) return;
    setMerging({ busy: true });
    const pushed = await send<{ remote: string; link?: string }>("POST", `/api/goals/${goal.id}/push`);
    if (pushed.ok) setMerging({ done: `Pushed ${changes.branch} to ${pushed.remote}.`, ...(pushed.link && { link: pushed.link }) });
    else setMerging({ error: pushed.errors.join("; ") });
  };
  const remove = async () => {
    setMerging({ busy: true });
    const deleted = await deleteBranch(goal.projectId, changes.branch, { goals: true });
    if (deleted) await Promise.all([reload(), onMerged()]);
    setMerging(!deleted ? {} : deleted.ok ? { done: deleted.text } : { error: deleted.errors.join("; ") });
  };

  return (
    <section className="panel">
      <header className="spread">
        <h3>
          {changes.merged ? `Merged into ${changes.base}` : `${changes.commits} commit${changes.commits === 1 ? "" : "s"} on ${changes.branch} that ${changes.base} doesn't have`}
        </h3>
        {goal.column === "complete" && (
          <div className="row">
            <button className="btn small danger" onClick={remove} disabled={merging.busy}>
              Delete branch
            </button>
            {!changes.merged && (
              <>
                <button className="btn small" onClick={push} disabled={merging.busy}>
                  Push branch
                </button>
                <button className="btn small primary confirm" onClick={() => (setMerging({}), setAsking(true))} disabled={merging.busy || asking}>
                  Merge into {changes.base}
                </button>
              </>
            )}
          </div>
        )}
      </header>
      <div className="body stack">
        {found.error && <Errors errors={[`This may be out of date: ${found.error}`]} />}
        {asking && <MergeGoal goal={changes} busy={merging.busy} onMerge={(withBranch) => void merge(withBranch)} onClose={() => setAsking(false)} />}
        {merging.done && <Pushed text={merging.done} link={merging.link} />}
        {merging.error && (
          <div className="notice stack tight small">
            <strong>{merging.error}</strong>
            {merging.files && <span className="mono">{merging.files.join(", ")}</span>}
          </div>
        )}
        {goal.column !== "complete" && !changes.merged && <p className="hint">It can be merged or pushed once it has passed, or you end it.</p>}
        <p className="hint">
          What the goal changed on <span className="mono">{changes.branch}</span>. Merging happens in the project folder, which must have {changes.base} checked out with nothing uncommitted. For a pull request, push the branch instead of merging it.
        </p>
        <FileChanges files={changes.files} />
      </div>
    </section>
  );
}

interface RoundProps {
  goal: GoalDetail;
  step: string;
  round: number;
}

/** What a round changed, or with `whole`, all its step had by then. Read again when more of it is committed. */
function RoundChanges({ goal, step, round, whole = false, busy = false }: RoundProps & { whole?: boolean; busy?: boolean }) {
  const { data, error, reload } = useFetched<Result<{ files: FileChange[] }>>(`/api/goals/${goal.id}/round?step=${encodeURIComponent(step)}&round=${round}${whole ? "&whole" : ""}`);
  const commits = goal.events.filter((e) => e.type === "commit" && e.step === step && e.round === round).length;
  useEffect(() => void reload(), [commits, reload]);
  if (!data) return error ? <Errors errors={[error]} /> : <Loader />;
  if (error) return <Errors errors={[error]} />;
  if (!data.ok) return <p className="hint">There are no changes to show: {data.errors.join("; ")}.</p>;
  if (busy && data.files.length === 0) return <p className="muted">Its changes show once the agent is done.</p>;
  return <FileChanges files={data.files} />;
}

/** What you're approving: all the step changed, or only its last round. */
function ApprovalChanges({ goal, step, round }: RoundProps) {
  const [shown, setShown] = useState<"step" | "round">("step");
  return (
    <div className="stack tight">
      <div className="spread">
        <h4>Changed files</h4>
        {round > 1 && <Tabs plain tabs={[["step", "Whole step"], ["round", `Only round ${round}`]]} value={shown} onChange={setShown} />}
      </div>
      <RoundChanges key={shown} goal={goal} step={step} round={round} whole={shown === "step"} />
    </div>
  );
}

type WaitingFor = NonNullable<GoalDetail["waiting"]>;
interface LateReply {
  text: string;
  errors: string[];
}

/** One for each thing a goal waits for, so a reply to one is never offered for the next. */
const draftKey = (goalId: string, waiting: WaitingFor) => ["reply", goalId, waiting.kind, waiting.step, waiting.round, waiting.kind === "question" ? waiting.question : ""].join(" ");

/** What you're writing, kept until it's sent, also when the goal's window is closed or the page is loaded again. */
function useDraft(key: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? "");
  const write = (text: string) => {
    setText(text);
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
  };
  return [text, write];
}

/** What the goal is waiting for you to do. First, since it's what you came for. */
function Waiting({ goal, waiting, onLate }: { goal: GoalDetail; waiting: WaitingFor; /** The goal had moved on, so it wasn't sent. */ onLate: (reply: LateReply) => void }) {
  const [text, setText] = useDraft(draftKey(goal.id, waiting));
  const [errors, setErrors] = useState<string[]>();
  /** Until this is replaced by what comes next, once it's sent: a second click would be too late. */
  const [sent, setSent] = useState(false);
  const sending = useRef(false);
  const reply = async (action: string, body: object) => {
    // Two clicks can come before the buttons are off.
    if (sending.current) return;
    sending.current = true;
    setSent(true);
    const done = await send("POST", `/api/goals/${goal.id}/${action}`, { ...body, to: waiting.id });
    if (done.ok) return setText("");
    if ("movedOn" in done) return setText(""), onLate({ text, errors: done.errors });
    sending.current = false;
    setSent(false);
    setErrors(done.errors);
  };
  if (waiting.kind === "question")
    return (
      <section className="notice stack" aria-label="A question for you">
        <div className="spread">
          <strong>{waiting.name ?? waiting.agent} asks</strong>
          <span className="muted small">
            {waiting.step} · round {waiting.round}
          </span>
        </div>
        <p style={{ fontSize: 15, whiteSpace: "pre-wrap" }}>{waiting.question}</p>
        <label className="field">
          <span>Your answer</span>
          <textarea className="input" rows={3} placeholder="Answer, then the agent goes on" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Errors errors={errors} />
        <div className="spread">
          <span className="hint">Your answer stays with this step in later rounds.</span>
          <button className="btn primary confirm" disabled={sent || !text.trim()} onClick={() => reply("answer", { answer: text })}>
            Send answer
          </button>
        </div>
      </section>
    );
  const { maxRounds } = goal.plan?.guardrails ?? {};
  const last = maxRounds !== undefined && waiting.round >= maxRounds;
  return (
    <section className="notice stack" aria-label="Your approval">
      <div className="spread">
        <strong>Approve the work on {waiting.step}?</strong>
        <span className="muted small">
          {waiting.step} · round {waiting.round}
        </span>
      </div>
      {waiting.summary && (
        <div className="stack tight">
          <h4>What it says it did</h4>
          <p style={{ whiteSpace: "pre-wrap" }}>{waiting.summary}</p>
        </div>
      )}
      {goal.plan?.branch && <ApprovalChanges goal={goal} step={waiting.step} round={waiting.round} />}
      <label className="field">
        <span>Feedback, if you send it back</span>
        <textarea className="input" rows={2} placeholder="What to change. The agent gets this in its next round." value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {last && <span className="hint">This is the step's last round. Sending it back stops the goal at its limit, and keeps your feedback: raise or clear the limit, then Resume goes on with it.</span>}
      <Errors errors={errors} />
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="btn" disabled={sent || !text.trim()} onClick={() => reply("approve", { approved: false, feedback: text })}>
          Send back
        </button>
        <button className="btn primary confirm" disabled={sent} onClick={() => reply("approve", { approved: true })}>
          Approve
        </button>
      </div>
    </section>
  );
}

/** How it ended, or why it stopped. */
function Outcome({ goal, onLimits }: { goal: GoalDetail; /** Opens the form for its limits. */ onLimits: () => void }) {
  const { status, outcome } = goal;
  const ended = goal.column === "complete" && status !== "passed";
  if (status === "interrupted" && !ended)
    return (
      <section className="notice stack tight">
        <strong>Interrupted by a restart</strong>
        <p>The board stopped while it ran. Resume goes on from its saved progress.</p>
      </section>
    );
  if ((!outcome && !ended) || status === "running" || status === "waiting") return null;
  const details = outcome && (
    <>
      {(outcome.message || outcome.summary) && (
        <ShowMore>
          <div className="stack tight">
            {outcome.message && <p style={{ whiteSpace: "pre-wrap" }}>{outcome.message}</p>}
            {outcome.summary && (
              <div className="stack tight">
                <h4>What the last agent said</h4>
                <p style={{ whiteSpace: "pre-wrap" }}>{outcome.summary}</p>
              </div>
            )}
          </div>
        </ShowMore>
      )}
    </>
  );
  if (ended)
    return (
      <section className="notice ended stack tight">
        <strong>Ended</strong>
        <p>Before that: {restedAs(outcome)}.</p>
        {details}
        {goal.plan?.branch && <p className="hint">See what it changed, and merge it, in Workspace.</p>}
      </section>
    );
  switch (status) {
    case "passed":
      return (
        <section className="notice success stack tight">
          <strong>Passed</strong>
          {details}
          {goal.plan?.branch && <p className="hint">See what it changed, and merge it, in Workspace.</p>}
        </section>
      );
    case "stopped":
      return (
        <section className="notice stack tight">
          <strong>You stopped it</strong>
          {details}
          <p className="hint">Resume goes on from where it stopped.</p>
        </section>
      );
    case "limit":
      return (
        <section className="notice error stack tight">
          <strong>{restedAs(outcome)}</strong>
          {details}
          <p className="hint">What it used still counts, so raise or clear the limit first. Then Resume goes on from where it stopped.</p>
          <button className="btn small" style={{ justifySelf: "start" }} onClick={onLimits}>
            Change limits
          </button>
        </section>
      );
    default:
      return (
        <section className="notice error stack tight">
          <strong>{status === "failed" ? "Failed" : "It needs input"}</strong>
          {details}
          <p className="hint">Resume tries again from its saved progress.</p>
        </section>
      );
  }
}

/** What it has used: tokens, minutes, rounds and cost, against the goal's limits, as the engine counts them. */
function Usage({ goal, view }: { goal: GoalDetail; view: StepView[] }) {
  const limits = goal.plan?.guardrails;
  if (!limits || !goal.stats) return null;
  const { maxTokens, maxMinutes, maxRounds, maxCostUsd } = limits;
  const { tokens, minutes } = goal.stats.used;
  const current = [...view].reverse().find((s) => s.rounds.length > 0);
  const meter = (used: number, max: number) => {
    const v = Math.min(100, (used / max) * 100);
    return (
      <div className={`meter${v >= 100 ? " full" : v >= 80 ? " near" : ""}`}>
        <i style={{ "--v": `${v}%` } as React.CSSProperties} />
      </div>
    );
  };
  return (
    <section className="panel">
      <header className="spread">
        <h3>Usage</h3>
        <span className="hint">As the engine counts it</span>
      </header>
      <div className="body">
        <div className="stats">
          <div className="stat limit">
            <span className="label">Tokens</span>
            <b>
              {formatTokens(tokens)}
              <small>{maxTokens === undefined ? "no limit" : `/ ${formatTokens(maxTokens)}`}</small>
            </b>
            {maxTokens !== undefined && meter(tokens, maxTokens)}
          </div>
          <div className="stat limit">
            <span className="label">Minutes</span>
            <b>
              {Math.round(minutes)}
              <small>{maxMinutes === undefined ? "no limit" : `/ ${maxMinutes}`}</small>
            </b>
            {maxMinutes !== undefined && meter(minutes, maxMinutes)}
          </div>
          {current && (
            <div className="stat limit">
              <span className="label">Rounds of {current.id}</span>
              <b>
                {current.rounds.length}
                <small>{maxRounds === undefined ? "no limit" : `/ ${maxRounds}`}</small>
              </b>
              <div className="pips">
                {Array.from({ length: Math.max(maxRounds ?? 0, current.rounds.length) }, (_, i) => {
                  const round = current.rounds[i];
                  const parts = round?.parts.filter((p): p is Part => !!p) ?? [];
                  const tone = !round ? "" : parts.some((p) => p.busy) ? "working" : parts.some((p) => p.tone === "error") ? "error" : parts.every((p) => p.tone === "success") ? "success" : "";
                  return <i key={i} className={tone} title={`Round ${i + 1}`} />;
                })}
              </div>
            </div>
          )}
          {maxCostUsd !== undefined && (
            <div className="stat limit">
              <span className="label">Cost</span>
              <b>
                {costText(goal.stats.costUsd ?? 0)}
                <small>/ {costText(maxCostUsd)}</small>
              </b>
              {meter(goal.stats.costUsd ?? 0, maxCostUsd)}
            </div>
          )}
          {goal.stats?.turns !== undefined && (
            <div className="stat quiet">
              <span className="label">Turns</span>
              <b>{goal.stats.turns}</b>
            </div>
          )}
          {maxCostUsd === undefined && goal.stats?.costUsd !== undefined && (
            <div className="stat quiet">
              <span className="label">Cost</span>
              <b>{costText(goal.stats.costUsd)}</b>
              <span className="note">as the runner reports it</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** Who does a part, as a tag in the color of what it does. How it went is the status beside it. */
function Who({ kind, who }: { kind: Part["kind"]; who: string }) {
  const tone = { work: "working", check: "validating", review: "reviewing", approval: "waiting" }[kind];
  return <span className={`tag does ${tone}`}>{kind === "approval" ? "you" : who}</span>;
}

/** Each step's rounds, and the log of the part you pick. */
function Rounds({ goal, view, live }: { goal: GoalDetail; view: ReturnType<typeof timeline>; live: boolean }) {
  const [picked, setPicked] = useState<{ step: string; round: number; index: number }>();
  // Follow what's going on, until you pick something else. Picking the latest follows again.
  const latest = latestPart(view);
  const shown = picked ?? latest;
  const part = shown && view.steps.find((s) => s.id === shown.step)?.rounds.find((r) => r.round === shown.round)?.parts[shown.index];
  const step = shown && view.steps.find((s) => s.id === shown.step);
  const again = view.steps.some((s) => s.rounds.length > 1);
  // One step is only its rounds, numbered.
  const single = view.steps.length === 1;

  return (
    <section className="panel">
      <header>
        <h3>{single ? "Rounds" : "Steps"}</h3>
      </header>
      <div className="body">
        {/* Steps are numbered, as on the Goal tab. With only one, its rounds are instead. Phones, where a round's parts are stacked, have a label above them. */}
        <div className={`flow${single ? " single" : ""}`}>
          {view.steps.map((s, i) => {
            const at = s.passed ? "passed" : s.rounds.length === 0 ? "not-started" : live ? "now" : "";
            return (
              <section key={s.id} className={`flow-step ${at}`} aria-label={`Step ${i + 1}: ${s.id}${s.passed ? ", passed" : ""}`}>
                {!single && (
                  <span className="round-n" title={s.passed ? "Passed" : undefined}>
                    {i + 1}
                  </span>
                )}
                <div className="stack">
                  {!single && (
                    <div className="row">
                      <b>{s.id}</b>
                      {s.rounds.length === 0 && <Status tone="idle">Not started</Status>}
                    </div>
                  )}
                  {s.rounds.length === 0 ? (
                    <p className="muted small">{i === 0 ? "Its first round hasn't started." : "It starts once the step before it passes."}</p>
                  ) : (
                    <div className="rounds" style={{ "--parts": s.kinds.length } as React.CSSProperties}>
                      {s.rounds.map((round) => (
                        <div className="round" key={round.round} role="group" aria-label={`Round ${round.round}`}>
                          {single && <span className="round-n">{round.round}</span>}
                          {again && <span className="round-label">Round {round.round}</span>}
                          {round.parts.map((p, index) =>
                            p ? (
                              <button
                                key={index}
                                className={`part ${p.tone}${shown?.step === s.id && shown.round === round.round && shown.index === index ? " shown" : ""}`}
                                title={p.status}
                                onClick={() => setPicked(latest?.step === s.id && latest.round === round.round && latest.index === index ? undefined : { step: s.id, round: round.round, index })}
                              >
                                <span className="part-head">
                                  <Who kind={p.kind} who={p.who} />
                                  {p.busy ? (
                                    <span className="row">
                                      <Loader tone={p.tone} />
                                      <Status tone={p.tone} plain>
                                        {p.status}
                                      </Status>
                                    </span>
                                  ) : (
                                    // One that went well is only green at its edge, so the others stand out.
                                    p.tone !== "success" && <Status tone={p.tone}>{p.status || "—"}</Status>
                                  )}
                                </span>
                                {p.nums.length > 0 && <span className="nums">{p.nums.join(" · ")}</span>}
                              </button>
                            ) : (
                              <div key={index} className="part future">
                                <span className="part-head">
                                  <Who kind={s.kinds[index]!} who={s.whos[index] ?? ""} />
                                </span>
                                <span className="nums">{live && round === s.rounds.at(-1) ? "Not yet" : "Not reached"}</span>
                              </div>
                            ),
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Under its own step, so it's clear which step's round it is. */}
                  {part && step?.id === s.id && shown && (
                    <PartDetail part={part} title={`Round ${shown.round} · ${part.kind}`}>
                      {goal.plan?.branch && part.kind === "work" && <RoundChanges key={`${s.id} ${shown.round}`} goal={goal} step={s.id} round={shown.round} busy={part.busy} />}
                    </PartDetail>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** `children` are what it changed, for a tab, if it's work on a branch. */
function PartDetail({ part, title, children }: { part: Part; title: string; children?: React.ReactNode }) {
  type Tab = "log" | "changes" | "told" | "findings";
  const [tab, setTab] = useState<Tab>("log");
  const tabs: [Tab, string][] = [["log", part.busy ? "Live log" : "Log"]];
  if (children) tabs.push(["changes", "Changes"]);
  if (part.told.length > 0) tabs.push(["told", "What it was told"]);
  if (part.findings) tabs.push(["findings", part.kind === "approval" ? "Your feedback" : part.tone === "success" ? "What it checked" : "Findings"]);
  const shown = tabs.some(([t]) => t === tab) ? tab : "log";
  return (
    <div className="panel">
      <header className="stack tight">
        <div className="row">
          <h3>{title}</h3>
          <span className="muted">{part.who}</span>
        </div>
        <Tabs tabs={tabs} value={shown} onChange={setTab} />
      </header>
      <div className="body">
        {/* Waiting for you isn't working: the log's last line already says what it waits for. */}
        {shown === "log" && <Log events={part.events} busy={part.busy && part.tone !== "waiting"} />}
        {shown === "changes" && children}
        {shown === "told" && (
          <div className="stack told">
            {part.told.map(({ what, text }, i) => (
              <div className="stack tight" key={i}>
                <b className="small">{what}</b>
                <pre className="block">{text}</pre>
              </div>
            ))}
          </div>
        )}
        {shown === "findings" && <p className="findings">{part.findings}</p>}
      </div>
    </div>
  );
}

/** Its children, cut to a few lines with a fade, and a button to show the rest, when they're longer. */
function ShowMore({ children, height = 168 }: { children: React.ReactNode; height?: number }) {
  const inner = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    // A little slack, so it isn't cut for a line or two.
    const measure = () => setLong(el.scrollHeight > height + 40);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [height]);
  const cut = long && !open;
  return (
    <div className="stack tight">
      <div className={cut ? "show-more cut" : "show-more"} style={cut ? { maxHeight: height } : undefined}>
        <div ref={inner}>{children}</div>
      </div>
      {long && (
        <button className="btn ghost small show-more-button" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** The goal's own log: what happens outside the rounds, such as starting, setup and how it ended. */
function GoalLog({ goal, events, title }: { goal: GoalDetail; events: GoalDetail["events"]; title: string }) {
  if (events.length === 0) return null;
  return (
    <section className="panel">
      <header>
        <h3>{title}</h3>
      </header>
      <div className="body">
        <Log events={events} busy={goal.status === "running" && events.at(-1)?.type === "command_started"} />
      </div>
    </section>
  );
}

function Log({ events, busy }: { events: GoalDetail["events"]; busy: boolean }) {
  const lines = logLines(events);
  // It scrolls once it's long: new lines are followed while you're at the end, and not
  // while you've scrolled up to read.
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines.length, busy]);
  return (
    <div
      className="log"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {lines.length === 0 && !busy && (
        <div>
          <span />
          <span className="muted">Nothing yet</span>
        </div>
      )}
      {lines.map((line, i) => (
        <div key={i}>
          <time>{timeOf(line.at)}</time>
          <span className={line.kind === "tool" ? "tool" : line.kind === "denied" ? "tool denied" : line.kind === "muted" ? "muted" : line.kind === "text" ? undefined : `status ${line.kind} plain`} style={{ whiteSpace: "pre-wrap" }}>
            {line.text}
          </span>
        </div>
      ))}
      {busy && (
        <div>
          <span />
          <span className="row">
            <Loader />
            <span className="muted">Working…</span>
          </span>
        </div>
      )}
    </div>
  );
}
