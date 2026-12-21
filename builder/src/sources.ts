// The files a goal is built from: a project, a team and its agents, and a loop. The templates in
// docs/templates show every field.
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
  runner: z.never("isn't set here: each agent names its own").optional(),
  instructions: instructions.optional(),
  plugins: z.array(text).optional(),
  guardrails,
  // Each goal chooses them, so one project can have goals of many kinds.
  agents: z.never("isn't set here: choose a team for each goal when building").optional(),
  team: z.never("isn't set here: choose a team for each goal when building").optional(),
  loop: z.never("isn't set here: choose a loop for each goal when building").optional(),
  vars: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/, 'must be letters, digits, "-" and "_"'), text).optional(),
});

/**
 * A role's agent: defined here, an agent file's path, or the name of one of the repo's
 * vendor agents, such as `code-reviewer`. The builder tells the two strings apart.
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

// Plugins are the project's: a goal's plugins are every agent's.
const noPlugins = z.never("isn't set here: plugins are the project's").optional();

const team = z.strictObject({
  apiVersion,
  kind: z.literal("Team", "must be Team"),
  plugins: noPlugins,
  agents: z.record(vendorName, entry),
});

/** One agent, as a team defines one. */
const agentFile = inlineAgent.extend({
  apiVersion,
  kind: z.literal("Agent", "must be Agent"),
  plugins: noPlugins,
});

const loop = z.strictObject({
  apiVersion,
  kind: z.literal("Loop", "must be Loop"),
  steps: z.array(step).min(1, "needs at least one step"),
});

const versions = <T extends z.ZodType>(schema: T) => new Map<unknown, T>([["goals/v1alpha1", schema]]);
export const PROJECT = versions(project);
export const TEAM = versions(team);
export const AGENT = versions(agentFile);
export const LOOP = versions(loop);

// As written in the files, which is what goes in the goal.
export type ProjectFile = z.input<typeof project>;
export type TeamFile = { agents: Record<string, unknown> };
export type AgentFile = Omit<z.input<typeof agentFile>, "plugins">;
export type LoopFile = z.input<typeof loop>;
