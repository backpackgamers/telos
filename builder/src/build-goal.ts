// A project, agents, a loop, a name and an objective → the text of a goal file
// that needs none of them. Each is a file or its text. Only reads: the caller decides
// where the goal is saved.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { expandHome, findRepoAgent, parseFile, parseGoal, type FileResult } from "@telos/engine";
import { Document, isMap, isScalar } from "yaml";
import type { z } from "zod";
import { AGENTS, LOOP, PROJECT, type AgentsFile, type LoopFile, type ProjectFile } from "./sources.ts";

/**
 * A file, or its text. Paths written in it start from its folder: `dir` for text, which
 * can leave it out when it has none. `name` is what errors call text; it defaults to the
 * part's key, except for the objective. Every path is absolute.
 */
export type Part = { file: string } | { text: string; dir?: string; name?: string };

/** Every path is absolute. */
export interface BuildOptions {
  project: Part;
  /**
   * Every agent the loop names: an agents file, where each is fields or a vendor agent's
   * name. Or each role's agent chosen from agents files, such as a library's teams.
   */
  agents: Part | { roles: Record<string, { file: string; agent: string }> };
  loop: Part;
  /** Also names the branch: goals/<name>. */
  name: string;
  /** Any text, such as Markdown. Nothing in it is read as a path. */
  objective: Part;
  /** The folder the goal will be saved in: its relative paths start there. */
  goalDir: string;
}

/** A role's value that's a plain name, such as `code-reviewer`, is one of the repo's vendor agents. Any other string is a mistake. */
export function isAgentName(written: string): boolean {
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
}

/** One line for an error: where it is, then what's wrong. `showFile` says a file as it should be shown, such as from the working folder. */
export function buildErrorText(error: BuildError, showFile: (file: string) => string = (file) => file): string {
  const at = error.file === undefined ? "" : `${showFile(error.file)}${error.line === undefined ? "" : `:${error.line}`}  `;
  return `${at}${error.path ? `${error.path}: ` : ""}${error.message}`;
}

/**
 * A goal's name from its title, such as `limit-logins` from "Limit logins!", that `taken`
 * says isn't used yet: a number goes on the end until one isn't. It names the goal's
 * branch too, goals/<name>.
 */
