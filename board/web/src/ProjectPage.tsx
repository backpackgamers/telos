// A project's settings: its name, its branch, and its Project file as YAML. They're used by goals
// that haven't started: a goal that has keeps the goal file it was built with.
import { useEffect, useState } from "react";
import { send, useBranches, type GoalSummary, type ProjectSummary } from "./api.ts";
import { problemText } from "./LibraryPage.tsx";
import { go } from "./router.ts";
import { Errors } from "./ui.tsx";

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
                Where goals work, its <code>vars</code>, and the limits for each goal. Tokens, not cost, since not every runner reports cost.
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

/** The branch new goals start from, and switching to another: the folder and the project file together. */
function BranchPanel({ project, unsaved, switched }: { project: ProjectSummary; unsaved: boolean; switched: (yaml: string) => Promise<void> }) {
  const found = useBranches(project.id);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>();
  const { reload } = found;
  // Saving the project file may have changed its base.
  useEffect(() => void reload(), [project.yaml, reload]);
  // A folder that isn't a repo has no branches, and a file with mistakes says so below.
  if (!found.data?.ok) return null;
  const { base, current, branches } = found.data;
  const branch = name.trim();
  const exists = branches.includes(branch);

  const change = async (to: string, create: boolean) => {
    setBusy(true);
    const done = await send<{ yaml: string }>("POST", `/api/projects/${project.id}/branch`, { branch: to, create });
    setErrors(done.ok ? undefined : done.errors);
    if (done.ok) {
      setName("");
      await switched(done.yaml);
    }
    await reload();
    setBusy(false);
  };

  return (
    <section className="panel">
      <header>
        <h3>
          Goals start from <span className="mono">{base}</span>
        </h3>
      </header>
      <form className="body stack" onSubmit={(e) => (e.preventDefault(), void change(branch, !exists))}>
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
        <div className="row">
          <input className="input mono" aria-label="Branch" placeholder="my-feature" list="project-branches" spellCheck={false} value={name} onChange={(e) => (setName(e.target.value), setErrors(undefined))} />
          <datalist id="project-branches">
            {branches.filter((b) => b !== base).map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
          <button className="btn primary confirm" style={{ whiteSpace: "nowrap" }} disabled={busy || unsaved || !branch || (branch === base && branch === current)}>
            {exists || !branch ? "Switch" : "Create and switch"}
          </button>
        </div>
        <Errors errors={errors} />
        <span className="hint">
          {unsaved
            ? "Save the project file first."
            : `Checks the branch out in the project folder, and sets base in the project file. A new one starts from ${current ? `the last commit on ${current}` : "the commit checked out"}. Goals that have started keep the base they have.`}
        </span>
      </form>
    </section>
  );
}
