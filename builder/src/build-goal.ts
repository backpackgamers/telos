// A project, agents, a loop, a name and an objective → the text of a goal file
// that needs none of them. Only reads: the caller decides where the goal is saved.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NO_RUNNER, parseFile, parseGoal, type FileResult } from "@telos/engine";
import { Document, isMap, isScalar } from "yaml";
import type { z } from "zod";
import { AGENT, AGENTS, LOOP, PROJECT, type AgentFile, type AgentsFile, type LoopFile, type ProjectFile } from "./sources.ts";

/** Every path is absolute. */
export interface BuildOptions {
  project: string;
  /** Optional: a loop can use only agents from the repo or a plugin. */
  agents?: string;
  loop: string;
  /** Also names the branch: goals/<name>. */
  name: string;
  /** Its text, or a text file with it. */
  objective: string | { file: string };
  /** The folder the goal will be saved in: its relative paths start there. */
  goalDir: string;
  /** The runner when no file names one, e.g. from the user's settings. The goal says it either way. */
  defaultRunner?: string;
}

export interface BuildError {
  /** The source file it's in. Missing when it's about the name or the objective. */
  file?: string;
  /** From 1. Missing when it's about the whole file. */
  line?: number;
  /** e.g. `steps[0].prompt`. Empty when it's about the whole file. */
  path: string;
  message: string;
  /** Nothing named a runner, so a default would have fixed it. */
  noRunner?: true;
}

/** `sources` are the files it was built from. */
export type BuildResult = { ok: true; text: string; sources: string[] } | { ok: false; errors: BuildError[] };

type Source<T> = { file: string; data: T; errorAt: Extract<FileResult<unknown>, { ok: true }>["errorAt"] };

