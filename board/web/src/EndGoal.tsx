// Moving a goal that hasn't passed to Complete, which is for good: from its card or its window.
import { useState } from "react";
import { send, type GoalSummary, type Moved } from "./api.ts";
import { Errors } from "./ui.tsx";

export function EndGoal({ goal, onClose, className = "" }: { goal: GoalSummary; onClose: () => void; className?: string }) {
  /** Files its worktree has that aren't committed: to commit or leave, before it can end. */
  const [files, setFiles] = useState<string[]>();
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const end = async (uncommitted?: "commit" | "leave") => {
    setBusy(true);
    const moved: Moved = await send("POST", `/api/goals/${goal.id}/move`, { place: "complete", ...(uncommitted && { uncommitted }) });
    setBusy(false);
    if (moved.ok) return onClose();
    setFiles(moved.asks ? moved.files : undefined);
    setErrors(moved.asks ? undefined : moved.errors);
  };
  return (
    <section className={`notice stack tight ${className}`} role="alertdialog" aria-label={`End ${goal.title}`}>
      <strong>End "{goal.title}" as it is?</strong>
      <p>It moves to Complete, where you can merge its work but not resume it.</p>
      {files && (
        <>
          <p>Its worktree has changes that aren't committed, which merging would miss:</p>
          <ul className="small mono" style={{ margin: 0, paddingLeft: 18 }}>
            {files.slice(0, 10).map((file) => (
              <li key={file}>{file}</li>
            ))}
            {files.length > 10 && <li>and {files.length - 10} more</li>}
          </ul>
        </>
      )}
      <Errors errors={errors} />
      <div className="row wrap">
        {files ? (
          <>
            <button className="btn small primary" onClick={() => end("commit")} disabled={busy}>
              Commit them and end
            </button>
            <button className="btn small" onClick={() => end("leave")} disabled={busy}>
              End without them
            </button>
          </>
        ) : (
          <button className="btn small primary" onClick={() => end()} disabled={busy}>
            End goal
          </button>
        )}
        <button className="btn small" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </section>
  );
}
