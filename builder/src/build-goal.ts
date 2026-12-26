// A project, a team, a loop, a name and an objective → the text of a goal file
// that needs none of them. Each is a file or its text. Only reads: the caller decides
// where the goal is saved.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { expandHome, listRepoAgents, parseFile, parseGoal, type FileResult } from "@telos/engine";
import { hasBranch, inspectFolder } from "@telos/git";
import { Document, isMap, isScalar } from "yaml";
import type { z } from "zod";
import { parseAgentFile } from "./agent-file.ts";
import { readLibrary, type LibraryLoop } from "./library.ts";
import { repoOf } from "./repo-of.ts";
import { LOOP, PROJECT, TEAM, type AgentFile, type LoopFile, type ProjectFile, type TeamFile } from "./sources.ts";

/**
 * A file, or its text. Paths written in it start from its folder: `dir` for text, which
 * can leave it out when it has none. `name` is what errors call text; it defaults to the
 * part's key, except for the objective. Every path is absolute.
 */
export type Part = { file: string } | { text: string; dir?: string; name?: string };

/** Every path is absolute. */
export interface BuildOptions {
  project: Part;
  /** An agent for each role the loop names: defined in it, an agent file's path, or the name of one of the repo's. */
  team: Part;
  loop: Part;
  /** Also names the branch: goals/<name>. */
  name: string;
  /** Any text, such as Markdown. Nothing in it is read as a path. */
  objective: Part;
  /** The folder the goal will be saved in: its relative paths start there. */
  goalDir: string;
}

/** A role's value that's a plain name, such as `code-reviewer`, is one of the repo's agents. */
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

/** The branch a goal works on, in a worktree. */
const branchFor = (name: string) => `goals/${name}`;

/**
 * A goal's name from its title, such as `limit-logins` from "Limit logins!", with a number
 * on the end if `used` has it, or the project's repo has its branch.
 */
