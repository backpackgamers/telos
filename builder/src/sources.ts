// The files a goal is built from: a project, agents and a loop. docs/templates/project.yaml,
// docs/templates/agents.yaml and docs/templates/loop.yaml show every field.
import { partsV1alpha1 } from "@telos/engine";
import { z } from "zod";

const { text, vendorName, gitRef, agent, step, guardrails } = partsV1alpha1;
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
    }),
    z.strictObject({ path: text, isolation: z.literal("none"), setup: text.optional() }),
  ],
  { error: "must be worktree or none" },
);

const project = z.strictObject({
  apiVersion,
  kind: z.literal("Project", "must be Project"),
  workspace,
  // It's the agents': one from a file runs on the vendor whose folder has it.
  runner: z.never("isn't set here: set it in the agents file, for the agents written there").optional(),
  instructionFiles: z.array(text).optional(),
  plugins: z.array(text).optional(),
  guardrails,
  // Each goal chooses them, so one project can have goals of many kinds.
  agents: z.never("isn't set here: choose agents for each goal when building").optional(),
  loop: z.never("isn't set here: choose a loop for each goal when building").optional(),
  vars: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/, 'must be letters, digits, "-" and "_"'), text).optional(),
});

const agents = z
  .strictObject({
    apiVersion,
    kind: z.literal("Agents", "must be Agents"),
    // For the agents written here, unless one says otherwise.
    runner: vendorName.optional(),
    plugins: z.array(text).optional(),
    agents: z.record(vendorName, agent),
  })
  .superRefine((file, ctx) => {
    if (file.runner) return;
    for (const [name, entry] of Object.entries(file.agents)) {
      if (!("use" in entry) && !entry.runner) ctx.addIssue({ code: "custom", path: ["agents", name], message: "needs a runner: set one here, or at the top of the file" });
    }
  });

const loop = z.strictObject({
  apiVersion,
  kind: z.literal("Loop", "must be Loop"),
  steps: z.array(step).min(1, "needs at least one step"),
});

const versions = <T extends z.ZodType>(schema: T) => new Map<unknown, T>([["goals/v1alpha1", schema]]);
export const PROJECT = versions(project);
export const AGENTS = versions(agents);
export const LOOP = versions(loop);

// As written in the files, which is what goes in the goal.
export type ProjectFile = z.input<typeof project>;
export type AgentsFile = { runner?: string; plugins?: string[]; agents: Record<string, unknown> };
export type LoopFile = z.input<typeof loop>;
