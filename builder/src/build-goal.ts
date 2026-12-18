// A project, agents, a loop, a name and an objective → the text of a goal file
// that needs none of them. Only reads: the caller decides where the goal is saved.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseFile, parseGoal, type FileResult } from "@telos/engine";
import { Document, isMap, isScalar } from "yaml";
import type { z } from "zod";
import { AGENTS, LOOP, PROJECT, type AgentsFile, type LoopFile, type ProjectFile } from "./sources.ts";

/** Every path is absolute. */
export interface BuildOptions {
  project: string;
  /** Instead of the project's own. */
  agents?: string;
  /** Instead of the project's own. */
  loop?: string;
  /** Also names the branch: goals/<name>. */
  name: string;
  /** Its text, or a text file with it. */
  objective: string | { file: string };
  /** The folder the goal will be saved in: its relative paths start there. */
  goalDir: string;
}

export interface BuildError {
  /** The source file it's in. Missing when it's about the name or the objective. */
  file?: string;
  /** From 1. Missing when it's about the whole file. */
  line?: number;
  /** e.g. `steps[0].prompt`. Empty when it's about the whole file. */
  path: string;
  message: string;
}

/** `sources` are the files it was built from. */
export type BuildResult = { ok: true; text: string; sources: string[] } | { ok: false; errors: BuildError[] };

type Source<T> = { file: string; data: T; errorAt: Extract<FileResult<unknown>, { ok: true }>["errorAt"] };

export async function buildGoal(options: BuildOptions): Promise<BuildResult> {
  const objectiveFile = typeof options.objective === "string" ? undefined : options.objective.file;
  const { project: projectFile, agents: otherAgents, loop: otherLoop, name, goalDir } = options;
  for (const [key, value] of Object.entries({ project: projectFile, agents: otherAgents, loop: otherLoop, objective: objectiveFile, goalDir })) {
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
  if (!project) return { ok: false, errors };
  const projectDir = path.dirname(project.file);

  const agentsFile = otherAgents ?? (project.data.agents && path.resolve(projectDir, project.data.agents));
  const loopFile = otherLoop ?? (project.data.loop && path.resolve(projectDir, project.data.loop));
  const agents = agentsFile ? await read<AgentsFile>(agentsFile, AGENTS) : undefined;
  const loop = loopFile ? await read<LoopFile>(loopFile, LOOP) : undefined;
  if (!loopFile) errors.push({ file: project.file, path: "loop", message: "isn't set; set it, or choose a loop when building" });
  if (errors.length > 0 || !loop || objective === undefined) return { ok: false, errors };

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

  const { workspace, runner, instructionFiles, plugins, guardrails } = project.data;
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
    runner,
    ...(allPlugins.length > 0 && { plugins: allPlugins }),
    ...(agents && goalAgents?.length && { agents: Object.fromEntries(goalAgents.map(([key, agent]) => [key, fill(agents, agent, ["agents", key])])) }),
    steps,
    guardrails,
  };
  if (errors.length > 0) return { ok: false, errors };

  const sources = [project.file, ...(agents && (goalAgents?.length || agents.data.plugins?.length) ? [agents.file] : []), loop.file, ...(objectiveFile !== undefined ? [objectiveFile] : [])];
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
      const file = at.startsWith("steps") ? loop.file : at.startsWith("agents") && agents ? agents.file : project.file;
      return { file, path: at, message };
    }),
  };
}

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
