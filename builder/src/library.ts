// The library: agents/ (one to a file) and loops/ in one folder, shared by every
// project. Reads what's there, checks and saves its files, adds a starter set, and starts
// new files, teams and projects. The board and the telos command use it, so what a file
// means is decided here, not in either.
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseFile, type FileResult, type Setup } from "@telos/engine";
import { stringify } from "yaml";
import { parseAgentFile } from "./agent-file.ts";
import { LOOP, PROJECT, type AgentFile, type LoopFile } from "./sources.ts";

/** What's wrong with a file. `line` is from 1, and missing when it's about the whole file. */
export interface Problem {
  line?: number;
  /** e.g. `steps[0].prompt`. Empty when it's about the whole file. */
  path: string;
  message: string;
}

export type LibraryKind = "agents" | "loops";

/** A file in agents/ or loops/. `data` is there when it has no problems. */
export interface LibraryFile<T> {
  /** Its file's name without `.md` or `.yaml`. */
  name: string;
  /** Absolute. */
  file: string;
  text: string;
  data?: T;
  problems: Problem[];
}

export interface LibraryLoop extends LibraryFile<LoopFile> {
  /** The roles its steps name, in order: each needs an agent. Empty when it has problems. */
  roles: string[];
}

export interface Library {
  /** Absolute. */
  dir: string;
  /** One to a file, which a goal can choose for a role. */
  agents: LibraryFile<AgentFile>[];
  loops: LibraryLoop[];
}

/** An agent is mostly its instructions, so it's Markdown. */
const FILES: Record<LibraryKind, { extension: string; parse: (text: string) => FileResult<unknown> }> = {
  agents: { extension: ".md", parse: parseAgentFile },
  loops: { extension: ".yaml", parse: (text) => parseFile(text, LOOP) },
};

/** Everything in the library, sorted by name. A folder that isn't there is an empty library. */
export async function readLibrary(dir: string): Promise<Library> {
  if (!path.isAbsolute(dir)) throw new Error(`the library must be an absolute path: ${dir}`);
  const agents = await readKind<AgentFile>(dir, "agents");
  const loops = (await readKind<LoopFile>(dir, "loops")).map((loop) => ({ ...loop, roles: loop.data ? rolesOf(loop.data.steps) : [] }));
  return { dir, agents, loops };
}

/** A library agent's file, by its name: for a team. */
export function libraryAgent(dir: string, name: string): string {
  if (nameProblem(name)) throw new Error(`"${name}" isn't a library agent's name`);
  return fileOf(dir, "agents", name);
}

/** A library loop's file, by its name. */
export function libraryLoop(dir: string, name: string): string {
  if (nameProblem(name)) throw new Error(`"${name}" isn't a library loop's name`);
  return fileOf(dir, "loops", name);
}

/** The roles a loop's steps name, each once, in order: the agents that work, then review. */
export function rolesOf(steps: LoopFile["steps"]): string[] {
  const roles = steps.flatMap((s) => [s.agent, ...(s.gates ?? []).flatMap((g) => (g.type === "review" ? [g.agent] : []))]);
  return [...new Set(roles)];
}

/** What's wrong with the text of an agent or loop file. Empty when it's fine. */
export function checkLibraryFile(kind: LibraryKind, text: string): Problem[] {
  return problemsOf(FILES[kind].parse(text));
}

/** A new project's guardrails, for each of its goals: changed in its YAML. The optional one is there so it's seen. */
const PROJECT_GUARDRAILS = { maxRounds: 3, maxTokens: 400_000, maxMinutes: 60 };

/**
 * A new project's YAML, for a folder. With `base`, the folder is a git repo and each goal
 * gets a worktree branched from `base`; without it, goals work in the folder as it is.
 * `test` becomes the var loops check with, ${test}, and `setup` gets each worktree ready.
 */
export function newProject({ folder, base, test, setup }: { folder: string; base?: string; test?: string; setup?: string }): string {
  const workspace = { path: folder, ...(base !== undefined ? { isolation: "worktree", base } : { isolation: "none" }), ...(setup?.trim() && { setup: setup.trim() }) };
  return stringify({
    apiVersion: "goals/v1alpha1",
    kind: "Project",
    workspace,
    guardrails: PROJECT_GUARDRAILS,
    ...(test?.trim() && { vars: { test: test.trim() } }),
  });
}

/** What's wrong with the text of a project file. Empty when it's fine. */
export function checkProject(text: string): Problem[] {
  return problemsOf(parseFile(text, PROJECT));
}

/** In the wrong kind of file, everything else is wrong too, so only that is said. */
function problemsOf(result: FileResult<unknown>): Problem[] {
  if (result.ok) return [];
  const kind = result.errors.filter((e) => e.path === "kind");
  return kind.length > 0 ? kind : result.errors;
}

/**
 * Saves an agent or a loop as `agents/<name>.md` or `loops/<name>.yaml`, if its name and text are right.
 * Replaces one of that name.
 */
export async function saveLibraryFile(dir: string, kind: LibraryKind, name: string, text: string): Promise<{ ok: true } | { ok: false; problems: Problem[] }> {
  const wrongName = nameProblem(name);
  if (wrongName) return { ok: false, problems: [wrongName] };
  const problems = checkLibraryFile(kind, text);
  if (problems.length > 0) return { ok: false, problems };
  await mkdir(path.join(dir, kind), { recursive: true });
  await writeFile(fileOf(dir, kind, name), text);
  return { ok: true };
}

