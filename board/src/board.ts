// The board's logic: projects, goals and the library, and running goals with the engine
// in this process. What a goal does is the engine's, and what a file means is the
// builder's: this keeps goals, builds them when they start, and waits for a person when
// the engine asks.
import { rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  addStarterSet,
  buildErrorText,
  buildGoal,
  checkPlugins,
  checkProject,
  deleteLibraryFile,
  deleteProjectBranch,
  goalName,
  inspectProjectFolder,
  isAgentName,
  libraryAgent,
  libraryDir,
  libraryLoop,
  libraryTemplates,
  newTeam,
  prepareProject,
  projectBranches,
  projectChanges,
  pushProject,
  repoParts,
  type RepoParts,
  readConfig,
  readLibrary,
  saveConfig,
  saveLibraryFile,
  limitProblems,
  setLimits,
  starterRunners,
  moveToBranch,
  switchProject,
  type Library,
  type LibraryKind,
  type LimitChanges,
  type PluginInfo,
  type Problem,
  type ProjectBranches,
  type ProjectFolder,
} from "@telos/builder";
import {
  forgetGoal,
  parseGoal,
  roundCommits,
  checkSetup,
  resolveGoal,
  runGoal,
  checkStart,

  countedTokens,
  summarize,
  supportedRunners,
  type Approval,
  type GoalEvent,
  type GoalState,
  type GoalStats,
  type Goal,
  type Runner,
  type Setup,
} from "@telos/engine";
import { branchChanges, branchesOf, changesBetween, commitsAhead, firstCommit, hasBranch, inspectFolder, isMerged, mergeBranch, pushBranch, unmergedInto, Worktree, type BranchChanges, type FileChange, type FirstCommit } from "@telos/git";

export type { PluginInfo, ProjectBranches } from "@telos/builder";
export type { BranchChanges, FileChange } from "@telos/git";
import { HAS_TERMINAL, openFolder, type OpenIn } from "./open.ts";
import type { Backup, FoundRow, GoalRow, Outcome, Place, ProjectRow, Choice, Settings, Store } from "./store.ts";

export type { Backup, FoundText, Place, Choice } from "./store.ts";

export interface BoardOptions {
  store: Store;
  /** Each goal's agent runs get a folder in it, named for the goal. Absolute. */
  runsDir: string;
  /** Where worktrees go. Absolute. */
  worktreesDir: string;
  /** Where the user's settings are, with the library's place: config.yaml. Absolute. */
  configDir: string;
  /** By the name agents use. Default: the engine's. */
  runners?: Record<string, Runner>;
  /** Opens a folder for the person at this computer. Default: with the system's programs. */
  openFolder?: (folder: string, where: OpenIn) => Promise<void>;
}

/**
 * new: never run. running, waiting: running now, and waiting for a person. interrupted:
 * the board stopped while it ran, so it can be resumed. The rest are how it ended.
 */
export type Status = "new" | "running" | "waiting" | "interrupted" | Outcome["status"];

/** The board's columns. In Progress and Needs You only follow from the goal: a person can put it in the others, as `moves` says. */
export type Column = "backlog" | "ready" | "progress" | "input" | "complete" | "stopped";
export const COLUMNS: readonly Column[] = ["backlog", "ready", "progress", "input", "complete", "stopped"];

/** What a running goal is waiting for a person to do. */
export type Waiting =
  /** `name` is who the agent is, when its goal file says: `agent` is its key. */
  | { kind: "question"; step: string; round: number; agent: string; name?: string; question: string }
  | { kind: "approval"; step: string; round: number; summary: string };

export interface ProjectSummary {
  id: string;
  name: string;
  folder: string;
  yaml: string;
  /** What's wrong with its YAML. Goals can't start until it's fixed. */
  problems: Problem[];
}

/** A path with "/", and "~" for the home folder. */
export function asWritten(file: string): string {
  const inHome = path.relative(homedir(), file);
  const outside = inHome === ".." || inHome.startsWith(`..${path.sep}`) || path.isAbsolute(inHome);
  return (outside ? file : path.join("~", inHome)).replaceAll(path.sep, "/");
}

/** The library, and what a new file in it starts as. */
export interface LibraryView extends Library {
  /** Its folder, as people write it: ~/.telos. */
  shownDir: string;
  templates: Record<LibraryKind, string>;
}

export interface GoalSummary {
  id: string;
  projectId: string;
  title: string;
  objective: string;
  loop?: Choice;
  roles: Record<string, Choice>;
  /** Those it was given instead of its project's, before it started. Null is no limit. */
  limits?: LimitChanges;
  column: Column;
  /** Where a person can put it now. */
  moves: Place[];
  position: number;
  status: Status;
  /** What it needs before it can be built, such as an objective. Only before it starts: the builder says the rest when it moves to Ready. */
  problems: string[];
  /** Why it couldn't start, the last time it tried. */
  startErrors: string[];
  createdAt: string;
  /** When it last did anything, or was made. */
  lastAt: string;
  /** Set when it starts. Its branch is goals/<name>. */
  name?: string;
  /** What it's doing, while it runs. */
  now?: Now;
  waiting?: Waiting;
  outcome?: Outcome;
  /** It's complete, and it's a while since it did anything: the board leaves it out unless asked. */
  old?: true;
  /** What its agents have used, as its limit counts it, up to the last one that ended. Missing if that's none. */
  tokens?: number;
  /** Its loop's steps, by id, once it has started, if there's more than one: so a card can say which it's in. */
  steps?: string[];
  /** Who its agents are, as its goal file names them, once it has started. `reviews` if that's all it does. */
  agents?: { name: string; reviews: boolean }[];
}

/** What can be chosen for a goal until it starts. A `loop` of null is none. */
export interface Choices {
  title?: string;
  objective?: string;
  loop?: Choice | null;
  roles?: Record<string, Choice>;
  /** All of those it has instead of its project's: one that's left out is the project's. Null is no limit. */
  limits?: LimitChanges;
}

/** A project's branches, with those that are goals'. */
export interface BranchesView extends ProjectBranches {
  goals: GoalsBranch[];
}

/** A started goal's branch, while the repo has it. */
export interface GoalsBranch {
  id: string;
  projectId: string;
  title: string;
  branch: string;
  /** The branch it started from. */
  base: string;
  /** Commits with work the base doesn't have. Missing if the repo no longer has the base. */
  commits?: number;
  /** It's complete, with work to merge, and the project's folder is on its base. */
  canMerge: boolean;
  /** Not while the goal can still run, since it needs it. */
  canDelete: boolean;
}

/** The most days that can be set, about ten years. */
const MOST_DAYS = 3650;

/** The settings, and what they're about. */
export interface SettingsView extends Settings {
  /** The library's folder, and the one it has when none is set. Absolute. */
  library: string;
  defaultLibrary: string;
  database: { file: string; bytes: number };
  /** The newest copy in `backupDir`. */
  lastBackup?: Backup;
}

/** How many goals a search finds: more than anyone reads through. */
const FOUND = 50;

