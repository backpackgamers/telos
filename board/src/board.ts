// The board's logic: projects, goals and the library, and running goals with the engine
// in this process. What a goal does is the engine's, and what a file means is the
// builder's: this keeps goals, builds them when they start, and waits for a person when
// the engine asks.
import path from "node:path";
import {
  addStarterSet,
  buildGoal,
  checkProject,
  deleteLibraryFile,
  libraryDir,
  readConfig,
  readLibrary,
  saveConfig,
  saveLibraryFile,
  type Library,
  type LibraryKind,
  type Problem,
} from "@telos/builder";
import {
  countedTokens,
  parseGoal,
  resolveGoal,
  runGoal,
  summarize,
  supportedRunners,
  type Approval,
  type GoalEvent,
  type GoalStats,
  type Guardrails,
  type Runner,
  type Step,
} from "@telos/engine";
import { stringify } from "yaml";
import { hasBranch, inspectFolder } from "./git.ts";
import type { GoalRow, Outcome, Place, ProjectRow, Store } from "./store.ts";

export interface BoardOptions {
  store: Store;
  /** Each goal's agent runs get a folder in it, named for the goal. Absolute. */
  workDir: string;
  /** Where worktrees go. Absolute. */
  worktreesDir: string;
  /** Where the user's settings are, with the library's place: config.yaml. Absolute. */
  configDir: string;
  /** By the name agents use. Default: the engine's. */
  runners?: Record<string, Runner>;
}

/**
 * new: never run. running, waiting: running now, and waiting for a person. interrupted:
 * the board stopped while it ran, so it can be resumed. The rest are how it ended.
 */
export type Status = "new" | "running" | "waiting" | "interrupted" | Outcome["status"];

/** The board's columns. Only Backlog and Ready are chosen: the rest follow from the goal. */
export type Column = "backlog" | "ready" | "progress" | "input" | "complete" | "stopped";
export const COLUMNS: readonly Column[] = ["backlog", "ready", "progress", "input", "complete", "stopped"];

/** What a running goal is waiting for a person to do. */
export type Waiting =
  | { kind: "question"; step: string; round: number; agent: string; question: string }
  | { kind: "approval"; step: string; round: number; summary: string; changes: string[] };

export interface ProjectSummary {
  id: string;
  name: string;
  folder: string;
  yaml: string;
  /** What's wrong with its YAML. Goals can't start until it's fixed. */
  problems: Problem[];
}

export interface GoalSummary {
  id: string;
  projectId: string;
  title: string;
  objective: string;
  loop?: string;
  roles: Record<string, string>;
  column: Column;
  position: number;
  status: Status;
  /** Why it can't start yet, such as an agent the library doesn't have. Only before it starts. */
  problems: string[];
  /** Why it couldn't start, the last time it tried. */
  startErrors: string[];
  createdAt: string;
  /** Set when it starts. Its branch is goals/<name>. */
  name?: string;
  /** What it's doing, while it runs. */
  now?: Now;
  waiting?: Waiting;
  outcome?: Outcome;
}

/** What a running goal is doing, for its card. */
export interface Now {
  step: string;
  round: number;
  maxRounds: number;
  /** Such as "coder working". */
  doing: string;
  tone: "working" | "validating" | "reviewing";
}

/** What counts toward its limits, as the engine counts it. */
export interface Used {
  tokens: number;
  minutes: number;
}

export interface GoalDetail extends GoalSummary {
  /** The goal file it runs, once it has started. */
  goalText?: string;
  /** What its goal file says, for showing: its steps, limits, agents and branch. */
  plan?: Plan;
  events: GoalEvent[];
  stats?: GoalStats;
  used?: Used;
}

/** What a started goal's file says, for showing. */
export interface Plan {
  steps: Step[];
  guardrails: Guardrails;
  /** By the name steps use. */
  agents: Record<string, { runner: string; model: string }>;
  branch?: string;
  base?: string;
}

/** For pages: each event as it happens, and a goal whenever it changes. */
export type Update = { type: "event"; goalId: string; event: GoalEvent } | { type: "goal"; goal: GoalSummary } | { type: "removed"; goalId: string };

export type Done = { ok: true } | { ok: false; errors: string[] };
export type Made = { ok: true; id: string } | { ok: false; errors: string[] };

