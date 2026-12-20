// The library: agents/, loops/ and skills/ in one folder, shared by every project. Reads
// what's there, checks and saves its files, and adds a starter set. The board and the
// telos command use it, so what a file means is decided here, not in either.
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseFile, type FileResult } from "@telos/engine";
import { parse as parseYaml } from "yaml";
import type { z } from "zod";
import { isLibraryName } from "./build-goal.ts";
import { AGENT, LOOP, PROJECT, type AgentFile, type LoopFile } from "./sources.ts";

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
  /** What goals call it: the file's name without `.yaml`. */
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

export interface LibrarySkill {
  /** Its folder's name. Goals' agents call it `<library>:<name>`, or just `<name>` in a library agent. */
  name: string;
  /** Absolute: the folder with SKILL.md. */
  dir: string;
  /** From SKILL.md's frontmatter. Agents see it to decide when to read the skill. */
  description?: string;
  problems: Problem[];
}

export interface Library {
  /** Absolute. */
  dir: string;
  agents: LibraryFile<AgentFile>[];
  loops: LibraryLoop[];
  skills: LibrarySkill[];
}

const VERSIONS: Record<LibraryKind, ReadonlyMap<unknown, z.ZodType>> = { agents: AGENT, loops: LOOP };

/** Everything in the library, sorted by name. A folder that isn't there is an empty library. */
export async function readLibrary(dir: string): Promise<Library> {
  if (!path.isAbsolute(dir)) throw new Error(`the library must be an absolute path: ${dir}`);
  const agents = await readKind<AgentFile>(dir, "agents");
  const loops = (await readKind<LoopFile>(dir, "loops")).map((loop) => ({ ...loop, roles: loop.data ? rolesOf(loop.data.steps) : [] }));
  return { dir, agents, loops, skills: await readSkills(dir) };
}

/** The roles a loop's steps name, each once, in order: the agents that work, then review. */
export function rolesOf(steps: LoopFile["steps"]): string[] {
  const roles = steps.flatMap((s) => [s.agent, ...(s.gates ?? []).flatMap((g) => (g.type === "review" ? [g.agent] : []))]);
  return [...new Set(roles)];
}

/** What's wrong with the text of an agent or loop file. Empty when it's fine. */
export function checkLibraryFile(kind: LibraryKind, text: string): Problem[] {
  return problemsOf(parseFile(text, VERSIONS[kind]));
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
 * Saves an agent or loop as `<kind>/<name>.yaml`, if its name and text are right.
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
  return isLibraryName(name) ? undefined : { path: "name", message: 'must be letters, digits, "-" and "_", starting with a letter or digit' };
}

const fileOf = (dir: string, kind: LibraryKind, name: string) => path.join(dir, kind, `${name}.yaml`);

/**
 * Models for the starter set, by runner. Each runner names its own, so this is the one
 * place a new runner needs adding to.
 */
const STARTER_MODELS: Record<string, { coder: string; reviewer: string }> = {
  "claude-code": { coder: "claude-sonnet-5-5", reviewer: "claude-opus-5-5" },
};

/** Runners the starter set has models for. */
export const starterRunners = Object.keys(STARTER_MODELS);

/** A coder, a reviewer and a loop for them, to change as you like. */
export function starterSet(runner: string): { agents: Record<string, string>; loops: Record<string, string> } {
  const models = STARTER_MODELS[runner];
  if (!models) throw new Error(`there's no starter set for the runner "${runner}"; there is for ${starterRunners.join(", ")}`);
  return {
    agents: {
      coder: `apiVersion: goals/v1alpha1
kind: Agent
runner: ${runner}
model: ${models.coder}
tools:
  - read
  - edit
  - shell: ["\${test}", "git diff*", "git status*"] # \${test} is each project's own test command
instructions: |
  You are a careful engineer. You keep changes small, match the code around them, and
  add tests for what you change. Run \${test} before you finish.
`,
      reviewer: `apiVersion: goals/v1alpha1
kind: Agent
runner: ${runner}
model: ${models.reviewer}
tools:
  - read
  - shell: ["git diff*", "git log*", "git show*"]
instructions: |
  You review changes for bugs, missing tests and code that doesn't match the code around
  it. Point to the file and line of each problem, worst first. Pass the work when nothing
  needs to change.
`,
    },
    loops: {
      "build-and-review": `apiVersion: goals/v1alpha1
kind: Loop
steps:
  - id: build
    agent: coder
    prompt: Do what the objective says, with tests.
    gates:
      - type: check
        command: \${test} # from the project's vars
      - type: review
        agent: reviewer
        prompt: Review the changes for bugs and missing tests.
`,
    },
  };
}

/** Adds the starter set's files that the library doesn't have. Returns the ones it added, as `<kind>/<name>`. */
export async function addStarterSet(dir: string, runner: string): Promise<string[]> {
  const set = starterSet(runner);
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
  const files = (await entries(path.join(dir, kind))).filter((f) => f.endsWith(".yaml")).sort();
  return Promise.all(
    files.map(async (f) => {
      const name = f.slice(0, -".yaml".length);
      const file = path.join(dir, kind, f);
      const text = await readFile(file, "utf8");
      const wrongName = nameProblem(name);
      const result = parseFile(text, VERSIONS[kind]);
      const problems = [...(wrongName ? [{ ...wrongName, message: `the file's name ${wrongName.message}` }] : []), ...problemsOf(result)];
      return { name, file, text, ...(problems.length === 0 && result.ok && { data: result.data as T }), problems };
    }),
  );
}

async function readSkills(dir: string): Promise<LibrarySkill[]> {
  const skillsDir = path.join(dir, "skills");
  const names = (await entries(skillsDir)).sort();
  const skills: LibrarySkill[] = [];
  for (const name of names) {
    const skillDir = path.join(skillsDir, name);
    let text: string;
    try {
      text = await readFile(path.join(skillDir, "SKILL.md"), "utf8");
    } catch {
      continue; // Not a skill: a skill is a folder with SKILL.md.
    }
    const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
    let description: unknown;
    try {
      description = frontmatter === undefined ? undefined : (parseYaml(frontmatter) as Record<string, unknown> | null)?.["description"];
    } catch {
      description = undefined;
    }
    const problems: Problem[] = [];
    if (typeof description !== "string" || !description.trim()) problems.push({ path: "description", message: "SKILL.md needs a description in its frontmatter: agents see it to decide when to read the skill" });
    skills.push({ name, dir: skillDir, ...(typeof description === "string" && description.trim() && { description: description.trim() }), problems });
  }
  return skills;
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
