// Deleting a goal that has started, and its branch and worktree with it if you like.
import { useState } from "react";
import { send, type GoalDetail } from "./api.ts";
import { Errors } from "./ui.tsx";

export function DeleteGoal({ goal, onDeleted, onClose }: { goal: GoalDetail; onDeleted: () => void; onClose: () => void }) {
  const branch = goal.plan?.branch;
  const [withBranch, setWithBranch] = useState(branch !== undefined);
  /** What deleting its branch would lose, which the server says. */
  const [losing, setLosing] = useState<string[]>();
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    const done = await send("DELETE", `/api/goals/${goal.id}`, { branch: withBranch, force: losing !== undefined });
    setBusy(false);
    if (done.ok) return onDeleted();
    const asks = "asks" in done;
    setLosing(asks ? done.errors : undefined);
    setErrors(asks ? undefined : done.errors);
  };
  return (
    <section className="notice stack tight" role="alertdialog" aria-label={`Delete ${goal.title}`}>
      <strong>Delete "{goal.title}"?</strong>
      <p>Its rounds and log go from the board.</p>
      {branch && (
        <label className="row" style={{ flexWrap: "nowrap" }}>
          <input type="checkbox" checked={withBranch} disabled={busy} onChange={(e) => (setWithBranch(e.target.checked), setLosing(undefined), setErrors(undefined))} />
          <span>
            Delete its branch <span className="mono">{branch}</span> and its worktree too
          </span>
        </label>
      )}
      {losing && (
        <>
          <p>The branch has work you could lose:</p>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {losing.map((why) => (
              <li key={why}>{why}</li>
            ))}
          </ul>
        </>
      )}
      <Errors errors={errors} />
      <div className="row wrap">
        <button className="btn small danger" onClick={remove} disabled={busy}>
          {losing ? "Delete anyway" : "Delete goal"}
        </button>
        <button className="btn small" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </section>
  );
}
