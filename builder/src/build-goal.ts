// A project, agents, a loop, a name and an objective → the text of a goal file
// that needs none of them. Each is a file or its text. Only reads: the caller decides
// where the goal is saved.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { loadPlugin, parseFile, parseGoal, type FileResult } from "@telos/engine";
import { Document, isMap, isScalar } from "yaml";
import type { z } from "zod";
import { AGENT, AGENTS, LOOP, PROJECT, type AgentFile, type AgentsFile, type LoopFile, type ProjectFile } from "./sources.ts";

/**
 * A file, or its text. Paths written in it start from its folder: `dir` for text, which
 * can leave it out when it has none. `name` is what errors call text; it defaults to the
 * part's key, except for the objective. Every path is absolute.
 */
export type Part = { file: string } | { text: string; dir?: string; name?: string };

/** Every path is absolute. */
export interface BuildOptions {
  project: Part;
  /** Every agent the loop names. An agent here can be `from:` the library. */
  agents: Part;
  /** Or `{ library: "<name>" }`: `loops/<name>.yaml` in the library. */
  loop: Part | { library: string };
  /** Also names the branch: goals/<name>. */
  name: string;
  /** Any text, such as Markdown. Nothing in it is read as a path. */
  objective: Part;
  /** The folder the goal will be saved in: its relative paths start there. */
  goalDir: string;
  /** The runner when no file names one, e.g. from the user's settings. The goal says it either way. */
  defaultRunner?: string;
  /**
   * A folder with agents/, loops/ and skills/, where plain names are looked up. One with
   * skills/ is added to every goal's plugins. A folder that isn't there is an empty library.
   */
  library?: string;
}

/** A plain name, such as `build-and-review`, means the library's. Anything else is a path. */
export function isLibraryName(written: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(written);
}

export interface BuildError {
  /** The file it's in, or the name of a part given as text. Missing when it's about the name, or an objective with neither. */
  file?: string;
  /** From 1. Missing when it's about the whole file. */
  line?: number;
  /** e.g. `steps[0].prompt`. Empty when it's about the whole file. */
  path: string;
  message: string;
  /** Nothing named a runner, so a default would have fixed it. */
  noRunner?: true;
}

/** `sources` are the files it was built from: parts given as text aren't among them. */
export type BuildResult = { ok: true; text: string; sources: string[] } | { ok: false; errors: BuildError[] };

/** A part, read. `label` is what errors say it's in. */
type Text = { label: string | undefined; file?: string; dir?: string; text: string };
type Source<T> = Text & { label: string; data: T; errorAt: Extract<FileResult<unknown>, { ok: true }>["errorAt"] };

/** As the goal's header says it: a file's name, or a text part's. */
const shortName = (part: { label: string; file?: string }) => (part.file !== undefined ? path.basename(part.file) : part.label);

