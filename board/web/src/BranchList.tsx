// A project's branches, with goals' under the ones they started from: what each changed,
// switching to it, merging a goal's, and deleting it. Git doesn't say where the others started.
import { useState } from "react";
import { deleteBranch, mergeGoal, useFetched, type BranchChanges, type BranchesView, type GoalsBranch, type MergeResult, type Result } from "./api.ts";
import { FileChanges } from "./FileChanges.tsx";
import { MergeGoal } from "./MergeGoal.tsx";
import { href } from "./router.ts";
import { Errors, Icon, Loader } from "./ui.tsx";

export function BranchList({ projectId, found, disabled, onSwitch, reload }: { projectId: string; found: BranchesView; disabled: boolean; onSwitch: (branch: string) => void; reload: () => Promise<void> }) {
  const { base, current, branches, inWorktrees, mainBranches, goals } = found;
  const from = (branch: string) => goals.filter((g) => g.base === branch);
  // The main one and where goals start now come first. One goals started from may be gone from here.
  const roots = [...new Set([...mainBranches, base, ...goals.map((g) => g.base), ...branches])].filter((b) => !goals.some((g) => g.branch === b));
  const withGoals = roots.filter((b) => from(b).length > 0);
  const others = roots.filter((b) => from(b).length === 0);
  const [open, setOpen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState<string>();
  const [errors, setErrors] = useState<string[]>();

  /** What came of merging a goal, under it. */
  const [merged, setMerged] = useState<{ branch: string; result: MergeResult }>();
  /** The goal's branch it's asking about merging. */
  const [asking, setAsking] = useState<string>();

  const merge = async (goal: GoalsBranch, withBranch: boolean) => {
    setBusy(true);
    const result = await mergeGoal(goal.id, goal, { deleteBranch: withBranch });
    await reload();
    // With its branch gone, it has no place in the list to say so under.
    const gone = result.ok && result.gone;
    setMerged(gone ? undefined : { branch: goal.branch, result });
    setDeleted(gone ? result.text : undefined);
    setErrors(undefined);
    if (gone && open === goal.branch) setOpen(undefined);
    setAsking(undefined);
    setBusy(false);
  };
  const remove = async (branch: string) => {
    setBusy(true);
    const done = await deleteBranch(projectId, branch, { goals: goals.some((g) => g.branch === branch) });
    if (done) {
      setErrors(done.ok ? undefined : done.errors);
      setDeleted(done.ok ? done.text : undefined);
      if (done.ok && open === branch) setOpen(undefined);
      await reload();
    }
    setBusy(false);
  };

  const row = (branch: string, goal?: GoalsBranch) => {
    const main = mainBranches.includes(branch);
    const here = branches.includes(branch) || inWorktrees.includes(branch);
    const its = from(branch);
    return (
      <div key={branch}>
        <div className="spread branch-row">
          <span className="row wrap">
            {goal ? (
              <>
                <a href={href("p", goal.projectId, "g", goal.id)}>{goal.title}</a>
                <span className="mono small muted">{branch}</span>
              </>
            ) : (
              <span className="mono">{branch}</span>
            )}
            {branch === base && <span className="tag">goals start here</span>}
            {branch === current && <span className="tag">checked out</span>}
            {!here && <span className="small muted">not a branch here now</span>}
          </span>
          <span className="row branch-actions">
            {goal && (
              <span className="small muted" title={goal.canDelete && goal.commits && !goal.canMerge ? `To merge it, check out ${goal.base} in the project folder` : undefined}>
                {workOf(goal)}
              </span>
            )}
            {goal?.canMerge && (
              <button type="button" className="btn small merge" title={`Merge into ${goal.base}`} aria-label={`Merge ${branch} into ${goal.base}`} disabled={disabled || busy || asking === branch} onClick={() => (setMerged(undefined), setAsking(branch))}>
                <Icon name="merge" />
              </button>
            )}
            {/* A goal's is in its worktree, so it can't be switched to, unless that's gone. Merging comes first: it's in the same place. */}
            {!goal?.canMerge && branches.includes(branch) && (branch !== base || branch !== current) && (
              <button type="button" className="btn small switch" title={`Switch to ${branch}: goals start from it`} aria-label={`Switch to ${branch}`} disabled={disabled || busy} onClick={() => onSwitch(branch)}>
                <Icon name="switch" />
              </button>
            )}
            {here && !main && (
              <button type="button" className="btn small changes" title={open === branch ? "Hide changes" : "Changes"} aria-label={`Changes on ${branch}`} aria-expanded={open === branch} onClick={() => setOpen(open === branch ? undefined : branch)}>
                <Icon name="diff" />
              </button>
            )}
            {!main && branch !== base && branch !== current && (goal ? goal.canDelete : branches.includes(branch)) && (
              <button type="button" className="btn small danger" title="Delete this branch" aria-label={`Delete ${branch}`} disabled={disabled || busy} onClick={() => remove(branch)}>
                <Icon name="trash" />
              </button>
            )}
          </span>
        </div>
        {goal?.canMerge && asking === branch && (
          <div className="branch-work">
            <MergeGoal goal={goal} busy={busy || disabled} onMerge={(withBranch) => void merge(goal, withBranch)} onClose={() => setAsking(undefined)} />
          </div>
        )}
        {merged?.branch === branch && (
          <div className="branch-work">
            {merged.result.ok ? (
              <div className="notice info small">{merged.result.text}</div>
            ) : (
              <div className="notice stack tight small">
                <strong>{merged.result.errors.join("; ")}</strong>
                {merged.result.files && <span className="mono">{merged.result.files.join(", ")}</span>}
              </div>
            )}
          </div>
        )}
        {open === branch && <Work from={goal ? `/api/goals/${goal.id}/changes` : `/api/projects/${projectId}/changes?branch=${encodeURIComponent(branch)}`} />}
        {its.length > 0 && <div className="branches-from">{its.map((g) => row(g.branch, g))}</div>}
      </div>
    );
  };

  return (
    <div className="stack tight">
      {deleted && <div className="notice info small">{deleted}</div>}
      <Errors errors={errors} />
      {withGoals.length > 0 && (
        <>
          <b className="small">Branches with goals</b>
          <div className="branches">{withGoals.map((branch) => row(branch))}</div>
        </>
      )}
      {others.length > 0 && (
        <>
          <b className="small">{withGoals.length > 0 ? "Other branches" : "Branches"}</b>
          <div className="branches">{others.map((branch) => row(branch))}</div>
        </>
      )}
    </div>
  );
}

/** What's left to merge of a goal's branch, or what it has so far. */
function workOf({ commits, canDelete }: GoalsBranch): string {
  if (commits === undefined) return "";
  const count = `${commits} commit${commits === 1 ? "" : "s"}`;
  if (!canDelete) return commits === 0 ? "not complete" : `not complete, ${count}`;
  return commits === 0 ? "nothing to merge" : `${count} to merge`;
}

/** What the branch has that its base doesn't: a goal's own, or else the repo's main branch. */
function Work({ from }: { from: string }) {
  const { data, error } = useFetched<Result<{ changes: BranchChanges }>>(from);
  if (error) return <Errors errors={[error]} />;
  if (!data) return <Loader />;
  if (!data.ok) return <Errors errors={data.errors} />;
  const { base, commits, files } = data.changes;
  return (
    <div className="stack tight branch-work">
      <span className="hint">{commits === 0 ? `${base} has all its commits.` : `${commits} commit${commits === 1 ? "" : "s"} that ${base} doesn't have. Only what's committed shows.`}</span>
      {commits > 0 && <FileChanges files={files} />}
    </div>
  );
}
