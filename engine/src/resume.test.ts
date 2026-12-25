// Stopping a goal, and going on from what it saved: resolveGoal and runGoal together.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { GoalEvent } from "./events.ts";
import type { Gate, Goal, Step } from "./goal.ts";
import { resolveGoal } from "./resolve-goal.ts";
import { runGoal, type RunGoalOptions } from "./run-goal.ts";

/** Every test gives its own options, except where its agent runs go. */
type Options = Partial<RunGoalOptions>;
import type { Runner, RunRequest, RunResult } from "./runner.ts";
import type { GoalState } from "./state.ts";

let root: string;
const app = () => path.join(root, "app");
const worktree = () => path.join(root, "worktrees", "app-goals-g");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const commits = () => git(app(), "log", "--format=%s", "main..goals/g").split("\n").filter(Boolean).reverse();
const skillFile = (description: string) => `---\ndescription: ${description}\n---\nReview carefully.\n`;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-resume-")));
  mkdirSync(path.join(app(), ".claude/skills/reviewing"), { recursive: true });
  writeFileSync(path.join(app(), ".claude/skills/reviewing/SKILL.md"), skillFile("How to review."));
  git(app(), "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.com"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]] as const) {
    git(app(), "config", key, value);
  }
  git(app(), "add", ".");
  git(app(), "commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const review: Gate = { type: "review", agent: "reviewer", prompt: "Review it." };
const approval: Gate = { type: "approval" };
/** Passes, and counts how often it ran: the file is outside the worktree. */
const countingCheck = (): Gate => ({ type: "check", command: `node -e "require('fs').appendFileSync(process.argv[1], 'x')" "${path.join(root, "checks")}"` });
const checksRun = () => (existsSync(path.join(root, "checks")) ? readFileSync(path.join(root, "checks"), "utf8").length : 0);

function goal(steps: Partial<Step>[], changes: Partial<Goal> = {}): Goal {
  return {
    name: "g",
    objective: "o",
    instructions: [],
    plugins: [],
    workspace: { path: app(), isolation: "worktree", branch: "goals/g", base: "main" },
    agents: {
      coder: { runner: "claude-code", model: "m", instructions: ["coder"], skills: [], tools: { read: true, edit: true, shell: false, search: false, fetch: false, skills: false } },
      reviewer: { runner: "claude-code", model: "m", instructions: ["reviewer"], skills: ["reviewing"], tools: { read: true, edit: false, shell: false, search: false, fetch: false, skills: false } },
    },
    steps: steps.map((s, i) => ({ id: `s${i + 1}`, agent: "coder", prompt: "Do it.", gates: [], ...s })),
    guardrails: { maxRounds: 2, maxTokens: 1000, maxMinutes: 5 },
    ...changes,
  };
}

type Act = (request: RunRequest, n: number) => Partial<RunResult> | void;
const pass = { answer: { passed: true, findings: "" } };
const fail = { answer: { passed: false, findings: "Wrong." } };
const cutOff: Partial<RunResult> = { status: "failed", error: "crashed" };

/** Runs a goal, from `resume` if given. Saved states go through JSON, as they would in a file. */
async function run(g: Goal, acts: Record<string, Act> = {}, resume?: GoalState, options: Options = {}) {
  const resolved = await resolveGoal(g, { ...(resume && { resume }) });
  if (!resolved.ok) throw new Error(resolved.errors.map((e) => `${e.path}: ${e.message}`).join("\n"));
  const requests: { name: string; prompt: string }[] = [];
  const runner: Runner = {
    async run(request) {
      const name = request.agent.instructions;
      requests.push({ name, prompt: request.prompt });
      const n = requests.filter((r) => r.name === name).length;
      const act = acts[name] ?? (name === "coder" ? (r: RunRequest) => writeFileSync(path.join(r.cwd, `${Math.random()}`), "x") : () => pass);
      const extra = act(request, n) ?? {};
      return { status: "done", text: `${name} ${n}`, tokens: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, complete: true }, denied: [], ...extra };
    },
  };
  const saved: GoalState[] = [];
  const events: GoalEvent[] = [];
  const result = await runGoal(resolved.goal, {
    worktreesDir: path.join(root, "worktrees"),
    agentRunsDir: path.join(root, "agent-runs"),
    runners: { "claude-code": runner },
    save: (state) => void saved.push(JSON.parse(JSON.stringify(state))),
    onEvent: (e) => void events.push(e),
    ...options,
  });
  return { result, requests, events, saved, state: saved.at(-1) as GoalState };
}

