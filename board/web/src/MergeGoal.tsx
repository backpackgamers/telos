// Asks before merging a complete goal's branch into its base, and whether the branch and its
// worktree go too.
import { useState } from "react";
import { WithBranch } from "./ui.tsx";

export function MergeGoal({ goal: { branch, base }, busy, onMerge, onClose }: { goal: { branch: string; base: string }; busy: boolean | undefined; onMerge: (withBranch: boolean) => void; onClose: () => void }) {
  const [withBranch, setWithBranch] = useState(true);
  return (
    <section className="notice info stack tight" role="alertdialog" aria-label={`Merge ${branch} into ${base}`}>
      <strong>
        Merge into {base}, in the project folder?
      </strong>
      <WithBranch branch={branch} checked={withBranch} disabled={busy} onChange={setWithBranch} />
      <div className="row wrap">
        <button type="button" className="btn small primary confirm" onClick={() => onMerge(withBranch)} disabled={busy}>
          {withBranch ? "Merge and delete branch" : "Merge"}
        </button>
        <button type="button" className="btn small" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </section>
  );
}
