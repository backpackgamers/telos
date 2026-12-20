// The board's database: SQLite, through node:sqlite. Goals, their events in order, and
// the progress to resume them from. What's only shown, such as events, is JSON.
import { DatabaseSync } from "node:sqlite";
import type { GoalEvent, GoalResult, GoalState } from "@telos/engine";

/** How a goal ended: the engine's result, or why it couldn't start. */
export type Outcome = Pick<GoalResult, "status"> & Partial<Omit<GoalResult, "status">>;

export interface GoalRow {
  id: string;
  name: string;
  /** Where its relative paths start. Absolute. */
  goalDir: string;
  /** The goal file it runs. Never changed: it's the record of what ran, and what resuming uses. */
  goalText: string;
  createdAt: string;
  /** Missing until it ends, and while it runs again. */
  outcome?: Outcome;
  /** It has run before: with no outcome, the board stopped while it ran. */
  started: boolean;
}

/** Each one is run once, in order, and `PRAGMA user_version` says how many have been. */
const MIGRATIONS = [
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
];

type Row = Record<string, unknown>;

export class Store {
  readonly #db: DatabaseSync;

  /** `file` is a path, or ":memory:". */
  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    const version = Number((this.#db.prepare("PRAGMA user_version").get() as Row)["user_version"]);
    if (version > MIGRATIONS.length) throw new Error(`${file} is from a newer board (version ${version}); update telos`);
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
  }

  close(): void {
    this.#db.close();
  }

  addGoal(goal: Pick<GoalRow, "id" | "name" | "goalDir" | "goalText" | "createdAt">): void {
    this.#db
      .prepare("INSERT INTO goals (id, name, goal_dir, goal_text, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(goal.id, goal.name, goal.goalDir, goal.goalText, goal.createdAt);
  }

  goals(): GoalRow[] {
    return this.#db.prepare(`${SELECT_GOAL} ORDER BY created_at DESC, id`).all().map(toGoal);
  }

  goal(id: string): GoalRow | undefined {
    const row = this.#db.prepare(`${SELECT_GOAL} WHERE id = ?`).get(id);
    return row && toGoal(row);
  }

  setOutcome(id: string, outcome: Outcome | undefined): void {
    this.#db.prepare("UPDATE goals SET outcome = ? WHERE id = ?").run(outcome ? JSON.stringify(outcome) : null, id);
  }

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

const SELECT_GOAL = `SELECT id, name, goal_dir, goal_text, created_at, outcome,
  EXISTS (SELECT 1 FROM events WHERE goal_id = goals.id) AS started FROM goals`;

function toGoal(row: Row): GoalRow {
  return {
    id: String(row["id"]),
    name: String(row["name"]),
    goalDir: String(row["goal_dir"]),
    goalText: String(row["goal_text"]),
    createdAt: String(row["created_at"]),
    ...(row["outcome"] != null && { outcome: JSON.parse(String(row["outcome"])) as Outcome }),
    started: Number(row["started"]) === 1,
  };
}
