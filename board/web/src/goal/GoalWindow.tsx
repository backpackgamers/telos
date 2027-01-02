// A goal, over the board: a form until it starts, and what it's doing after that.
import { useEffect } from "react";
import { useGoal, type LibraryView } from "../api.ts";
import { GoalForm } from "./GoalForm.tsx";
import { StartedGoal } from "./StartedGoal.tsx";

export function GoalWindow({ id, projectYaml, library, onMerged, onClose }: { projectYaml: string; onMerged: () => Promise<void>; id: string; library: LibraryView | undefined; onClose: () => void }) {
  const goal = useGoal(id);
  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === "Escape" && !(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) && onClose();
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, [onClose]);

  return (
    <>
      <div className="behind-goal" onClick={onClose} />
      <aside className="goal-window" aria-label="Goal">
        {goal === undefined ? (
          <div className="scroll muted">Loading…</div>
        ) : goal === null ? (
          <div className="scroll">
            <p className="muted">This goal is gone.</p>
          </div>
        ) : goal.name === undefined ? (
          <GoalForm goal={goal} projectYaml={projectYaml} library={library} onClose={onClose} />
        ) : (
          <StartedGoal goal={goal} onMerged={onMerged} onClose={onClose} />
        )}
      </aside>
    </>
  );
}
