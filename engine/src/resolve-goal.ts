// Goal → ResolvedGoal: finds the workspace, instruction files, plugins, agents
// and skills a goal names. Only reads; runGoal makes the branch and worktree.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { commitFiles, folderFiles, git, isFolder, type Files } from "./files.ts";
import type { FileAgent, Goal, Guardrails, Step, Tools } from "./goal.ts";
import { loadPlugin, PLUGIN_RUNNER, type Plugin } from "./plugin.ts";
import { goalState, type GoalState } from "./state.ts";
import { FRONTMATTER, SHARED_SKILLS_DIR, VENDORS, type AgentFile, type Vendor } from "./vendors.ts";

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
  /** The instruction files' text, in the goal's order. */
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
  runner: string;
  model: string;
  instructions: string;
  /** From the goal, in neutral names; or from an agent file, in its vendor's. */
  tools: { terms: "neutral"; allow: Tools } | { terms: "vendor"; allow: string[] };
  skills: ResolvedSkill[];
}

/**
 * The agent is told its description, and reads the rest from a copy when the skill
 * applies, rather than the CLI loading it: a skill can have hooks and permissions of
 * its own.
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
  const locate: Locate = (at, written) => {
    if (path.isAbsolute(written)) return path.normalize(written);
    if (options.goalDir) return path.resolve(options.goalDir, written);
    return fail(at, `"${written}" is relative to the goal file's folder, and this goal didn't come from a file`);
  };

  const instructions: string[] = [];
  for (const [i, written] of goal.instructionFiles.entries()) {
    const at = `instructionFiles[${i}]`;
    const file = locate(at, written);
    if (!file) continue;
    try {
      const text = (await readFile(file, "utf8")).trim();
      if (text) instructions.push(text);
      else fail(at, `${file} is empty`);
    } catch (err) {
      fail(at, `couldn't read ${file}: ${messageOf(err)}`);
    }
  }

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
      return { files, uncommitted, agentsDir: vendor.agentsDir, skillsDirs, prefix: "", rest: name };
    }
    const plugin = plugins.get(name.slice(0, colon));
    if (!plugin) return pluginFailed ? undefined : fail(at, `no plugin is named "${name.slice(0, colon)}"`);
    return { files: plugin.files, agentsDir: "agents", skillsDirs: ["skills"], prefix: `${plugin.name}:`, rest: name.slice(colon + 1) };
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

  /** Looked for in its runner's folder, or in a plugin, which holds Claude Code's agents. */
  const readAgent = async (at: string, agent: FileAgent): Promise<ResolvedAgent | undefined> => {
    if (agent.use.includes(":") && agent.runner !== PLUGIN_RUNNER) {
      return fail(at, `"${agent.use}" is a plugin's agent, and plugins hold ${PLUGIN_RUNNER} agents: set runner: ${PLUGIN_RUNNER} for it`);
    }
    const vendor = VENDORS.get(agent.runner);
    if (!vendor) return fail(at, unsupported(agent.runner));
    const place = placeOf(at, agent.use, vendor);
    if (!place) return undefined;
    const [match, second] = await findAgents(place.files, place, vendor);
    if (!match) {
      const uncommitted = place.uncommitted && (await findAgents(place.uncommitted, place, vendor)).length > 0;
      return fail(at, `agent "${agent.use}" isn't in ${place.prefix ? "the plugin's" : "the repo's"} ${place.agentsDir}${uncommitted ? UNCOMMITTED : ""}`);
    }
    if (second) return fail(at, `agent "${agent.use}" is in both ${match.file} and ${second.file}`);
    if ("error" in match) return fail(at, `${match.file} ${match.error}`);

    const { definition, file } = match;
    const before = errors.length;
    for (const key of ["model", "tools"] as const) {
      if (agent[key] && definition[key]) fail(`${at}.${key}`, `${file} already sets ${key}; remove one of them`);
      if (!agent[key] && !definition[key]) fail(at, `${file} doesn't set ${key}; set it there, or next to "use: ${agent.use}" in the goal's agents`);
    }

    const skills: ResolvedSkill[] = [];
    for (const name of definition.skills) {
      // A plugin's agent can name its own plugin's skills without the prefix.
      const own = place.prefix !== "" && SKILL_NAME.test(place.prefix + name) && (await place.files.exists(`${place.skillsDirs[0]}/${name}/SKILL.md`));
      const skill = own ? place.prefix + name : name;
      if (!SKILL_NAME.test(skill)) fail(at, `${file} lists the skill "${name}", which isn't a valid name`);
      const read = SKILL_NAME.test(skill) && (await readSkill(at, skill, vendor));
      if (read) skills.push(read);
    }

    const model = agent.model ?? definition.model;
    const tools: ResolvedAgent["tools"] | undefined = agent.tools
      ? { terms: "neutral", allow: agent.tools }
      : definition.tools && { terms: "vendor", allow: definition.tools };
    if (errors.length > before || !model || !tools) return undefined;
    return { runner: agent.runner, model, instructions: definition.instructions, tools, skills };
  };

  const agents: Record<string, ResolvedAgent> = {};
  for (const [name, agent] of Object.entries(goal.agents)) {
    // One that only a step names has no entry in the file: point at the step.
    const implied = agent.source === "file" && agent.use === name && !agent.model && !agent.tools;
    const at = implied ? firstUse(goal.steps, name) : `agents.${name}`;
    if (agent.source === "goal") {
      const vendor = VENDORS.get(agent.runner);
      if (!vendor) {
        fail(at, unsupported(agent.runner));
        continue;
      }
      const skills: ResolvedSkill[] = [];
      for (const [i, name] of agent.skills.entries()) {
        const skill = await readSkill(`${at}.skills[${i}]`, name, vendor);
        if (skill) skills.push(skill);
      }
      const { runner, model, instructions, tools } = agent;
      agents[name] = { runner, model, instructions, tools: { terms: "neutral", allow: tools }, skills };
    } else {
      const resolved = await readAgent(at, agent);
      if (resolved) agents[name] = resolved;
    }
    const resolved = agents[name];
    const vendor = resolved && VENDORS.get(resolved.runner);
    if (!resolved || !vendor) continue;
    const { tools } = resolved;
    try {
      vendor.checkTools(tools);
      // It's told only what each skill is for, and reads the rest itself.
      if (resolved.skills.length > 0 && !vendor.readsFiles(tools)) fail(at, "has skills, but can't read files to open them: give it read");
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

const UNCOMMITTED = "; it's in the folder, but not in the commit the work starts from";
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(:[A-Za-z0-9][A-Za-z0-9_-]*)?$/;

interface Place {
  files: Files;
  /** The repo's folder, when `files` is a commit: to say why something isn't found. */
  uncommitted?: Files;
  agentsDir: string;
  /** Where a skill can be, in order. */
  skillsDirs: string[];
  /** `<plugin>:`, or empty for the repo. */
  prefix: string;
  /** The name without the prefix. */
  rest: string;
}

type Match = { file: string } & ({ definition: AgentFile } | { error: string });

/** The agent files for `place.rest`. One that can't be read goes by its file name. */
async function findAgents(files: Files, place: Place, vendor: Vendor): Promise<Match[]> {
  const matches: Match[] = [];
  for (const relative of await files.list(place.agentsDir)) {
    if (!relative.endsWith(vendor.agentExtension)) continue;
    const file = `${place.agentsDir}/${relative}`;
    const folders = relative.split("/");
    let name = (folders.pop() ?? "").slice(0, -vendor.agentExtension.length);
    let match: Match;
    try {
      const definition = vendor.parseAgent(await files.read(file));
      name = definition.name ?? name;
      match = { file, definition };
    } catch (err) {
      match = { file, error: messageOf(err) };
    }
    // In a plugin, Claude Code makes a subfolder part of the name.
    if ((place.prefix ? [...folders, name].join(":") : name) === place.rest) matches.push(match);
  }
  return matches;
}

async function resolveWorkspace(
  { workspace }: Goal,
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

  const common = { path: root, ...(workspace.setup && { setup: workspace.setup }) };
  if (workspace.isolation === "none") return { workspace: { ...common, isolation: "none" }, files: folderFiles(root) };

  // Prints "true", then the path from the repo's root: nothing when this is the root.
  const position = await git(root, ["rev-parse", "--is-inside-work-tree", "--show-prefix"]);
  if (position?.trim() !== "true") return fail(at, `${root} isn't the root of a git repo, which a worktree needs`);

  const { branch, base } = workspace;
  const commitOf = async (ref: string) => (await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))?.trim();
  const existing = await commitOf(`refs/heads/${branch}`);
  if (was) {
    const startCommit = was.startCommit && (await commitOf(was.startCommit));
    if (!existing || !startCommit) return fail("workspace.branch", `branch "${branch}" is gone, so the goal can't go on; start it again`);
    return {
      workspace: { ...common, isolation: "worktree", branch, create: false, startCommit },
      files: commitFiles(root, startCommit),
      uncommitted: folderFiles(root),
    };
  }
  if (base && existing) return fail("workspace.branch", `branch "${branch}" already exists; leave out base to continue it`);
  if (!base && !existing) return fail("workspace.branch", `branch "${branch}" doesn't exist; set base to create it`);
  const startCommit = base ? await commitOf(base) : existing;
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
