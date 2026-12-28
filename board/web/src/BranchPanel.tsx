// The branch a project's goals start from. What's done here is done to the repo at once,
// unlike the project's other settings, which wait to be saved.
import { useState } from "react";
import { send, type BranchesView, type ProjectSummary, type CompleteGoal } from "./api.ts";
import { BranchList } from "./BranchList.tsx";
import { Errors, Icon, Pushed } from "./ui.tsx";

interface Props {
  project: ProjectSummary;
  found: BranchesView;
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
  const change = (branch: string, create: boolean, from?: string) => post("branch", { branch, create, ...(from !== undefined && { from }) });
  const move = (branch: string) => post("move", { branch });
  const post = async (what: "branch" | "move", body: object) => {
    setBusy(true);
    const done = await send<{ yaml: string }>("POST", `/api/projects/${project.id}/${what}`, body);
    setErrors(done.ok ? undefined : done.errors);
    if (done.ok) await switched(done.yaml);
    await reload();
    setBusy(false);
    return done.ok;
  };
  return { busy, setBusy, errors, setErrors, change, move };
}

/** At the top of the project's Workspace tab: the branch new goals start from, what's wrong with it or left to do, and pushing it. */
export function BranchBar({ unmerged, onChange, ...props }: Props & { /** Passed goals to merge into it. */ unmerged: CompleteGoal[]; /** Opens the Branches tab. */ onChange: () => void }) {
  const { project, found, unsaved, reload } = props;
  const { base, current, canPush, unpushed, toMove } = found;
  /** Pushed straight to the remote's, or moved to a branch for a pull request: the person's choice, so neither is highlighted. */
  const main = found.mainBranches.includes(base);
  const { busy, setBusy, errors, setErrors, change, move } = useSwitch(props);
  /** The new branch's name, while it's being typed. */
  const [moving, setMoving] = useState<string>();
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
            <button className="btn small to-merge" onClick={onChange} title={`Passed, and not merged into ${base} yet:\n${unmerged.map((g) => g.title).join("\n")}`}>
              <Icon name="merge" /> {unmerged.length} to merge
            </button>
          )}
          {toMove && (
            <button className="btn small" onClick={() => (setMoving(""), setErrors(undefined))} disabled={busy || unsaved || moving !== undefined || !!pushing} title={`${base} has ${count(toMove.length)} that ${toMove.length === 1 ? "wasn't" : "weren't"} pushed. Move ${toMove.length === 1 ? "it" : "them"} to a new branch, for a pull request.`}>
              Move to a branch
            </button>
          )}
          {canPush && (
            <button className={`btn small${unpushed && !main ? " primary" : ""}`} onClick={() => (setPushing({ squash: false, message: "" }), setPushed(undefined), setErrors(undefined))} disabled={busy || unsaved || !!pushing || moving !== undefined} title={`Push ${base}, with the goals merged into it, ${main ? "straight to the remote's" : "for one pull request"}.${unpushed ? " It has changes that weren't pushed." : ""}`}>
              {main ? `Push ${base}` : "Push branch"}
            </button>
          )}
          <button className="btn small" onClick={onChange}>
            Change
          </button>
        </div>
      </div>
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
      {!pushing && moving === undefined && <Errors errors={errors} />}
      {moving !== undefined && toMove && (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), void move(moving.trim()).then((done) => done && setMoving(undefined)))}>
          <label className="field">
            <span>New branch</span>
            <input className="input mono" autoFocus placeholder="feature/invoices" spellCheck={false} value={moving} onChange={(e) => (setMoving(e.target.value), setErrors(undefined))} />
            <span className="hint">
              It gets {base} as it is here, and new goals start from it. {base} goes back to where the remote's was when git last fetched. Goals that aren't merged yet merge into the new branch. Nothing is pushed.
            </span>
          </label>
          <Commits subjects={toMove} to="move" />
          <Errors errors={errors} />
          <div className="row">
            <button className="btn primary confirm" disabled={busy || !moving.trim()}>
              Move
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => (setMoving(undefined), setErrors(undefined))}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {pushing && (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), void push())}>
          {main ? (
            <>
              <span className="hint">
                This goes straight to {base} on the remote, without a pull request.{toMove && " If the remote doesn't allow that, use Move to a branch instead."}
              </span>
              {toMove && <Commits subjects={toMove} to="push" />}
            </>
          ) : (
            <label className="row small">
              <input type="checkbox" checked={pushing.squash} onChange={(e) => setPushing({ ...pushing, squash: e.target.checked })} />
              <span>As one commit (squash)</span>
            </label>
          )}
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

/** The commits that weren't pushed, newest first. */
function Commits({ subjects, to }: { subjects: string[]; to: "move" | "push" }) {
  return (
    <div className="stack tight small">
      <b>
        {count(subjects.length)} to {to}
      </b>
      {subjects.slice(0, 10).map((subject, i) => (
        <span className="muted" key={i}>
          {subject}
        </span>
      ))}
      {subjects.length > 10 && <span className="muted">and {subjects.length - 10} more</span>}
    </div>
  );
}

const count = (commits: number) => `${commits} commit${commits === 1 ? "" : "s"}`;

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
