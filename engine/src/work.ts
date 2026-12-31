// What the agent doing a step's work is told, and the form it replies in.
import { historyText, replyForm, SHARED_RULES } from "./prompt-parts.ts";
import type { History } from "./state.ts";

/** What a worker ends with. */
export const WORK_FORM = replyForm({
  reply: "Your whole final reply: what you did, or the answer if that's the task.",
  outcomes: ["done"],
  outcome: "`done` if you've finished.",
});

/** `committed`: the engine commits its work. */
export const workRules = ({ committed }: { committed: boolean }): string =>
  [
    "# Working on this goal",
    ...(committed ? ["Your changes are committed for you when you finish: don't commit them or switch branches."] : []),
    ...SHARED_RULES,
  ].join("\n\n");

export interface WorkFacts {
  objective: string;
  /** What the step asks. */
  task: string;
  /** The agent's key in the goal. */
  agent: string;
  history: History;
  /** From the gate that sent the last round's work back. Missing in the first round. */
  whatToDo: string | undefined;
  /** This round's work was started, and stopped: it was cut off, or its session was lost after a question. */
  partway: boolean;
}

/** What it's for, what happened, and last, what to do now. */
export function workPrompt({ objective, task, agent, history, whatToDo, partway }: WorkFacts): string {
  const now = [
    ...(whatToDo ? [whatToDo] : []),
    ...(partway ? ["You stopped partway. Anything you changed is in this folder: check it, and go on from there."] : []),
  ];
  return [
    `# The goal\n\n${objective}`,
    `# Your task\n\n${task}`,
    ...(history.length > 0
      ? [`# Your work so far\n\nYou've worked on this before, and any files from it are in this folder.\n\n${historyText(history, "worker", { you: agent, worker: agent })}`]
      : []),
    ...(now.length > 0 ? ["# What to do now", ...now] : []),
  ].join("\n\n");
}