/** A new project's limits, for each goal: changed in its YAML. */
const LIMITS = { maxRounds: 3, maxTokens: 400_000, maxMinutes: 60 };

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
  readonly #active = new Map<string, Active>();
  readonly #listeners = new Map<string, Set<(update: Update) => void>>();
  /** The library as last read, for what goals that haven't started are missing. */
  #library: Library | undefined;

  constructor(options: BoardOptions) {
    for (const key of ["workDir", "worktreesDir", "configDir"] as const) {
      if (!path.isAbsolute(options[key])) throw new Error(`${key} must be an absolute path: ${options[key]}`);
    }
    this.#options = options;
  }

  // ---------- The library ----------

  /** Reads it again: it's files, which can change outside the board. */
  async library(): Promise<Library> {
    this.#library = await readLibrary(await this.#libraryDir());
    return this.#library;
  }

  /** Saves an agent or loop. With `oldName`, it was renamed: the old file goes. */
  async saveLibraryFile(kind: LibraryKind, name: string, text: string, oldName?: string): Promise<Done> {
    const dir = await this.#libraryDir();
    const saved = await saveLibraryFile(dir, kind, name, text);
    if (!saved.ok) return { ok: false, errors: saved.problems.map(problemText) };
    if (oldName !== undefined && oldName !== name) await deleteLibraryFile(dir, kind, oldName);
    await this.#libraryChanged();
    return { ok: true };
  }

  async deleteLibraryFile(kind: LibraryKind, name: string): Promise<Done> {
    const deleted = await deleteLibraryFile(await this.#libraryDir(), kind, name);
    await this.#libraryChanged();
    return deleted ? { ok: true } : { ok: false, errors: [`the library has no ${kind === "agents" ? "agent" : "loop"} "${name}"`] };
  }

  /** Adds a coder, a reviewer and a loop for them, where the library doesn't have them. */
  async addStarterSet(): Promise<{ ok: true; added: string[] } | { ok: false; errors: string[] }> {
    const runner = await this.#defaultRunner();
    if (!runner) return { ok: false, errors: ["choose a default runner first"] };
    try {
      const added = await addStarterSet(await this.#libraryDir(), runner);
      await this.#libraryChanged();
      return { ok: true, added };
    } catch (err) {
      return { ok: false, errors: [messageOf(err)] };
    }
  }

  async #libraryDir(): Promise<string> {
    const { configDir } = this.#options;
    return libraryDir(configDir, await readConfig(configDir));
  }

  /** Goals that haven't started may be missing something now, or have it again. */
  async #libraryChanged(): Promise<void> {
    await this.library();
    for (const goal of this.#options.store.goals()) if (!goal.goalText) this.#notify(goal.id);
  }

  /** The runner for agents that don't name one: the user's, or the only one there is, which is then saved as theirs. */
  async #defaultRunner(): Promise<string | undefined> {
    const { configDir } = this.#options;
    const config = await readConfig(configDir);
    if (config.defaultRunner) return config.defaultRunner;
    const runners = this.#options.runners ? Object.keys(this.#options.runners) : supportedRunners();
    if (runners.length !== 1) return undefined;
    await saveConfig(configDir, { ...config, defaultRunner: runners[0]! });
    return runners[0];
  }

  // ---------- Projects ----------

  /** What's at a folder, for the form that adds a project. */
  inspect(folder: string): ReturnType<typeof inspectFolder> | { kind: "relative" } {
    return path.isAbsolute(folder) ? inspectFolder(folder) : { kind: "relative" };
  }

  projects(): ProjectSummary[] {
    return this.#options.store.projects().map(projectSummary);
  }

  /**
   * Adds a project for a folder: a git repo gets a worktree per goal, from the branch it's
   * on, and any other folder is worked in as it is. `test` becomes the var loops check with.
   */
  async addProject({ name, folder, test }: { name: string; folder: string; test?: string }): Promise<Made> {
    const errors = this.#projectNameErrors(name.trim());
    if (!path.isAbsolute(folder)) errors.push(`give the folder's absolute path: ${folder}`);
    if (errors.length > 0) return { ok: false, errors };
    const found = await inspectFolder(folder);
    if (found.kind === "missing") return { ok: false, errors: [`there's no folder ${folder}`] };
    if (found.kind === "repo" && !found.branch) return { ok: false, errors: ["the repo isn't on a branch: check one out, so goals can branch from it"] };
    const workspace =
      found.kind === "repo" ? { path: folder, isolation: "worktree", base: found.branch } : { path: folder, isolation: "none" };
    const yaml = stringify({
      apiVersion: "goals/v1alpha1",
      kind: "Project",
      workspace,
      guardrails: LIMITS,
      ...(test?.trim() && { vars: { test: test.trim() } }),
    });
    const id = crypto.randomUUID();
    this.#options.store.addProject({ id, name: name.trim(), folder, yaml, createdAt: new Date().toISOString() });
    return { ok: true, id };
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
  deleteProject(id: string): Done {
    const { store } = this.#options;
    const goals = store.goals(id);
    if (goals.some((g) => this.#active.has(g.id))) return { ok: false, errors: ["stop its running goals first"] };
    store.deleteProject(id);
    for (const goal of goals) this.#emit(goal.id, { type: "removed", goalId: goal.id });
    return { ok: true };
  }

  #projectNameErrors(name: string, id?: string): string[] {
    if (!name) return ["give it a name"];
    const taken = this.#options.store.projects().some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase());
    return taken ? [`there's a project named "${name}" already`] : [];
  }

  // ---------- Goals ----------

  /** A project's goals, or every goal. */
  async goals(projectId?: string): Promise<GoalSummary[]> {
    await this.library();
    return this.#options.store.goals(projectId).map((goal) => this.#summary(goal));
  }

  async goal(id: string): Promise<GoalDetail | undefined> {
    const row = this.#options.store.goal(id);
    if (!row) return undefined;
    if (!row.goalText) await this.library();
    const events = this.#options.store.events(id);
    const stats = summarize(events);
    const used = stats && usedBy(stats);
    const plan = row.goalText === undefined ? undefined : planOf(row.goalText);
    return { ...this.#summary(row), ...(row.goalText !== undefined && { goalText: row.goalText }), ...(plan && { plan }), events, ...(stats && { stats, used }) };
  }

  /** A goal in the Backlog: only its choices, until it starts. */
  async addGoal(choices: { projectId: string; title: string; objective?: string; loop?: string; roles?: Record<string, string> }): Promise<Made> {
    const { store } = this.#options;
    if (!store.project(choices.projectId)) return { ok: false, errors: ["there's no such project"] };
    if (!choices.title.trim()) return { ok: false, errors: ["give it a title"] };
    const id = crypto.randomUUID();
    store.addGoal({
      id,
      projectId: choices.projectId,
      title: choices.title.trim(),
      objective: choices.objective ?? "",
      ...(choices.loop && { loop: choices.loop }),
      roles: choices.roles ?? {},
      place: "backlog",
      position: store.lastPosition(choices.projectId) + 1,
      createdAt: new Date().toISOString(),
    });
    await this.library();
    this.#notify(id);
    return { ok: true, id };
  }

  /** Changes its choices, until it starts. */
  async updateGoal(id: string, choices: { title?: string; objective?: string; loop?: string | null; roles?: Record<string, string> }): Promise<Done> {
    const { store } = this.#options;
    const row = store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    if (row.goalText) return { ok: false, errors: ["it has started, so its choices are kept as they were"] };
    if (choices.title !== undefined && !choices.title.trim()) return { ok: false, errors: ["give it a title"] };
    store.updateChoices(id, {
      ...(choices.title !== undefined && { title: choices.title.trim() }),
      ...(choices.objective !== undefined && { objective: choices.objective }),
      ...(choices.loop !== undefined && { loop: choices.loop ?? undefined }),
      ...(choices.roles !== undefined && { roles: choices.roles }),
    });
    await this.library();
    this.#notify(id);
    return { ok: true };
  }

  /** Puts it in Backlog or Ready, before `before` or at the end. Ready starts it. */
  async moveGoal(id: string, place: Place, before?: string): Promise<Done> {
    const { store } = this.#options;
    const row = store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    if (row.goalText) return { ok: false, errors: ["it has started: where it is follows from what it does"] };
    const others = store.goals(row.projectId).filter((g) => g.place === place && g.id !== id);
    const at = before === undefined ? -1 : others.findIndex((g) => g.id === before);
    const position = at < 0 ? (others.at(-1)?.position ?? 0) + 1 : at === 0 ? others[0]!.position - 1 : (others[at - 1]!.position + others[at]!.position) / 2;
    store.move(id, place, position);
    this.#notify(id);
    return place === "ready" ? this.run(id) : { ok: true };
  }

  /** Deletes it with its events, unless it's running. */
  deleteGoal(id: string): Done {
    if (this.#active.has(id)) return { ok: false, errors: ["stop it first"] };
    this.#options.store.deleteGoal(id);
    this.#emit(id, { type: "removed", goalId: id });
    return { ok: true };
  }

  /**
   * Starts the goal, building it from its project and the library, or goes on from its
   * saved progress. Settles once it's running.
   */
  async run(id: string): Promise<Done> {
    const { store, workDir, worktreesDir, runners } = this.#options;
    if (!store.goal(id)) return { ok: false, errors: ["there's no such goal"] };
    if (this.#active.has(id)) return { ok: false, errors: ["it's running already"] };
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
    this.#notify(id);

    void runGoal(resolved.goal, {
      worktreesDir,
      agentRunsDir: path.join(workDir, id),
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
      answer: ({ step, round, agent, question, signal }) => this.#ask<string>(id, active, { kind: "question", step, round, agent, question }, signal),
      approve: ({ step, round, summary, changes, signal }) => this.#ask<Approval>(id, active, { kind: "approval", step, round, summary, changes }, signal),
    })
      .then(
        ({ eventError: _, ...result }) => store.setOutcome(id, result),
        (err: unknown) => store.setOutcome(id, { status: "failed", message: messageOf(err) }),
      )
      .finally(() => {
        this.#active.delete(id);
        finished();
        this.#notify(id);
      });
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
      store.setBuilt(id, { name: built.name, goalDir: built.goalDir, goalText: built.text });
      return checked;
    }
    row = store.goal(id)!;
    return this.#resolve(row.goalText!, row.goalDir!, store.progress(id));
  }

  /** The goal file, from the project, the library and the goal's choices. */
  async #build(row: GoalRow): Promise<{ ok: true; text: string; name: string; goalDir: string } | { ok: false; errors: string[] }> {
    const { store, configDir } = this.#options;
    const project = store.project(row.projectId)!;
    await this.library();
    const problems = this.#problems(row);
    if (problems.length > 0) return { ok: false, errors: problems };
    const name = await this.#freeName(row, project);
    const config = await readConfig(configDir);
    const defaultRunner = await this.#defaultRunner();
    const agents = stringify({ apiVersion: "goals/v1alpha1", kind: "Agents", agents: Object.fromEntries(Object.entries(row.roles).map(([role, agent]) => [role, { from: agent }])) });
    const built = await buildGoal({
      project: { text: project.yaml, dir: project.folder, name: `the project "${project.name}"` },
      agents: { text: agents, name: "the goal's agents" },
      loop: { library: row.loop! },
      name,
      objective: { text: row.objective },
      goalDir: project.folder,
      library: libraryDir(configDir, config),
      ...(defaultRunner && { defaultRunner }),
    });
    if (!built.ok) return { ok: false, errors: built.errors.map((e) => `${e.file ? `${path.basename(e.file)}${e.line ? `:${e.line}` : ""} ` : ""}${problemText(e)}`) };
    return { ok: true, text: built.text, name, goalDir: project.folder };
  }

  /** A name from its title, for the goal and its branch, that its project and repo don't use yet. */
  async #freeName(row: GoalRow, project: ProjectRow): Promise<string> {
    const base = row.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "goal";
    const used = this.#options.store.goalNames(project.id);
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      if (!used.has(name) && !(await hasBranch(project.folder, `goals/${name}`))) return name;
    }
  }

  async #resolve(text: string, goalDir: string, resume: ReturnType<Store["progress"]>) {
    const parsed = parseGoal(text);
    if (!parsed.ok) return { ok: false as const, errors: parsed.errors.map((e) => `line ${e.line}${e.path ? `, ${e.path}` : ""}: ${e.message}`) };
    try {
      const resolved = await resolveGoal(parsed.goal, { goalDir, ...(resume && { resume }) });
      return resolved.ok ? resolved : { ok: false as const, errors: resolved.errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)) };
    } catch (err) {
      return { ok: false as const, errors: [messageOf(err)] };
    }
  }

  /** What a goal that hasn't started is missing, from the library as last read. */
  #problems(row: GoalRow): string[] {
    if (row.goalText) return [];
    const problems: string[] = [];
    const project = this.#options.store.project(row.projectId);
    if (project && checkProject(project.yaml).length > 0) problems.push(`the project "${project.name}" has mistakes in its YAML`);
    if (!row.objective.trim()) problems.push("write an objective");
    const library = this.#library;
    if (!row.loop) return [...problems, "choose a loop"];
    if (!library) return problems;
    const loop = library.loops.find((l) => l.name === row.loop);
    if (!loop) return [...problems, `the library has no loop "${row.loop}"`];
    if (loop.problems.length > 0) return [...problems, `the loop "${row.loop}" has mistakes`];
    for (const role of loop.roles) {
      const name = row.roles[role];
      const agent = name === undefined ? undefined : library.agents.find((a) => a.name === name);
      if (name === undefined) problems.push(`choose an agent for "${role}"`);
      else if (!agent) problems.push(`the library has no agent "${name}", for "${role}"`);
      else if (agent.problems.length > 0) problems.push(`the agent "${name}" has mistakes`);
    }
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
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      objective: row.objective,
      ...(row.loop !== undefined && { loop: row.loop }),
      roles: row.roles,
      column: columnOf(row.place, status),
      position: row.position,
      status,
      problems: this.#problems(row),
      startErrors: row.startErrors,
      createdAt: row.createdAt,
      ...(row.name !== undefined && { name: row.name }),
      ...(active?.now && !active.waiting && { now: active.now }),
      ...(active?.waiting && { waiting: waiting as Waiting }),
      ...(row.outcome && !active && { outcome: row.outcome }),
    };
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

