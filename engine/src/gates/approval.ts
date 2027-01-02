import type { Gate } from "../goal.ts";
import { End } from "../end.ts";
import { GO_ON_FROM_PERSON } from "../prompt-parts.ts";
import type { GateKind } from "./gate.ts";

export interface ApprovalRequest {
  step: string;
  round: number;
  /** The folder with the work. The person may change files there: that's committed. */
  path: string;
  /** What the agent said it did. */
  summary: string;
  /** One line per file this step changed, e.g. `M src/app.ts`. Empty without a worktree. */
  changes: string[];
  /** Aborted when the goal stops while waiting. */
  signal: AbortSignal;
}

export type Approval = { approved: true } | { approved: false; feedback: string };

/** A person, who approves the work or sends it back. */
export const approval: GateKind<Extract<Gate, { type: "approval" }>> = {
  async judge(_, { current, path, worktree, approve, emit, askPerson, commit }) {
    const { step, round, startCommit: start, summary } = current;
    const changes = worktree && start ? await worktree.changes(start) : [];
    emit({ type: "approval_asked", step, round, summary, changes });
    if (!approve) throw new End("needs_input", `step "${step}" needs a person's approval`);
    const answer = await askPerson((signal) => approve({ step, round, path, summary, changes, signal }));
    const feedback = answer.approved ? "" : answer.feedback.trim();
    emit({ type: "approval_given", step, round, approved: answer.approved, feedback });
    await commit(", changed during approval");
    return { passed: answer.approved, findings: answer.approved ? "" : feedback || "It was sent back without saying why." };
  },

  fromPerson: true,
  whatToDo: () => GO_ON_FROM_PERSON, // it's the last of the history
};
