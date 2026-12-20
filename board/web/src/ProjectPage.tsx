// A project's settings: its name, and its Project file as YAML. They're used by goals
// that haven't started: a goal that has keeps the goal file it was built with.
import { useState } from "react";
import { send, type GoalSummary, type ProjectSummary } from "./api.ts";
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
