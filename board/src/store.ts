// The board's database: SQLite, through node:sqlite. Projects; goals, with their choices
// until they start and the goal file they run after; their events in order; and the
// progress to resume them from. What's only shown, such as events, is JSON.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { GoalEvent, GoalResult, GoalState } from "@telos/engine";
import type { LimitChanges } from "@telos/builder";

/** How a goal ended: the engine's result, or why it couldn't start. */
export type Outcome = Pick<GoalResult, "status"> & Partial<Omit<GoalResult, "status">>;

export interface ProjectRow {
  id: string;
  name: string;
  /** The repo, or the folder goals work in. Absolute. Relative paths in the YAML start here. */
  folder: string;
  /** A Project file, as the builder reads it. */
  yaml: string;
  createdAt: string;
}

/**
 * Where a person put a goal: backlog or ready until it starts, and stopped or complete for
 * one that has come to rest. Without one, its column follows from what it does.
 */
export type Place = "backlog" | "ready" | "stopped" | "complete";

/** An agent or a loop: one of the library's, by its file's name, or one of the project repo's. */
export type Choice = { library: string } | { repo: string };

export interface GoalRow {
  id: string;
  projectId: string;
  title: string;
  /** Markdown, for every agent. */
  objective: string;
  loop?: Choice;
  /** Which agent plays each role the loop names. */
  roles: Record<string, Choice>;
  /** Those it has instead of its project's. Null is no limit. Only for making its goal file: once it has started, that has its limits. */
  limits?: LimitChanges;
  /** Missing when it runs, and after, until a person puts it somewhere. */
  place?: Place;
  /** Its order in its column. */
  position: number;
  /** Why it couldn't start, the last time it tried. */
  startErrors: string[];
  createdAt: string;
  /** When it last did anything, or was made. */
  lastAt: string;
  /** From here on, set when it starts. Also names its branch, goals/<name>. */
  name?: string;
  /** Where the goal file's relative paths start. Absolute. */
  goalDir?: string;
  /** The goal file it runs. Never changed: it's the record of what ran, and what resuming uses. */
  goalText?: string;
  /** The branch it merges into, once what it started from moved there. Missing if it's still that one. */
  base?: string;
  /** Missing until it ends, and while it runs again. */
  outcome?: Outcome;
  /** It has run before: with no outcome, the board stopped while it ran. */
  started: boolean;
}

/**
 * Each one is run once, in order, and `PRAGMA user_version` says how many have been.
 * They run with foreign keys off, so a table can be made again. Add to the end, and never
 * change one: people's databases have run it.
 */
export const MIGRATIONS = [
  `CREATE TABLE goals (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     goal_dir TEXT NOT NULL,
     goal_text TEXT NOT NULL,
     created_at TEXT NOT NULL,
     outcome TEXT
   );
   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
     event TEXT NOT NULL
   );
   CREATE INDEX events_by_goal ON events(goal_id, id);
   CREATE TABLE progress (
     goal_id TEXT PRIMARY KEY REFERENCES goals(id) ON DELETE CASCADE,
     state TEXT NOT NULL
   );`,
  // Projects, and goals built from them. The first slice's goals came from files, with no
  // project: they're dropped, with their events.
  `CREATE TABLE projects (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL UNIQUE,
     folder TEXT NOT NULL,
     yaml TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   DELETE FROM events;
   DELETE FROM progress;
   DROP TABLE goals;
   CREATE TABLE goals (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     objective TEXT NOT NULL,
     loop TEXT,
     roles TEXT NOT NULL,
     place TEXT,
     position REAL NOT NULL,
     start_errors TEXT,
     created_at TEXT NOT NULL,
     name TEXT,
     goal_dir TEXT,
     goal_text TEXT,
     outcome TEXT
   );
   CREATE INDEX goals_by_project ON goals(project_id, position);`,
  // Search. Triggers keep it up to date, and go with `goals` if that's ever made again.
  `CREATE VIRTUAL TABLE goals_search USING fts5(goal_id UNINDEXED, title, objective, result, tokenize = 'unicode61 remove_diacritics 2');
   CREATE VIEW goals_said AS
     SELECT id AS goal_id, title, objective, concat_ws(char(10), json_extract(outcome, '$.message'), json_extract(outcome, '$.summary')) AS result FROM goals;
   INSERT INTO goals_search SELECT * FROM goals_said;
   CREATE TRIGGER goals_search_added AFTER INSERT ON goals BEGIN
     INSERT INTO goals_search SELECT * FROM goals_said WHERE goal_id = new.id;
   END;
   CREATE TRIGGER goals_search_changed AFTER UPDATE OF title, objective, outcome ON goals BEGIN
     DELETE FROM goals_search WHERE goal_id = old.id;
     INSERT INTO goals_search SELECT * FROM goals_said WHERE goal_id = new.id;
   END;
   CREATE TRIGGER goals_search_deleted AFTER DELETE ON goals BEGIN
     DELETE FROM goals_search WHERE goal_id = old.id;
   END;`,
  // The board's own settings. Without a row, each has its default. The values are JSON.
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // The limits a goal has instead of its project's, as JSON.
  `ALTER TABLE goals ADD COLUMN limits TEXT;`,
  // The branch a goal merges into, if that isn't the one it started from.
  `ALTER TABLE goals ADD COLUMN base TEXT;`,
];

