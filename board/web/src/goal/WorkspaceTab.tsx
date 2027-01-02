// The Workspace tab: the goal's folder, all it changed, and merging or pushing that.
import { useEffect, useState } from "react";
import { deleteBranch, mergeGoal, send, useFetched, useOnReturn, type BranchChanges, type GoalDetail, type Result } from "../api.ts";
import { FileChanges } from "../FileChanges.tsx";
import { MergeGoal } from "../MergeGoal.tsx";
import { Errors, Loader, Pushed } from "../ui.tsx";
import { CopyButton } from "./parts.tsx";

/** Where the goal works, and what it changed there if it has a branch. */
export function Workspace({ goal, live, onMerged }: { goal: GoalDetail; live: boolean; onMerged: () => Promise<void> }) {
  const { data, error, reload } = useFetched<Result<{ path: string; terminal: boolean }>>(`/api/goals/${goal.id}/folder`);
  const ready = goal.events.filter((e) => e.type === "workspace_ready").length;
  useEffect(() => void reload(), [ready, reload]);
  useOnReturn(reload);
  const branch = goal.plan?.branch;
  return (
    <>
      <Errors errors={error ? [error] : undefined} />
      {data?.ok && <Folder goalId={goal.id} {...data} live={live} />}
      {/* With a branch, what's below says it was deleted. */}
      {data && !data.ok && !branch && <p className="hint">There's nothing to show: {data.errors.join("; ")}.</p>}
      {/* Deleting the branch there deletes the folder too. */}
      {branch && <Changes goal={goal} onMerged={async () => void (await Promise.all([reload(), onMerged()]))} />}
    </>
  );
}

/** The folder a goal works in, and opening it on this computer. */
function Folder({ goalId, path, terminal, live }: { goalId: string; path: string; terminal: boolean; live: boolean }) {
  const [errors, setErrors] = useState<string[]>();
  const open = async (where: "folder" | "terminal") => {
    const done = await send("POST", `/api/goals/${goalId}/open`, { in: where });
    setErrors(done.ok ? undefined : done.errors);
  };
  return (
    <div className="stack tight">
      <div className="spread">
        <span className="mono small muted" style={{ overflowWrap: "anywhere", flex: "1 1 260px" }}>
          {path}
        </span>
        <div className="row">
          <button className="btn small" title="Open the goal's folder" onClick={() => void open("folder")}>
            Folder
          </button>
          {terminal && (
            <button className="btn small" title="Open a terminal in the goal's folder" onClick={() => void open("terminal")}>
              Terminal
            </button>
          )}
          <CopyButton text={path} label="Copy path" />
        </div>
      </div>
      {live && <span className="hint">The goal isn't done: anything you change there becomes part of its work.</span>}
      <Errors errors={errors} />
    </div>
  );
}

function Changes({ goal, onMerged }: { goal: GoalDetail; onMerged: () => Promise<void> }) {
  const found = useFetched<Result<{ changes: BranchChanges }>>(`/api/goals/${goal.id}/changes`);
  const [merging, setMerging] = useState<{ busy?: boolean; done?: string; link?: string; error?: string; files?: string[] }>({});
  /** Whether it's asking about merging. */
  const [asking, setAsking] = useState(false);
  const { reload } = found;
  // A running goal commits each round.
  useEffect(() => void reload(), [goal.status, goal.events.length, reload]);
  if (!found.data) return found.error ? <Errors errors={[found.error]} /> : <Loader />;
  if (!found.data.ok) {
    if (!("gone" in found.data)) return <Errors errors={found.data.errors} />;
    return (
      <section className="panel">
        <div className="body stack">
          {merging.done && <Pushed text={merging.done} link={undefined} />}
          <p className="hint">There are no changes to show: {found.data.errors.join("; ")}.</p>
        </div>
      </section>
    );
  }
  const { changes } = found.data;
  const merge = async (deleteBranch: boolean) => {
    setMerging({ busy: true });
    const merged = await mergeGoal(goal.id, changes, { deleteBranch });
    await Promise.all([reload(), onMerged()]);
    setAsking(false);
    setMerging(merged.ok ? { done: merged.text } : { error: merged.errors.join("; "), ...(merged.files && { files: merged.files }) });
  };
  const push = async () => {
    if (!confirm(`Push ${changes.branch} to the repo's remote?`)) return;
    setMerging({ busy: true });
    const pushed = await send<{ remote: string; link?: string }>("POST", `/api/goals/${goal.id}/push`);
    if (pushed.ok) setMerging({ done: `Pushed ${changes.branch} to ${pushed.remote}.`, ...(pushed.link && { link: pushed.link }) });
    else setMerging({ error: pushed.errors.join("; ") });
  };
  const remove = async () => {
    setMerging({ busy: true });
    const deleted = await deleteBranch(goal.projectId, changes.branch, { goals: true });
    if (deleted) await Promise.all([reload(), onMerged()]);
    setMerging(!deleted ? {} : deleted.ok ? { done: deleted.text } : { error: deleted.errors.join("; ") });
  };

  return (
    <section className="panel">
      <header className="spread">
        <h3>
          {changes.merged ? `Merged into ${changes.base}` : `${changes.commits} commit${changes.commits === 1 ? "" : "s"} on ${changes.branch} that ${changes.base} doesn't have`}
        </h3>
        {goal.column === "complete" && (
          <div className="row">
            <button className="btn small danger" onClick={remove} disabled={merging.busy}>
              Delete branch
            </button>
            {!changes.merged && (
              <>
                <button className="btn small" onClick={push} disabled={merging.busy}>
                  Push branch
                </button>
                <button className="btn small primary confirm" onClick={() => (setMerging({}), setAsking(true))} disabled={merging.busy || asking}>
                  Merge into {changes.base}
                </button>
              </>
            )}
          </div>
        )}
      </header>
      <div className="body stack">
        {found.error && <Errors errors={[`This may be out of date: ${found.error}`]} />}
        {asking && <MergeGoal goal={changes} busy={merging.busy} onMerge={(withBranch) => void merge(withBranch)} onClose={() => setAsking(false)} />}
        {merging.done && <Pushed text={merging.done} link={merging.link} />}
        {merging.error && (
          <div className="notice stack tight small">
            <strong>{merging.error}</strong>
            {merging.files && <span className="mono">{merging.files.join(", ")}</span>}
          </div>
        )}
        {goal.column !== "complete" && !changes.merged && <p className="hint">It can be merged or pushed once it has passed, or you end it.</p>}
        <p className="hint">
          What the goal changed on <span className="mono">{changes.branch}</span>. Merging happens in the project folder, which must have {changes.base} checked out with nothing uncommitted. For a pull request, push the branch instead of merging it.
        </p>
        <FileChanges files={changes.files} />
      </div>
    </section>
  );
}
