// A project's settings: its name, its branch, and its Project file as YAML. They're used by goals
// that haven't started: a goal that has keeps the goal file it was built with.
import { useEffect, useState } from "react";
import { send, useBranches, type GoalSummary, type ProjectSummary } from "./api.ts";
import { BranchList } from "./BranchList.tsx";
import { problemText } from "./LibraryPage.tsx";
import { go } from "./router.ts";
import { Errors, Pushed } from "./ui.tsx";

export function ProjectPage({ project, goals, reload }: { project: ProjectSummary; goals: GoalSummary[]; reload: () => Promise<void> }) {
  const [name, setName] = useState(project.name);
  const [yaml, setYaml] = useState(project.yaml);
  const [errors, setErrors] = useState<string[]>();
  const [saved, setSaved] = useState(false);
  const changed = name !== project.name || yaml !== project.yaml;
  const running = goals.filter((g) => g.projectId === project.id && (g.status === "running" || g.status === "waiting"));

  const save = async () => {
    const done = await send("PATCH", `/api/projects/${project.id}`, { name, yaml });
    setErrors(done.ok ? undefined : done.errors);
    setSaved(done.ok);
    if (done.ok) await reload();
  };
  const remove = async () => {
    const count = goals.filter((g) => g.projectId === project.id).length;
    if (!confirm(`Remove "${project.name}" from the board, with its ${count} goals? Its folder, branches and worktrees stay.`)) return;
    const done = await send("DELETE", `/api/projects/${project.id}`);
    if (!done.ok) return setErrors(done.errors);
    await reload();
    go();
  };

  return (
    <main className="page">
      <div className="page-inner" style={{ maxWidth: 960 }}>
        <div className="stack tight">
          <h1>{project.name}</h1>
          <span className="muted small">The project's settings, for goals that haven't started</span>
        </div>
        <BranchPanel project={project} unsaved={yaml !== project.yaml} switched={async (text) => (setYaml(text), setSaved(false), await reload())} />
        <section className="panel">
          <div className="body stack loose">
            <label className="field">
              <span>Name</span>
              <input className="input" value={name} onChange={(e) => (setName(e.target.value), setSaved(false))} />
            </label>
            <label className="field">
              <span>Project file</span>
              <textarea className="input code" spellCheck={false} value={yaml} onChange={(e) => (setYaml(e.target.value), setSaved(false))} />
              <span className="hint">
                Where goals work, its <code>vars</code>, and the limits for each goal. Tokens, not cost, since not every runner reports cost. Set <code>requireFeatureBranch</code> to true to keep goals from starting from main.
              </span>
            </label>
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
                <button className="btn primary confirm" onClick={save} disabled={!changed}>
                  Save
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}

/** The branch new goals start from: pushing it, and switching to another, the folder and the project file together. */
function BranchPanel({ project, unsaved, switched }: { project: ProjectSummary; unsaved: boolean; switched: (yaml: string) => Promise<void> }) {
  const found = useBranches(project.id);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>();
  const [pushing, setPushing] = useState<{ squash: boolean; message: string }>();
  const [pushed, setPushed] = useState<{ text: string; link?: string }>();
  const { reload } = found;
  // Saving the project file may have changed its base.
  useEffect(() => void reload(), [project.yaml, reload]);
  // A folder that isn't a repo has no branches, and a file with mistakes says so below.
  if (!found.data?.ok) return null;
  const { base, current, branches, defaultBranch, canPush, blocked } = found.data;
  // Unless you choose, where features usually start, not the one the folder happens to be on.
  const from = [chosen, defaultBranch, current].find((b) => b !== undefined && branches.includes(b));
  const branch = name.trim();

  const change = async (to: string, create: boolean) => {
    setBusy(true);
    setPushed(undefined);
    setPushing(undefined);
    const done = await send<{ yaml: string }>("POST", `/api/projects/${project.id}/branch`, { branch: to, create, ...(create && from !== undefined && { from }) });
    setErrors(done.ok ? undefined : done.errors);
    if (done.ok) {
      setName("");
      setChosen(undefined);
      await switched(done.yaml);
    }
    await reload();
    setBusy(false);
  };
  const push = async () => {
    if (!pushing) return;
    setBusy(true);
    setPushed(undefined);
    const done = await send<{ branch: string; remote: string; link?: string }>("POST", `/api/projects/${project.id}/push`, pushing.squash ? { squash: pushing.message } : {});
    setErrors(done.ok ? undefined : done.errors);
    if (done.ok) setPushing(undefined);
    if (done.ok) setPushed({ text: `Pushed ${done.branch} to ${done.remote}${pushing.squash ? " as one commit" : ""}.`, ...(done.link && { link: done.link }) });
    setBusy(false);
  };

  return (
    <section className="panel">
      <header className="spread">
        <h3>
          Goals start from <span className="mono">{base}</span>
        </h3>
        {canPush && (
          <button className="btn small" onClick={() => (setPushing({ squash: false, message: "" }), setPushed(undefined), setErrors(undefined))} disabled={busy || unsaved || !!pushing} title={`Push ${base}, with the goals merged into it, for one pull request`}>
            Push branch
          </button>
        )}
      </header>
      {pushing && (
        <form className="body stack" onSubmit={(e) => (e.preventDefault(), void push())}>
          <label className="row small">
            <input type="checkbox" checked={pushing.squash} onChange={(e) => setPushing({ ...pushing, squash: e.target.checked })} />
            <span>As one commit (squash)</span>
          </label>
          {pushing.squash && (
            <label className="field">
              <span>Commit message</span>
              <input className="input" autoFocus value={pushing.message} onChange={(e) => setPushing({ ...pushing, message: e.target.value })} placeholder="What the feature does" />
              <span className="hint">
                {base} keeps all its commits here. Push it this way each time: what's new goes up as one more commit.
              </span>
            </label>
          )}
          <Errors errors={errors} />
          <div className="row">
            <button className="btn primary confirm" disabled={busy || (pushing.squash && !pushing.message.trim())}>
              Push {base}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => (setPushing(undefined), setErrors(undefined))}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {!pushing && (
        <form className="body stack" onSubmit={(e) => (e.preventDefault(), void change(branch, true))}>
          {pushed && <Pushed text={pushed.text} link={pushed.link} />}
          {blocked && <div className="notice small">Goals can't start: this project's guardrails require a feature branch, and {base} isn't one.</div>}
          {current !== base && (
            <div className="notice small spread">
              <span>
                The project folder is {current ? <>on <span className="mono">{current}</span></> : "not on a branch"}, so goals can't be merged into {base} yet.
              </span>
              {current && (
                <button type="button" className="btn small" disabled={busy || unsaved} onClick={() => change(current, false)}>
                  Use {current}
                </button>
              )}
            </div>
          )}
          <div className="row wrap" style={{ alignItems: "end" }}>
            <label className="field" style={{ flex: "1 1 260px" }}>
              <span>New branch</span>
              <input className="input mono" placeholder="my-feature" spellCheck={false} value={name} onChange={(e) => (setName(e.target.value), setErrors(undefined))} />
            </label>
            {from !== undefined && (
              <label className="field" style={{ flex: "0 1 220px" }}>
                <span>From</span>
                <select className="input mono" value={from} onChange={(e) => setChosen(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button className="btn primary confirm" disabled={busy || unsaved || !branch}>
              Create and switch
            </button>
          </div>
          <Errors errors={errors} />
          <span className="hint">
            {unsaved
              ? "Save the project file first."
              : `Checks the branch out in the project folder, and sets base in the project file. Nothing is fetched, so git pull first if a new branch needs the latest. Goals that have started keep the base they have.`}
          </span>
          <BranchList projectId={project.id} found={found.data} disabled={busy || unsaved} onSwitch={(to) => void change(to, false)} reload={reload} />
        </form>
      )}
    </section>
  );
}