/** Which column a goal is in: where it was put until it starts, and what it does after. */
export function columnOf(place: Place | undefined, status: Status): Column {
  if (place && (status === "new" || status === "running")) return status === "running" ? "progress" : place;
  switch (status) {
    case "running":
      return "progress";
    case "passed":
      return "complete";
    case "stopped":
      return "stopped";
    case "new":
      return place ?? "ready";
    default:
      return "input";
  }
}

/** What counts toward a goal's limits, from its stats. */
export function usedBy(stats: GoalStats): Used {
  return { tokens: countedTokens(stats.tokens), minutes: stats.workMs / 60_000 };
}

/** What a running goal is doing after this event. The same object if that hasn't changed. */
function nowAfter(now: Now | undefined, event: GoalEvent): Now | undefined {
  switch (event.type) {
    case "round_started":
      return { step: event.step, round: event.round, maxRounds: event.maxRounds, doing: "starting", tone: "working" };
    case "agent_started":
    case "agent_resumed":
      if (!now) return now;
      return event.role === "review" ? { ...now, doing: `${event.agent} reviewing`, tone: "reviewing" } : { ...now, doing: `${event.agent} working`, tone: "working" };
    case "command_started":
      return now && event.for === "check" ? { ...now, doing: `checking: ${event.command}`, tone: "validating" } : now;
    default:
      return now;
  }
}

function planOf(goalText: string): Plan | undefined {
  const parsed = parseGoal(goalText);
  if (!parsed.ok) return undefined;
  const { steps, guardrails, agents, workspace } = parsed.goal;
  return {
    steps,
    guardrails,
    agents: Object.fromEntries(Object.entries(agents).map(([name, agent]) => [name, { runner: agent.runner, model: agent.model }])),
    ...(workspace.isolation === "worktree" && { branch: workspace.branch, ...(workspace.base && { base: workspace.base }) }),
  };
}

function projectSummary(row: ProjectRow): ProjectSummary {
  return { id: row.id, name: row.name, folder: row.folder, yaml: row.yaml, problems: checkProject(row.yaml) };
}

function problemText(problem: Problem): string {
  return `${problem.path ? `${problem.path}: ` : ""}${problem.message}`;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
