// Goal → ResolvedGoal: finds the workspace, instructions, plugins, agents
// and skills a goal names. Only reads; runGoal makes the branch and worktree.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { commitOf, isMainBranch, isRepoRoot } from "@telos/git";
import { commitFiles, expandHome, folderFiles, isFile, isFolder, type Files } from "./files.ts";
import type { Goal, Guardrails, Step, Tools } from "./goal.ts";
import { loadPlugin, type Plugin } from "./plugin.ts";
import { goalState, type GoalState } from "./state.ts";
import { FRONTMATTER } from "./agent-file.ts";
import { SHARED_INSTRUCTIONS_FILE, SHARED_SKILLS_DIR, VENDORS, type Vendor } from "./vendors.ts";

export interface ResolveOptions {
  /** The folder the goal file is in: relative paths start here. Absolute. */
  goalDir?: string;
  /** Used instead of the goal's workspace.path. Absolute. */
  workspacePath?: string;
  /** What runGoal last saved, to go on from there. */
  resume?: GoalState;
}

/** Everything a run needs, with nothing left to look up. */
export interface ResolvedGoal {
  name: string;
  objective: string;
  /** The goal's instructions, files read, in its order. */
  instructions: string[];
  workspace: ResolvedWorkspace;
  agents: Record<string, ResolvedAgent>;
  steps: Step[];
  guardrails: Guardrails;
  /** Go on from here, rather than from the first step. */
  resume?: GoalState;
}

/** `path` is absolute. */
export type ResolvedWorkspace = { path: string; setup?: string } & (
  | { isolation: "none" }
  /** `startCommit` is where the work starts; `create` says whether the branch is new. */
  | { isolation: "worktree"; branch: string; create: boolean; startCommit: string }
);

export interface ResolvedAgent {
  /** Who it is, if the goal says. */
  name?: string;
  runner: string;
  model: string;
  /** Its own: who it is and how it works. */
  instructions: string;
  /** The repo's for its vendor, AGENTS.md first, each once. Not those the goal also gives. */
  repoInstructions: string[];
  /** In neutral names: the runner translates them. */
  tools: Tools;
  /** The ones it lists: given in full when it starts. */
  skills: ResolvedSkill[];
  /** The repo's and the plugins' others, with the skills tool: it's told what each is for, and reads one when it applies. */
  offeredSkills: ResolvedSkill[];
}

/**
 * A skill, read by telos rather than the CLI, since a skill can have hooks and
 * permissions of its own. The agent reads its other files from a copy.
 */
export interface ResolvedSkill {
  /** Its name in the repo, or `<plugin>:<name>`. */
  name: string;
  /** From its frontmatter: what it's for, and when to use it. */
  description: string;
  /** Every file in its folder, SKILL.md too, by its path in the folder. Read once: each run gets a copy. */
  files: Record<string, Buffer>;
}

export interface ResolveError {
  /** Where in the goal, e.g. `steps[1].gates[0].agent`. */
  path: string;
  message: string;
}

export type ResolveResult = { ok: true; goal: ResolvedGoal } | { ok: false; errors: ResolveError[] };

type Fail = (at: string, message: string) => undefined;
type Locate = (at: string, written: string) => string | undefined;