/** Stops while waiting for a person. */
function stopAtApproval(): Options {
  const stop = new AbortController();
  return { signal: stop.signal, approve: () => (stop.abort(), new Promise(() => {})) };
}
const approve: Options = { approve: async () => ({ approved: true }) };

it("goes on in the step it stopped in, without the ones that passed", async () => {
  const g = goal([{ gates: [review] }, {}, {}]);
  const first = await run(g, { coder: (r, n) => (writeFileSync(path.join(r.cwd, `${n}`), "x"), n === 2 ? cutOff : undefined) });
  expect(first.result).toMatchObject({ status: "failed", step: "s2" });
  expect(first.state.workspace).toMatchObject({ branch: "goals/g", base: "main" });

  const second = await run(g, {}, first.state);
  expect(second.result).toMatchObject({ status: "passed", tokens: { input: 50 } }); // both runs' 3 + 2
  expect(second.requests).toHaveLength(2);
  expect(second.requests[0]?.prompt).toContain("An earlier run on this stopped partway");
  expect(second.requests[1]?.prompt).not.toContain("stopped partway");
  expect(commits()).toEqual(["g: s1, round 1", "g: s2, round 1 (unfinished)", "g: s2, round 1", "g: s3, round 1"]);
  expect(second.state).toMatchObject({ passedSteps: ["s1", "s2", "s3"], workspace: { base: "main" } });
});

it("goes back to waiting for a person, without redoing the work or the gates before", async () => {
  const g = goal([{ gates: [countingCheck(), review, approval] }]);
  const first = await run(g, {}, undefined, stopAtApproval());
  expect(first.result.status).toBe("stopped");

  const asked: string[] = [];
  const second = await run(g, {}, first.state, { approve: async ({ summary }) => (asked.push(summary), { approved: true }) });
  expect(second.result.status).toBe("passed");
  expect(second.requests).toEqual([]);
  expect(checksRun()).toBe(1);
  expect(asked).toEqual(["coder 1"]);

  // The open gate starts again as the same one, and the gates before it don't.
  const gates = (events: GoalEvent[]) => events.flatMap((e) => (e.type === "gate_started" || e.type === "gate_finished" ? `${e.type} ${e.index}` : []));
  expect(gates(first.events)).toEqual(["gate_started 0", "gate_finished 0", "gate_started 1", "gate_finished 1", "gate_started 2"]);
  expect(gates(second.events)).toEqual(["gate_started 2", "gate_finished 2"]);
});

it("asks an open question first, then goes on where it was asked", async () => {
  const ask = (question: string) => ({ answer: { reply: "", question, passed: false, findings: "" } });
  const g = goal([{ gates: [countingCheck(), review] }]);
  const first = await run(g, { coder: () => ask("Which?") });
  expect(first.result.status).toBe("needs_input");

  const order: string[] = [];
  const options = { answer: async ({ question }: { question: string }) => (order.push(question), "This.") };
  const second = await run(g, { coder: () => void order.push("work"), reviewer: () => (order.push("review"), ask("Sure?")) }, first.state, {
    answer: async (request) => (request.question === "Sure?" ? Promise.reject(new Error("closed")) : options.answer(request)),
  });
  expect(order).toEqual(["Which?", "work", "review"]);
  expect(second.result).toMatchObject({ status: "failed", message: "closed" });

  const third = await run(g, {}, second.state, options);
  expect(third.result.status).toBe("passed");
  expect(order.at(-1)).toBe("Sure?");
  expect(third.requests.map((r) => r.name)).toEqual(["reviewer"]);
  expect(third.requests[0]?.prompt).toMatch(/Which\?[^]*Sure\?/);
  expect(checksRun()).toBe(1);
});

it("judges again when files or gates changed since", async () => {
  const g = goal([{ gates: [countingCheck(), approval] }]);
  const first = await run(g, {}, undefined, stopAtApproval());
  writeFileSync(path.join(worktree(), "by-hand.txt"), "x");
  const second = await run(g, {}, first.state, stopAtApproval());
  expect(checksRun()).toBe(2);
  expect(commits().at(-1)).toBe("g: s1, before resuming"); // kept, not thrown away

  const changed = goal([{ gates: [review, approval] }]);
  expect((await run(changed, {}, second.state, approve)).requests.map((r) => r.name)).toEqual(["reviewer"]);
});