export async function goalName(title: string, project: { text: string; dir: string }, used: ReadonlySet<string> = new Set()): Promise<string> {
  // One with mistakes is buildGoal's to say.
  const parsed = parseFile(project.text, PROJECT);
  const { root, ref } = parsed.ok ? repoOf({ data: parsed.data as ProjectFile, dir: project.dir }) : {};
  // Nor is it to say that the repo isn't there: starting the goal does.
  const repo = root !== undefined && ref !== undefined && (await inspectFolder(root)).kind === "repo" ? root : undefined;
  const taken = async (name: string) => used.has(name) || (repo !== undefined && (await hasBranch(repo, branchFor(name))));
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
  const parts = { project: options.project, team: options.team, loop: options.loop, objective: options.objective };
  for (const [key, part] of Object.entries(parts)) {
    const [field, value] = "file" in part ? ["", part.file] : [".dir", part.dir];
    if (value !== undefined && !path.isAbsolute(value)) throw new Error(`${key}${field} must be an absolute path: ${value}`);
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
  const read = async <T>(part: Part, label: string, parse: (text: string) => FileResult<unknown>, missing?: () => BuildError): Promise<Source<T> | undefined> => {
    const loaded = await load(part, label, missing);
    if (loaded === undefined) return undefined;
    const source = { ...loaded, label: loaded.label ?? label };
    const result = parse(source.text);
    if (result.ok) return { ...source, data: result.data as T, errorAt: result.errorAt };
    // In the wrong kind of file, everything else is wrong too.
    const kind = result.errors.filter((e) => e.path === "kind");
    errors.push(...(kind.length > 0 ? kind : result.errors).map((e) => ({ file: source.label, ...e })));
    return undefined;
  };

  const objectivePart = await load(parts.objective, undefined);
  const project = await read<ProjectFile>(parts.project, "project", (text) => parseFile(text, PROJECT));
  const team = await read<TeamFile>(parts.team, "team", (text) => parseFile(text, TEAM));
  const loop = await read<LoopFile>(parts.loop, "loop", (text) => parseFile(text, LOOP));
  if (errors.length > 0 || !project || !team || !loop || objectivePart === undefined) return { ok: false, errors };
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
  const roles = team.data.agents;
  const goalAgents = Object.entries(roles).filter(([role]) => used.has(role));
  const missing = new Set<string>();
  steps.forEach((s, i) => {
    const named: [string, PropertyKey[]][] = [[s.agent, ["steps", i, "agent"]]];
    (s.gates ?? []).forEach((g, j) => g.type === "review" && named.push([g.agent, ["steps", i, "gates", j, "agent"]]));
    for (const [agent, at] of named) {
      if (Object.hasOwn(roles, agent) || missing.has(agent)) continue;
      missing.add(agent);
      errors.push({ file: loop.label, ...loop.errorAt(at, `"${agent}" isn't in the team (${shortName(team)})`) });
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

  const { workspace, instructions, plugins } = project.data;
  // Older projects still have one that does nothing now.
  const { requireFeatureBranch: _, ...guardrails } = project.data.guardrails ?? {};
  // When the repo can't be told, moving the workspace's path reports it.
  const { root: repoRoot } = repoOf(project);

  // Each agent the loop uses, as the goal gets it. An agent file or one of the repo's is
  // copied in, and read once, however many roles it plays.
  const agentFiles = new Map<string, { fields: object; from: string } | undefined>();
  let repoHas: ReturnType<typeof partsIn> | undefined;
  const fromFile = new Map<string, string>(); // role → the file its agent is from
  const goalAgentEntries: [string, unknown][] = [];
  for (const [role, written] of goalAgents) {
    const at = ["agents", role];
    fromFile.set(role, team.label);
    if (typeof written !== "string") {
      goalAgentEntries.push([role, await moveAgent(team, fill(team, written, at), at)]);
      continue;
    }
    const wrong = (message: string) => void errors.push({ file: team.label, ...team.errorAt(at, message) });
    let found: { fields: object; from: string } | undefined;
    let file: string | undefined;
    if (/\.md$/i.test(written)) {
      // An agent file, from the team's folder.
      file = locate(team, written, at);
      if (file === undefined) continue;
    } else if (isAgentName(written)) {
      // One of the repo's.
      if (repoRoot === undefined) continue;
      const listed = await (repoHas ??= partsIn(repoRoot));
      const agent = listed.ok ? listed.agents.find((a) => a.name === written) : undefined;
      if (!listed.ok) listed.errors.forEach(wrong);
      else if (!agent) wrong(`there's no agent "${written}" in the repo: not in ${OWN_AGENTS}, or a vendor's folder, such as .claude/agents`);
      else if (!agent.ok) agent.errors.forEach(wrong);
      else if (agent.file.startsWith(`${OWN_AGENTS}/`)) file = path.join(repoRoot, agent.file);
      else found = { fields: { name: written, runner: agent.runner, ...agent.agent }, from: path.join(repoRoot, agent.file) };
    } else {
      wrong(`"${written}" isn't an agent: define it here, give an agent file's path (it ends in .md), or name one of the repo's agents, such as code-reviewer`);
      continue;
    }
    if (file !== undefined) {
      if (!agentFiles.has(file)) {
        const source = await read<AgentFile>({ file }, file, parseAgentFile, () => ({ file: team.label, ...team.errorAt(at, `${written} isn't there`) }));
        let agent: { fields: object; from: string } | undefined;
        if (source) {
          const { apiVersion: _, kind: __, ...fields } = source.data;
          // Named for its file, unless it names itself: its key in the goal is its role.
          const named = { name: path.basename(file).replace(/\.md$/i, ""), ...fields };
          agent = { fields: fill(source, named, []), from: file };
        }
        agentFiles.set(file, agent);
      }
      found = agentFiles.get(file);
    }
    if (!found) continue;
    fromFile.set(role, found.from);
    goalAgentEntries.push([role, found.fields]);
  }

  const { path: workspacePath, isolation, ...rest } = workspace;
  const allPlugins = [
    ...(plugins ?? []).map((written, i) => move(project, written, ["plugins", i])),
    // Several files can list the same one. path.relative knows that Windows ignores case.
  ].filter((plugin, i, all) => all.findIndex((p) => path.relative(path.resolve(goalDir, p), path.resolve(goalDir, plugin)) === "") === i);
  const goal = {
    apiVersion: "goals/v1alpha1",
    kind: "Goal",
    metadata: { name },
    // A block (|) can't hold a \r, so Windows line endings would make it one long quoted line.
    objective: objective.replace(/\r\n?/g, "\n").trim(),
    ...(instructions !== undefined && { instructions: await moveInstructions(project, fill(project, instructions, ["instructions"]), ["instructions"]) }),
    workspace: { path: move(project, workspacePath, ["workspace", "path"]), isolation, ...(isolation === "worktree" && { branch: branchFor(name) }), ...rest },
    ...(allPlugins.length > 0 && { plugins: allPlugins }),
    ...(goalAgentEntries.length > 0 && { agents: Object.fromEntries(goalAgentEntries) }),
    steps,
    ...(Object.keys(guardrails).length > 0 && { guardrails }),
  };
  if (errors.length > 0) return { ok: false, errors };

  const agentSources = [...new Set(fromFile.values())].filter((file) => file !== team.label).map((file) => ({ label: file, file }));
  const builtFrom = [project, team, ...agentSources, loop, ...(objectivePart.label !== undefined ? [{ ...objectivePart, label: objectivePart.label }] : [])];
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
      const file = at.startsWith("steps") ? loop.label : role && fromFile.has(role) ? fromFile.get(role)! : at.startsWith("agents") ? team.label : project.label;
      return { file, path: at, message };
    }),
  };
}

/** Telos's own folder in a repo, with agents and loops in it as in the library: for any vendor. */
const OWN = ".telos";
const OWN_AGENTS = `${OWN}/agents`;

/** One of a repo's agents, telos's own or a vendor's, by the name a team gives it: usable, or why not. */
export type RepoAgent = { name: string; /** From the repo's root. */ file: string } & (
  | { ok: true; runner: string; /** Its model, tools and so on. */ agent: object }
  | { ok: false; errors: string[] }
);

/** What a goal can use from a repo. */
export interface RepoParts {
  /** Telos's own, then its vendors'. */
  agents: RepoAgent[];
  /** Telos's own, as the library's. */
  loops: LibraryLoop[];
}

/** The agents and loops in the repo at `root`, as they are in its folder. */
async function partsIn(root: string): Promise<({ ok: true } & RepoParts) | { ok: false; errors: string[] }> {
  const vendors = await listRepoAgents(root);
  if (!vendors.ok) return vendors;
  const { agents, loops } = await readLibrary(path.join(root, OWN));
  const own = agents.map(({ name, data, problems }): RepoAgent => {
    const entry = { name, file: `${OWN_AGENTS}/${name}.md` };
    const twice = vendors.agents.find((a) => a.name === name);
    if (twice) return { ...entry, ok: false, errors: [`"${name}" is more than one agent (${entry.file} and ${twice.file}); keep one`] };
    if (!isAgentName(name)) return { ...entry, ok: false, errors: [`"${name}" isn't an agent's name: letters, digits, "-" and "_"`] };
    return data ? { ...entry, ok: true, runner: data.runner, agent: data } : { ...entry, ok: false, errors: problems.map((p) => buildErrorText({ ...p, file: entry.file })) };
  });
  return { ok: true, agents: [...own, ...vendors.agents.filter((a) => !own.some((o) => o.name === a.name))], loops };
}

/** The agents a team can name for this project's goals, and the loops in its repo, each usable or saying why not. */
export async function repoParts(project: Part): Promise<({ ok: true } & RepoParts) | { ok: false; errors: BuildError[] }> {
  const [field, given] = "file" in project ? ["", project.file] : [".dir", project.dir];
  if (given !== undefined && !path.isAbsolute(given)) throw new Error(`project${field} must be an absolute path: ${given}`);
  const label = "file" in project ? project.file : (project.name ?? "project");
  let text: string;
  try {
    text = "file" in project ? await readFile(project.file, "utf8") : project.text;
  } catch (err) {
    const notThere = (err as NodeJS.ErrnoException).code === "ENOENT";
    return { ok: false, errors: [{ file: label, path: "", message: notThere ? "isn't there" : `couldn't read it: ${err instanceof Error ? err.message : String(err)}` }] };
  }
  const parsed = parseFile(text, PROJECT);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.map((e) => ({ file: label, ...e })) };
  const dir = "file" in project ? path.dirname(project.file) : project.dir;
  const { root } = repoOf({ data: parsed.data as ProjectFile, ...(dir !== undefined && { dir }) });
  if (root === undefined) {
    return { ok: false, errors: [{ file: label, ...parsed.errorAt(["workspace", "path"], `is relative, but ${label} is text with no dir for it to start from`) }] };
  }
  const listed = await partsIn(root);
  return listed.ok ? listed : { ok: false, errors: listed.errors.map((message) => ({ file: label, path: "workspace", message })) };
}

function print(goal: object, sources: string[]): string {
  const doc = new Document(goal, { aliasDuplicateObjects: false });
  doc.commentBefore = ` Built from ${sources.join(", ")}.\n Later changes to those files don't reach it.`;
  if (isMap(doc.contents)) {
    for (const { key } of doc.contents.items) {
      if (isScalar(key) && !["apiVersion", "kind", "metadata"].includes(String(key.value))) key.spaceBefore = true;
    }
  }
  return doc.toString({ lineWidth: 0 });
}