export async function goalName(title: string, taken: (name: string) => boolean | Promise<boolean>): Promise<string> {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "goal";
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!(await taken(name))) return name;
  }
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
  const parts = { project: options.project, loop: options.loop, objective: options.objective, ...("roles" in options.agents ? {} : { agents: options.agents }) };
  for (const [key, part] of Object.entries(parts)) {
    const [field, value] = "file" in part ? ["", part.file] : [".dir", part.dir];
    if (value !== undefined && !path.isAbsolute(value)) throw new Error(`${key}${field} must be an absolute path: ${value}`);
  }
  const chosen = "roles" in options.agents ? options.agents.roles : undefined;
  for (const [role, { file }] of Object.entries(chosen ?? {})) {
    if (!path.isAbsolute(file)) throw new Error(`agents.roles.${role}.file must be an absolute path: ${file}`);
  }
  if (!path.isAbsolute(goalDir)) throw new Error(`goalDir must be an absolute path: ${goalDir}`);
  const errors: BuildError[] = [];

  /** `missing` is the error when a file isn't there, if not just that. */
  const load = async (part: Part, label: string | undefined, missing?: () => BuildError): Promise<Text | undefined> => {
    if (!("file" in part)) return { label: part.name ?? label, ...(part.dir !== undefined && { dir: part.dir }), text: part.text };
    const { file } = part;
    try {
      return { label: file, file, dir: path.dirname(file), text: await readFile(file, "utf8") };
    } catch (err) {
      const notThere = (err as NodeJS.ErrnoException).code === "ENOENT";
      const error = notThere ? (missing?.() ?? { file, path: "", message: "isn't there" }) : { file, path: "", message: `couldn't read it: ${err instanceof Error ? err.message : String(err)}` };
      errors.push(error);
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

  const objectivePart = await load(parts.objective, undefined);
  const project = await read<ProjectFile>(parts.project, "project", PROJECT);
  // The agents files, each read once, and where each role's agent is in them.
  const teams: Source<AgentsFile>[] = [];
  const roles = new Map<string, { team: Source<AgentsFile>; key: string }>();
  if (parts.agents) {
    const team = await read<AgentsFile>(parts.agents, "agents", AGENTS);
    if (team) {
      teams.push(team);
      for (const key of Object.keys(team.data.agents)) roles.set(key, { team, key });
    }
  } else {
    const teamFiles = new Map<string, Source<AgentsFile> | undefined>();
    for (const [role, { file, agent }] of Object.entries(chosen!)) {
      const missing = () => ({ file, path: "", message: `isn't there, so it has no agent "${agent}" for ${role}` });
      if (!teamFiles.has(file)) teamFiles.set(file, await read<AgentsFile>({ file }, file, AGENTS, missing));
      const team = teamFiles.get(file);
      if (!team) continue;
      if (!teams.includes(team)) teams.push(team);
      if (Object.hasOwn(team.data.agents, agent)) roles.set(role, { team, key: agent });
      else errors.push({ file, path: "agents", message: `has no agent "${agent}", which was chosen for ${role}` });
    }
  }
  const loop = await read<LoopFile>(parts.loop, "loop", LOOP);
  if (errors.length > 0 || !project || (parts.agents && teams.length === 0) || !loop || objectivePart === undefined) return { ok: false, errors };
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
  const goalAgents = [...roles].filter(([role]) => used.has(role));
  const missing = new Set<string>();
  steps.forEach((s, i) => {
    const named: [string, PropertyKey[]][] = [[s.agent, ["steps", i, "agent"]]];
    (s.gates ?? []).forEach((g, j) => g.type === "review" && named.push([g.agent, ["steps", i, "gates", j, "agent"]]));
    for (const [agent, at] of named) {
      if (roles.has(agent) || missing.has(agent)) continue;
      missing.add(agent);
      const why = parts.agents ? `isn't in the agents file (${shortName(teams[0]!)}): add it there` : "has no agent chosen for it";
      errors.push({ file: loop.label, ...loop.errorAt(at, `"${agent}" ${why}`) });
    }
  });

  /** Where a path written at `at` in `source` is, or undefined when it can't be told. */
  const locate = (source: Source<unknown>, given: string, at: PropertyKey[]): string | undefined => {
    const written = expandHome(given);
    if (path.isAbsolute(written)) return path.normalize(written);
    if (source.dir !== undefined) return path.resolve(source.dir, written);
    errors.push({ file: source.label, ...source.errorAt(at, `is relative, but ${source.label} is text with no dir for it to start from: make it absolute, or give the part a dir`) });
    return undefined;
  };
  /** The same place, from the goal's folder. */
  const move = (source: Source<unknown>, written: string, at: PropertyKey[]) => {
    if (path.isAbsolute(expandHome(written))) return path.normalize(expandHome(written));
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
      if (typeof item !== "string" || item.includes("\n") || path.isAbsolute(expandHome(item))) return item;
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
  // The repo, for its vendor agents: as `base` is now, or the folder as it is. When
  // it can't be told, moving the path reports it.
  const written = expandHome(workspace.path);
  const repoRoot = path.isAbsolute(written) ? path.normalize(written) : project.dir !== undefined ? path.resolve(project.dir, written) : undefined;
  const repoRef = workspace.isolation === "worktree" ? workspace.base : undefined;

  // Each agent the loop uses, as the goal gets it. A vendor's agent is copied in, and
  // read once, however many roles it plays.
  const vendorAgents = new Map<string, { fields: object; from: string } | undefined>();
  const fromFile = new Map<string, string>(); // role → the file its agent is from
  const goalAgentEntries: [string, unknown][] = [];
  for (const [role, { team, key }] of goalAgents) {
    const at = ["agents", key];
    const written = team.data.agents[key];
    fromFile.set(role, team.label);
    if (typeof written !== "string") {
      goalAgentEntries.push([role, await moveAgent(team, fill(team, written, at), at)]);
      continue;
    }
    const wrong = (message: string) => void errors.push({ file: team.label, ...team.errorAt(at, message) });
    if (!isAgentName(written)) {
      wrong(`"${written}" isn't an agent's name: define the agent here, or name one of the repo's vendor agents, such as code-reviewer`);
      continue;
    }
    // A vendor's agent in the repo, found as a skill is.
    if (repoRoot === undefined) continue;
    if (!vendorAgents.has(written)) {
      const found = await findRepoAgent(repoRoot, written, repoRef);
      if (!found.ok) found.errors.forEach(wrong);
      vendorAgents.set(written, found.ok ? { fields: { runner: found.runner, ...found.agent }, from: path.join(repoRoot, found.file) } : undefined);
    }
    const found = vendorAgents.get(written);
    if (!found) continue;
    fromFile.set(role, found.from);
    goalAgentEntries.push([role, found.fields]);
  }

  const { path: workspacePath, isolation, ...rest } = workspace;
  const allPlugins = [
    ...(plugins ?? []).map((written, i) => move(project, written, ["plugins", i])),
    ...teams.flatMap((team) => (team.data.plugins ?? []).map((written, i) => move(team, written, ["plugins", i]))),
    // Several files can list the same one. path.relative knows that Windows ignores case.
  ].filter((plugin, i, all) => all.findIndex((p) => path.relative(path.resolve(goalDir, p), path.resolve(goalDir, plugin)) === "") === i);
  const goal = {
    apiVersion: "goals/v1alpha1",
    kind: "Goal",
    metadata: { name },
    // A block (|) can't hold a \r, so Windows line endings would make it one long quoted line.
    objective: objective.replace(/\r\n?/g, "\n").trim(),
    ...(instructions !== undefined && { instructions: await moveInstructions(project, fill(project, instructions, ["instructions"]), ["instructions"]) }),
    workspace: { path: move(project, workspacePath, ["workspace", "path"]), isolation, ...(isolation === "worktree" && { branch: `goals/${name}` }), ...rest },
    ...(allPlugins.length > 0 && { plugins: allPlugins }),
    ...(goalAgentEntries.length > 0 && { agents: Object.fromEntries(goalAgentEntries) }),
    steps,
    guardrails,
  };
  if (errors.length > 0) return { ok: false, errors };

  const teamLabels = new Set(teams.map((team) => team.label));
  const agentSources = [...new Set(fromFile.values())].filter((file) => !teamLabels.has(file)).map((file) => ({ label: file, file }));
  const builtFrom = [project, ...teams, ...agentSources, loop, ...(objectivePart.label !== undefined ? [{ ...objectivePart, label: objectivePart.label }] : [])];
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
      const file = at.startsWith("steps") ? loop.label : role && fromFile.has(role) ? fromFile.get(role)! : at.startsWith("agents") ? teams[0]!.label : project.label;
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
