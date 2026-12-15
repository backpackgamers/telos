// How far a goal got: what runGoal saves as it goes, and what resuming needs.
// It's plain JSON. Where it's kept is up to the caller.
import { z } from "zod";

const count = z.number().min(0);

export const goalState = z.object({
  version: z.literal(1),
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
      /** Rounds a person gave it on top of maxRounds, by sending work back or resuming. */
      extraRounds: z.int().min(0),
      stage: z.enum(["work", "gates"]),
      /** The round's work was started, and isn't done: it's going, was cut off, or stopped to ask. */
      started: z.boolean(),
      /** Why the last round's work wasn't accepted. Empty in round 1. */
      feedback: z.string(),
      /** What the agent replied when it last finished. */
      summary: z.string(),
      /** Asked, and not answered yet. */
      question: z.object({ agent: z.string(), text: z.string() }).optional(),
      /** For this step only: like everything else an agent is told, they don't reach later steps. */
      answers: z.array(z.object({ agent: z.string(), question: z.string(), answer: z.string() })).default([]),
      /** This round's gates that passed, as they were then. */
      passedGates: z.array(z.unknown()),
      /** The commit they passed. */
      judged: z.string().optional(),
    })
    .optional(),
  tokens: z.object({ input: count, output: count, cacheRead: count, cacheWrite: count }),
  minutes: count,
});

export type GoalState = z.output<typeof goalState>;
export type StepState = NonNullable<GoalState["current"]>;