export async function resolveGoal(goal: Goal, options: ResolveOptions = {}): Promise<ResolveResult> {
  for (const key of ["goalDir", "workspacePath"] as const) {
    const value = options[key];
    // A relative one would depend on where the program was started.
    if (value !== undefined && !path.isAbsolute(value)) throw new Error(`${key} must be an absolute path: ${value}`);
  }

  // It was saved outside the program, maybe by another version.
  const resume = options.resume && goalState.safeParse(options.resume);
  if (resume && !resume.success) return { ok: false, errors: [{ path: "", message: "the saved progress can't be read; start the goal again" }] };

  const errors: ResolveError[] = [];
  const fail: Fail = (at, message) => void errors.push({ path: at, message });

  /** The absolute path, or undefined (reported). */
  const locate: Locate = (at, given) => {
    const written = expandHome(given);
    if (path.isAbsolute(written)) return path.normalize(written);
    if (options.goalDir) return path.resolve(options.goalDir, written);
    return fail(at, `"${written}" is relative to the goal file's folder, and this goal didn't come from a file`);
  };

  const plugins = new Map<string, Plugin>();
  for (const [i, written] of goal.plugins.entries()) {
    const at = `plugins[${i}]`;
    const dir = locate(at, written);
    if (!dir) continue;
    if (!(await isFolder(dir))) {
      fail(at, `${dir} isn't a folder`);
      continue;
    }
    try {
      const plugin = await loadPlugin(dir);
      if (plugins.has(plugin.name)) fail(at, `another plugin is also named "${plugin.name}"`);
      else plugins.set(plugin.name, plugin);
    } catch (err) {
      fail(at, `${dir} ${messageOf(err)}`);
    }
  }
  const pluginFailed = errors.some((e) => e.path.startsWith("plugins["));

  const found = await resolveWorkspace(goal, options, resume?.data, locate, fail);

  /**
   * Each instruction's text, in order. One that names a file is that file's text; one
   * that doesn't is text, unless it ends in .md, when the file is missing. A file in the
   * workspace is read as its skills are: from the commit the work starts from, rather
   * than the folder as it is now. One outside it, such as a person's own, is from disk.
   */
  const readInstructions = async (at: string, items: string[]): Promise<string[]> => {
    const texts: string[] = [];
    for (const [i, written] of items.entries()) {
      const here = `${at}[${i}]`;
      // A path is one line.
      if (written.includes("\n")) {
        texts.push(written);
        continue;
      }
      const meantAsFile = MD.test(written);
      // Relative, it needs a folder to start from.
      const expanded = expandHome(written);
      const file = path.isAbsolute(expanded) ? path.normalize(expanded) : options.goalDir && path.resolve(options.goalDir, expanded);
      if (!file) {
        if (meantAsFile) locate(here, written);
        else texts.push(written);
        continue;
      }
      // Whether it's in the repo depends on where that is, which is reported already.
      if (!found) continue;
      const root = found.workspace.path;
      const relative = isInside(root, file) ? path.relative(root, file).replaceAll(path.sep, "/") : undefined;
      try {
        const there = relative !== undefined ? await found.files.exists(relative) : await isFile(file);
        if (!there) {
          const uncommitted = relative !== undefined && found.uncommitted && (await found.uncommitted.exists(relative));
          // Not committed, it's still the file it names.
          if (uncommitted) fail(here, `${file} isn't there${UNCOMMITTED}`);
          else if (meantAsFile) fail(here, `${file} isn't there${AS_FILE}`);
          else texts.push(written);
          continue;
        }
        const text = relative !== undefined ? await found.files.read(relative) : await readFile(file, "utf8");
        if (text.trim()) texts.push(text.trim());
        else fail(here, `${file} is empty`);
      } catch (err) {
        fail(here, `couldn't read ${file}: ${messageOf(err)}`);
      }
    }
    return texts;
  };
  const instructions = await readInstructions("instructions", goal.instructions);

  /**
   * Where a name is looked up: a plugin's files or the repo's. Undefined if
   * that place itself has a problem, which is reported once.
   */
  const placeOf = (at: string, name: string, vendor: Vendor): Place | undefined => {
    const colon = name.indexOf(":");
    if (colon === -1) {
      if (!found) return undefined;
      const { files, uncommitted } = found;
      // The shared folder first. Codex's own is the same one.
      const skillsDirs = [...new Set([SHARED_SKILLS_DIR, vendor.skillsDir])];
      return { files, uncommitted, skillsDirs, prefix: "", rest: name };
    }
    const plugin = plugins.get(name.slice(0, colon));
    if (!plugin) return pluginFailed ? undefined : fail(at, `no plugin is named "${name.slice(0, colon)}"`);
    return { files: plugin.files, skillsDirs: ["skills"], prefix: `${plugin.name}:`, rest: name.slice(colon + 1) };
  };

  const readSkill = async (at: string, name: string, vendor: Vendor): Promise<ResolvedSkill | undefined> => {
    const place = placeOf(at, name, vendor);
    if (!place) return undefined;
    const dirs = place.skillsDirs.map((skillsDir) => `${skillsDir}/${place.rest}`);
    const there = place.rest.includes(":") ? [] : await filter(dirs, (dir) => place.files.exists(`${dir}/SKILL.md`));
    if (there.length === 0) {
      const uncommitted = place.uncommitted && (await filter(dirs, (dir) => place.uncommitted!.exists(`${dir}/SKILL.md`))).length > 0;
      const where = dirs.map((dir) => `${dir}/SKILL.md`).join(" or ");
      return fail(at, `skill "${name}" isn't in ${place.prefix ? "the plugin" : "the repo"} (${where})${uncommitted ? UNCOMMITTED : ""}`);
    }

    const read: { dir: string; files: Record<string, Buffer> }[] = [];
    for (const dir of there) {
      const files: Record<string, Buffer> = {};
      let size = 0;
      for (const relative of await place.files.list(dir)) {
        if (relative.split("/").includes(".git")) continue;
        files[relative] = await place.files.readBytes(`${dir}/${relative}`);
        size += files[relative].length;
        // Each run gets a copy, so a big one would be copied again and again.
        if (size > MAX_SKILL_BYTES) return fail(at, `skill "${name}" has more than ${MAX_SKILL_BYTES / 1024 / 1024} MB of files (${dir})`);
      }
      read.push({ dir, files });
    }
    // The same files in both, as with a link from one to the other, are one skill.
    const [first, other] = read.filter((r, i) => i === 0 || !sameFiles(r.files, read[0]!.files));
    if (other) return fail(at, `skill "${name}" is in both ${first!.dir} and ${other.dir}, with different files; keep one`);
    const { dir, files } = first!;

    const file = `${dir}/SKILL.md`;
    const content = files["SKILL.md"]!.toString("utf8");
    const frontmatter = FRONTMATTER.exec(content);
    if (!(frontmatter?.[2] ?? content).trim()) return fail(at, `skill "${name}" is empty (${file})`);
    let fields: unknown;
    try {
      fields = frontmatter && parseYaml(frontmatter[1] ?? "");
    } catch {
      return fail(at, `${file} has frontmatter that isn't valid YAML`);
    }
    // Only the shared fields matter: a vendor's own, such as hooks, are never applied.
    const description = typeof fields === "object" && fields !== null ? (fields as Record<string, unknown>)["description"] : undefined;
    if (typeof description !== "string" || !description.trim()) {
      return fail(at, `skill "${name}" has no description in its frontmatter (${file}); agents see it to decide when to read the skill`);
    }
    return { name, description: description.trim(), files };
  };

  /**
   * The repo's instructions for a vendor's agents: AGENTS.md, then the vendor's own
   * file, with the files it imports before it. Each file once, and none that's only
   * imports. Read as skills are: from the commit the work starts from.
   */
  const repoInstructionsOf = async (vendor: Vendor): Promise<string[]> => {
    if (!found) return [];
    const files = found.files;
    const seen = new Set<string>();
    const texts: string[] = [];
    const visit = async (file: string, follow: boolean, depth: number): Promise<void> => {
      if (seen.has(file) || !(await files.exists(file))) return;
      seen.add(file);
      const text = await files.read(file);
      const followed = follow && depth < MAX_IMPORT_DEPTH;
      if (followed) {
        for (const written of vendor.imports(text)) {
          const imported = path.posix.normalize(path.posix.join(path.posix.dirname(file), written));
          // Only the repo's own: what's outside it isn't in the commit.
          if (imported.startsWith("../") || imported === ".." || path.posix.isAbsolute(imported)) continue;
          await visit(imported, true, depth + 1);
        }
      }
      if (text.trim() && !(followed && vendor.onlyImports(text))) texts.push(text.trim());
    };
    // AGENTS.md has no way to import, so only the vendor's own files are followed.
    await visit(SHARED_INSTRUCTIONS_FILE, false, 0);
    await visit(vendor.instructionsFile, true, 0);
    return texts;
  };

  /** The names of the repo's skills a vendor's agents find: in the shared folder, and its own. */
  const repoSkillNames = async (vendor: Vendor): Promise<string[]> => {
    if (!found) return [];
    const names = new Set<string>();
    for (const dir of new Set([SHARED_SKILLS_DIR, vendor.skillsDir])) {
      for (const file of await found.files.list(dir)) {
        const [skill, rest] = file.split(/\/(.*)/s);
        if (rest === "SKILL.md" && skill && SKILL_NAME.test(skill) && !skill.includes(":")) names.add(skill);
      }
    }
    return [...names].sort();
  };

  // Once for each vendor, however many agents it runs, so a problem is reported once.
  const once = <T>(read: (vendor: Vendor, at: string) => Promise<T>) => {
    const done = new Map<Vendor, Promise<T>>();
    return (vendor: Vendor, at: string) => {
      if (!done.has(vendor)) done.set(vendor, read(vendor, at));
      return done.get(vendor)!;
    };
  };
  const repoInstructionsFor = once((vendor) => repoInstructionsOf(vendor));
  /** Every skill the goal's plugins have, as `<plugin>:<name>`. */
  const pluginSkillNames = async (): Promise<string[]> => {
    const names: string[] = [];
    for (const plugin of plugins.values()) {
      for (const file of await plugin.files.list("skills")) {
        const [skill, rest] = file.split(/\/(.*)/s);
        if (rest === "SKILL.md" && skill && SKILL_NAME.test(skill) && !skill.includes(":")) names.push(`${plugin.name}:${skill}`);
      }
    }
    return names.sort();
  };
  // The repo's and the plugins': what an agent with the skills tool is offered.
  const offeredFor = once(async (vendor, at) => {
    const skills: ResolvedSkill[] = [];
    for (const skillName of [...(await repoSkillNames(vendor)), ...(await pluginSkillNames())]) {
      const skill = await readSkill(at, skillName, vendor);
      if (skill) skills.push(skill);
    }
    return skills;
  });

  const agents: Record<string, ResolvedAgent> = {};
  for (const [name, agent] of Object.entries(goal.agents)) {
    const at = `agents.${name}`;
    const vendor = VENDORS.get(agent.runner);
    if (!vendor) {
      fail(at, unsupported(agent.runner));
      continue;
    }
    const skills: ResolvedSkill[] = [];
    for (const [i, skillName] of agent.skills.entries()) {
      const skill = await readSkill(`${at}.skills[${i}]`, skillName, vendor);
      if (skill) skills.push(skill);
    }
    const offeredSkills = agent.tools.skills ? (await offeredFor(vendor, `${at}.tools`)).filter((skill) => !agent.skills.includes(skill.name)) : [];
    const { runner, model, tools } = agent;
    const own = await readInstructions(`${at}.instructions`, agent.instructions);
    // What the goal gives anyway isn't given twice.
    const repoInstructions = (await repoInstructionsFor(vendor, at)).filter((text) => !instructions.includes(text));
    agents[name] = { ...(agent.name && { name: agent.name }), runner, model, instructions: own.join("\n\n"), repoInstructions, tools, skills, offeredSkills };
    try {
      vendor.checkTools(tools);
      // It opens skills by reading them, and the files a skill has beside its SKILL.md.
      if (!vendor.readsFiles(tools)) {
        if (tools.skills) fail(at, "has the skills tool, but can't read files to open them: give it read");
        for (const skill of skills) {
          if (Object.keys(skill.files).some((file) => file !== "SKILL.md")) fail(at, `skill "${skill.name}" has other files beside its SKILL.md, for it to read: give it read`);
        }
      }
    } catch (err) {
      fail(at, messageOf(err));
    }
  }

  if (errors.length > 0 || !found) return { ok: false, errors };
  return {
    ok: true,
    goal: {
      name: goal.name,
      objective: goal.objective,
      instructions,
      workspace: found.workspace,
      agents,
      steps: goal.steps,
      guardrails: goal.guardrails,
      ...(resume && { resume: resume.data }),
    },
  };
}