/** The board's own settings: the library's place is in config.yaml, since the telos command uses it too. */
export interface Settings {
  /** How many days a complete goal stays on the board after it last did something. Null is for good. */
  shownDays: number | null;
  /** Where backups go. Absolute. */
  backupDir: string;
}

/** A copy of the database. */
export interface Backup {
  file: string;
  bytes: number;
  at: string;
}

/** Text in parts, with the ones that matched. */
export type FoundText = { text: string; match?: true }[];

export interface FoundRow {
  row: GoalRow;
  title: FoundText;
  /** Where its result or objective matched. */
  text?: FoundText;
}

type Row = Record<string, unknown>;

/** How many of the copies from before upgrades are kept. The ones a person makes all are. */
const BACKUPS = 3;

const backupsOf = (file: string) => path.join(path.dirname(file), "backups");
/** A copy's name: when it was made, and the version it's from if that was before an upgrade. */
const COPY = /^-\d{8}-\d{9}(-v\d+)?\.db$/;

export class Store {
  readonly #db: DatabaseSync;
  readonly #file: string;

  /** `file` is a path, or ":memory:". */
  constructor(file: string) {
    this.#file = file;
    this.#db = new DatabaseSync(file);
    try {
      this.#open(file);
    } catch (err) {
      this.#db.close();
      throw err;
    }
  }

  #open(file: string): void {
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    const version = Number((this.#db.prepare("PRAGMA user_version").get() as Row)["user_version"]);
    if (version > MIGRATIONS.length) throw new Error(`${file} is from a newer board (version ${version}); update telos. To stay on this one, put back a copy from ${backupsOf(file)}, made before the upgrade`);
    if (version > 0 && version < MIGRATIONS.length) this.#backUpBefore(version);
    for (const [i, sql] of MIGRATIONS.entries()) {
      if (i < version) continue;
      this.#db.exec("BEGIN");
      try {
        this.#db.exec(sql);
        this.#db.exec(`PRAGMA user_version = ${i + 1}`);
        this.#db.exec("COMMIT");
      } catch (err) {
        this.#db.exec("ROLLBACK");
        throw err;
      }
    }
    this.#db.exec("PRAGMA foreign_keys = ON;");
  }

  close(): void {
    this.#db.close();
  }

  /** A copy from before an upgrade, to go back to. Throws if it can't be made, so there's no upgrade without one. */
  #backUpBefore(version: number): void {
    const dir = backupsOf(this.#file);
    this.#copyTo(dir, `-v${version}`);
    const copies = this.#copiesIn(dir).filter((name) => name.includes("-v"));
    for (const name of copies.slice(0, -BACKUPS)) rmSync(path.join(dir, name));
  }

  #copyTo(dir: string, suffix = ""): string {
    mkdirSync(dir, { recursive: true });
    const [day, time] = new Date().toISOString().replace(/[-:.Z]/g, "").split("T");
    const copy = path.join(dir, `${path.parse(this.#file).name}-${day}-${time}${suffix}.db`);
    // Not a file copy: some of it may be in the write-ahead log.
    this.#db.prepare("VACUUM INTO ?").run(copy);
    return copy;
  }

  /** The names of this database's copies in a folder, oldest first. */
  #copiesIn(dir: string): string[] {
    const { name: ours } = path.parse(this.#file);
    return readdirSync(dir).filter((name) => name.startsWith(ours) && COPY.test(name.slice(ours.length))).sort();
  }

