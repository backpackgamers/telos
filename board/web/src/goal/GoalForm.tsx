// A goal before it starts: its choices, as a form, and the file they make.
import { useEffect, useMemo, useRef, useState } from "react";
import { choiceText, loopOf, nameOf, send, useRepoParts, type GoalDetail, type LibraryView, type Result, type Choice } from "../api.ts";
import { projectSections } from "@telos/builder/project-edit";
import { DeleteGoal } from "../DeleteGoal.tsx";
import { Errors, Loader, Tabs, YamlTab } from "../ui.tsx";
import { href } from "../router.ts";
import { limitTexts, limitsFrom, sameLimits, LimitFields, type LimitTexts } from "./Limits.tsx";
import { RoleName, StepFlow } from "./StepFlow.tsx";
import { Header, GoalText, AgentTags } from "./parts.tsx";

export function GoalForm({ goal, projectYaml, library, onClose }: { goal: GoalDetail; projectYaml: string; library: LibraryView | undefined; onClose: () => void }) {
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