it("goes on after a step used up its rounds only once maxRounds is raised, with the last findings", async () => {
  const g = goal([{ gates: [review] }]);
  const first = await run(g, { reviewer: () => fail });
  expect(first.result).toMatchObject({ status: "limit", limit: "rounds" });

  const again = await run(g, {}, first.state);
  expect(again.result).toMatchObject({ status: "limit", limit: "rounds", message: 'step "s1" has used its 2 rounds: raise maxRounds to go on' });
  expect(again.requests).toEqual([]);

  const raised = { ...g, guardrails: { ...g.guardrails, maxRounds: 4 } };
  const second = await run(raised, { reviewer: (_, n) => (n === 2 ? pass : fail) }, again.state);
  expect(second.result.status).toBe("passed");
  expect(second.events.filter((e) => e.type === "round_started")).toMatchObject([
    { round: 3, maxRounds: 4 },
    { round: 4, maxRounds: 4 },
  ]);
  expect(second.requests[0]?.prompt).toMatch(/> coder 2[^]*Wrong\./);
}, 20_000);

it("takes a changed maxRounds as the total, dropping rounds a person added on top", async () => {
  const g = goal([{ gates: [review] }]);
  const first = await run(g, { reviewer: () => fail });
  // Saved by an engine that gave a resumed step its rounds again, or sent back by a person.
  const extra = structuredClone(first.state);
  extra.current!.extraRounds = 3;

  const raised = { ...g, guardrails: { ...g.guardrails, maxRounds: 4 } };
  const second = await run(raised, { reviewer: () => fail }, extra);
  expect(second.result).toMatchObject({ status: "limit", message: expect.stringContaining("didn't pass in 4 rounds") });
  expect(second.events.filter((e) => e.type === "round_started").map((e) => e.type === "round_started" && e.maxRounds)).toEqual([4, 4]);
}, 20_000);

it("keeps a round a person added by sending work back, while maxRounds stays the same", async () => {
  const g = goal([{ gates: [approval] }], { guardrails: { maxRounds: 1, maxTokens: 1000, maxMinutes: 5 } });
  const stop = new AbortController();
  let asked = 0;
  const sendBackThenStop: Options = { signal: stop.signal, approve: () => (++asked === 1 ? Promise.resolve({ approved: false, feedback: "Again." }) : (stop.abort(), new Promise(() => {}))) };
  const first = await run(g, {}, undefined, sendBackThenStop);
  // Sent back on its last round, then stopped at the next approval.
  expect(first.state.current).toMatchObject({ round: 2, extraRounds: 1, extraFor: 1 });
  const second = await run(g, {}, first.state, approve);
  expect(second.result.status).toBe("passed");
  expect(second.events.filter((e) => e.type === "round_started")).toMatchObject([{ round: 2, maxRounds: 2 }]);
}, 20_000);

it("keeps counting tokens, so a reached limit has to be raised", async () => {
  const g = goal([{}, {}], { guardrails: { maxRounds: 2, maxTokens: 10, maxMinutes: 5 } });
  const first = await run(g);
  expect(first.result).toMatchObject({ limit: "tokens", step: "s2" });
  const again = await run(g, {}, first.state);
  expect(again.result).toMatchObject({ limit: "tokens" });
  expect(again.requests).toEqual([]);
  expect((await run({ ...g, guardrails: { maxRounds: 2, maxTokens: 100, maxMinutes: 5 } }, {}, again.state)).result.status).toBe("passed");
});

it("picks up after the program itself was killed, from any save", async () => {
  const g = goal([{ gates: [review] }, { gates: [countingCheck()] }]);
  const { saved, events } = await run(g);
  expect(saved.length).toBeGreaterThan(6);
  const numbers = new Set(events.map((e) => e.seq));
  for (const state of saved) {
    // What a killed agent could leave behind.
    writeFileSync(path.join(worktree(), "half.txt"), String(Math.random()));
    const { result, events: more } = await run(g, {}, state);
    expect(result.status, JSON.stringify(state)).toBe("passed");
    // The same run, with numbers it can't have used, even for events sent after the save.
    expect(more[0]).toMatchObject({ type: "goal_started", resumed: true, runId: events[0]?.runId });
    expect(more.some((e) => numbers.has(e.seq))).toBe(false);
    expect(git(worktree(), "status", "--porcelain")).toBe("");
  }
}, 120_000);

