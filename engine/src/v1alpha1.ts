// The goals/v1alpha1 file format, and how it becomes a Goal.
// docs/templates/goal.yaml shows every field.
import { z } from "zod";
import type { Agent, Goal, Guardrails, Tools } from "./goal.ts";

const text = z.string().trim().min(1, "is empty");
const limit = z.int("must be a whole number").min(1, "must be at least 1");
const usd = z.number("must be a number").positive("must be more than 0");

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

const EMPTY = "is an empty list: name at least one, or give the tool without a list to allow any";

const tool = z.union(
  [
    z.enum(["read", "write", "shell", "search", "fetch", "skills"]),
    // What write was called at first.
    z.literal("edit"),
    z.strictObject({ shell: z.array(text).min(1, EMPTY) }),
    z.strictObject({ fetch: z.array(text).min(1, EMPTY) }),
    // It used to be one tool, so say what it became.
    z.literal("web"),
    z.strictObject({ web: z.unknown() }),
  ],
  { error: "must be read, write, shell, search, fetch or skills; shell and fetch can take a list, e.g. shell: [\"pnpm *\"]" },
);

const tools = z.array(tool).transform((items, ctx): Tools => {
  const result: Tools = { read: false, write: false, shell: false, search: false, fetch: false, skills: false };
  const seen = new Set<string>();
  items.forEach((item, i) => {
    if (item === "web" || (typeof item === "object" && "web" in item)) {
      ctx.addIssue({ code: "custom", path: [i], message: 'is now two tools: search, to search the web, and fetch, to read pages; fetch can take a list of sites, e.g. fetch: ["nodejs.org"]' });
      return;
    }
    const name = item === "edit" ? "write" : typeof item === "string" ? item : "shell" in item ? "shell" : "fetch";
    if (seen.has(name)) ctx.addIssue({ code: "custom", path: [i], message: `${name} is listed twice` });
    seen.add(name);
    if (typeof item === "string") result[item === "edit" ? "write" : item] = true;
    else if ("shell" in item) result.shell = item.shell;
    else result.fetch = item.fetch;
  });
  return result;
});

/**
 * Text, or a list of them, in order. Each that names a file is that file's text,
 * which resolveGoal finds:
 *   instructions:
 *     - ./AGENTS.md
 *     - Run the linter before you finish.
 */
// Each item is checked by itself, so an error says which one.
const instructions = z.union([text, z.array(z.unknown())], { error: "must be text, or a list of texts" }).transform((value, ctx): string[] => {
  const one = typeof value === "string";
  return (one ? [value] : value).flatMap((written, i): string[] => {
    const result = text.safeParse(written);
    if (result.success) return [result.data];
    ctx.addIssue({ code: "custom", path: one ? [] : [i], message: typeof written === "string" ? "is empty" : "must be text, or a file's path" });
    return [];
  });
});

const inlineAgent = z.strictObject({
  /** Who it is, such as the agent file it came from. Steps name it by its key, its role. */
  name: text.optional(),
  runner: vendorName,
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
  interactive: z.boolean().optional(),
  // It used to be allowed here, so say where it went.
  maxRounds: z.never("goes in guardrails, for all steps").optional(),
  gates: z.array(gate).default([]),
});

// A limit that's left out is no limit. With every line commented out, YAML reads it as null.
const guardrails = z
  .strictObject({ maxRounds: limit.optional(), maxTokens: limit.optional(), maxMinutes: limit.optional(), maxCostUsd: usd.optional(), requireFeatureBranch: z.unknown().optional() })
  .nullish()
  // It did something once, and old files still have it.
  .transform((given): Guardrails => {
    const { requireFeatureBranch: _, ...limits } = given ?? {};
    return limits;
  });

const file = z.strictObject({
  apiVersion: z.literal("goals/v1alpha1"),
  kind: z.literal("Goal", "must be Goal"),
  metadata: z.strictObject({ name: slug }),
  objective: text,
  instructions: instructions.default([]),
  workspace,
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
    if (!entry) ctx.addIssue({ code: "custom", path: firstUse(f.steps, name), message: `"${name}" isn't in the goal's agents: define it there` });
    else agents[name] = entry;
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
