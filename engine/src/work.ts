// What the agent doing a step's work is told, and the form it replies in.
import { answersSection, field, quote } from "./prompt-parts.ts";
import type { RunResult } from "./runner.ts";
import type { StepState } from "./state.ts";

/** What a worker ends with. */
export const WORK_FORM = {
  type: "object",
  properties: {
    reply: { type: "string", description: "Your whole final reply: what you did, or the answer if that's the task. Nothing else you say is passed on." },
    question: { type: "string", description: "Empty, unless you need a person to go on." },
  },
  required: ["reply", "question"],
  additionalProperties: false,
};

/** An agent that didn't answer in the form asked for still said something. */
export const replyIn = (result: RunResult): string => field(result, "reply") || result.text;

export interface WorkFacts {
  objective: string;
  /** What the step asks. */
  task: string;
  /** From the gate that sent the last round's work back. Missing in the first round. */
  whatToDo: string | undefined;
  /** What the worker replied in the last round. */
  lastReply: string;
  answers: StepState["answers"];
  /** This round's work was started, and cut off. */
  partway: boolean;
  /** The engine commits the work. */
  committed: boolean;
}

export function workPrompt({ objective, task, whatToDo, lastReply, answers, partway, committed }: WorkFacts): string {
  return [
    `# The goal\n\n${objective}`,
    `# Your task\n\n${task}`,
    ...(whatToDo
      ? [
          `# Your task so far\n\nYou worked on this in an earlier round, and any files from it are in this folder. It wasn't accepted yet. Fix what's below.`,
          `## What you replied then\n\n${quote(lastReply)}`,
          whatToDo,
        ]
      : []),
    ...answersSection(answers),
    ...(partway ? ["An earlier run on this stopped partway. Anything it changed is in this folder: check it, and go on from there."] : []),
    ...(committed ? ["Your changes are committed for you when you finish: don't commit them or switch branches."] : []),
    "If you can't go on without a decision or information that only a person has, and a wrong guess would waste the work, stop and put it in `question`, with what they need to know to answer. First find out yourself what you can. Don't ask for permission, or whether the work is good: others check that.",
  ].join("\n\n");
}
