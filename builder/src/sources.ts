// The files a goal is built from: a project, agents, agent files and a loop. The
// templates in docs/templates show every field.
import { partsV1alpha1 } from "@telos/engine";
import { z } from "zod";

const { text, vendorName, gitRef, agent, inlineAgent, instructions, step, guardrails } = partsV1alpha1;
const apiVersion = z.literal("goals/v1alpha1");

const workspace = z.discriminatedUnion(
  "isolation",
  [
    z.strictObject({
      path: text,
      isolation: z.literal("worktree"),
      // Required: each goal gets a new branch, which has to start somewhere.
      base: gitRef,
      branch: z.never("isn't set here: each goal gets its own, goals/<name>").optional(),
      setup: text.optional(),
      repoInstructions: z.boolean().optional(),
    }),
    z.strictObject({ path: text, isolation: z.literal("none"), setup: text.optional(), repoInstructions: z.boolean().optional() }),
  ],
  { error: "must be worktree or none" },
);

const project = z.strictObject({
  apiVersion,
  kind: z.literal("Project", "must be Project"),
  workspace,
  // It's the agents': one repo can hold more than one vendor's.
  runner: z.never("isn't set here: set it in the agents file").optional(),
  instructions: instructions.optional(),
  plugins: z.array(text).optional(),
  guardrails,
  // Each goal chooses them, so one project can have goals of many kinds.
  agents: z.never("isn't set here: choose agents for each goal when building").optional(),
  loop: z.never("isn't set here: choose a loop for each goal when building").optional(),
  vars: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/, 'must be letters, digits, "-" and "_"'), text).optional(),
});

/** An agent in its own file, which an agents file names as a role's value. */
const agentFile = inlineAgent.extend({ apiVersion, kind: z.literal("Agent", "must be Agent") });

/**
 * A role's agent: its name in the library, or its file, as text, e.g.
 * `coder: platform-engineer` or `coder: ./team/coder.yaml`. Or defined here.
 */
const entry = z.unknown().transform((value, ctx): string | z.output<typeof agent> => {
  if (typeof value === "string") {
    const result = text.safeParse(value);
    if (result.success) return result.data;
    ctx.addIssue({ code: "custom", message: "is empty" });
    return z.NEVER;
  }
  const result = agent.safeParse(value);
  if (result.success) return result.data;
  for (const issue of result.error.issues) ctx.addIssue({ ...issue } as Parameters<typeof ctx.addIssue>[0]);
  return z.NEVER;
});

// An agent with no runner anywhere is found once the goal is put together, since
// the caller's default can stand in for this file's.
const agents = z.strictObject({
  apiVersion,
  kind: z.literal("Agents", "must be Agents"),
  // For every agent here that doesn't name its own.
  runner: vendorName.optional(),
  plugins: z.array(text).optional(),
  agents: z.record(vendorName, entry),
});

const loop = z.strictObject({
  apiVersion,
  kind: z.literal("Loop", "must be Loop"),
  steps: z.array(step).min(1, "needs at least one step"),
});

const versions = <T extends z.ZodType>(schema: T) => new Map<unknown, T>([["goals/v1alpha1", schema]]);
export const PROJECT = versions(project);
export const AGENTS = versions(agents);
export const AGENT = versions(agentFile);
export const LOOP = versions(loop);

// As written in the files, which is what goes in the goal.
export type ProjectFile = z.input<typeof project>;
export type AgentsFile = { runner?: string; plugins?: string[]; agents: Record<string, unknown> };
export type AgentFile = { apiVersion: string; kind: string; runner?: string } & Record<string, unknown>;
export type LoopFile = z.input<typeof loop>;
