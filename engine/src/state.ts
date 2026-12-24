// How far a goal got: what runGoal saves as it goes, and what resuming needs.
// It's plain JSON. Where it's kept is up to the caller.
import { randomUUID } from "node:crypto";
import { z } from "zod";

const count = z.number().min(0);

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
      /** The commit the round started from. Not in progress saved before it was kept, nor without a worktree. */
      roundCommit: z.string().optional(),
      /** Rounds a person gave it on top of maxRounds, by sending work back on the last one. */
      extraRounds: z.int().min(0),
      /**
       * The maxRounds they were added to. If the goal file's maxRounds is different when it's
       * resumed, someone has chosen the total, and they're dropped.
       */
      extraFor: z.int().min(1).optional(),
      stage: z.enum(["work", "gates"]),
      /** The round's work was started, and isn't done: it's going, was cut off, or stopped to ask. */
      started: z.boolean(),
      /** Why the last round's work wasn't accepted. Empty in round 1. */
      feedback: z.string(),
      /** What the agent replied when it last finished. */
      summary: z.string(),
      /** Asked, and not answered yet. */
      question: z
        .object({
          agent: z.string(),
          text: z.string(),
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
      /** For this step only: like everything else an agent is told, they don't reach later steps. */
      answers: z.array(z.object({ agent: z.string(), question: z.string(), answer: z.string() })).default([]),
      /** This round's gates that passed, as they were then. */
      passedGates: z.array(z.unknown()),
      /** The commit they passed. */
      judged: z.string().optional(),
    })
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

/**
 * The rounds a person gave a step on top of `maxRounds`, by sending work back on its last
 * one. Only while the goal file's maxRounds is the one they were added to: a changed
 * maxRounds is the total someone chose.
 */
export function extraRounds(current: Pick<StepState, "extraRounds" | "extraFor">, maxRounds: number): number {
  return current.extraFor === maxRounds ? current.extraRounds : 0;
}
