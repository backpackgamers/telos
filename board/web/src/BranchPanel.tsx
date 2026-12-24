// The branch a project's goals start from. What's done here is done to the repo at once,
// unlike the project's other settings, which wait to be saved.
import { useState } from "react";
import { send, type ProjectBranches, type ProjectSummary, type UnmergedGoal } from "./api.ts";
import { BranchList } from "./BranchList.tsx";
import { href } from "./router.ts";
import { Errors, Icon, Pushed } from "./ui.tsx";

interface Props {
  project: ProjectSummary;
  found: ProjectBranches;
  /** The project's settings have changes to save, which switching would write over. */
  unsaved: boolean;
  /** The project's file has a new base. */
  switched: (yaml: string) => Promise<void>;
  reload: () => Promise<void>;
}

/** Switches the project's folder and file together. `change` says whether it did. */
function useSwitch({ project, switched, reload }: Props) {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>();
  const change = async (branch: string, create: boolean, from?: string) => {
    setBusy(true);
    const done = await send<{ yaml: string }>("POST", `/api/projects/${project.id}/branch`, { branch, create, ...(from !== undefined && { from }) });
    setErrors(done.ok ? undefined : done.errors);
    if (done.ok) await switched(done.yaml);
    await reload();
    setBusy(false);
    return done.ok;
  };
  return { busy, setBusy, errors, setErrors, change };
}

/** Above the project's tabs: the branch new goals start from, what's wrong with it or left to do, and pushing it. */
export function BranchBar({ unmerged, onChange, ...props }: Props & { /** Passed goals to merge into it. */ unmerged: UnmergedGoal[]; /** Missing where branches are shown already. */ onChange?: (() => void) | undefined }) {
  const { project, found, unsaved, reload } = props;
  const { base, current, canPush, unpushed, blocked } = found;
  const { busy, setBusy, errors, setErrors, change } = useSwitch(props);
  const [pushing, setPushing] = useState<{ squash: boolean; message: string }>();
  const [pushed, setPushed] = useState<{ text: string; link?: string }>();
  const push = async () => {
    if (!pushing) return;
    setBusy(true);
    setPushed(undefined);
    const done = await send<{ branch: string; remote: string; link?: string }>("POST", `/api/projects/${project.id}/push`, pushing.squash ? { squash: pushing.message } : {});
    setErrors(done.ok ? undefined : done.errors);
    if (done.ok) setPushing(undefined);
    if (done.ok) setPushed({ text: `Pushed ${done.branch} to ${done.remote}${pushing.squash ? " as one commit" : ""}.`, ...(done.link && { link: done.link }) });
    await reload();
    setBusy(false);
  };

  return (
    <section className="card stack">
      <div className="spread">
        <div className="stack tight" style={{ minWidth: 0 }}>
          <span className="small muted">Goals start from</span>
          <strong className="mono" style={{ fontSize: 18 }}>
            {base}
          </strong>
        </div>
        <div className="row">
          {unmerged.length > 0 && (
            <a className="btn small to-merge" href={unmerged.length === 1 ? href("p", project.id, "g", unmerged[0]!.id) : href("p", project.id)} title={`Passed, and not merged into ${base} yet:\n${unmerged.map((g) => g.title).join("\n")}`}>
              <Icon name="merge" /> {unmerged.length} to merge
            </a>
          )}
          {canPush && (
            <button className={`btn small${unpushed ? " primary" : ""}`} onClick={() => (setPushing({ squash: false, message: "" }), setPushed(undefined), setErrors(undefined))} disabled={busy || unsaved || !!pushing} title={`Push ${base}, with the goals merged into it, for one pull request.${unpushed ? " It has changes that weren't pushed." : ""}`}>
              Push branch
            </button>
          )}
          {onChange && (
            <button className="btn small" onClick={onChange}>
              Change
            </button>
          )}
        </div>
      </div>
      {blocked && <div className="notice small">Goals can't start: this project's guardrails require a feature branch, and {base} isn't one.</div>}
      {current !== base && (
        <div className="notice small spread">
          <span>
            The project folder is {current ? <>on <span className="mono">{current}</span></> : "not on a branch"}, so goals can't be merged into {base} yet.
          </span>
          {current && (
            <button type="button" className="btn small" disabled={busy || unsaved} title={unsaved ? "Save or undo your changes first" : undefined} onClick={() => void change(current, false)}>
              Use {current}
            </button>
          )}
        </div>
      )}
      {pushed && <Pushed text={pushed.text} link={pushed.link} />}
      {!pushing && <Errors errors={errors} />}
      {pushing && (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), void push())}>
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
    </section>
  );
}

/** The project's branches, and making a new one. */
export function BranchPanel(props: Props) {
  const { project, found, unsaved, reload } = props;
  const { current, branches, defaultBranch } = found;
  const { busy, errors, setErrors, change } = useSwitch(props);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string>();
  // Unless you choose, where features usually start, not the one the folder happens to be on.
  const from = [chosen, defaultBranch, current].find((b) => b !== undefined && branches.includes(b));
  const branch = name.trim();
  const create = async () => {
    if (await change(branch, true, from)) (setName(""), setChosen(undefined));
  };

  return (
    <section className="panel">
      <form className="body stack" onSubmit={(e) => (e.preventDefault(), void create())}>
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
        <BranchList projectId={project.id} found={found} disabled={busy || unsaved} onSwitch={(to) => void change(to, false)} reload={reload} />
      </form>
    </section>
  );
}
