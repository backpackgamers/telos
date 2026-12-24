// A project's branches, goals' too: what each changed, switching to it, and deleting it.
import { useState } from "react";
import { deleteBranch, useFetched, type BranchChanges, type BranchesView, type Result } from "./api.ts";
import { FileChanges } from "./FileChanges.tsx";
import { href } from "./router.ts";
import { Errors, Loader } from "./ui.tsx";

export function BranchList({ projectId, found, disabled, onSwitch, reload }: { projectId: string; found: BranchesView; disabled: boolean; onSwitch: (branch: string) => void; reload: () => Promise<void> }) {
  const { base, current, branches, mainBranches, goals } = found;
  // A goal's is in its worktree, so it can't be switched to, unless that's gone.
  const all = [...branches, ...goals.map((g) => g.branch).filter((b) => !branches.includes(b))];
  const [open, setOpen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState<string>();
  const [errors, setErrors] = useState<string[]>();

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

  return (
    <div className="stack tight">
      <b className="small">Branches</b>
      {deleted && <div className="notice info small">{deleted}</div>}
      <Errors errors={errors} />
      <div className="branches">
        {all.map((branch) => {
          const main = mainBranches.includes(branch);
          const goal = goals.find((g) => g.branch === branch);
          return (
            <div key={branch}>
              <div className="spread branch-row">
                <span className="row wrap">
                  <span className="mono">{branch}</span>
                  {branch === base && <span className="tag">goals start here</span>}
                  {branch === current && <span className="tag">checked out</span>}
                  {goal && (
                    <a className="small" href={href("p", goal.projectId, "g", goal.id)}>
                      {goal.title}
                    </a>
                  )}
                </span>
                <span className="row">
                  {!main && (
                    <button type="button" className="btn small" aria-expanded={open === branch} onClick={() => setOpen(open === branch ? undefined : branch)}>
                      {open === branch ? "Hide changes" : "Changes"}
                    </button>
                  )}
                  {branches.includes(branch) && (branch !== base || branch !== current) && (
                    <button type="button" className="btn small" disabled={disabled || busy} onClick={() => onSwitch(branch)}>
                      Switch
                    </button>
                  )}
                  {!main && branch !== base && branch !== current && (!goal || goal.canDelete) && (
                    <button type="button" className="btn small danger" disabled={disabled || busy} onClick={() => remove(branch)}>
                      Delete
                    </button>
                  )}
                </span>
              </div>
              {open === branch && <Work projectId={projectId} branch={branch} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** What the branch has that the repo's main one doesn't. */
function Work({ projectId, branch }: { projectId: string; branch: string }) {
  const { data, error } = useFetched<Result<{ changes: BranchChanges }>>(`/api/projects/${projectId}/changes?branch=${encodeURIComponent(branch)}`);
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