export async function buildGoal(options: BuildOptions): Promise<BuildResult> {
  const { name, goalDir } = options;
  const { library } = options;
  const parts = { project: options.project, agents: options.agents, loop: options.loop, objective: options.objective };
  for (const [key, part] of Object.entries(parts)) {
    if ("library" in part) continue;
    const [field, value] = "file" in part ? ["", part.file] : [".dir", part.dir];
    if (value !== undefined && !path.isAbsolute(value)) throw new Error(`${key}${field} must be an absolute path: ${value}`);
  }
  for (const [key, value] of Object.entries({ goalDir, library })) {
    if (value !== undefined && !path.isAbsolute(value)) throw new Error(`${key} must be an absolute path: ${value}`);
  }
  const errors: BuildError[] = [];

  /** `missing` is the error when a file isn't there. */
  const load = async (part: Part, label: string | undefined, missing?: () => BuildError): Promise<Text | undefined> => {
    if (!("file" in part)) return { label: part.name ?? label, ...(part.dir !== undefined && { dir: part.dir }), text: part.text };
    const { file } = part;
    try {
      return { label: file, file, dir: path.dirname(file), text: await readFile(file, "utf8") };
    } catch (err) {
      const notThere = (err as NodeJS.ErrnoException).code === "ENOENT";
      errors.push(notThere && missing ? missing() : { file, path: "", message: `couldn't read it: ${err instanceof Error ? err.message : String(err)}` });
      return undefined;
    }
  };
  const read = async <T>(part: Part, label: string, versions: ReadonlyMap<unknown, z.ZodType>, missing?: () => BuildError): Promise<Source<T> | undefined> => {
    const loaded = await load(part, label, missing);
    if (loaded === undefined) return undefined;
    const source = { ...loaded, label: loaded.label ?? label };
    const result = parseFile(source.text, versions);
    if (result.ok) return { ...source, data: result.data as T, errorAt: result.errorAt };
    // In the wrong kind of file, everything else is wrong too.
    const kind = result.errors.filter((e) => e.path === "kind");
    errors.push(...(kind.length > 0 ? kind : result.errors).map((e) => ({ file: source.label, ...e })));
    return undefined;
  };

  /** The library's file for a plain name, or an error at `at` that says why there's none. */
  const inLibrary = (kind: "agents" | "loops", written: string, at: () => Omit<BuildError, "message">) => {
    const what = kind === "agents" ? "agent" : "loop";
    if (library === undefined) return { error: { ...at(), message: `"${written}" is a name, so it's looked up in the library, but there's none: give a path, such as ./${written}.yaml` } };
    const file = path.join(library, kind, `${written}.yaml`);
    return { file, missing: () => ({ ...at(), message: `the library has no ${what} "${written}" (no ${file})` }) };
  };
  const loopPart = async (): Promise<Source<LoopFile> | undefined> => {
    if (!("library" in parts.loop)) return read<LoopFile>(parts.loop, "loop", LOOP);
    const found = inLibrary("loops", parts.loop.library, () => ({ path: "loop" }));
    if (found.error) return void errors.push(found.error);
    return read<LoopFile>({ file: found.file }, found.file, LOOP, found.missing);
  };

  const objectivePart = await load(parts.objective, undefined);
  const project = await read<ProjectFile>(parts.project, "project", PROJECT);
  const agents = await read<AgentsFile>(parts.agents, "agents", AGENTS);
  const loop = await loopPart();
  const librarySkills = await skillsOf(library);
  if (errors.length > 0 || !project || !agents || !loop || objectivePart === undefined) return { ok: false, errors };
  const objective = objectivePart.text;
  const objectiveAt = objectivePart.label !== undefined ? { file: objectivePart.label } : {};

  const vars = project.data.vars ?? {};
  /** A copy with each ${name} replaced. `at` is where it is in its file. */
  const fill = <T>(source: Source<unknown>, value: T, at: PropertyKey[]): T => {
    if (typeof value === "string") {
      return value.replace(/(\$?)\$\{([^}]*)\}/g, (match, escape: string, key: string) => {
        if (escape) return match.slice(1);
        if (Object.hasOwn(vars, key)) return vars[key]!;
        errors.push({ file: source.label, ...source.errorAt(at, `\${${key}} isn't in the project's vars; for a plain \${${key}}, write $\${${key}}`) });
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
  // Only the ones the loop uses, and each of those must be there.
  const used = new Set(steps.flatMap((s) => [s.agent, ...(s.gates ?? []).flatMap((g) => (g.type === "review" ? [g.agent] : []))]));
  const goalAgents = Object.entries(agents.data.agents).filter(([agent]) => used.has(agent));
  const missing = new Set<string>();
  steps.forEach((s, i) => {
    const named: [string, PropertyKey[]][] = [[s.agent, ["steps", i, "agent"]]];
    (s.gates ?? []).forEach((g, j) => g.type === "review" && named.push([g.agent, ["steps", i, "gates", j, "agent"]]));
    for (const [agent, at] of named) {
      if (Object.hasOwn(agents.data.agents, agent) || missing.has(agent)) continue;
      missing.add(agent);
      errors.push({ file: loop.label, ...loop.errorAt(at, `"${agent}" isn't in the agents file (${shortName(agents)}): add it there`) });
    }
  });

  /** Where a path written at `at` in `source` is, or undefined when it can't be told. */
  const locate = (source: Source<unknown>, written: string, at: PropertyKey[]): string | undefined => {
    if (path.isAbsolute(written)) return written;
    if (source.dir !== undefined) return path.resolve(source.dir, written);
    errors.push({ file: source.label, ...source.errorAt(at, `is relative, but ${source.label} is text with no dir for it to start from: make it absolute, or give the part a dir`) });
    return undefined;
  };
  /** The same place, from the goal's folder. */
  const move = (source: Source<unknown>, written: string, at: PropertyKey[]) => {
    if (path.isAbsolute(written)) return written;
    const located = locate(source, written, at);
    if (located === undefined) return written;
    const moved = path.relative(goalDir, located).replaceAll(path.sep, "/");
    // Still absolute when it's on another drive.
    return moved === "" ? "." : moved.startsWith("../") || moved === ".." || path.isAbsolute(moved) ? moved : `./${moved}`;
  };

  /** Instructions as written, with each file's path from the goal's folder. */
  // As the engine tells them apart: one that names a file is that file, and one that
  // ends in .md is meant to be, so the engine reports it if it's missing.
  const moveInstructions = async (source: Source<unknown>, written: unknown, at: PropertyKey[]): Promise<unknown> => {
    const moved = async (item: unknown, itemAt: PropertyKey[]) => {
      if (typeof item !== "string" || item.includes("\n") || path.isAbsolute(item)) return item;
      const meantAsFile = /\.md$/i.test(item);
      if (source.dir === undefined) return meantAsFile ? move(source, item, itemAt) : item;
      return meantAsFile || (await stat(path.resolve(source.dir, item)).then((s) => s.isFile(), () => false)) ? move(source, item, itemAt) : item;
    };
    return Array.isArray(written) ? Promise.all(written.map((item: unknown, i) => moved(item, [...at, i]))) : moved(written, at);
  };
  /** An agent's fields as written, with its instructions' files from the goal's folder. */
  const moveAgent = async <T>(source: Source<unknown>, fields: T, at: PropertyKey[]): Promise<T> =>
    typeof fields === "object" && fields !== null && "instructions" in fields
      ? { ...fields, instructions: await moveInstructions(source, fields.instructions, [...at, "instructions"]) }
      : fields;

  const { workspace, instructions, plugins, guardrails } = project.data;
  const runner = agents.data.runner ?? options.defaultRunner;

  // Each agent the loop uses, as the goal gets it. One from an agent file is copied in,
  // and each agent file is read once, however many roles it plays.
  const agentFiles = new Map<string, { source: Source<AgentFile>; runner: string; fields: object } | undefined>();
  const fromFile = new Map<string, string>(); // role → its agent file
  const goalAgentEntries: [string, unknown][] = [];
  for (const [key, written] of goalAgents) {
    if (typeof written !== "string") {
      goalAgentEntries.push([key, await moveAgent(agents, fill(agents, written, ["agents", key]), ["agents", key])]);
      continue;
    }
    const from = written;
    const at = ["agents", key];
    let file: string | undefined;
    let missingFile: (() => BuildError) | undefined;
    const fromLibrary = isLibraryName(from);
    if (fromLibrary) {
      const found = inLibrary("agents", from, () => ({ file: agents.label, ...agents.errorAt(at, "") }));
      if (found.error) errors.push(found.error);
      ({ file, missing: missingFile } = found);
    } else {
      file = locate(agents, from, at);
    }
    if (file === undefined) continue;
    if (!agentFiles.has(file)) {
      const source = await read<AgentFile>({ file }, file, AGENT, missingFile);
      const { apiVersion: _, kind: __, runner: own, ...fields } = source?.data ?? {};
      const agentRunner = own ?? runner;
      if (source && !agentRunner) errors.push({ file, ...source.errorAt([], `needs a runner: set one here, at the top of the agents file, or ${A_DEFAULT}`), noRunner: true });
      const filled = source && agentRunner ? fill(source, fields as Record<string, unknown>, []) : undefined;
      // A library agent's plain skill names are the library's skills, when it has them.
      if (filled && fromLibrary && librarySkills && Array.isArray(filled.skills)) {
        const { prefix, names } = librarySkills;
        filled.skills = filled.skills.map((skill: unknown) => (typeof skill === "string" && names.has(skill) ? `${prefix}:${skill}` : skill));
      }
      agentFiles.set(file, source && agentRunner && filled ? { source, runner: agentRunner, fields: await moveAgent(source, filled, []) } : undefined);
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
      },
    ]);
  }

  // The library is a plugin only of goals whose agents use its skills.
  const prefix = librarySkills && `${librarySkills.prefix}:`;
  const libraryUsed =
    prefix !== undefined &&
    goalAgentEntries.some(([, agent]) => {
      const skills = (agent as { skills?: unknown }).skills;
      return Array.isArray(skills) && skills.some((skill) => typeof skill === "string" && skill.startsWith(prefix));
    });
  if (libraryUsed && librarySkills?.error) errors.push({ file: library!, path: "", message: `the library can't be used for its skills: it ${librarySkills.error}` });

  const { path: workspacePath, isolation, ...rest } = workspace;
  const allPlugins = [
    ...(plugins ?? []).map((written, i) => move(project, written, ["plugins", i])),
    ...(agents.data.plugins ?? []).map((written, i) => move(agents, written, ["plugins", i])),
    ...(libraryUsed ? [library!] : []),
    // Both files can list the same one. path.relative knows that Windows ignores case.
  ].filter((plugin, i, all) => all.findIndex((p) => path.relative(path.resolve(goalDir, p), path.resolve(goalDir, plugin)) === "") === i);
  const goal = {
    apiVersion: "goals/v1alpha1",
    kind: "Goal",
    metadata: { name },
    // A block (|) can't hold a \r, so Windows line endings would make it one long quoted line.
    objective: objective.replace(/\r\n?/g, "\n").trim(),
    ...(instructions !== undefined && { instructions: await moveInstructions(project, fill(project, instructions, ["instructions"]), ["instructions"]) }),
    workspace: { path: move(project, workspacePath, ["workspace", "path"]), isolation, ...(isolation === "worktree" && { branch: `goals/${name}` }), ...rest },
    ...(runner && { runner }),
    ...(allPlugins.length > 0 && { plugins: allPlugins }),
    ...(goalAgentEntries.length > 0 && { agents: Object.fromEntries(goalAgentEntries) }),
    steps,
    guardrails,
  };
  if (errors.length > 0) return { ok: false, errors };

  const agentSources = [...new Set(fromFile.values())].map((file) => ({ label: file, file }));
  const builtFrom = [project, agents, ...agentSources, loop, ...(objectivePart.label !== undefined ? [{ ...objectivePart, label: objectivePart.label }] : [])];
  const sources = builtFrom.flatMap((part) => (part.file !== undefined ? [part.file] : []));
  const text = print(goal, builtFrom.map(shortName));

  // What can only be wrong now: the name, the objective, or how the parts fit together.
  const parsed = parseGoal(text);
  if (parsed.ok) return { ok: true, text, sources };
  return {
    ok: false,
    errors: parsed.errors.flatMap(({ path: at, message }): BuildError | BuildError[] => {
      // It comes from the name, which has the same mistake.
      if (at === "workspace.branch") return [];
      if (at === "metadata.name") return { path: "name", message };
      if (at === "objective") return { ...objectiveAt, path: at, message };
      const role = /^agents\.([^.[]+)/.exec(at)?.[1];
      const file = at.startsWith("steps") ? loop.label : role && fromFile.has(role) ? fromFile.get(role)! : at.startsWith("agents") ? agents.label : project.label;
      if (/^agents\.[^.]+$/.test(at) && message.startsWith("needs a runner")) {
        return { file, ...agents.errorAt(["agents", at.slice("agents.".length)], `needs a runner: set one here, at the top of the file, or ${A_DEFAULT}`), noRunner: true };
      }
      return { file, path: at, message };
    }),
  };
}

const A_DEFAULT = "a default runner";

/**
 * The library as a plugin: its name, which prefixes its skills, and the skills it has.
 * Undefined when there's no library, or it has no skills. `error` says why the engine
 * couldn't load it, which matters only to a goal that uses it; the prefix is then the
 * folder's name.
 */
async function skillsOf(library: string | undefined): Promise<{ prefix: string; names: Set<string>; error?: string } | undefined> {
  if (library === undefined) return undefined;
  const skillsDir = path.join(library, "skills");
  let entries: string[];
  try {
    entries = await readdir(skillsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw err;
  }
  const names = new Set<string>();
  for (const entry of entries) {
    if (await stat(path.join(skillsDir, entry, "SKILL.md")).then((s) => s.isFile(), () => false)) names.add(entry);
  }
  if (names.size === 0) return undefined;
  try {
    return { prefix: (await loadPlugin(library)).name, names };
  } catch (err) {
    return { prefix: path.basename(library), names, error: err instanceof Error ? err.message : String(err) };
  }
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
