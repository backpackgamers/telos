// How far a goal got: what runGoal saves as it goes, and what resuming needs.
// It's plain JSON. Where it's kept is up to the caller.
import { randomUUID } from "node:crypto";
import { z } from "zod";

const count = z.number().min(0);

/** Which gate sent the work back, and what it said. */
const sentBack = z.object({ gate: z.enum(["check", "review", "approval"]), findings: z.string() });
export type SentBack = z.output<typeof sentBack>;

/** It was saved as text at first: a heading for the gate, then what it said. Empty in round 1. */
function oldFeedback(text: string): SentBack | undefined {
  if (!text) return undefined;
  const [, heading = "", findings = text] = /^## (.*)\n\n([^]*)$/.exec(text) ?? [];
  const gate = heading === "The check's output" ? "check" : heading === "The reviewer's findings" ? "review" : "approval";
  return { gate, findings };
}

/** A question an agent asked, and what a person answered. */
const answered = z.object({ agent: z.string(), question: z.string(), answer: z.string() });

/** What the worker said when it finished. `accepted`: in an interactive step, a person said it's done. */
const reply = z.object({ reply: z.string(), accepted: z.literal(true).optional() });

/**
 * What agents are told of the step so far, in order: every question and its answer, what a
 * person said to work they sent back or replied to (`sentBack`), and the worker's replies, but only those a
 * person sent back, replied to or `accepted`, and the last. For this step only: later steps get just the files.
 */
export type History = (z.output<typeof answered> | z.output<typeof reply> | { sentBack: string })[];

/** At first, only the answers were saved, beside the last reply and what the last gate said. */
function withHistory<T extends { history?: History | undefined; answers?: z.output<typeof answered>[] | undefined; round: number; stage: string; summary: string; feedback?: SentBack | undefined }>({ answers, history, ...current }: T) {
  if (history) return { ...current, history };
  const { round, stage, summary, feedback } = current;
  const finished = round > 1 || stage === "gates";
  const old: History = [...(answers ?? []), ...(finished ? [{ reply: summary }] : []), ...(feedback?.gate === "approval" ? [{ sentBack: feedback.findings }] : [])];
  return { ...current, history: old };
}

export const goalState = z.object({
  version: z.literal(1),
  /** On every event. These two have defaults for progress saved before there were any. */
  runId: z.string().default(() => randomUUID()),
  /** The last event's number when this was saved. */
  seq: z.int().min(0).default(0),
  /** Where the goal was started. Resuming somewhere else would skip work that isn't there. */
  workspace: z.object({
    path: z.string(),
    isolation: z.enum(["worktree", "none"]),
    branch: z.string().optional(),
    /** What the branch was made from, if the goal made it. Missing from progress saved before this was. */
    base: z.string().optional(),
    /** Agents and skills are still read from here, so a goal's own commits can't change them. */
    startCommit: z.string().optional(),
  }),
  /** By id. They stay passed, even if the goal file changes them. */
  passedSteps: z.array(z.string()),
  /** The step it's in, or stopped in. */
  current: z
    .object({
      step: z.string(),
      /** The commit the step started from: reviews are of everything since. */
      startCommit: z.string().optional(),
      round: z.int().min(1),
      stage: z.enum(["work", "gates"]),
      /** The round's work was started, and isn't done: it's going, was cut off, or stopped to ask. */
      started: z.boolean(),
      /** Why the last round's work wasn't accepted. Missing in round 1, and once a person replied to what the agent did about it. */
      feedback: z.union([sentBack, z.string().transform(oldFeedback)]).optional(),
      /** What the agent replied when it last finished. */
      summary: z.string(),
      /** What an agent is waiting for a person to answer. */
      question: z
        .object({
          agent: z.string(),
          text: z.string(),
          /** It isn't a question: it finished, in an interactive step, and `text` is its reply. */
          finished: z.literal(true).optional(),
          /** The session it was asked in, to go on in once it's answered. */
          session: z
            .object({
              runner: z.string(),
              /** The runner's own. */
              data: z.unknown(),
              agentRun: z.int(),
              /** What that agent run used so far. */
              used: z.object({
                tokens: z.object({ input: count, output: count, cacheRead: count, cacheWrite: count, complete: z.boolean() }),
                costUsd: count.optional(),
                turns: count.optional(),
                denied: z.array(z.string()),
                ms: count,
              }),
              /** What the agent was told. If that changes, the session has it wrong. */
              told: z.string(),
              /** The commit the agent left. */
              head: z.string().optional(),
              /** Its folder, from `agentRunsDir`: it goes on with the same one, where its instructions say its skills are. */
              filesDir: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
      /** Progress saved before there was one has `answers` instead: see `withHistory`. */
      history: z.array(z.union([answered, reply, z.object({ sentBack: z.string() })])).optional(),
      answers: z.array(answered).optional(),
      /** This round's gates that passed, as they were then. */
      passedGates: z.array(z.unknown()),
      /** The commit they passed. */
      judged: z.string().optional(),
    })
    .transform(withHistory)
    .optional(),
  tokens: z.object({ input: count, output: count, cacheRead: count, cacheWrite: count }),
  /** Not in progress saved before it was counted. */
  agentRuns: z.int().min(0).default(0),
  costUsd: count.optional(),
  turns: count.optional(),
  minutes: count,
});

export type GoalState = z.output<typeof goalState>;
export type StepState = NonNullable<GoalState["current"]>;
export type Question = NonNullable<StepState["question"]>;
export type Session = NonNullable<Question["session"]>;