/** A goal that a search found, and where. */
export type FoundGoal = Omit<FoundRow, "row"> & { goal: GoalSummary };
/** `more` if there are others, which weren't as good a match. */
export interface Found {
  goals: FoundGoal[];
  more: boolean;
}

/** What's left to do about a complete goal. */
export interface CompleteGoal {
  id: string;
  title: string;
  /** Not one that a person ended. */
  passed: boolean;
  /** The board leaves it out unless asked. */
  old?: true;
  /** While the repo has it. `unmerged` if it has work that `base`, the branch it started from, doesn't. */
  branch?: { name: string; base: string; unmerged: boolean };
}

type GoalBranch = { ok: true; folder: string; branch: string; base: string; startCommit?: string } | { ok: false; errors: string[] };

/** What a running goal is doing, for its card. */
export interface Now {
  step: string;
  round: number;
  /** Missing if there's no limit. */
  maxRounds?: number;
  /** Such as "coder working". */
  doing: string;
  tone: "working" | "validating" | "reviewing";
}

export interface GoalDetail extends GoalSummary {
  /** The goal file it runs, once it has started. */
  goalText?: string;
  /** What its goal file says, for showing: its steps, limits, agents and branch. */
  plan?: Plan;
  events: GoalEvent[];
  stats?: GoalStats;
}

/** What a started goal's file says, for showing. */
export interface Plan extends Pick<Goal, "objective" | "instructions" | "steps" | "guardrails" | "agents"> {
  /** The command run before the first step. */
  setup?: string;
  branch?: string;
  base?: string;
}

/** For pages: each event as it happens, and a goal whenever it changes. */
export type Update =
  | { type: "event"; goalId: string; event: GoalEvent }
  | { type: "goal"; goal: GoalSummary }
  /** Its goal file was made, as it started, or changed, as its limits do. */
  | { type: "file"; goalId: string; goalText: string; plan?: Plan }
  | { type: "removed"; goalId: string };

export type Done = { ok: true } | { ok: false; errors: string[] };
/** `asks` says it needs a choice first: what to do with `files`, which aren't committed. */
export type Moved = { ok: true } | { ok: false; errors: string[]; asks?: true; files?: string[] };
export type Made = { ok: true; id: string } | { ok: false; errors: string[] };

interface Active {
  stop: AbortController;
  /** Settles when the goal has ended and its outcome is kept. */
  done: Promise<void>;
  waiting?: Waiting & { settle: (value: string | Approval) => void };
  now?: Now;
}

/** Listened to for every goal. */
const ALL = "*";

export class Board {
  readonly #options: BoardOptions;
  /** What `setup` last found. */
  #checked: Setup | undefined;
  readonly #active = new Map<string, Active>();
  /** Goals being ended, or deleted with their branch, which can't start meanwhile. */
  readonly #ending = new Set<string>();
  readonly #listeners = new Map<string, Set<(update: Update) => void>>();
  #folderWork: Promise<unknown> = Promise.resolve();

  constructor(options: BoardOptions) {
    for (const key of ["runsDir", "worktreesDir", "configDir"] as const) {
      if (!path.isAbsolute(options[key])) throw new Error(`${key} must be an absolute path: ${options[key]}`);
    }
    this.#options = options;
  }

  // ---------- The library ----------

