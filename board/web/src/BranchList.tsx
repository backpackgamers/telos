// A project's branches: what each changed, switching to it, and deleting it.
import { useState } from "react";
import { send, useFetched, type BranchChanges, type ProjectBranches, type Result } from "./api.ts";
import { FileChanges } from "./FileChanges.tsx";
import { Errors, Loader } from "./ui.tsx";

export function BranchList({ projectId, found, disabled, onSwitch, reload }: { projectId: string; found: ProjectBranches; disabled: boolean; onSwitch: (branch: string) => void; reload: () => Promise<void> }) {
  const { base, current, branches, mainBranches } = found;
  const [open, setOpen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState<string>();
  const [errors, setErrors] = useState<string[]>();

  const remove = async (branch: string) => {
    if (!confirm(`Delete the branch ${branch} on this computer? One that was pushed stays on the remote.`)) return;
    setBusy(true);
    setDeleted(undefined);
    const ask = (force: boolean) => send<{ commit: string }>("DELETE", `/api/projects/${projectId}/branch`, { branch, force });
    let done = await ask(false);
    // It has something to lose, which the server says.
    if (!done.ok && "asks" in done) {
      if (!confirm(`${branch} has work you could lose:\n\n${done.errors.map((e) => `- ${e}`).join("\n")}\n\nDelete it anyway?`)) return setBusy(false);
      done = await ask(true);
    }
    setErrors(done.ok ? undefined : done.errors);
    if (done.ok) setDeleted(`Deleted ${branch}. To bring it back: git branch ${branch} ${done.commit.slice(0, 10)}`);
    if (done.ok && open === branch) setOpen(undefined);
    await reload();
    setBusy(false);
  };

  return (
    <div className="stack tight">
      <b className="small">Branches</b>
      {deleted && <div className="notice info small">{deleted}</div>}
      <Errors errors={errors} />
      <div className="branches">
        {branches.map((branch) => {
          const main = mainBranches.includes(branch);
          return (
            <div key={branch}>
              <div className="spread branch-row">
                <span className="row wrap">
                  <span className="mono">{branch}</span>
                  {branch === base && <span className="tag">goals start here</span>}
                  {branch === current && <span className="tag">checked out</span>}
                </span>
                <span className="row">
                  {!main && (
                    <button type="button" className="btn small" aria-expanded={open === branch} onClick={() => setOpen(open === branch ? undefined : branch)}>
                      {open === branch ? "Hide changes" : "Changes"}
                    </button>
                  )}
                  {(branch !== base || branch !== current) && (
                    <button type="button" className="btn small" disabled={disabled || busy} onClick={() => onSwitch(branch)}>
                      Switch
                    </button>
                  )}
                  {!main && branch !== base && branch !== current && (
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
