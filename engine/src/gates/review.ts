import { End } from "../end.ts";
import type { Gate } from "../goal.ts";
import { field, historyText, outcomeIn, QUESTION_OUTCOME, QUESTION_REPLY, questionIn, quote, SHARED_RULES } from "../prompt-parts.ts";
import type { History } from "../state.ts";
import type { GateKind } from "./gate.ts";

/** An agent that judges the work. */
export const review: GateKind<Extract<Gate, { type: "review" }>> = {
  async judge(gate, run) {
    const { objective, step, current, worktree } = run;
    const { startCommit: start, history } = current;
    const changes = worktree && start ? { files: await worktree.changes(start), since: start } : undefined;
    const prompt = reviewPrompt({ objective, workTask: step.prompt, history, reviewer: gate.agent, worker: step.agent, changes, task: gate.prompt });

    const head = await worktree?.head();
    const { result, session } = await run.runAgent(gate.agent, { prompt, rules: REVIEW_RULES, answerSchema: REVIEW_FORM }, `${step.prompt}\n${gate.prompt}`);
    if (worktree && head) {
      const changed = await worktree.changedSince(head);
      await worktree.resetTo(head);
      run.mustBeDone(result, gate.agent);
      if (changed) throw new End("failed", `the reviewer "${gate.agent}" changed the work instead of only judging it; its changes were discarded`);
    }
    run.mustBeDone(result, gate.agent);

    const question = questionIn(result);
    if (question) {
      await run.askQuestion(gate.agent, question, session);
      return review.judge(gate, run);
    }
    const outcome = outcomeIn(result);
    if (outcome !== "passed" && outcome !== "failed") throw new End("failed", `the reviewer "${gate.agent}" gave no verdict`);
    const passed = outcome === "passed";
    return { passed, findings: field(result, "reply") || (passed ? "" : "The review failed without saying why.") };
  },

  whatToDo: (findings) => `A reviewer didn't accept the work. Fix this:\n\n${findings}`,
};

/** What a reviewer ends with. */
const REVIEW_FORM = {
  type: "object",
  properties: {
    reply: {
      type: "string",
      description: `If the work passed, a line or two on what you checked, and what you couldn't. If it failed, what has to change, each with its file, line and problem, worst first. ${QUESTION_REPLY}`,
    },
    outcome: {
      type: "string",
      enum: ["passed", "failed", "question"],
      description: `\`passed\`, or \`failed\` if anything has to change. ${QUESTION_OUTCOME}`,
    },
  },
  required: ["reply", "outcome"],
  additionalProperties: false,
};

export const REVIEW_RULES = [
  "# Reviewing for this goal",
  "Another agent, the worker, did the work. Judge it, and don't change it: a review that changes files doesn't count. Your reply is all the worker will see.",
  ...SHARED_RULES,
].join("\n\n");

const MAX_FILES = 200;

export interface ReviewFacts {
  objective: string;
  /** What the step asked of the worker. */
  workTask: string;
  /** Ends with the worker's reply. Sometimes that's all of the work: an answer, a plan, a finding. */
  history: History;
  /** The agents' keys in the goal. */
  reviewer: string;
  worker: string;
  /** One line per file the step changed, and the commit it started from. Missing without a worktree. */
  changes: { files: string[]; since: string } | undefined;
  /** What the gate asks of the reviewer. */
  task: string;
}

/** What was asked and done, only to read, and last, what the reviewer has to do. */
export function reviewPrompt({ objective, workTask, history, reviewer, worker, changes, task }: ReviewFacts): string {
  return [
    `# The goal\n\n${objective}`,
    `# The worker's task\n\n${quote(workTask)}`,
    `# The worker's work\n\n${historyText(history, "reviewer", { you: reviewer, worker })}`,
    ...(changes ? [filesSection(changes.files, changes.since)] : []),
    `# Your task\n\n${task}`,
  ].join("\n\n");
}

function filesSection(files: string[], since: string): string {
  const shown = files.slice(0, MAX_FILES);
  const more = files.length > shown.length ? `\n...and ${files.length - shown.length} more` : "";
  return `## Files it changed\n\n${shown.join("\n") || "No files were changed."}${more}\n\nIf you can run git, \`git diff ${since}..HEAD\` shows the changes.`;
}