  // ---------- Settings and backups ----------

  settings(): Settings {
    const saved = Object.fromEntries(this.#db.prepare("SELECT key, value FROM settings").all().map((row) => [row["key"], JSON.parse(String(row["value"]))])) as Partial<Settings>;
    return { shownDays: 7, backupDir: backupsOf(this.#file), ...saved };
  }

  saveSettings(changes: Partial<Settings>): void {
    const save = this.#db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
    for (const [key, value] of Object.entries(changes)) save.run(key, JSON.stringify(value));
  }

  /** The database's file, and its size with what's still in its write-ahead log. */
  database(): { file: string; bytes: number } {
    const size = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    return { file: this.#file, bytes: size(this.#file) + size(`${this.#file}-wal`) };
  }

  /** Copies the database into a folder, made if it isn't there. It's safe while goals run. */
  backUp(dir: string): Backup {
    return backupAt(this.#copyTo(dir));
  }

  /** The newest copy in a folder, if there's one. */
  lastBackup(dir: string): Backup | undefined {
    if (!existsSync(dir)) return undefined;
    const name = this.#copiesIn(dir).at(-1);
    return name === undefined ? undefined : backupAt(path.join(dir, name));
  }

  // ---------- Projects ----------

  addProject(project: ProjectRow): void {
    this.#db
      .prepare("INSERT INTO projects (id, name, folder, yaml, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(project.id, project.name, project.folder, project.yaml, project.createdAt);
  }

  projects(): ProjectRow[] {
    return this.#db.prepare("SELECT * FROM projects ORDER BY name COLLATE NOCASE").all().map(toProject);
  }

  project(id: string): ProjectRow | undefined {
    const row = this.#db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
    return row && toProject(row);
  }

  updateProject(id: string, changes: Partial<Pick<ProjectRow, "name" | "folder" | "yaml">>): void {
    for (const [key, column] of [["name", "name"], ["folder", "folder"], ["yaml", "yaml"]] as const) {
      const value = changes[key];
      if (value !== undefined) this.#db.prepare(`UPDATE projects SET ${column} = ? WHERE id = ?`).run(value, id);
    }
  }

  /** Deletes it, with its goals and their events. */
  deleteProject(id: string): void {
    this.#db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  }

  // ---------- Goals ----------

  addGoal(goal: Pick<GoalRow, "id" | "projectId" | "title" | "objective" | "loop" | "roles" | "limits" | "place" | "position" | "createdAt">): void {
    this.#db
      .prepare("INSERT INTO goals (id, project_id, title, objective, loop, roles, limits, place, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(goal.id, goal.projectId, goal.title, goal.objective, loopText(goal.loop), JSON.stringify(goal.roles), limitsText(goal.limits), goal.place ?? null, goal.position, goal.createdAt);
  }

  goals(projectId?: string): GoalRow[] {
    const where = projectId === undefined ? "" : "WHERE project_id = ?";
    const args = projectId === undefined ? [] : [projectId];
    return this.#db.prepare(`${SELECT_GOAL} ${where} ORDER BY position, created_at`).all(...args).map(toGoal);
  }

  /** Without the complete ones that last did something before `since`. */
  goalsSince(since: string): GoalRow[] {
    return this.#db.prepare(`${SELECT_GOAL} WHERE NOT ${OLD} ORDER BY position, created_at`).all(since).map(toGoal);
  }

  /** The ones `goalsSince` leaves out, in a project. */
  goalsBefore(since: string, projectId: string): GoalRow[] {
    return this.#db.prepare(`${SELECT_GOAL} WHERE ${OLD} AND project_id = ? ORDER BY position, created_at`).all(since, projectId).map(toGoal);
  }

  /** Goals with every one of these words, or words that start with them, the best matches first. */
  search(words: string, { projectId, limit }: { projectId?: string; limit: number }): FoundRow[] {
    // Quoted, so nothing typed is FTS5's syntax. One with no letters or digits would match nothing.
    const query = words.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).map((word) => `"${word.replaceAll('"', '""')}"*`).join(" ");
    if (!query) return [];
    const snippet = (column: number) => `snippet(goals_search, ${column}, char(2), char(3), '…', 24)`;
    return this.#db
      .prepare(
        `SELECT ${GOAL_COLUMNS}, highlight(goals_search, 1, char(2), char(3)) AS in_title, ${snippet(2)} AS in_objective, ${snippet(3)} AS in_result
         FROM goals_search JOIN goals ON goals.id = goals_search.goal_id
         WHERE goals_search MATCH ? ${projectId === undefined ? "" : "AND project_id = ?"}
         ORDER BY bm25(goals_search, 0, 5, 1, 1), last_at DESC LIMIT ?`,
      )
      .all(query, ...(projectId === undefined ? [] : [projectId]), limit)
      .map((row) => {
        const text = [row["in_result"], row["in_objective"]].map(String).find((t) => t.includes("\u0002"));
        return { row: toGoal(row), title: foundText(String(row["in_title"])), ...(text !== undefined && { text: foundText(text) }) };
      });
  }

  goal(id: string): GoalRow | undefined {
    const row = this.#db.prepare(`${SELECT_GOAL} WHERE id = ?`).get(id);
    return row && toGoal(row);
  }

  /** The highest position in a project, so a new goal can go after it. */
  lastPosition(projectId: string): number {
    const row = this.#db.prepare("SELECT MAX(position) AS last FROM goals WHERE project_id = ?").get(projectId);
    return Number(row?.["last"] ?? 0);
  }

  /** Its choices, while it hasn't started. */
  updateChoices(id: string, choices: Partial<Pick<GoalRow, "title" | "objective" | "loop" | "roles" | "limits">>): void {
    const { title, objective, loop, roles, limits } = choices;
    if (title !== undefined) this.#db.prepare("UPDATE goals SET title = ? WHERE id = ?").run(title, id);
    if (objective !== undefined) this.#db.prepare("UPDATE goals SET objective = ? WHERE id = ?").run(objective, id);
    if ("loop" in choices) this.#db.prepare("UPDATE goals SET loop = ? WHERE id = ?").run(loopText(loop), id);
    if (roles !== undefined) this.#db.prepare("UPDATE goals SET roles = ? WHERE id = ?").run(JSON.stringify(roles), id);
    if (limits !== undefined) this.#db.prepare("UPDATE goals SET limits = ? WHERE id = ?").run(limitsText(limits), id);
  }

  move(id: string, place: Place, position: number): void {
    this.#db.prepare("UPDATE goals SET place = ?, position = ? WHERE id = ?").run(place, position, id);
  }

  /** Puts one that has started somewhere, or lets its column follow from what it does. */
  setPlace(id: string, place: Place | undefined): void {
    this.#db.prepare("UPDATE goals SET place = ? WHERE id = ?").run(place ?? null, id);
  }

  setStartErrors(id: string, errors: string[]): void {
    this.#db.prepare("UPDATE goals SET start_errors = ? WHERE id = ?").run(errors.length > 0 ? JSON.stringify(errors) : null, id);
  }

  /** Its kept goal file, changed: only its limits are, so it can go on past one. */
  setGoalText(id: string, goalText: string): void {
    this.#db.prepare("UPDATE goals SET goal_text = ? WHERE id = ?").run(goalText, id);
  }

  setBase(id: string, base: string): void {
    this.#db.prepare("UPDATE goals SET base = ? WHERE id = ?").run(base, id);
  }

  /** It has started: its goal file is kept, and its column follows from what it does. */
  setBuilt(id: string, built: Pick<Required<GoalRow>, "name" | "goalDir" | "goalText">): void {
    this.#db
      .prepare("UPDATE goals SET name = ?, goal_dir = ?, goal_text = ?, place = NULL, start_errors = NULL WHERE id = ?")
      .run(built.name, built.goalDir, built.goalText, id);
  }

  /** The names its project's goals use, for their branches. */
  goalNames(projectId: string): Set<string> {
    return new Set(
      this.#db
        .prepare("SELECT name FROM goals WHERE project_id = ? AND name IS NOT NULL")
        .all(projectId)
        .map((row) => String(row["name"])),
    );
  }

  /** Deletes it, with its events and progress. */
  deleteGoal(id: string): void {
    this.#db.prepare("DELETE FROM goals WHERE id = ?").run(id);
  }

  setOutcome(id: string, outcome: Outcome | undefined): void {
    this.#db.prepare("UPDATE goals SET outcome = ? WHERE id = ?").run(outcome ? JSON.stringify(outcome) : null, id);
  }

  // ---------- Events and progress ----------

  addEvent(id: string, event: GoalEvent): void {
    this.#db.prepare("INSERT INTO events (goal_id, event) VALUES (?, ?)").run(id, JSON.stringify(event));
  }

  events(id: string): GoalEvent[] {
    return this.#db
      .prepare("SELECT event FROM events WHERE goal_id = ? ORDER BY id")
      .all(id)
      .map((row) => JSON.parse(String(row["event"])) as GoalEvent);
  }

  saveProgress(id: string, state: GoalState): void {
    this.#db
      .prepare("INSERT INTO progress (goal_id, state) VALUES (?, ?) ON CONFLICT (goal_id) DO UPDATE SET state = excluded.state")
      .run(id, JSON.stringify(state));
  }

  progress(id: string): GoalState | undefined {
    const row = this.#db.prepare("SELECT state FROM progress WHERE goal_id = ?").get(id);
    return row && (JSON.parse(String(row["state"])) as GoalState);
  }
}

function backupAt(file: string): Backup {
  const { size, mtime } = statSync(file);
  return { file, bytes: size, at: mtime.toISOString() };
}

const GOAL_COLUMNS = `goals.*, EXISTS (SELECT 1 FROM events WHERE goal_id = goals.id) AS started,
  COALESCE((SELECT json_extract(event, '$.at') FROM events WHERE goal_id = goals.id ORDER BY id DESC LIMIT 1), created_at) AS last_at`;
const SELECT_GOAL = `SELECT ${GOAL_COLUMNS} FROM goals`;
/** Complete, as the board says it, and it last did something before a time. */
const OLD = "((place IS 'complete' OR json_extract(outcome, '$.status') IS 'passed') AND last_at < ?)";

/** What FTS5 marked: from \u0002 to \u0003, which nothing people write has. */
function foundText(marked: string): FoundText {
  return marked
    .split(/(\u0002[^\u0003]*\u0003)/)
    .filter(Boolean)
    .map((part) => (part.startsWith("\u0002") ? { text: part.slice(1, -1), match: true } : { text: part }));
}

const text = (value: unknown) => (value == null ? undefined : String(value));

function toProject(row: Row): ProjectRow {
  return { id: String(row["id"]), name: String(row["name"]), folder: String(row["folder"]), yaml: String(row["yaml"]), createdAt: String(row["created_at"]) };
}

function toGoal(row: Row): GoalRow {
  const optional = {
    loop: row["loop"] == null ? undefined : loopFrom(String(row["loop"])),
    limits: row["limits"] == null ? undefined : (JSON.parse(String(row["limits"])) as LimitChanges),
    place: text(row["place"]) as Place | undefined,
    name: text(row["name"]),
    goalDir: text(row["goal_dir"]),
    goalText: text(row["goal_text"]),
    base: text(row["base"]),
    outcome: row["outcome"] == null ? undefined : (JSON.parse(String(row["outcome"])) as Outcome),
  };
  return {
    id: String(row["id"]),
    projectId: String(row["project_id"]),
    title: String(row["title"]),
    objective: String(row["objective"]),
    roles: rolesFrom(JSON.parse(String(row["roles"])) as Record<string, Choice | string>),
    position: Number(row["position"]),
    startErrors: row["start_errors"] == null ? [] : (JSON.parse(String(row["start_errors"])) as string[]),
    createdAt: String(row["created_at"]),
    lastAt: String(row["last_at"]),
    started: Number(row["started"]) === 1,
    // Only the ones it has, since optional fields can't be undefined.
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  };
}

const limitsText = (limits: LimitChanges | undefined) => (limits && Object.keys(limits).length > 0 ? JSON.stringify(limits) : null);

const loopText = (loop: Choice | undefined) => (loop ? JSON.stringify(loop) : null);
/** Goals saved before a repo's loops could be chosen have just a library loop's name. */
const loopFrom = (saved: string): Choice => (saved.startsWith("{") ? (JSON.parse(saved) as Choice) : { library: saved });

/** Goals saved before repo agents could be chosen name a library agent as text. */
function rolesFrom(saved: Record<string, Choice | string>): Record<string, Choice> {
  return Object.fromEntries(Object.entries(saved).map(([role, choice]) => [role, typeof choice === "string" ? { library: choice } : choice]));
}
