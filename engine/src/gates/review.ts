import { End } from "../end.ts";
import type { Gate } from "../goal.ts";
import { answersSection, questionIn, quote } from "../prompt-parts.ts";
import type { StepState } from "../state.ts";
import type { GateKind, Verdict } from "./gate.ts";

/** An agent that judges the work. */
export const review: GateKind<Extract<Gate, { type: "review" }>> = {
  async judge(gate, run) {
    const { objective, step, current, worktree } = run;
    const { startCommit: start, summary: reply, answers } = current;
    const changes = worktree && start ? { files: await worktree.changes(start), since: start } : undefined;
    const prompt = reviewPrompt({ task: gate.prompt, objective, workTask: step.prompt, reply, changes, answers });

    const head = await worktree?.head();
    const { result, session } = await run.runAgent(gate.agent, { prompt, answerSchema: REVIEW_FORM }, `${step.prompt}\n${gate.prompt}`);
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
    const { passed, findings } = (result.answer ?? {}) as Partial<Verdict>;
    if (typeof passed !== "boolean") throw new End("failed", `the reviewer "${gate.agent}" gave no verdict`);
    return { passed, findings: findings?.trim() || (passed ? "" : "The review failed without saying why.") };
  },

  whatToDo: (findings) => `## The reviewer's findings\n\n${findings}`,
};

/** What a reviewer ends with. */
const REVIEW_FORM = {
  type: "object",
  properties: {
    passed: { type: "boolean" },
    findings: { type: "string", description: "What has to change, each with its file, line and problem, worst first. Empty if it passed." },
    question: { type: "string", description: "Empty, unless you need a person to be able to judge." },
  },
  required: ["passed", "findings", "question"],
  additionalProperties: false,
};

const MAX_FILES = 200;

export interface ReviewFacts {
  /** What the gate asks of the reviewer. */
  task: string;
  objective: string;
  /** What the step asked of the worker. */
  workTask: string;
  /** The worker's. Sometimes it's the work: an answer, a plan, a finding. */
  reply: string;
  /** One line per file the step changed, and the commit it started from. Missing without a worktree. */
  changes: { files: string[]; since: string } | undefined;
  answers: StepState["answers"];
}

export function reviewPrompt({ task, objective, workTask, reply, changes, answers }: ReviewFacts): string {
  return [
    `# Your task\n\n${task}`,
    `# The goal the work is for\n\n${objective}`,
    `# What the work was asked to do\n\n${workTask}`,
    `# The work to judge\n\nThe agent doing the work replied as below. Where it says it did something, check that it did.\n\n${quote(reply)}`,
    ...(changes ? [filesSection(changes.files, changes.since)] : []),
    ...answersSection(answers),
    "Judge the work, and don't change it: a review that changes files doesn't count. Your findings are all the agent doing the work will see.",
    "If you can't judge it without something only a person has, put that in `question` instead of failing the work for it.",
  ].join("\n\n");
}

function filesSection(files: string[], since: string): string {
  const shown = files.slice(0, MAX_FILES);
  const more = files.length > shown.length ? `\n...and ${files.length - shown.length} more` : "";
  return `## Files it changed\n\n${shown.join("\n") || "No files were changed."}${more}\n\nIf you can run git, \`git diff ${since}..HEAD\` shows the changes.`;
}
