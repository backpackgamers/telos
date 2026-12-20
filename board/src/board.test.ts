import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { RunRequest, RunResult } from "@telos/engine";
import { Board, type Status, type Update } from "./board.ts";
import { Store } from "./store.ts";
import { GOAL, fakeRunner, makeRepo, writeAndFinish } from "./testing.ts";

let root: string;
let store: Store;
let board: Board;
const at = (...parts: string[]) => path.join(root, ...parts);
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};

/** What the fake agent does each time it runs. By default, writes a file and finishes. */
let act: (request: RunRequest) => Partial<RunResult>;
const coder = writeAndFinish;
const runner = fakeRunner((request) => act(request));

const newBoard = () => new Board({ store, workDir: at("work"), worktreesDir: at("worktrees"), runners: { "claude-code": runner } });

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-board-")));
  write("goals/demo.yaml", GOAL);
  makeRepo(at("app"));
  act = coder;
  store = new Store(at("board.db"));
  board = newBoard();
});
afterEach(async () => {
  await board.close();
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** Resolves when the goal's status is one of these. */
function until(id: string, ...statuses: Status[]): Promise<void> {
  return new Promise((resolve) => {
    if (statuses.includes(board.goal(id)!.status)) return resolve();
    const stop = board.listen(id, (update) => {
      if (update.type === "goal" && statuses.includes(update.goal.status)) {
        stop();
        resolve();
      }
    });
  });
}

async function added(): Promise<string> {
  const result = await board.add(at("goals/demo.yaml"));
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return result.id;
}

it("runs a goal, keeps its events, and waits for an approval", async () => {
  const id = await added();
  expect(board.goals()).toMatchObject([{ id, name: "demo", status: "new" }]);
  const updates: Update[] = [];
  board.listen(id, (update) => updates.push(update));

  expect(await board.run(id)).toEqual({ ok: true });
  expect(await board.run(id)).toEqual({ ok: false, errors: ["it's running already"] });
  await until(id, "waiting");
  expect(board.goal(id)).toMatchObject({ status: "waiting", waiting: { kind: "approval", step: "build", round: 1, summary: "Built it.", changes: ["A\tmade.txt"] } });
  expect(board.answer(id, "no question was asked")).toBe(false);

  expect(board.approve(id, { approved: true })).toBe(true);
  await until(id, "passed");
  const goal = board.goal(id)!;
  expect(goal).toMatchObject({ status: "passed", outcome: { status: "passed", branch: "goals/demo" } });
  expect(goal.waiting).toBeUndefined();
  // Every event, in order, and the same ones the page was sent.
  expect(goal.events.map((e) => e.type)).toEqual(expect.arrayContaining(["goal_started", "approval_asked", "approval_given", "goal_finished"]));
  expect(goal.events.map((e) => e.seq)).toEqual([...goal.events.map((e) => e.seq)].sort((a, b) => a - b));
  expect(updates.flatMap((u) => (u.type === "event" ? [u.event] : []))).toEqual(goal.events);
  expect(goal.stats).toMatchObject({ status: "passed", agentRuns: 1 });
  expect(readFileSync(at("worktrees/app-goals-demo/made.txt"), "utf8")).toContain("Make it work.");
  // The agent run's folder is the board's.
  expect(existsSync(at("work", id))).toBe(true);
});

it("asks a person an agent's question, with the agent waiting", async () => {
  let asked = false;
  act = (request) => {
    if (!asked) {
      asked = true;
      return { answer: { reply: "", question: "Dash or underscore?" } };
    }
    return coder(request);
  };
  const id = await added();
  await board.run(id);
  await until(id, "waiting");
  expect(board.goal(id)!.waiting).toEqual({ kind: "question", step: "build", round: 1, agent: "coder", question: "Dash or underscore?" });
  expect(board.approve(id, { approved: true })).toBe(false);
  expect(board.answer(id, "underscore")).toBe(true);
  await until(id, "waiting");
  expect(board.goal(id)!.waiting).toMatchObject({ kind: "approval" });
  expect(readFileSync(at("worktrees/app-goals-demo/made.txt"), "utf8")).toContain("underscore");
});

it("stops, and resumes from its progress", async () => {
  const id = await added();
  await board.run(id);
  await until(id, "waiting");
  expect(board.stop(id)).toBe(true);
  await until(id, "stopped");
  expect(board.goal(id)!.waiting).toBeUndefined();

  await board.run(id);
  await until(id, "waiting");
  board.approve(id, { approved: true });
  await until(id, "passed");
  // One goal run, resumed: the agent didn't work again.
  const events = board.goal(id)!.events;
  expect(events.filter((e) => e.type === "goal_started").map((e) => e.type === "goal_started" && e.resumed)).toEqual([false, true]);
  expect(events.filter((e) => e.type === "agent_started")).toHaveLength(1);
});

it("can resume a goal it was running when it stopped", async () => {
  const id = await added();
  await board.run(id);
  await until(id, "waiting");
  board.stop(id);
  await until(id, "stopped");
  // As if the program had been killed: no outcome, but events and progress.
  store.setOutcome(id, undefined);

  board = newBoard();
  expect(board.goal(id)!.status).toBe("interrupted");
  await board.run(id);
  await until(id, "waiting");
  board.approve(id, { approved: true });
  await until(id, "passed");
});

it("says what's wrong with a goal it can't add or start", async () => {
  expect(await board.add("goals/demo.yaml")).toEqual({ ok: false, errors: ["give the goal file's absolute path: goals/demo.yaml"] });
  expect(await board.add(at("goals/nope.yaml"))).toMatchObject({ ok: false, errors: [expect.stringContaining("couldn't read")] });
  write("goals/demo.yaml", GOAL.replace("maxRounds: 2", "maxRounds: none"));
  expect(await board.add(at("goals/demo.yaml"))).toMatchObject({ ok: false, errors: [expect.stringMatching(/^line \d+, guardrails\.maxRounds: /)] });

  write("goals/demo.yaml", GOAL.replace("../app", "../gone"));
  const id = await added();
  expect(await board.run(id)).toMatchObject({ ok: false, errors: [expect.stringContaining("workspace.path")] });
  expect(board.goal(id)!.status).toBe("new");
  expect(await board.run("nope")).toEqual({ ok: false, errors: ["there's no such goal"] });
});

it("keeps the goal as it was added", async () => {
  const id = await added();
  write("goals/demo.yaml", "changed");
  expect(board.goal(id)!.goalText).toBe(GOAL);
});
