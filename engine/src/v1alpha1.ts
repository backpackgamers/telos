// The goals/v1alpha1 file format, and how it becomes a Goal.
// docs/templates/goal.yaml shows every field.
import { z } from "zod";
import type { Agent, Goal, Instruction, Tools } from "./goal.ts";

const text = z.string().trim().min(1, "is empty");
const limit = z.int("must be a whole number").min(1, "must be at least 1");

/** For goals and steps. */
const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be lowercase letters, digits and "-"');

/** For agents, skills and runners, which vendors name. They end up in file paths, so no dots or slashes. */
const vendorName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'must be letters, digits, "-" and "_"');

/** An agent or skill to look up: in the repo, or in a plugin as `<plugin>:<name>`. */
const lookupName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*(:[A-Za-z0-9][A-Za-z0-9_-]*)*$/, 'must be letters, digits, "-" and "_", or <plugin>:<name>');

/** Git gets these as arguments, so a leading "-" would read as an option. */
const gitRef = z
  .string()
  .regex(/^(?![-/.])(?!.*(\.\.|\/\/|@\{))[^\s~^:?*[\\\p{Cc}]+(?<![/.])$/u, "isn't a valid git branch name");

const workspace = z.discriminatedUnion(
  "isolation",
  [
    z.strictObject({
      path: text.optional(),
      isolation: z.literal("worktree"),
      branch: gitRef,
      base: gitRef.optional(),
      setup: text.optional(),
    }),
    z.strictObject({ path: text.optional(), isolation: z.literal("none"), setup: text.optional() }),
  ],
  { error: "must be worktree or none" },
);

const tool = z.union(
  [
    z.enum(["read", "edit", "shell", "search", "fetch"]),
    z.strictObject({ shell: z.array(text).min(1) }),
    z.strictObject({ fetch: z.array(text).min(1) }),
    // It used to be one tool, so say what it became.
    z.literal("web"),
    z.strictObject({ web: z.unknown() }),
  ],
  { error: "must be read, edit, shell, search or fetch; shell and fetch can take a list, e.g. shell: [\"pnpm *\"]" },
);

const tools = z.array(tool).transform((items, ctx): Tools => {
  const result: Tools = { read: false, edit: false, shell: false, search: false, fetch: false };
  const seen = new Set<string>();
  items.forEach((item, i) => {
    if (item === "web" || (typeof item === "object" && "web" in item)) {
      ctx.addIssue({ code: "custom", path: [i], message: 'is now two tools: search, to search the web, and fetch, to read pages; fetch can take a list of sites, e.g. fetch: ["nodejs.org"]' });
      return;
    }
    const name = typeof item === "string" ? item : "shell" in item ? "shell" : "fetch";
    if (seen.has(name)) ctx.addIssue({ code: "custom", path: [i], message: `${name} is listed twice` });
    seen.add(name);
    if (typeof item === "string") result[item] = true;
    else if ("shell" in item) result.shell = item.shell;
    else result.fetch = item.fetch;
  });
  return result;
});

/**
 * A file to read: ends in .md, and has no spaces or starts like a path, such as
 * ./docs/AGENTS.md or "../My Docs/AGENTS.md". Anything else is text, such as
 * "Keep the plan in docs/plan.md".
 */
export function isInstructionFile(written: string): boolean {
  const trimmed = written.trim();
  return /\.md$/i.test(trimmed) && (!/\s/.test(trimmed) || /^(\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(trimmed));
}

/**
 * Text, or a list of texts and files, in order:
 *   instructions:
 *     - ./AGENTS.md
 *     - Run the linter before you finish.
 */
// Each item is checked by itself, so an error says which one.
const instructions = z.union([text, z.array(z.unknown())], { error: "must be text, or a list of texts and files" }).transform((value, ctx): Instruction[] => {
  const one = typeof value === "string";
  return (one ? [value] : value).flatMap((written, i): Instruction[] => {
    const result = text.safeParse(written);
    if (!result.success) {
      const message = typeof written === "string" ? "is empty" : "must be text, or a path ending in .md";
      ctx.addIssue({ code: "custom", path: one ? [] : [i], message });
      return [];
    }
    return [isInstructionFile(result.data) ? { file: result.data } : { text: result.data }];
  });
});

const inlineAgent = z.strictObject({
  runner: vendorName.optional(),
  model: text,
  tools,
  skills: z.array(lookupName).default([]),
  instructions,
});

/** `use` looked an agent up in a vendor's folder: say what replaced it, rather than every field it lacks. */
const agent = z.unknown().transform((value, ctx): z.output<typeof inlineAgent> => {
  if (typeof value === "object" && value !== null && "use" in value) {
    ctx.addIssue({ code: "custom", message: "use: is gone: define the agent here, with model, tools and instructions" });
    return z.NEVER;
  }
  const result = inlineAgent.safeParse(value);
  if (result.success) return result.data;
  for (const issue of result.error.issues) ctx.addIssue({ ...issue } as Parameters<typeof ctx.addIssue>[0]);
  return z.NEVER;
});

const gate = z.discriminatedUnion(
  "type",
  [
    z.strictObject({ type: z.literal("check"), command: text }),
    z.strictObject({ type: z.literal("review"), agent: vendorName, prompt: text }),
    z.strictObject({ type: z.literal("approval") }),
  ],
  { error: "must be check, review or approval" },
);

const step = z.strictObject({
  id: slug,
  agent: vendorName,
  prompt: text,
  // It used to be allowed here, so say where it went.
  maxRounds: z.never("goes in guardrails, for all steps").optional(),
  gates: z.array(gate).default([]),
});

// Required, every one: a goal can't run without limits its author chose.
const guardrails = z.strictObject({ maxRounds: limit, maxTokens: limit, maxMinutes: limit });

const file = z.strictObject({
  apiVersion: z.literal("goals/v1alpha1"),
  kind: z.literal("Goal", "must be Goal"),
  metadata: z.strictObject({ name: slug }),
  objective: text,
  instructions: instructions.default([]),
  workspace,
  // For every agent that doesn't name its own.
  runner: vendorName.optional(),
  plugins: z.array(text).default([]),
  agents: z.record(vendorName, agent).default({}),
  steps: z.array(step).min(1, "needs at least one step"),
  guardrails,
});

/** For the files a goal can be built from, so they follow the same rules. */
export const partsV1alpha1 = { text, vendorName, gitRef, agent, inlineAgent, instructions, step, guardrails };

/** Where a step or review first names this agent. */
function firstUse(steps: { agent: string; gates: { type: string; agent?: string }[] }[], name: string): PropertyKey[] {
  for (const [i, step] of steps.entries()) {
    if (step.agent === name) return ["steps", i, "agent"];
    const j = step.gates.findIndex((g) => g.type === "review" && g.agent === name);
    if (j !== -1) return ["steps", i, "gates", j, "agent"];
  }
  return ["agents", name];
}

/** Checks a file's data and turns it into a Goal. */
export const goalV1alpha1 = file.transform((f, ctx): Goal => {
  const ids = new Set<string>();
  f.steps.forEach((s, i) => {
    if (ids.has(s.id)) ctx.addIssue({ code: "custom", path: ["steps", i, "id"], message: `"${s.id}" is already used by another step` });
    ids.add(s.id);
  });

  const used = new Set(f.steps.flatMap((s) => [s.agent, ...s.gates.flatMap((g) => (g.type === "review" ? [g.agent] : []))]));
  // Either way round, it's most likely a misspelling.
  for (const name of Object.keys(f.agents)) {
    if (!used.has(name)) ctx.addIssue({ code: "custom", path: ["agents", name], message: "isn't used by any step or review" });
  }

  const agents: Record<string, Agent> = {};
  for (const name of used) {
    const entry = Object.hasOwn(f.agents, name) ? f.agents[name] : undefined;
    const runner = entry?.runner ?? f.runner;
    if (!entry) ctx.addIssue({ code: "custom", path: firstUse(f.steps, name), message: `"${name}" isn't in the goal's agents: define it there` });
    else if (!runner) ctx.addIssue({ code: "custom", path: ["agents", name], message: "needs a runner: set one here, or at the top of the file" });
    else agents[name] = { ...entry, runner };
  }

  return {
    name: f.metadata.name,
    objective: f.objective,
    instructions: f.instructions,
    plugins: f.plugins,
    workspace: f.workspace,
    agents,
    steps: f.steps.map(({ maxRounds: _, ...s }) => s),
    guardrails: f.guardrails,
  };
});
