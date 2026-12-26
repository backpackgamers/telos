// A project's settings. Its branches; and its name and Project file, as forms and as YAML:
// two views of one draft, saved together. They're used by goals that haven't started: a goal
// that has keeps the goal file it was built with.
import { useEffect, useState } from "react";
import { addPlugin, editProject, projectSections, removePlugin, type ProjectSection } from "@telos/builder/project-edit";
import { send, useBranches, useFetched, useOnReturn, useComplete, type GoalSummary, type ProjectSummary } from "./api.ts";
import { BranchBar, BranchPanel } from "./BranchPanel.tsx";
import { problemText } from "./LibraryPage.tsx";
import { Plugins } from "./Plugins.tsx";
import { go } from "./router.ts";
import { Errors, Icon, Loader, Tabs } from "./ui.tsx";

type Tab = "branches" | "plugins" | "file" | ProjectSection;
type Values = Record<string, unknown>;
type Edit = (key: string, value: string | number | boolean | undefined) => void;

export function ProjectPage({ project, goals, reload }: { project: ProjectSummary; goals: GoalSummary[]; reload: () => Promise<void> }) {
  const [name, setName] = useState(project.name);
  const [yaml, setYaml] = useState(project.yaml);
  const [errors, setErrors] = useState<string[]>();
  const [saved, setSaved] = useState(false);
  const read = projectSections(yaml);
  const [tab, setTab] = useState<Tab>("workspace");
  const branches = useBranches(project.id);
  const { reload: reloadBranches } = branches;
  // Saving the project file may have changed its base or guardrails.
  useEffect(() => void reloadBranches(), [project.yaml, reloadBranches]);
  useOnReturn(reloadBranches);
  const complete = useComplete(project.id, goals);
  const changed = name !== project.name || yaml !== project.yaml;
  const running = goals.filter((g) => g.projectId === project.id && (g.status === "running" || g.status === "waiting"));

  const write = (text: string) => (setYaml(text), setSaved(false));
  const edit = (section: ProjectSection): Edit => (key, value) => write(editProject(yaml, section, key, value));
  const save = async () => {
    const done = await send("PATCH", `/api/projects/${project.id}`, { name, yaml });
    setErrors(done.ok ? undefined : done.errors);
    setSaved(done.ok);
    if (done.ok) await reload();
  };
  // None for a project without worktrees, or whose file has mistakes.
  const branching = branches.data?.ok && { project, found: branches.data, unsaved: yaml !== project.yaml, switched: async (text: string) => (write(text), await reload()), reload: async () => void (await Promise.all([reloadBranches(), complete.reload()])) };
  // The first time. Without worktrees there's no bar to wait for.
  const branchesLoading = read.ok && read.sections.workspace["isolation"] === "worktree" && ((!branches.data && !branches.error) || (branches.data?.ok === true && !complete.data && !complete.error));
  const undo = () => (setName(project.name), setYaml(project.yaml), setErrors(undefined));
  const remove = async () => {
    // The old ones aren't in `goals`, unless the board showed them.
    const ids = new Set([...goals.filter((g) => g.projectId === project.id), ...(complete.data ?? [])].map((g) => g.id));
    if (!confirm(`Remove "${project.name}" from the board, with its ${ids.size} goals? Its folder, branches and worktrees stay.`)) return;
    const done = await send("DELETE", `/api/projects/${project.id}`);
    if (!done.ok) return setErrors(done.errors);
    await reload();
    go();
  };

  return (
    <main className="page">
      <div className="page-inner" style={{ maxWidth: 960 }}>
        <div className="stack tight">
          <div className="row wrap" style={{ alignItems: "baseline" }}>
            <h1>{project.name}</h1>
            <span className="mono small muted" style={{ overflowWrap: "anywhere" }}>
              {project.folder}
            </span>
          </div>
          <span className="muted small">The project's settings, for goals that haven't started</span>
        </div>
        <Tabs<Tab>
          tabs={[["workspace", "Workspace"], ["guardrails", "Guardrails"], ["vars", "Vars"], ["plugins", "Plugins"], ["branches", "Branches"], ["file", <span className="row" style={{ gap: 6 }} title="The project file, as text"><Icon name="code" />YAML</span>]]}
          end="file"
          value={tab}
          onChange={setTab}
        />
        {tab === "workspace" && branchesLoading && (
          <section className="card branch-loading" aria-label="Reading the project's branches">
            <Loader />
          </section>
        )}
        {tab === "workspace" && branching && !branchesLoading && <BranchBar key={branching.found.base} {...branching} unmerged={complete.data?.filter((g) => g.passed && g.branch?.unmerged && g.branch.base === branching.found.base) ?? []} onChange={() => setTab("branches")} />}
        {tab === "branches" ? (
          branching ? (
            <BranchPanel {...branching} />
          ) : branches.error ? (
            <Errors errors={[branches.error]} />
          ) : branches.data && !branches.data.ok ? (
            <p className="muted">There are no branches to show: {branches.data.errors.join("; ")}.</p>
          ) : (
            <Loader />
          )
        ) : (
          <section className="panel">
            <div className="body stack loose">
              {tab === "workspace" && (
                <label className="field">
                  <span>Name</span>
                  <input className="input" value={name} onChange={(e) => (setName(e.target.value), setSaved(false))} />
                </label>
              )}
              {tab === "file" ? (
                <label className="field">
                  <span>Project file</span>
                  <textarea className="input code" spellCheck={false} value={yaml} onChange={(e) => write(e.target.value)} />
                  <span className="hint">
                    The other tabs' settings as text, with <code>instructions</code>, which has no form.
                  </span>
                </label>
              ) : !read.ok ? (
                <div className="notice error small spread">
                  <span>{read.error}. Fix it to use the form.</span>
                  <button className="btn small" onClick={() => setTab("file")}>
                    Open the YAML
                  </button>
                </div>
              ) : tab === "workspace" ? (
                <Workspace folder={project.folder} values={read.sections.workspace} edit={edit("workspace")} replace={(change) => write(change(yaml))} />
              ) : tab === "guardrails" ? (
                <Guardrails values={read.sections.guardrails} edit={edit("guardrails")} />
              ) : tab === "plugins" ? (
                <Plugins projectId={project.id} plugins={read.plugins} onAdd={(path) => write(addPlugin(yaml, path))} onRemove={(index) => write(removePlugin(yaml, index))} />
              ) : (
                <Vars values={read.sections.vars} edit={edit("vars")} />
              )}
              {project.problems.length > 0 && !errors && (
                <div className="notice error stack tight">
                  <strong>As it's saved, it has mistakes</strong>
                  <Errors errors={project.problems.map(problemText)} />
                </div>
              )}
              <Errors errors={errors} />
              <div className="spread">
                <button className="btn danger" onClick={remove} disabled={running.length > 0} title={running.length > 0 ? "Stop its running goals first" : undefined}>
                  Remove project
                </button>
                <div className="row">
                  {saved && !changed && <span className="hint">✓ Saved</span>}
                  {changed && (
                    <button className="btn" onClick={undo}>
                      Undo changes
                    </button>
                  )}
                  <button className="btn primary confirm" onClick={save} disabled={!changed}>
                    Save
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

function Workspace({ folder, values, edit, replace }: { folder: string; values: Values; edit: Edit; replace: (change: (yaml: string) => string) => void }) {
  const found = useFetched<{ kind: string; branch?: string }>(`/api/folder?path=${encodeURIComponent(folder)}`);
  // To go back to, if worktrees are turned off and on again.
  const [before, setBefore] = useState<string>();
  const worktree = values["isolation"] === "worktree";
  const base = shown(values["base"]);
  const start = before ?? found.data?.branch;
  const change = (on: boolean) => {
    if (!on) setBefore(base || undefined);
    replace((yaml) => editProject(editProject(yaml, "workspace", "isolation", on ? "worktree" : "none"), "workspace", "base", on ? start : undefined));
  };
  return (
    <>
      <label className="check-row">
        <input type="checkbox" checked={worktree} disabled={!worktree && start === undefined} onChange={(e) => change(e.target.checked)} />
        <span className="stack tight">
          <span>A worktree for each goal</span>
          <span className="hint">
            {worktree || start !== undefined
              ? "Each goal works on its own branch, in its own copy of the repo. Without it, goals work in the folder as it is."
              : "Goals work in the folder as it is. Worktrees need a git repo that's on a branch."}
          </span>
        </span>
      </label>
      <TextField label="Setup command" value={values["setup"]} onChange={(text) => edit("setup", text || undefined)} placeholder="pnpm install" hint="Optional. Runs before a goal's first step, such as to install what the project needs." />
    </>
  );
}

function Guardrails({ values, edit }: { values: Values; edit: Edit }) {
  return (
    <>
      <p className="hint">What each goal starts with, not a total for the project. You can change them on a goal before you start it, or once it stops.</p>
      <div className="row wrap" style={{ alignItems: "start" }}>
        <NumberField label="Rounds" value={values["maxRounds"]} onChange={(n) => edit("maxRounds", n)} hint="For each step. Empty for no limit" />
        <NumberField label="Tokens" value={values["maxTokens"]} onChange={(n) => edit("maxTokens", n)} hint="For the whole goal. Cached ones don't count. Empty for no limit" />
        <NumberField label="Minutes" value={values["maxMinutes"]} onChange={(n) => edit("maxMinutes", n)} hint="For the whole goal. Waiting for you doesn't count. Empty for no limit" />
        <NumberField label="Cost in dollars" decimals value={values["maxCostUsd"]} onChange={(n) => edit("maxCostUsd", n)} hint="For the whole goal, as the runners estimate it. Empty for no limit" />
      </div>
      <label className="check-row">
        <input type="checkbox" checked={values["requireFeatureBranch"] === true} onChange={(e) => edit("requireFeatureBranch", e.target.checked)} />
        <span className="stack tight">
          <span>Require a feature branch</span>
          <span className="hint">Goals won't start from main, master or the repo's default branch.</span>
        </span>
      </label>
    </>
  );
}

function Vars({ values, edit }: { values: Values; edit: Edit }) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const key = name.trim();
  const taken = Object.hasOwn(values, key);
  const add = () => {
    edit(key, value);
    setName("");
    setValue("");
  };
  return (
    <div className="stack">
      <span className="hint">
        Loops and agents use these by name, such as <code>{"${test}"}</code> for the command that tests the project.
      </span>
      {Object.entries(values).map(([key, value]) => (
        <div className="row" key={key} style={{ alignItems: "end" }}>
          <TextField label={key} mono value={value} onChange={(text) => edit(key, text)} />
          <button type="button" className="btn danger" aria-label={`Remove ${key}`} onClick={() => edit(key, undefined)}>
            Remove
          </button>
        </div>
      ))}
      <form className="row wrap" style={{ alignItems: "end" }} onSubmit={(e) => (e.preventDefault(), add())}>
        <label className="field" style={{ flex: "0 1 200px" }}>
          <span>New var</span>
          <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="lint" spellCheck={false} />
        </label>
        <label className="field" style={{ flex: "1 1 260px" }}>
          <span>Value</span>
          <input className="input mono" value={value} onChange={(e) => setValue(e.target.value)} placeholder="pnpm lint" spellCheck={false} />
        </label>
        <button className="btn" disabled={!key || !value.trim() || taken}>
          Add
        </button>
      </form>
      {taken && <span className="hint">There's a var named {key} already.</span>}
    </div>
  );
}

/** One line of text. More is for the YAML, where its lines can be seen. */
function TextField({ label, value, onChange, placeholder, hint, mono }: { label: string; value: unknown; onChange: (text: string) => void; placeholder?: string; hint?: string; mono?: boolean }) {
  const text = shown(value);
  const long = text.trimEnd().includes("\n");
  return (
    <label className="field" style={{ flex: 1 }}>
      <span className={mono ? "mono" : undefined}>{label}</span>
      <input className="input mono" value={text} readOnly={long} spellCheck={false} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {(long || hint) && <span className="hint">{long ? "It has several lines: change it in the project file." : hint}</span>}
    </label>
  );
}

/** A whole number of at least 1. What's typed on the way there, such as nothing, stays out of the YAML. */
/** A whole number of at least 1, or empty for none. */
function NumberField({ label, value, onChange, hint, decimals = false }: { label: string; decimals?: boolean; value: unknown; onChange: (n: number | undefined) => void; hint: string }) {
  const [typed, setTyped] = useState<string>();
  const change = (text: string) => {
    setTyped(text);
    if (decimals ? /^\d*\.?\d+$/.test(text) && Number(text) > 0 : /^[1-9]\d*$/.test(text)) onChange(Number(text));
  };
  const leave = () => {
    // Not while typing: replacing a number clears it first, and that would lose its comment.
    if (typed === "") onChange(undefined);
    setTyped(undefined);
  };
  return (
    <label className="field" style={{ flex: "1 1 180px" }}>
      <span>{label}</span>
      <input className="input" inputMode={decimals ? "decimal" : "numeric"} placeholder="No limit" value={typed ?? shown(value)} onChange={(e) => change(e.target.value.trim())} onBlur={leave} />
      <span className="hint">{hint}</span>
    </label>
  );
}

const shown = (value: unknown) => (value === undefined || value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value));