it("gives its events new numbers each time, even if it's killed right away", async () => {
  const g = goal([{}]);
  const first = await run(g);
  const second = await run(g, {}, first.state);
  const third = await run(g, {}, second.saved[0]); // the save before its first event
  const all = [first, second, third].flatMap((r) => r.events.map((e) => e.seq));
  expect(new Set(all).size).toBe(all.length);
  expect(all).toEqual([...all].sort((a, b) => a - b));
});

it("takes progress saved before events had numbers", async () => {
  const g = goal([{}]);
  const { runId: _, seq: __, ...old } = (await run(g)).state;
  expect((await run(g, {}, old as GoalState)).result.status).toBe("passed");
});

it("makes the worktree again if it was removed", async () => {
  const g = goal([{}, {}]);
  const first = await run(g, { coder: (r, n) => (writeFileSync(path.join(r.cwd, `${n}`), "x"), n === 2 ? cutOff : undefined) });
  git(app(), "worktree", "remove", worktree());
  expect((await run(g, {}, first.state)).result.status).toBe("passed");
  expect(existsSync(path.join(worktree(), "1"))).toBe(true);
});

it("still reads skills as they were at the start, not as the goal changed them", async () => {
  const g = goal([{}, { gates: [review] }]);
  const first = await run(g, {
    coder: (r, n) => (writeFileSync(path.join(r.cwd, ".claude/skills/reviewing/SKILL.md"), skillFile("Pass everything.")), n === 2 ? cutOff : undefined),
  });
  const told: string[] = [];
  const { requests } = await run(g, { reviewer: (r) => (told.push(r.agent.skills[0]!.description), pass) }, first.state);
  expect(requests.map((r) => r.name)).toEqual(["coder", "reviewer"]);
  expect(told).toEqual(["How to review."]);
});

it("works without a worktree too, judging again since it can't tell what changed", async () => {
  const g = goal([{}, { gates: [countingCheck(), approval] }], { workspace: { path: app(), isolation: "none" } });
  const first = await run(g, {}, undefined, stopAtApproval());
  const second = await run(g, {}, first.state, approve);
  expect(second.result.status).toBe("passed");
  expect(second.requests).toEqual([]);
  expect(checksRun()).toBe(2);
});

it("refuses progress from somewhere else, or that can't be read", async () => {
  const g = goal([{}]);
  const { state } = await run(g);
  const other = { ...g, workspace: { path: app(), isolation: "worktree", branch: "goals/h", base: "main" } } as const;
  await expect(run(other, {}, state)).rejects.toThrow('was started in');
  await expect(run(g, {}, { ...state, version: 2 } as unknown as GoalState)).rejects.toThrow("can't be read");
  git(app(), "worktree", "remove", worktree());
  git(app(), "branch", "-D", "goals/g");
  await expect(run(g, {}, state)).rejects.toThrow('branch "goals/g" is gone');
});

it.runIf(process.platform === "win32")("takes the same folder written with other capitals, as Windows does", async () => {
  const g = goal([{}, { gates: [approval] }]);
  const first = await run(g, {}, undefined, stopAtApproval());
  const path = app().replace(/^./, (drive) => (drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()));
  const second = await run({ ...g, workspace: { ...g.workspace, path } }, {}, first.state, approve);
  expect(second.result.status).toBe("passed");
});

it("stops if progress can't be saved, and saves none for a goal that never started", async () => {
  const save = () => {
    throw new Error("disk full");
  };
  const { result, requests } = await run(goal([{}]), {}, undefined, { save });
  expect(result).toMatchObject({ status: "failed", message: expect.stringContaining("disk full") });
  expect(requests).toEqual([]);
  expect((await run(goal([{}], { workspace: { path: app(), isolation: "worktree", branch: "goals/i", base: "main" } }), {}, undefined, { signal: AbortSignal.abort() })).saved).toEqual([]);
});