/** Deletes an agent or loop. False if there was none of that name. */
export async function deleteLibraryFile(dir: string, kind: LibraryKind, name: string): Promise<boolean> {
  if (nameProblem(name)) return false;
  try {
    await rm(fileOf(dir, kind, name));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

/** Why `name` can't name a library file, if it can't. */
function nameProblem(name: string): Problem | undefined {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name) ? undefined : { path: "name", message: 'must be letters, digits, "-" and "_", starting with a letter or digit' };
}

const fileOf = (dir: string, kind: LibraryKind, name: string) => path.join(dir, kind, name + FILES[kind].extension);

/**
 * Models for the starter set, by runner, best first. Each runner names its own, so this is
 * the one place a new runner needs adding to. A plan may not have them all: the last is for
 * one that has none of the others.
 */
const STARTER_MODELS: Record<string, { coder: string[]; reviewer: string[] }> = {
  "claude-code": { coder: ["claude-sonnet-5-5"], reviewer: ["claude-opus-5-5"] },
  copilot: { coder: ["claude-sonnet-5.5", "claude-sonnet-5", "auto"], reviewer: ["claude-opus-5.5", "claude-sonnet-5.6", "claude-sonnet-5.5", "auto"] },
};

/** The first that's in `has`, or the best when that isn't known. */
const pick = (models: string[], has: string[] | undefined) => (has ? (models.find((m) => has.includes(m)) ?? models.at(-1)!) : models[0]!);

/** Runners the starter set has models for. */
const starterRunners = Object.keys(STARTER_MODELS);

/**
 * What new agents start with, for `starterSet` and `libraryTemplates`: the first of `runners`
 * that's ready, as far as `setup` says, and every model it has here, if that's known.
 */
export function starterFor(runners: string[], setup: Setup | undefined): [runner: string, has?: string[]] {
  const known = runners.filter((r) => starterRunners.includes(r));
  const runner = known.find((r) => setup?.runners[r]?.state === "ready") ?? known[0] ?? runners[0]!;
  const { models, moreModels } = setup?.runners[runner] ?? {};
  return models && !moreModels ? [runner, models] : [runner];
}

const STARTER = path.join(import.meta.dirname, "../starter");

/**
 * The agents and loops in `starter/`, to change as you like. The files name Claude Code and
 * its models; the agents get `runner`, and a model of its. `has`: every model it has here,
 * if that's known.
 */
export function starterSet(runner: string, has?: string[]): { agents: Record<string, string>; loops: Record<string, string> } {
  const models = STARTER_MODELS[runner];
  if (!models) throw new Error(`there's no starter set for the runner "${runner}"; there is for ${starterRunners.join(", ")}`);
  const read = (kind: LibraryKind) => {
    const { extension } = FILES[kind];
    const names = readdirSync(path.join(STARTER, kind)).filter((f) => f.endsWith(extension)).map((f) => f.slice(0, -extension.length));
    return names.map((name): [string, string] => [name, readFileSync(fileOf(STARTER, kind, name), "utf8")]);
  };
  const forRunner = (name: string, text: string) =>
    text.replace(/^runner: .*$/m, `runner: ${runner}`).replace(/^model: .*$/m, `model: ${pick(name === "reviewer" ? models.reviewer : models.coder, has)}`);
  return {
    agents: Object.fromEntries(read("agents").map(([name, text]) => [name, forRunner(name, text)])),
    loops: Object.fromEntries(read("loops")),
  };
}

/**
 * A team's YAML: for each agent the loop names, an agent file's path or the name of one
 * of the repo's agents. Relative paths start from where the team is.
 */
export function newTeam(agents: Record<string, string>): string {
  return stringify({ apiVersion: "goals/v1alpha1", kind: "Team", agents });
}

/** What a new file in the library starts as: an agent for `runner`, or a loop. */
export function libraryTemplates(runner: string, has?: string[]): Record<LibraryKind, string> {
  return {
    agents: `---
apiVersion: goals/v1alpha1
kind: Agent
runner: ${runner}
model: ${STARTER_MODELS[runner] ? pick(STARTER_MODELS[runner].coder, has) : "the-model"}
tools: [read, write]
---

You are ...
`,
    loops: `apiVersion: goals/v1alpha1
kind: Loop
steps:
  - id: build
    agent: coder
    prompt: |
      Do what the objective says.

      Ask a person only for a decision or information that only they have, when a wrong guess
      would waste the work. First find out yourself what you can. Don't ask for permission, or
      whether the work is good: others check that.
    gates:
      - type: approval
`,
  };
}

/** Adds the starter set's files that the library doesn't have. Returns the ones it added, as `<kind>/<name>`. */
export async function addStarterSet(dir: string, runner: string, has?: string[]): Promise<string[]> {
  const set = starterSet(runner, has);
  const added: string[] = [];
  for (const kind of ["agents", "loops"] as const) {
    await mkdir(path.join(dir, kind), { recursive: true });
    for (const [name, text] of Object.entries(set[kind])) {
      try {
        await writeFile(fileOf(dir, kind, name), text, { flag: "wx" });
        added.push(`${kind}/${name}`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
  }
  return added;
}

async function readKind<T>(dir: string, kind: LibraryKind): Promise<LibraryFile<T>[]> {
  const { extension, parse } = FILES[kind];
  const files = (await entries(path.join(dir, kind))).filter((f) => f.endsWith(extension)).sort();
  return Promise.all(
    files.map(async (f) => {
      const name = f.slice(0, -extension.length);
      const file = path.join(dir, kind, f);
      const text = await readFile(file, "utf8");
      const wrongName = nameProblem(name);
      const result = parse(text);
      const problems = [...(wrongName ? [{ ...wrongName, message: `the file's name ${wrongName.message}` }] : []), ...problemsOf(result)];
      return { name, file, text, ...(problems.length === 0 && result.ok && { data: result.data as T }), problems };
    }),
  );
}

/** A folder's entries, or none if it isn't there. */
async function entries(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw err;
  }
}