  /** Reads it again: it's files, which can change outside the board. */
  async library(): Promise<LibraryView> {
    const library = await readLibrary(await this.#libraryDir());
    return { ...library, shownDir: asWritten(library.dir), templates: libraryTemplates(...this.#starter(this.#checked)) };
  }

  /** Saves an agent or loop. With `oldName`, it was renamed: the old file goes. */
  async saveLibraryFile(kind: LibraryKind, name: string, text: string, oldName?: string): Promise<Done> {
    const dir = await this.#libraryDir();
    const saved = await saveLibraryFile(dir, kind, name, text);
    if (!saved.ok) return { ok: false, errors: saved.problems.map(problemText) };
    if (oldName !== undefined && oldName !== name) await deleteLibraryFile(dir, kind, oldName);
    return { ok: true };
  }

  async deleteLibraryFile(kind: LibraryKind, name: string): Promise<Done> {
    const deleted = await deleteLibraryFile(await this.#libraryDir(), kind, name);
    return deleted ? { ok: true } : { ok: false, errors: [`the library has no ${kind === "agents" ? "agent" : "loop"} "${name}"`] };
  }

  /** Adds a coder, a reviewer and a loop for them, where the library doesn't have them. */
  async addStarterSet(): Promise<{ ok: true; added: string[] } | { ok: false; errors: string[] }> {
    try {
      // Checked now: you may have just signed in.
      const added = await addStarterSet(await this.#libraryDir(), ...this.#starter(await this.setup()));
      return { ok: true, added };
    } catch (err) {
      return { ok: false, errors: [messageOf(err)] };
    }
  }

  /** Whether this computer can run goals: git, and each vendor. */
  async setup(): Promise<Setup> {
    return (this.#checked = await checkSetup(this.#options.runners));
  }

  /** The runner for new agents, the first that's ready, and every model it has here, if it says. */
  #starter(setup: Setup | undefined): [runner: string, models?: string[]] {
    const runners = this.#runners().filter((r) => starterRunners.includes(r));
    const runner = runners.find((r) => setup?.runners[r]?.state === "ready") ?? runners[0] ?? this.#runners()[0]!;
    const { models, moreModels } = setup?.runners[runner] ?? {};
    return models && !moreModels ? [runner, models] : [runner];
  }

  /** The runners agents can name here. */
  #runners(): string[] {
    return this.#options.runners ? Object.keys(this.#options.runners) : supportedRunners();
  }

  async #libraryDir(): Promise<string> {
    const { configDir } = this.#options;
    return libraryDir(configDir, await readConfig(configDir));
  }

  // ---------- Settings ----------

  async settings(): Promise<SettingsView> {
    const { store, configDir } = this.#options;
    const settings = store.settings();
    const lastBackup = store.lastBackup(settings.backupDir);
    return { ...settings, library: await this.#libraryDir(), defaultLibrary: configDir, database: store.database(), ...(lastBackup && { lastBackup }) };
  }

  /** Nothing is moved when the library's folder changes: its agents and loops are the ones there. */
  async saveSettings({ library, shownDays }: { library?: string; shownDays?: number | null }): Promise<Done> {
    const { store, configDir } = this.#options;
    if (shownDays != null && !(Number.isInteger(shownDays) && shownDays >= 1 && shownDays <= MOST_DAYS)) return { ok: false, errors: [`days must be a whole number from 1 to ${MOST_DAYS}`] };
    if (library !== undefined) {
      const wrong = await notAFolder(library);
      if (wrong) return { ok: false, errors: [wrong] };
      try {
        const { library: _, ...config } = await readConfig(configDir);
        const dir = path.resolve(library);
        await saveConfig(configDir, { ...config, ...(path.relative(configDir, dir) !== "" && { library: dir }) });
      } catch (err) {
        return { ok: false, errors: [messageOf(err)] };
      }
    }
    if (shownDays !== undefined) {
      const before = this.#oldBefore();
      store.saveSettings({ shownDays });
      const after = this.#oldBefore();
      // Pages hear of the ones that this takes off the board, or brings back.
      for (const row of store.goals()) if (row.lastAt < before !== row.lastAt < after) this.#notify(row.id);
    }
    return { ok: true };
  }

  /** Copies the database into a folder, which is where the next one goes too. */
  async backUp(dir: string): Promise<{ ok: true; backup: Backup } | { ok: false; errors: string[] }> {
    const { store } = this.#options;
    const wrong = await notAFolder(dir);
    if (wrong) return { ok: false, errors: [wrong] };
    try {
      const backupDir = path.resolve(dir);
      const backup = store.backUp(backupDir);
      store.saveSettings({ backupDir });
      return { ok: true, backup };
    } catch (err) {
      return { ok: false, errors: [`couldn't back up: ${messageOf(err)}`] };
    }
  }

  /** The time before which a goal that's complete is old. Every time is after "". */
  #oldBefore(): string {
    const { shownDays } = this.#options.store.settings();
    return shownDays === null ? "" : new Date(Date.now() - shownDays * 24 * 60 * 60 * 1000).toISOString();
  }

  // ---------- Projects ----------

  /** What's at a folder, for the form that adds a project. */
  inspect(folder: string): Promise<ProjectFolder> {
    return inspectProjectFolder(folder);
  }

  /** What a folder's first commit would have, to see before it's made. */
  async firstCommit(folder: string): Promise<({ ok: true } & FirstCommit) | { ok: false; errors: string[] }> {
    const { kind } = await inspectProjectFolder(folder);
    if (kind !== "folder" && kind !== "repo") return { ok: false, errors: [`there's no folder ${folder}`] };
    try {
      return { ok: true, ...(await firstCommit(folder)) };
    } catch (err) {
      return { ok: false, errors: [(err as Error).message] };
    }
  }

  projects(): ProjectSummary[] {
    return this.#options.store.projects().map(projectSummary);
  }

  /** Adds a project for a folder, getting the folder ready as the builder's `prepareProject` does. */
  async addProject({ name, folder, ...how }: { name: string } & Parameters<typeof prepareProject>[0]): Promise<Made> {
    const errors = this.#projectNameErrors(name.trim());
    if (!path.isAbsolute(folder)) errors.push(`give the folder's absolute path: ${folder}`);
    if (errors.length > 0) return { ok: false, errors };
    const ready = await prepareProject({ folder, ...how });
    if (!ready.ok) return ready;
    const id = crypto.randomUUID();
    this.#options.store.addProject({ id, name: name.trim(), folder, yaml: ready.yaml, createdAt: new Date().toISOString() });
    return { ok: true, id };
  }

  /** The project repo's agents and loops, which a goal can choose: as building would find them, each usable or saying why not. */
  async repoParts(id: string): Promise<({ ok: true } & RepoParts) | { ok: false; errors: string[] }> {
    const project = this.#options.store.project(id);
    if (!project) return { ok: false, errors: ["there's no such project"] };
    const listed = await repoParts({ text: project.yaml, dir: project.folder, name: `the project "${project.name}"` });
    return listed.ok ? listed : { ok: false, errors: listed.errors.map((e) => buildErrorText(e)) };
  }

  /** The branch a project's goals start from, the one its folder is on, and what it can switch to. */
  async branches(id: string): Promise<({ ok: true } & BranchesView) | { ok: false; errors: string[] }> {
    const project = this.#options.store.project(id);
    if (!project) return { ok: false, errors: ["there's no such project"] };
    const found = await projectBranches({ text: project.yaml, dir: project.folder });
    if (!found.ok) return found;
    const there = new Set([...found.branches, ...found.inWorktrees]);
    const goals = this.#goalBranches(project).filter((g) => there.has(g.branch));
    const bases = [...new Set(goals.map((g) => g.base))].map((base) => goals.filter((g) => g.base === base));
    const unmerged = new Set((await Promise.all(bases.map((its) => unmergedInto(its[0]!.folder, its[0]!.base, its.map((g) => g.branch))))).flat());
    return {
      ...found,
      goals: await Promise.all(
        goals.map(async ({ row, folder, branch, base }) => ({
          id: row.id,
          projectId: row.projectId,
          title: row.title,
          branch,
          base,
          ...(there.has(base) && { commits: unmerged.has(branch) ? await commitsAhead(folder, branch, base) : 0 }),
          canMerge: isComplete(row) && !this.#active.has(row.id) && unmerged.has(branch) && base === found.current,
          canDelete: this.#canDeleteBranch(row),
        })),
      ),
    };
  }

  /** The branches of every project's goals in this one's folder: two projects can have the same one. */
  #goalBranches(project: ProjectRow): { row: GoalRow; folder: string; branch: string; base: string }[] {
    return this.#options.store.goals().flatMap((row) => {
      const its = this.#branchOf(row.id);
      return its.ok && path.relative(its.folder, project.folder) === "" ? [{ row, folder: its.folder, branch: its.branch, base: its.base }] : [];
    });
  }

