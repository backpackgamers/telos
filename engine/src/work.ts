// What the agent doing a step's work is told, and the form it replies in.
import { answersSection, field, QUESTION_FIELD, quote, SHARED_RULES } from "./prompt-parts.ts";
import type { RunResult } from "./runner.ts";
import type { StepState } from "./state.ts";

/** What a worker ends with. */
export const WORK_FORM = {
  type: "object",
  properties: {
    reply: { type: "string", description: "Your whole final reply: what you did, or the answer if that's the task. Nothing else you say is passed on." },
    question: QUESTION_FIELD,
  },
  required: ["reply", "question"],
  additionalProperties: false,
};

/** An agent that didn't answer in the form asked for still said something. */
export const replyIn = (result: RunResult): string => field(result, "reply") || result.text;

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
  /** From the gate that sent the last round's work back. Missing in the first round. */
  whatToDo: string | undefined;
  /** What the worker replied in the last round. */
  lastReply: string;
  answers: StepState["answers"];
  /** This round's work was started, and cut off. */
  partway: boolean;
}

export function workPrompt({ objective, task, whatToDo, lastReply, answers, partway }: WorkFacts): string {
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
  ].join("\n\n");
}