export async function buildGoal(options: BuildOptions): Promise<BuildResult> {
  const objectiveFile = typeof options.objective === "string" ? undefined : options.objective.file;
  const { project: projectFile, agents: agentsFile, loop: loopFile, name, goalDir } = options;
  for (const [key, value] of Object.entries({ project: projectFile, agents: agentsFile, loop: loopFile, objective: objectiveFile, goalDir })) {
    if (value !== undefined && !path.isAbsolute(value)) throw new Error(`${key} must be an absolute path: ${value}`);
  }
  const errors: BuildError[] = [];

  const readText = async (file: string): Promise<string | undefined> => {
    try {
      return await readFile(file, "utf8");
    } catch (err) {
      errors.push({ file, path: "", message: `couldn't read it: ${err instanceof Error ? err.message : String(err)}` });
      return undefined;
    }
  };
  const read = async <T>(file: string, versions: ReadonlyMap<unknown, z.ZodType>): Promise<Source<T> | undefined> => {
    const text = await readText(file);
    if (text === undefined) return undefined;
    const result = parseFile(text, versions);
    if (result.ok) return { file, data: result.data as T, errorAt: result.errorAt };
    // In the wrong kind of file, everything else is wrong too.
    const kind = result.errors.filter((e) => e.path === "kind");
    errors.push(...(kind.length > 0 ? kind : result.errors).map((e) => ({ file, ...e })));
    return undefined;
  };

  const objective = typeof options.objective === "string" ? options.objective : await readText(options.objective.file);
  const project = await read<ProjectFile>(projectFile, PROJECT);
  const agents = agentsFile !== undefined ? await read<AgentsFile>(agentsFile, AGENTS) : undefined;
  const loop = await read<LoopFile>(loopFile, LOOP);
  if (errors.length > 0 || !project || !loop || objective === undefined) return { ok: false, errors };
  const projectDir = path.dirname(project.file);

  const vars = project.data.vars ?? {};
  /** A copy with each ${name} replaced. `at` is where it is in its file. */
  const fill = <T>(source: Source<unknown>, value: T, at: PropertyKey[]): T => {
    if (typeof value === "string") {
      return value.replace(/(\$?)\$\{([^}]*)\}/g, (match, escape: string, key: string) => {
        if (escape) return match.slice(1);
        if (Object.hasOwn(vars, key)) return vars[key]!;
        errors.push({ file: source.file, ...source.errorAt(at, `\${${key}} isn't in the project's vars; for a plain \${${key}}, write $\${${key}}`) });
        return match;
      }) as T;
    }
    if (Array.isArray(value)) return value.map((item, i) => fill(source, item, [...at, i])) as T;
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(source, item, [...at, key])])) as T;
    }
    return value;
  };

  const steps = fill(loop, loop.data.steps, ["steps"]);
  // Only the ones the loop uses. The rest are in the repo or a plugin, where the engine looks.
  const used = new Set(steps.flatMap((s) => [s.agent, ...(s.gates ?? []).flatMap((g) => (g.type === "review" ? [g.agent] : []))]));
  const goalAgents = agents && Object.entries(agents.data.agents).filter(([agent]) => used.has(agent));

  /** The same place, from the goal's folder. `dir` is where the file that says it is. */
  const move = (written: string, dir = projectDir) => {
    if (path.isAbsolute(written)) return written;
    const moved = path.relative(goalDir, path.resolve(dir, written)).replaceAll(path.sep, "/");
    // Still absolute when it's on another drive.
    return moved === "" ? "." : moved.startsWith("../") || moved === ".." || path.isAbsolute(moved) ? moved : `./${moved}`;
  };

  const { workspace, instructionFiles, plugins, guardrails } = project.data;
  const runner = agents?.data.runner ?? options.defaultRunner;

  // Each agent the loop uses, as the goal gets it. One from an agent file is copied in,
  // and each agent file is read once, however many roles it plays.
  const agentFiles = new Map<string, { source: Source<AgentFile>; runner: string; fields: object } | undefined>();
  const fromFile = new Map<string, string>(); // role → its agent file
  const goalAgentEntries: [string, unknown][] = [];
  for (const [key, written] of agents ? (goalAgents ?? []) : []) {
    if (!(typeof written === "object" && written !== null && "file" in written)) {
      goalAgentEntries.push([key, fill(agents!, written, ["agents", key])]);
      continue;
    }
    const { file: relative, model } = written as { file: string; model?: string };
    const file = path.resolve(path.dirname(agents!.file), relative);
    if (!agentFiles.has(file)) {
      const source = await read<AgentFile>(file, AGENT);
      const { apiVersion: _, kind: __, runner: own, ...fields } = source?.data ?? {};
      const agentRunner = own ?? runner;
      if (source && !agentRunner) errors.push({ file, ...source.errorAt([], `needs a runner: set one here, at the top of the agents file, or ${A_DEFAULT}`), noRunner: true });
      agentFiles.set(file, source && agentRunner ? { source, runner: agentRunner, fields: fill(source, fields, []) } : undefined);
    }
    const found = agentFiles.get(file);
    if (!found) continue;
    fromFile.set(key, file);
    goalAgentEntries.push([
      key,
      {
        // Only when it isn't the goal's.
        ...(found.runner !== runner && { runner: found.runner }),
        ...found.fields,
        ...(model !== undefined && { model: fill(agents!, model, ["agents", key, "model"]) }),
      },
    ]);
  }

  const { path: workspacePath, isolation, ...rest } = workspace;
  const allPlugins = [
    ...(plugins ?? []).map((written) => move(written)),
    ...(agents?.data.plugins ?? []).map((written) => move(written, path.dirname(agents!.file))),
    // Both files can list the same one. path.relative knows that Windows ignores case.
  ].filter((plugin, i, all) => all.findIndex((p) => path.relative(path.resolve(goalDir, p), path.resolve(goalDir, plugin)) === "") === i);
  const goal = {
    apiVersion: "goals/v1alpha1",
    kind: "Goal",
    metadata: { name },
    // A block (|) can't hold a \r, so Windows line endings would make it one long quoted line.
    objective: objective.replace(/\r\n?/g, "\n").trim(),
    ...(instructionFiles?.length && { instructionFiles: instructionFiles.map((written) => move(written)) }),
    workspace: { path: move(workspacePath), isolation, ...(isolation === "worktree" && { branch: `goals/${name}` }), ...rest },
    ...(runner && { runner }),
    ...(allPlugins.length > 0 && { plugins: allPlugins }),
    ...(goalAgentEntries.length > 0 && { agents: Object.fromEntries(goalAgentEntries) }),
    steps,
    guardrails,
  };
  if (errors.length > 0) return { ok: false, errors };

  const sources = [project.file, ...(agents ? [agents.file] : []), ...new Set(fromFile.values()), loop.file, ...(objectiveFile !== undefined ? [objectiveFile] : [])];
  const text = print(goal, sources.map((file) => path.basename(file)));

  // What can only be wrong now: the name, the objective, or how the parts fit together.
  const parsed = parseGoal(text);
  if (parsed.ok) return { ok: true, text, sources };
  return {
    ok: false,
    errors: parsed.errors.flatMap(({ path: at, message }): BuildError | BuildError[] => {
      // It comes from the name, which has the same mistake.
      if (at === "workspace.branch") return [];
      if (at === "metadata.name") return { path: "name", message };
      if (at === "objective") return { ...(objectiveFile !== undefined && { file: objectiveFile }), path: at, message };
      const role = /^agents\.([^.[]+)/.exec(at)?.[1];
      const file = at.startsWith("steps") ? loop.file : role && fromFile.has(role) ? fromFile.get(role)! : at.startsWith("agents") && agents ? agents.file : project.file;
      // The goal's runner comes from the agents file. Only a step names this agent, so point at its line.
      if (message === NO_RUNNER) {
        const keys = at.split(/[.[\]]+/).filter(Boolean).map((key) => (/^\d+$/.test(key) ? Number(key) : key));
        const fix = agents ? `set runner in the agents file, or ${A_DEFAULT}` : `build with an agents file that sets runner, or ${A_DEFAULT}`;
        return { file, ...loop.errorAt(keys, `isn't in the agents file, and there's no runner to look for it with: ${fix}`), noRunner: true };
      }
      if (agents && /^agents\.[^.]+$/.test(at) && message.startsWith("needs a runner")) {
        return { file, ...agents.errorAt(["agents", at.slice("agents.".length)], `needs a runner: set one here, at the top of the file, or ${A_DEFAULT}`), noRunner: true };
      }
      return { file, path: at, message };
    }),
  };
}

const A_DEFAULT = "a default runner";

function print(goal: object, sources: string[]): string {
  const doc = new Document(goal, { aliasDuplicateObjects: false });
  doc.commentBefore = ` Built from ${sources.join(", ")}.\n Edit it as you like: later changes to those files don't reach it.`;
  if (isMap(doc.contents)) {
    for (const { key } of doc.contents.items) {
      if (isScalar(key) && !["apiVersion", "kind", "metadata"].includes(String(key.value))) key.spaceBefore = true;
    }
  }
  return doc.toString({ lineWidth: 0 });
}
