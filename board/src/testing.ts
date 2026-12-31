// For the tests: a repo, a library, a board with a project, and an agent that isn't real.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Runner, RunRequest, RunResult } from "@telos/engine";
import { Board, type Status } from "./board.ts";
import { Store } from "./store.ts";

/** A git repo on main, with one commit. */
export function makeRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "a.txt"), "a");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "first");
}

/** A coder, and a loop where it works and a person approves. */
export const LIBRARY = {
  "agents/coder.md": "---\napiVersion: goals/v1alpha1\nkind: Agent\nrunner: claude-code\nmodel: haiku\ntools: [read, write]\n---\nYou code.\n",
  "loops/build-approve.yaml":
    "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - id: build\n    agent: coder\n    prompt: Build it.\n    gates:\n      - type: approval\n",
};

/** A runner whose agent does `act`: by default, it writes a file and finishes. */
export function fakeRunner(act: (request: RunRequest) => Partial<RunResult> = writeAndFinish): Runner {
  return {
    limitsCost: true,
    run: async (request) => ({
      status: "done",
      text: "",
      tokens: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, complete: true },
      denied: [],
      ...act(request),
    }),
  };
}

export function writeAndFinish(request: RunRequest): Partial<RunResult> {
  writeFileSync(path.join(request.cwd, "made.txt"), request.prompt);
  return { answer: { reply: "Built it.", outcome: "done" } };
}

/** A temporary folder with a repo (app/), settings and a library (config/), and a board. */
export class TestBoard {
  readonly root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-board-")));
  readonly store = new Store(this.at("board.db"));
  board: Board;
  /** What was opened: tests never open a window. */
  readonly opened: string[] = [];
  readonly #runners: Record<string, Runner>;

  constructor(runner: Runner = fakeRunner(), others: Record<string, Runner> = {}) {
    makeRepo(this.at("app"));
    for (const [file, text] of Object.entries(LIBRARY)) this.write(path.join("config", file), text);
    this.#runners = { "claude-code": runner, ...others };
    this.board = this.newBoard();
  }

  at(...parts: string[]): string {
    return path.join(this.root, ...parts);
  }

  write(file: string, text: string): void {
    mkdirSync(path.dirname(this.at(file)), { recursive: true });
    writeFileSync(this.at(file), text);
  }

  /** Another board on the same database, as after a restart. */
  newBoard(): Board {
    return new Board({ store: this.store, runsDir: this.at("runs"), worktreesDir: this.at("worktrees"), configDir: this.at("config"), runners: this.#runners, openFolder: async (folder, where) => void this.opened.push(`${where} ${folder}`) });
  }

  /** A project for app/, and a goal in it that's ready to start. Returns their ids. */
  async goal(title = "Make it work"): Promise<{ projectId: string; id: string }> {
    const project = await this.board.addProject({ name: "app", folder: this.at("app"), test: "true" });
    if (!project.ok) throw new Error(project.errors.join("\n"));
    const goal = await this.board.addGoal({ projectId: project.id, title, objective: "Make it work.", loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } });
    if (!goal.ok) throw new Error(goal.errors.join("\n"));
    return { projectId: project.id, id: goal.id };
  }

  /** Resolves when the goal's status is one of these. */
  async until(id: string, ...statuses: Status[]): Promise<void> {
    // Listening first, so a change while it looks isn't missed.
    let stop = () => {};
    const changed = new Promise<void>((resolve) => {
      stop = this.board.listen(id, (update) => {
        if (update.type === "goal" && statuses.includes(update.goal.status)) resolve();
      });
    });
    const current = await this.board.goal(id);
    if (!(current && statuses.includes(current.status))) await changed;
    stop();
  }

  async close(): Promise<void> {
    await this.board.close();
    this.store.close();
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5 });
  }
}