function unsupported(runner: string): string {
  return `runner "${runner}" isn't supported yet; use ${[...VENDORS.keys()].join(", ")}`;
}

const MAX_SKILL_BYTES = 10 * 1024 * 1024;

/** On Windows, `d:\a` and `D:\A` are the same folder. */
/** Whether `file` is in `dir`, or below it. path.relative knows that Windows ignores case. */
function isInside(dir: string, file: string): boolean {
  const relative = path.relative(dir, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function filter<T>(items: T[], keep: (item: T) => Promise<boolean>): Promise<T[]> {
  const kept = await Promise.all(items.map(keep));
  return items.filter((_, i) => kept[i]);
}

function sameFiles(a: Record<string, Buffer>, b: Record<string, Buffer>): boolean {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => b[name]?.equals(a[name]!) === true);
}

/** As Claude Code: an instructions file imports one that imports one, and so on, up to this. */
const MAX_IMPORT_DEPTH = 5;
/** It may have been meant as text. */
const AS_FILE = " (text ending in .md is read as a file)";
const MD = /\.md$/i;
const UNCOMMITTED = "; it's in the folder, but not in the commit the work starts from";
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(:[A-Za-z0-9][A-Za-z0-9_-]*)?$/;

interface Place {
  files: Files;
  /** The repo's folder, when `files` is a commit: to say why something isn't found. */
  uncommitted?: Files;
  /** Where a skill can be, in order. */
  skillsDirs: string[];
  /** `<plugin>:`, or empty for the repo. */
  prefix: string;
  /** The name without the prefix. */
  rest: string;
}

async function resolveWorkspace(
  { workspace, guardrails }: Goal,
  options: ResolveOptions,
  resume: GoalState | undefined,
  locate: Locate,
  fail: Fail,
): Promise<{ workspace: ResolvedWorkspace; files: Files; uncommitted?: Files } | undefined> {
  const at = "workspace.path";
  const written = options.workspacePath ?? workspace.path;
  if (!written) return fail(at, "is required, unless the caller gives a workspace");
  const root = locate(at, written);
  if (!root) return undefined;
  if (!(await isFolder(root))) return fail(at, `${root} isn't a folder`);

  const was = resume?.workspace;
  const branchNow = workspace.isolation === "worktree" ? workspace.branch : undefined;
  if (was && (!samePath(was.path, root) || was.isolation !== workspace.isolation || was.branch !== branchNow)) {
    return fail("workspace", `the goal was started in ${was.path}${was.branch ? ` on branch "${was.branch}"` : ""}, so it can't go on somewhere else`);
  }

  // Only before it starts: one that has is on its branch already.
  if (guardrails.requireFeatureBranch && !was) {
    // Without a worktree, it works on whatever the folder is on.
    const refs = workspace.isolation === "none" ? ["HEAD"] : [workspace.branch, ...(workspace.base ? [workspace.base] : [])];
    for (const ref of refs) {
      if (!(await isMainBranch(root, ref))) continue;
      const which = ref === "HEAD" ? "the branch the folder is on" : `"${ref}"`;
      return fail("guardrails.requireFeatureBranch", `${which} is the repo's main branch, not a feature branch: use another`);
    }
  }

  const common = { path: root, ...(workspace.setup && { setup: workspace.setup }) };
  if (workspace.isolation === "none") return { workspace: { ...common, isolation: "none" }, files: folderFiles(root) };

  if (!(await isRepoRoot(root))) return fail(at, `${root} isn't the root of a git repo, which a worktree needs`);

  const { branch, base } = workspace;
  const existing = await commitOf(root, `refs/heads/${branch}`);
  if (was) {
    const startCommit = was.startCommit && (await commitOf(root, was.startCommit));
    if (!existing || !startCommit) return fail("workspace.branch", `branch "${branch}" is gone, so the goal can't go on; start it again`);
    return {
      workspace: { ...common, isolation: "worktree", branch, create: false, startCommit },
      files: commitFiles(root, startCommit),
      uncommitted: folderFiles(root),
    };
  }
  if (base && existing) return fail("workspace.branch", `branch "${branch}" already exists; leave out base to continue it`);
  if (!base && !existing) return fail("workspace.branch", `branch "${branch}" doesn't exist; set base to create it`);
  const startCommit = base ? await commitOf(root, base) : existing;
  if (!startCommit) return fail("workspace.base", `"${base}" isn't a branch, tag or commit in ${root}`);

  return {
    workspace: { ...common, isolation: "worktree", branch, create: base !== undefined, startCommit },
    files: commitFiles(root, startCommit),
    uncommitted: folderFiles(root),
  };
}

/** The first place in the steps that names this agent. */
function firstUse(steps: Step[], name: string): string {
  for (const [i, step] of steps.entries()) {
    if (step.agent === name) return `steps[${i}].agent`;
    const j = step.gates.findIndex((g) => g.type === "review" && g.agent === name);
    if (j !== -1) return `steps[${i}].gates[${j}].agent`;
  }
  return `agents.${name}`;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
