// The branch a project's goals start from. What's done here is done to the repo at once,
// unlike the project's other settings, which wait to be saved.
import { useEffect, useState } from "react";
import { send, useBranches, type ProjectSummary } from "./api.ts";
import { BranchList } from "./BranchList.tsx";
import { Errors, Loader, Pushed } from "./ui.tsx";

/** The branch new goals start from: pushing it, and switching to another, the folder and the project file together. */
export function BranchPanel({ project, unsaved, switched }: { project: ProjectSummary; unsaved: boolean; switched: (yaml: string) => Promise<void> }) {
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
  if (found.error) return <Errors errors={[found.error]} />;
  if (!found.data) return <Loader />;
  if (!found.data.ok) return <p className="muted">There are no branches to show: {found.data.errors.join("; ")}.</p>;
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
              ? "Save or undo your changes in the other tabs first."
              : `Checks the branch out in the project folder, and sets base in the project file. Nothing is fetched, so git pull first if a new branch needs the latest. Goals that have started keep the base they have.`}
          </span>
          <BranchList projectId={project.id} found={found.data} disabled={busy || unsaved} onSwitch={(to) => void change(to, false)} reload={reload} />
        </form>
      )}
    </section>
  );
}
