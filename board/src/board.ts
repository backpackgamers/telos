// Runs goals with the engine, in this process, and keeps them in the store. What a
// goal is doing is the engine's: this only keeps it, and waits for a person when the
// engine asks.
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  parseGoal,
  resolveGoal,
  runGoal,
  summarize,
  type Approval,
  type GoalEvent,
  type GoalStats,
  type Runner,
} from "@telos/engine";
import type { GoalRow, Outcome, Store } from "./store.ts";

export interface BoardOptions {
  store: Store;
  /** Each goal's agent runs get a folder in it, named for the goal. Absolute. */
  workDir: string;
  /** Where worktrees go. Absolute. */
  worktreesDir: string;
  /** By the name agents use. Default: the engine's. */
  runners?: Record<string, Runner>;
}

/**
 * new: never run. running, waiting: running now, and waiting for a person. interrupted:
 * the board stopped while it ran, so it can be resumed. The rest are how it ended.
 */
export type Status = "new" | "running" | "waiting" | "interrupted" | Outcome["status"];

/** What a running goal is waiting for a person to do. */
export type Waiting =
  | { kind: "question"; step: string; round: number; agent: string; question: string }
  | { kind: "approval"; step: string; round: number; summary: string; changes: string[] };

export interface GoalSummary {
  id: string;
  name: string;
  createdAt: string;
  status: Status;
  waiting?: Waiting;
  outcome?: Outcome;
}

export interface GoalDetail extends GoalSummary {
  goalText: string;
  events: GoalEvent[];
  stats?: GoalStats;
}

/** For a goal's page: each event as it happens, and the goal whenever its status changes. */
export type Update = { type: "event"; event: GoalEvent } | { type: "goal"; goal: GoalSummary };

export type Done = { ok: true } | { ok: false; errors: string[] };

interface Active {
  stop: AbortController;
  /** Settles when the goal has ended and its outcome is kept. */
  done: Promise<void>;
  waiting?: Waiting & { settle: (value: string | Approval) => void };
}

/** Listened to for every goal. */
const ALL = "*";

export class Board {
  readonly #options: BoardOptions;
  readonly #active = new Map<string, Active>();
  readonly #listeners = new Map<string, Set<(update: Update) => void>>();

  constructor(options: BoardOptions) {
    for (const key of ["workDir", "worktreesDir"] as const) {
      if (!path.isAbsolute(options[key])) throw new Error(`${key} must be an absolute path: ${options[key]}`);
    }
    this.#options = options;
  }

  /** Adds the goal in a file, to run later. Its text is kept: later changes to the file don't reach it. */
  async add(file: string): Promise<{ ok: true; id: string } | { ok: false; errors: string[] }> {
    if (!path.isAbsolute(file)) return { ok: false, errors: [`give the goal file's absolute path: ${file}`] };
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (err) {
      return { ok: false, errors: [`couldn't read ${file}: ${messageOf(err)}`] };
    }
    const parsed = parseGoal(text);
    if (!parsed.ok) return { ok: false, errors: parsed.errors.map((e) => `line ${e.line}${e.path ? `, ${e.path}` : ""}: ${e.message}`) };
    const id = crypto.randomUUID();
    this.#options.store.addGoal({ id, name: parsed.goal.name, goalDir: path.dirname(file), goalText: text, createdAt: new Date().toISOString() });
    this.#notify(id);
    return { ok: true, id };
  }

  goals(): GoalSummary[] {
    return this.#options.store.goals().map((goal) => this.#summary(goal));
  }

  goal(id: string): GoalDetail | undefined {
    const row = this.#options.store.goal(id);
    if (!row) return undefined;
    const events = this.#options.store.events(id);
    const stats = summarize(events);
    return { ...this.#summary(row), goalText: row.goalText, events, ...(stats && { stats }) };
  }

  /** Starts the goal, or goes on from its saved progress. Settles once it's running. */
  async run(id: string): Promise<Done> {
    const { store, workDir, worktreesDir, runners } = this.#options;
    const row = store.goal(id);
    if (!row) return { ok: false, errors: ["there's no such goal"] };
    if (this.#active.has(id)) return { ok: false, errors: ["it's running already"] };
    // Taken now, before anything waits, so it can't be started twice.
    const stop = new AbortController();
    let finished!: () => void;
    const active: Active = { stop, done: new Promise((resolve) => (finished = resolve)) };
    this.#active.set(id, active);

    const resolved = await this.#resolve(row);
    if (!resolved.ok) {
      this.#active.delete(id);
      finished();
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
        this.#emit(id, { type: "event", event });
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

  async #resolve(row: GoalRow) {
    const parsed = parseGoal(row.goalText);
    if (!parsed.ok) return { ok: false as const, errors: parsed.errors.map((e) => `line ${e.line}${e.path ? `, ${e.path}` : ""}: ${e.message}`) };
    const resume = this.#options.store.progress(row.id);
    try {
      const resolved = await resolveGoal(parsed.goal, { goalDir: row.goalDir, ...(resume && { resume }) });
      return resolved.ok ? resolved : { ok: false as const, errors: resolved.errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)) };
    } catch (err) {
      return { ok: false as const, errors: [messageOf(err)] };
    }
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
      name: row.name,
      createdAt: row.createdAt,
      status,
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

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