  #canDeleteBranch(row: GoalRow): boolean {
    return isComplete(row) && !this.#active.has(row.id);
  }

  /**
   * Puts the project's folder on a branch, and makes it the one its goals start from. With
   * `create` it's a new one, from the branch `from` or else from where the folder is. Goals that have started keep the base they have. Gives its new YAML.
   */
  switchProject(id: string, branch: string, options: { create: boolean; from?: string }): Promise<{ ok: true; yaml: string } | { ok: false; errors: string[] }> {
    const { store } = this.#options;
    return this.#inFolder(async () => {
      const project = store.project(id);
      if (!project) return { ok: false, errors: ["there's no such project"] };
      const switched = await switchProject({ text: project.yaml, dir: project.folder }, branch, options);
      if (!switched.ok) return switched;
      store.updateProject(id, { yaml: switched.text });
      return { ok: true, yaml: switched.text };
    });
  }

  /**
   * Moves what's on the project's base and wasn't pushed to a new branch, which its goals then
   * start from. Those that aren't merged yet, or whose work moved, merge into the new one too.
   */
  moveToBranch(id: string, branch: string): Promise<{ ok: true; yaml: string } | { ok: false; errors: string[] }> {
    const { store } = this.#options;
    return this.#inFolder(async () => {
      const project = store.project(id);
      if (!project) return { ok: false, errors: ["there's no such project"] };
      const moved = await moveToBranch({ text: project.yaml, dir: project.folder }, branch);
      if (!moved.ok) return moved;
      store.updateProject(id, { yaml: moved.text });
      const goals = this.#goalBranches(project).filter((g) => g.base === moved.from);
      const left = goals.length > 0 ? await unmergedInto(project.folder, moved.from, goals.map((g) => g.branch)) : [];
      for (const { row, branch: its } of goals) if (!isComplete(row) || left.includes(its)) store.setBase(row.id, branch);
      return { ok: true, yaml: moved.text };
    });
  }

  /** What a project's goals would get from plugins at these paths, whether or not it has them yet. */
  async plugins(id: string, paths: string[]): Promise<PluginInfo[]> {
    const project = this.#options.store.project(id);
    return project ? checkPlugins(project.folder, paths) : [];
  }

  /** What a branch of a project's repo has that its main branch doesn't. */
  async branchChanges(id: string, branch: string): Promise<{ ok: true; changes: BranchChanges } | { ok: false; errors: string[] }> {
    const project = this.#options.store.project(id);
    return project ? projectChanges({ text: project.yaml, dir: project.folder }, branch) : { ok: false, errors: ["there's no such project"] };
  }

  /**
   * Deletes a branch of a project's repo, here only. A goal's goes once the goal is
   * complete, or with `deleting`, the goal being deleted, and its worktree goes with it.
   * Without `force`, `asks` says there's something to lose. `commit` is what it was on, to
   * bring it back.
   */
  deleteBranch(id: string, branch: string, { force, deleting }: { force: boolean; deleting?: string }): Promise<{ ok: true; commit: string } | { ok: false; errors: string[]; asks?: true }> {
    const { store, worktreesDir } = this.#options;
    return this.#inFolder(async () => {
      const project = store.project(id);
      if (!project) return { ok: false, errors: ["there's no such project"] };
      const goals = this.#goalBranches(project);
      const its = goals.filter((g) => g.branch === branch);
      const needs = its.find(({ row }) => row.id !== deleting && !this.#canDeleteBranch(row));
      if (needs) return { ok: false, errors: [`the goal "${needs.row.title}" needs it until it's complete`] };
      const reasons: string[] = [];
      for (const goal of goals) {
        if (goal.base === branch && !(await isMerged(goal.folder, goal.branch, branch))) reasons.push(`the goal "${goal.row.title}" started from it and isn't merged into it`);
      }
      return deleteProjectBranch({ text: project.yaml, dir: project.folder }, branch, { force, reasons, ...(its.length > 0 && { worktreesDir }) });
    });
  }

  /** Pushes the branch a project's goals start from and merge into, as one commit if `squash` has a message for it, with a link to open a pull request if there is one. The main branch goes as it is, straight to the remote's. */
  async pushProject(id: string, options: { squash?: string } = {}): Promise<{ ok: true; branch: string; remote: string; link?: string } | { ok: false; errors: string[] }> {
    const project = this.#options.store.project(id);
    return project ? pushProject({ text: project.yaml, dir: project.folder }, options) : { ok: false, errors: ["there's no such project"] };
  }

  /** Changes its name or YAML. Goals that have started keep the goal file they were built with. */
  updateProject(id: string, changes: { name?: string; yaml?: string }): Done {
    const { store } = this.#options;
    if (!store.project(id)) return { ok: false, errors: ["there's no such project"] };
    const name = changes.name?.trim();
    const errors = name === undefined ? [] : this.#projectNameErrors(name, id);
    if (changes.yaml !== undefined) errors.push(...checkProject(changes.yaml).map(problemText));
    if (errors.length > 0) return { ok: false, errors };
    store.updateProject(id, { ...(name !== undefined && { name }), ...(changes.yaml !== undefined && { yaml: changes.yaml }) });
    return { ok: true };
  }

  /** Deletes it with its goals, unless one is running. */
  async deleteProject(id: string): Promise<Done> {
    const { store } = this.#options;
    const goals = store.goals(id).map((goal) => ({ id: goal.id, progress: store.progress(goal.id) }));
    if (goals.some((g) => this.#active.has(g.id))) return { ok: false, errors: ["stop its running goals first"] };
    store.deleteProject(id);
    for (const goal of goals) this.#emit(goal.id, { type: "removed", goalId: goal.id });
    for (const goal of goals) await this.#cleanUp(goal.id, goal.progress);
    return { ok: true };
  }

  #projectNameErrors(name: string, id?: string): string[] {
    if (!name) return ["give it a name"];
    const taken = this.#options.store.projects().some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase());
    return taken ? [`there's a project named "${name}" already`] : [];
  }

  // ---------- Goals ----------

  /** Every goal the board shows: not the old ones. */
  async goals(): Promise<GoalSummary[]> {
    return this.#options.store.goalsSince(this.#oldBefore()).map((goal) => this.#summary(goal));
  }

  /** A project's old goals. */
  async oldGoals(projectId: string): Promise<GoalSummary[]> {
    return this.#options.store.goalsBefore(this.#oldBefore(), projectId).map((goal) => this.#summary(goal));
  }

  /** Goals with all these words in their title, objective or result, old ones too. In one project, or all. */
  async search(words: string, projectId?: string): Promise<Found> {
    const found = this.#options.store.search(words, { ...(projectId !== undefined && { projectId }), limit: FOUND + 1 });
    return { goals: found.slice(0, FOUND).map(({ row, ...where }) => ({ goal: this.#summary(row), ...where })), more: found.length > FOUND };
  }

  async goal(id: string): Promise<GoalDetail | undefined> {
    const row = this.#options.store.goal(id);
    if (!row) return undefined;
    const events = this.#options.store.events(id);
    const stats = summarize(events);
    const plan = row.goalText === undefined ? undefined : planOf(row.goalText);
    return { ...this.#summary(row), ...(row.goalText !== undefined && { goalText: row.goalText }), ...(plan && { plan }), events, ...(stats && { stats }) };
  }

  /** A goal in the Backlog: only its choices, until it starts. */
  async addGoal(choices: { projectId: string; title: string; objective?: string; loop?: Choice; roles?: Record<string, Choice>; limits?: LimitChanges }): Promise<Made> {
    const { store } = this.#options;
    if (!store.project(choices.projectId)) return { ok: false, errors: ["there's no such project"] };
    if (!choices.title.trim()) return { ok: false, errors: ["give it a title"] };
    const wrong = limitProblems(choices.limits ?? {});
    if (wrong.length > 0) return { ok: false, errors: wrong };
    const id = crypto.randomUUID();
    store.addGoal({
      id,
      projectId: choices.projectId,
      title: choices.title.trim(),
      objective: choices.objective ?? "",
      ...(choices.loop && { loop: choices.loop }),
      roles: choices.roles ?? {},
      ...(choices.limits && { limits: choices.limits }),
      place: "backlog",
      position: store.lastPosition(choices.projectId) + 1,
      createdAt: new Date().toISOString(),
    });
    this.#notify(id);
    return { ok: true, id };
  }

  /** Changes its choices, until it starts. */
  async updateGoal(id: string, choices: Choices): Promise<Done> {
    const { store } = this.#options;
    const row = store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    if (row.goalText) return { ok: false, errors: ["it has started, so its choices are kept as they were"] };
    if (choices.title !== undefined && !choices.title.trim()) return { ok: false, errors: ["give it a title"] };
    const wrong = limitProblems(choices.limits ?? {});
    if (wrong.length > 0) return { ok: false, errors: wrong };
    store.updateChoices(id, {
      ...(choices.title !== undefined && { title: choices.title.trim() }),
      ...(choices.objective !== undefined && { objective: choices.objective }),
      ...(choices.loop !== undefined && { loop: choices.loop ?? undefined }),
      ...(choices.roles !== undefined && { roles: choices.roles }),
      ...(choices.limits !== undefined && { limits: choices.limits }),
    });
    this.#notify(id);
    return { ok: true };
  }

  /**
   * The goal file it would get if it started now, with these choices over its own. Nothing is
   * saved. `problems` are what would stop the file from running; whether its vendors are ready
   * is only checked when it starts.
   */
  async previewGoal(id: string, { loop, ...choices }: Choices = {}): Promise<{ ok: true; goalText: string; problems: string[] } | { ok: false; errors: string[] }> {
    const row = this.#options.store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    if (row.goalText) return { ok: false, errors: ["it has started, so it has its goal file"] };
    const { loop: its, ...rest } = row;
    const chosen = loop === undefined ? its : loop;
    const built = await this.#build({ ...rest, ...choices, ...(chosen && { loop: chosen }) });
    if (!built.ok) return built;
    const checked = await this.#resolve(built.text, built.goalDir, undefined);
    return { ok: true, goalText: built.text, problems: checked.ok ? [] : checked.errors };
  }

  /**
   * Puts it in a column, where its `moves` let it go. Ready starts it, or resumes it from
   * Stopped. Stopped stops it, or sets aside one that needs you. Complete ends it: see
   * `#end`. In Backlog and Ready it goes before `before`, or at the end.
   */
  async moveGoal(id: string, place: Place, { before, uncommitted }: { before?: string; uncommitted?: "commit" | "leave" } = {}): Promise<Moved> {
    const { store } = this.#options;
    const row = store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    const { column, moves } = this.#summary(row);
    if (!moves.includes(place)) return { ok: false, errors: [whyNot(column, place)] };
    if (place === "complete") return this.#end(id, uncommitted);
    if (place === "stopped") {
      const active = this.#active.get(id);
      if (active) {
        active.stop.abort();
        await active.done;
      } else store.setPlace(id, place);
      this.#notify(id);
      return { ok: true };
    }
    if (row.goalText !== undefined) return this.run(id);
    const others = store.goals(row.projectId).filter((g) => g.place === place && g.id !== id);
    const at = before === undefined ? -1 : others.findIndex((g) => g.id === before);
    const position = at < 0 ? (others.at(-1)?.position ?? 0) + 1 : at === 0 ? others[0]!.position - 1 : (others[at - 1]!.position + others[at]!.position) / 2;
    store.move(id, place, position);
    this.#notify(id);
    return place === "ready" ? this.run(id) : { ok: true };
  }

  /**
   * Ends a goal that hasn't passed, for good: its branch can be merged as it is, and it
   * can't be resumed. One waiting for a person is stopped first. With changes in its
   * worktree that aren't committed, which merging would miss, it `asks`, unless
   * `uncommitted` says to commit them to the branch or leave them there.
   */
  async #end(id: string, uncommitted: "commit" | "leave" | undefined): Promise<Moved> {
    const { store } = this.#options;
    if (this.#ending.has(id)) return { ok: false, errors: ["it's being ended or deleted already"] };
    this.#ending.add(id);
    try {
      const its = this.#branchOf(id);
      const worktree = its.ok ? await Worktree.find(its.folder, its.branch) : undefined;
      const asks = async (): Promise<Moved | undefined> => {
        const files = uncommitted === undefined ? ((await worktree?.uncommitted()) ?? []) : [];
        return files.length > 0 ? { ok: false, errors: ["its worktree has changes that aren't committed"], asks: true, files } : undefined;
      };
      // Asked before it's stopped, so thinking again leaves it waiting.
      const asked = await asks();
      if (asked) return asked;
      const active = this.#active.get(id);
      if (active) {
        active.stop.abort();
        await active.done;
        const left = await asks();
        if (left) return left;
      }
      if (uncommitted === "commit") await worktree?.commit(`${store.goal(id)!.name}: changes left when it was ended`);
      store.setPlace(id, "complete");
      await this.#cleanUp(id, store.progress(id));
    } catch (err) {
      return { ok: false, errors: [messageOf(err)] };
    } finally {
      this.#ending.delete(id);
    }
    this.#notify(id);
    return { ok: true };
  }

  /**
   * Deletes it with its events, unless it's running. With `branch`, its branch and worktree
   * go first, if they're there, and without `force` it `asks` if they have something to lose.
   */
  async deleteGoal(id: string, { branch = false, force = false }: { branch?: boolean; force?: boolean } = {}): Promise<{ ok: true } | { ok: false; errors: string[]; asks?: true }> {
    const { store } = this.#options;
    if (this.#active.has(id)) return { ok: false, errors: ["stop it first"] };
    if (this.#ending.has(id)) return { ok: false, errors: ["it's being ended or deleted already"] };
    const its = this.#branchOf(id);
    if (branch && its.ok) {
      // So it can't be resumed while its worktree goes.
      this.#ending.add(id);
      try {
        if (await hasBranch(its.folder, its.branch)) {
          const deleted = await this.deleteBranch(store.goal(id)!.projectId, its.branch, { force, deleting: id });
          if (!deleted.ok) return deleted;
        }
      } catch (err) {
        return { ok: false, errors: [messageOf(err)] };
      } finally {
        this.#ending.delete(id);
      }
    }
    const progress = store.progress(id);
    store.deleteGoal(id);
    this.#emit(id, { type: "removed", goalId: id });
    await this.#cleanUp(id, progress);
    return { ok: true };
  }

  /**
   * Once it can't be resumed: deletes its agent runs' folders, and what its vendor kept to go
   * on with. The events have what the agents were told. Only tidying up, so it doesn't matter
   * to the goal if it fails.
   */
  async #cleanUp(id: string, progress: ReturnType<Store["progress"]>): Promise<void> {
    if (progress) await forgetGoal(progress, this.#options.runners);
    await rm(path.join(this.#options.runsDir, id), { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }

  /**
   * Starts the goal, building it from its project and the library, or goes on from its
   * saved progress. Settles once it's running.
   */
  async run(id: string): Promise<Done> {
    const { store, runsDir, worktreesDir, runners } = this.#options;
    if (!store.goal(id)) return { ok: false, errors: ["there's no such goal"] };
    if (this.#active.has(id)) return { ok: false, errors: ["it's running already"] };
    if (this.#ending.has(id) || isComplete(store.goal(id)!)) return { ok: false, errors: [COMPLETE] };
    // Taken now, before anything waits, so it can't be started twice.
    const stop = new AbortController();
    let finished!: () => void;
    const active: Active = { stop, done: new Promise((resolve) => (finished = resolve)) };
    this.#active.set(id, active);

    const resolved = await this.#prepare(id);
    if (!resolved.ok) {
      this.#active.delete(id);
      finished();
      if (!store.goal(id)?.goalText) store.setStartErrors(id, resolved.errors);
      this.#notify(id);
      return resolved;
    }
    store.setOutcome(id, undefined);
    store.setPlace(id, undefined);
    this.#notify(id);

    void runGoal(resolved.goal, {
      worktreesDir,
      agentRunsDir: path.join(runsDir, id),
      signal: stop.signal,
      ...(runners && { runners }),
      // node:sqlite writes before returning, so events are kept in order.
      onEvent: (event) => {
        store.addEvent(id, event);
        this.#emit(id, { type: "event", goalId: id, event });
        const now = nowAfter(active.now, event);
        if (now !== active.now) {
          active.now = now;
          this.#notify(id);
        }
      },
      save: (state) => store.saveProgress(id, state),
      answer: ({ step, round, agent, name, question, signal }) => this.#ask<string>(id, active, { kind: "question", step, round, agent, ...(name && { name }), question }, signal),
      approve: ({ step, round, summary, signal }) => this.#ask<Approval>(id, active, { kind: "approval", step, round, summary }, signal),
    })
      .then(
        ({ eventError: _, ...result }) => store.setOutcome(id, result),
        (err: unknown) => store.setOutcome(id, { status: "failed", message: messageOf(err) }),
      )
      .then(() => (isComplete(store.goal(id)!) ? this.#cleanUp(id, store.progress(id)) : undefined))
      .finally(() => {
        this.#active.delete(id);
        finished();
        this.#notify(id);
      });
    return { ok: true };
  }

  /** Where a started goal works, if that's still there: its worktree, or the project's folder. `terminal` is whether one can be opened there. */
  async folder(id: string): Promise<{ ok: true; path: string; terminal: boolean } | { ok: false; errors: string[] }> {
    const { store } = this.#options;
    if (!store.goal(id)) return { ok: false, errors: ["there's no such goal"] };
    const ready = store.events(id).findLast((e) => e.type === "workspace_ready");
    if (!ready) return { ok: false, errors: ["it hasn't started, so it has no folder yet"] };
    const there = await stat(ready.path).then((s) => s.isDirectory(), () => false);
    return there ? { ok: true, path: ready.path, terminal: HAS_TERMINAL } : { ok: false, errors: [`its folder is gone: ${ready.path}`] };
  }

  /** Opens a started goal's folder on this computer. */
  async openFolder(id: string, where: OpenIn): Promise<Done> {
    const folder = await this.folder(id);
    if (!folder.ok) return folder;
    try {
      await (this.#options.openFolder ?? openFolder)(folder.path, where);
      return { ok: true };
    } catch (err) {
      return { ok: false, errors: [messageOf(err)] };
    }
  }

  /** What a started goal's branch changed since it left its base, and whether the base has it. */
  async changes(id: string): Promise<{ ok: true; changes: BranchChanges } | { ok: false; errors: string[]; gone?: true }> {
    const branch = this.#branchOf(id);
    if (!branch.ok) return branch;
    if (!(await hasBranch(branch.folder, branch.branch))) return { ok: false, errors: [`its branch ${branch.branch} was deleted`], gone: true };
    const found = await branchChanges(branch.folder, branch.branch, branch.base, branch.startCommit);
    return found.ok ? found : { ok: false, errors: [found.error] };
  }

  /**
   * What a round of a goal changed, as far as it's committed, or with `whole`, all its step
   * had by then. Read from git, which drops the commits some time after their branch is
   * deleted, unless they were merged.
   */
  async roundChanges(id: string, step: string, round: number, { whole }: { whole: boolean }): Promise<{ ok: true; files: FileChange[] } | { ok: false; errors: string[] }> {
    const branch = this.#branchOf(id);
    if (!branch.ok) return branch;
    const rounds = branch.startCommit ? roundCommits(this.#options.store.events(id), branch.startCommit).filter((r) => r.step === step) : [];
    const its = rounds.find((r) => r.round === round);
    if (!its) return { ok: false, errors: ["it has no such round"] };
    try {
      return { ok: true, files: await changesBetween(branch.folder, whole ? rounds[0]!.from : its.from, its.to) };
    } catch (err) {
      const gone = !(await hasBranch(branch.folder, branch.branch).catch(() => true));
      return { ok: false, errors: [gone ? `its branch ${branch.branch} was deleted, and git no longer has its commits` : messageOf(err)] };
    }
  }

  /**
   * Merges a complete goal's branch into its base, in the project folder, which must have
   * the base checked out and nothing uncommitted. Nothing is pushed.
   */
  async merge(id: string): Promise<{ ok: true; kind: "fast-forward" | "merge-commit" | "up-to-date"; commits: number } | { ok: false; errors: string[]; files?: string[] }> {
    const branch = this.#completeBranch(id, "merge");
    if (!branch.ok) return branch;
    const result = await this.#inFolder(() => mergeBranch(branch.folder, branch.branch, branch.base));
    return result.ok ? result : { ok: false, errors: [result.error], ...(result.files && { files: result.files }) };
  }

  /**
   * A project's complete goals: which still have a branch, so there's something to merge or
   * delete. Asked of git each time, since people use it there too.
   */
  async complete(projectId: string): Promise<CompleteGoal[]> {
    const { store } = this.#options;
    const rows = store.goals(projectId).filter((row) => isComplete(row) && !this.#active.has(row.id));
    const goals = rows.map((row) => ({ row, its: this.#branchOf(row.id) }));
    // Those with the same base are one question.
    const groups = new Map<string, { folder: string; base: string; branches: string[] }>();
    for (const { its } of goals) {
      if (!its.ok) continue;
      const key = JSON.stringify([its.folder, its.base]);
      const group = groups.get(key) ?? { folder: its.folder, base: its.base, branches: [] };
      group.branches.push(its.branch);
      groups.set(key, group);
    }
    /** By folder and branch. */
    const found = new Map<string, { unmerged: boolean }>();
    for (const { folder, base, branches } of groups.values()) {
      if ((await inspectFolder(folder)).kind !== "repo") continue;
      const there = await branchesOf(folder);
      const unmerged = await unmergedInto(folder, base, branches);
      for (const branch of [...there.branches, ...there.inWorktrees]) {
        if (branches.includes(branch)) found.set(JSON.stringify([folder, base, branch]), { unmerged: unmerged.includes(branch) });
      }
    }
    return goals.map(({ row, its }) => {
      const branch = its.ok ? found.get(JSON.stringify([its.folder, its.base, its.branch])) : undefined;
      return {
        id: row.id,
        title: row.title,
        passed: row.outcome?.status === "passed",
        ...(row.lastAt < this.#oldBefore() && { old: true }),
        ...(its.ok && branch && { branch: { name: its.branch, base: its.base, ...branch } }),
      };
    });
  }

  /** Pushes a complete goal's branch to the repo's remote, with a link to open a pull request if there is one. */
  async push(id: string): Promise<{ ok: true; remote: string; link?: string } | { ok: false; errors: string[] }> {
    const branch = this.#completeBranch(id, "push");
    if (!branch.ok) return branch;
    const result = await pushBranch(branch.folder, branch.branch, branch.base);
    return result.ok ? result : { ok: false, errors: [result.error] };
  }

  /** One change at a time to what a project's folder has checked out, so two can't meet there. */
  #inFolder<T>(change: () => Promise<T>): Promise<T> {
    const changed = this.#folderWork.then(change);
    this.#folderWork = changed.catch(() => {});
    return changed;
  }

  #completeBranch(id: string, act: string): GoalBranch {
    const branch = this.#branchOf(id);
    if (!branch.ok) return branch;
    if (this.#active.has(id)) return { ok: false, errors: [`it's running: ${act} it once it has passed`] };
    if (!isComplete(this.#options.store.goal(id)!)) return { ok: false, errors: [`it can still be resumed: move it to Complete, to ${act} it`] };
    return branch;
  }

  /**
   * The repo folder, branch and first commit of a started goal that has a worktree, as the
   * engine saved them when it set the goal up. Goals from before it saved the base have it in
   * their goal file.
   */
  #branchOf(id: string): GoalBranch {
    const { store } = this.#options;
    const row = store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    const workspace = store.progress(id)?.workspace;
    if (row.goalText === undefined || !workspace) return { ok: false, errors: ["it hasn't started, so it has no branch yet"] };
    const base = row.base ?? workspace.base ?? planOf(row.goalText)?.base;
    if (workspace.isolation !== "worktree" || !workspace.branch || !base) return { ok: false, errors: ["it works in the folder as it is, so it has no branch"] };
    return { ok: true, folder: workspace.path, branch: workspace.branch, base, ...(workspace.startCommit && { startCommit: workspace.startCommit }) };
  }

  /**
   * Changes a started goal's limits, or takes them away, in its kept goal file, so it can go
   * on past one when it's resumed. Not while it runs: the engine read them when it started.
   */
  setLimits(id: string, limits: LimitChanges): Done {
    const { store } = this.#options;
    const row = store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    if (row.goalText === undefined) return { ok: false, errors: ["it hasn't started: change its limits with its other choices"] };
    if (this.#active.has(id)) return { ok: false, errors: ["stop it first: it's running with the limits it started with"] };
    const changed = setLimits(row.goalText, limits);
    if (!changed.ok) return changed;
    store.setGoalText(id, changed.text);
    this.#sendFile(id, changed.text);
    this.#notify(id);
    return { ok: true };
  }

  /** Stops a running goal. Its progress is kept, to resume. */
  stop(id: string): boolean {
    const active = this.#active.get(id);
    active?.stop.abort();
    return active !== undefined;
  }

  /** Answers the question the goal is waiting on. False if it isn't waiting on one. */
  answer(id: string, answer: string): boolean {
    const waiting = this.#active.get(id)?.waiting;
    if (waiting?.kind !== "question") return false;
    waiting.settle(answer);
    return true;
  }

  /** Gives the approval the goal is waiting on. False if it isn't waiting on one. */
  approve(id: string, approval: Approval): boolean {
    const waiting = this.#active.get(id)?.waiting;
    if (waiting?.kind !== "approval") return false;
    waiting.settle(approval);
    return true;
  }

  /** Calls `listener` with updates on one goal, or with `"*"` on all of them. Returns how to stop. */
  listen(id: string, listener: (update: Update) => void): () => void {
    const listeners = this.#listeners.get(id) ?? new Set();
    this.#listeners.set(id, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#listeners.delete(id);
    };
  }

  /** Stops every running goal, and waits until they've ended. */
  async close(): Promise<void> {
    const active = [...this.#active.values()];
    for (const { stop } of active) stop.abort();
    await Promise.all(active.map(({ done }) => done));
  }

  /** The goal, ready to run: built the first time, and from its kept goal file after that. */
  async #prepare(id: string) {
    const { store } = this.#options;
    let row = store.goal(id)!;
    if (!row.goalText) {
      const built = await this.#build(row);
      if (!built.ok) return built;
      // Checked before it's kept, so a fix to the project or the library still reaches it.
      const checked = await this.#resolve(built.text, built.goalDir, undefined);
      if (!checked.ok) return checked;
      // The engine checks this too, but by then its agents can't be changed.
      const { problems } = await checkStart(checked.goal, this.#options.runners);
      if (problems.length > 0) return { ok: false as const, errors: problems };
      store.setBuilt(id, { name: built.name, goalDir: built.goalDir, goalText: built.text });
      this.#sendFile(id, built.text);
      return checked;
    }
    row = store.goal(id)!;
    return this.#resolve(row.goalText!, row.goalDir!, store.progress(id));
  }

  /** The goal file, from the project, the library and the goal's choices. */
  async #build(row: GoalRow): Promise<{ ok: true; text: string; name: string; goalDir: string } | { ok: false; errors: string[] }> {
    const { store } = this.#options;
    const project = store.project(row.projectId)!;
    const problems = this.#problems(row);
    if (problems.length > 0) return { ok: false, errors: problems };
    const name = await goalName(row.title, { text: project.yaml, dir: project.folder }, store.goalNames(project.id));
    // The loop and the library's agents go in by path.
    const library = await this.#libraryDir();
    // Each role's agent by its path: the builder reads them, and copies them in.
    const roles: Record<string, string> = {};
    let loop: string;
    try {
      if ("repo" in row.loop!) {
        const { repo } = row.loop;
        const parts = await this.repoParts(project.id);
        if (!parts.ok) return parts;
        const there = parts.loops.find((l) => l.name === repo);
        if (!there) throw new Error(`there's no loop "${repo}" in the repo's .telos/loops`);
        loop = there.file;
      } else loop = libraryLoop(library, row.loop!.library);
      for (const [role, choice] of Object.entries(row.roles)) {
        // A repo agent goes in by its name, so it mustn't read as a path.
        if ("repo" in choice && !isAgentName(choice.repo)) throw new Error(`"${choice.repo}" isn't a repo agent's name`);
        roles[role] = "library" in choice ? libraryAgent(library, choice.library) : choice.repo;
      }
    } catch (error) {
      return { ok: false, errors: [(error as Error).message] };
    }
    const built = await buildGoal({
      project: { text: project.yaml, dir: project.folder, name: `the project "${project.name}"` },
      team: { text: newTeam(roles), name: "the goal's team" },
      loop: { file: loop },
      name,
      objective: { text: row.objective },
      goalDir: project.folder,
    });
    if (!built.ok) return { ok: false, errors: built.errors.map((e) => buildErrorText(e, path.basename)) };
    const limited = setLimits(built.text, row.limits ?? {});
    if (!limited.ok) return limited;
    return { ok: true, text: limited.text, name, goalDir: project.folder };
  }

  async #resolve(text: string, goalDir: string, resume: ReturnType<Store["progress"]>) {
    const parsed = parseGoal(text);
    if (!parsed.ok) return { ok: false as const, errors: parsed.errors.map((e) => buildErrorText({ file: "the goal file", ...e })) };
    try {
      const resolved = await resolveGoal(parsed.goal, { goalDir, ...(resume && { resume }) });
      return resolved.ok ? resolved : { ok: false as const, errors: resolved.errors.map((e) => buildErrorText(e)) };
    } catch (err) {
      return { ok: false as const, errors: [messageOf(err)] };
    }
  }

  /** What a goal that hasn't started is missing, before it's built. What's wrong in the library is the builder's to say. */
  #problems(row: GoalRow): string[] {
    if (row.goalText) return [];
    const problems: string[] = [];
    const project = this.#options.store.project(row.projectId);
    if (project && checkProject(project.yaml).length > 0) problems.push(`the project "${project.name}" has mistakes in its YAML`);
    if (!row.loop) problems.push("choose a loop");
    return problems;
  }

  /** Waits for a person, until they answer or the goal stops. */
  #ask<T extends string | Approval>(id: string, active: Active, waiting: Waiting, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const giveUp = () => {
        active.waiting = undefined;
        reject(signal.reason);
        this.#notify(id);
      };
      if (signal.aborted) return giveUp();
      signal.addEventListener("abort", giveUp, { once: true });
      active.waiting = {
        ...waiting,
        settle: (value) => {
          signal.removeEventListener("abort", giveUp);
          active.waiting = undefined;
          resolve(value as T);
          this.#notify(id);
        },
      };
      this.#notify(id);
    });
  }

  #summary(row: GoalRow): GoalSummary {
    const active = this.#active.get(row.id);
    const status: Status = active ? (active.waiting ? "waiting" : "running") : row.outcome ? row.outcome.status : row.started ? "interrupted" : "new";
    const { settle: _, ...waiting } = active?.waiting ?? {};
    const column = columnOf(row.place, status);
    const progress = row.goalText === undefined ? undefined : this.#options.store.progress(row.id);
    const tokens = progress ? countedTokens(progress.tokens) : 0;
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      objective: row.objective,
      ...(row.loop !== undefined && { loop: row.loop }),
      roles: row.roles,
      ...(row.limits && { limits: row.limits }),
      column,
      moves: MOVES[column],
      position: row.position,
      status,
      problems: this.#problems(row),
      startErrors: row.startErrors,
      createdAt: row.createdAt,
      lastAt: row.lastAt,
      ...(row.name !== undefined && { name: row.name }),
      ...(active?.now && !active.waiting && { now: active.now }),
      ...(active?.waiting && { waiting: waiting as Waiting }),
      ...(row.outcome && !active && { outcome: row.outcome }),
      ...(column === "complete" && row.lastAt < this.#oldBefore() && { old: true }),
      ...(tokens > 0 && { tokens }),
      ...this.#steps(row),
      ...this.#agents(row),
    };
  }

  #agents(row: GoalRow): Pick<GoalSummary, "agents"> | undefined {
    const plan = row.goalText === undefined ? undefined : planOf(row.goalText);
    if (!plan) return undefined;
    const nameOf = (role: string) => plan.agents[role]?.name ?? role;
    // One agent can play several roles.
    const work = new Set(plan.steps.map((step) => nameOf(step.agent)));
    return { agents: [...new Set(Object.keys(plan.agents).map(nameOf))].map((name) => ({ name, reviews: !work.has(name) })) };
  }

  #steps(row: GoalRow): { steps: string[] } | undefined {
    const steps = row.goalText === undefined ? undefined : planOf(row.goalText)?.steps;
    return steps && steps.length > 1 ? { steps: steps.map((s) => s.id) } : undefined;
  }

  #sendFile(id: string, goalText: string): void {
    const plan = planOf(goalText);
    this.#emit(id, { type: "file", goalId: id, goalText, ...(plan && { plan }) });
  }

  #notify(id: string): void {
    const row = this.#options.store.goal(id);
    if (row) this.#emit(id, { type: "goal", goal: this.#summary(row) });
  }

  #emit(id: string, update: Update): void {
    for (const key of [id, ALL]) {
      for (const listener of this.#listeners.get(key) ?? []) {
        try {
          listener(update);
        } catch {
          // A listener's mistake isn't the goal's.
        }
      }
    }
  }
}

/** Which column a goal is in: what it's doing, or else where it was put, or else how it ended. */
export function columnOf(place: Place | undefined, status: Status): Column {
  switch (status) {
    case "running":
      return "progress";
    case "waiting":
      return "input";
    case "passed":
      return "complete";
    case "new":
      return place ?? "ready";
    case "stopped":
      return place ?? "stopped";
    default:
      return place ?? "input";
  }
}

/** Where a person can put a goal, from each column. Complete is for good. */
const MOVES: Record<Column, Place[]> = {
  backlog: ["backlog", "ready"],
  ready: ["backlog", "ready"],
  progress: ["stopped"],
  input: ["stopped", "complete"],
  stopped: ["ready", "complete"],
  complete: [],
};

const COMPLETE = "it's complete: make a new goal to go on from its work";

function whyNot(from: Column, to: Place): string {
  if (from === "complete") return COMPLETE;
  if (from === "backlog" || from === "ready") return "it hasn't started";
  if (to === "backlog") return "it has started, so it can't go back to Backlog";
  if (to === "ready") return from === "progress" ? "it's running already" : "resume it, or move it to Stopped first";
  return to === "complete" ? "stop it first" : "it's stopped already";
}

/** It passed, or a person ended it: it won't run again. */
function isComplete(row: GoalRow): boolean {
  return row.outcome?.status === "passed" || row.place === "complete";
}

/** What a running goal is doing after this event. The same object if that hasn't changed. */
function nowAfter(now: Now | undefined, event: GoalEvent): Now | undefined {
  switch (event.type) {
    case "round_started":
      return { step: event.step, round: event.round, ...(event.maxRounds !== undefined && { maxRounds: event.maxRounds }), doing: "starting", tone: "working" };
    case "agent_started":
    case "agent_resumed":
      if (!now) return now;
      return event.role === "review" ? { ...now, doing: `${event.name ?? event.agent} reviewing`, tone: "reviewing" } : { ...now, doing: `${event.name ?? event.agent} working`, tone: "working" };
    case "command_started":
      return now && event.for === "check" ? { ...now, doing: `checking: ${event.command}`, tone: "validating" } : now;
    default:
      return now;
  }
}

/** The last few goal files read, since summaries are made often. */
const plans = new Map<string, Plan | undefined>();

function planOf(goalText: string): Plan | undefined {
  if (plans.has(goalText)) return plans.get(goalText);
  const plan = readPlan(goalText);
  if (plans.size >= 100) plans.delete(plans.keys().next().value!);
  plans.set(goalText, plan);
  return plan;
}

function readPlan(goalText: string): Plan | undefined {
  const parsed = parseGoal(goalText);
  if (!parsed.ok) return undefined;
  const { objective, instructions, steps, guardrails, agents, workspace } = parsed.goal;
  return {
    objective,
    instructions,
    steps,
    guardrails,
    agents,
    ...(workspace.setup && { setup: workspace.setup }),
    ...(workspace.isolation === "worktree" && { branch: workspace.branch, ...(workspace.base && { base: workspace.base }) }),
  };
}

function projectSummary(row: ProjectRow): ProjectSummary {
  return { id: row.id, name: row.name, folder: row.folder, yaml: row.yaml, problems: checkProject(row.yaml) };
}

/** Why a path can't be a folder to use. One that isn't there yet can: it's made when it's needed. */
async function notAFolder(dir: string): Promise<string | undefined> {
  if (!path.isAbsolute(dir)) return `give the folder's absolute path: ${dir}`;
  const there = await stat(dir).catch(() => undefined);
  return there && !there.isDirectory() ? `that's a file, not a folder: ${dir}` : undefined;
}

function problemText(problem: Problem): string {
  return `${problem.path ? `${problem.path}: ` : ""}${problem.message}`;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
