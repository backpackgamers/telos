import { expect, it } from "vitest";
import type { EventBody, GoalEvent } from "./events.ts";
import { summarize } from "./summarize.ts";

/** Events at these seconds. An event's number is its place in the list. */
const log = (...events: [second: number, event: EventBody][]): GoalEvent[] =>
  events.map(([second, event], i) => ({ runId: "r", seq: i + 1, at: new Date(second * 1000).toISOString(), ...event }));

const start = (resumed = false): EventBody => ({ type: "goal_started", goal: "g", path: "/app", resumed });
const tokens = (input: number, complete = true) => ({ input, output: 1, cacheRead: 100, cacheWrite: 0, complete });
const run = (agentRun: number, role: "work" | "review" = "work", round = 1) => ({ step: "s", round, agentRun, agent: role === "work" ? "coder" : "reviewer", role });
const begin = (...args: Parameters<typeof run>): EventBody => ({ type: "agent_started", model: "m", prompt: "p", ...run(...args) });
const end = (input: number, ms: number, ...args: Parameters<typeof run>): EventBody => ({
  type: "agent_finished", model: "m", ms, status: "done", reply: "", tokens: tokens(input), costUsd: 0.5, turns: 2, denied: [], ...run(...args),
});
const soFar = (input: number, ...args: Parameters<typeof run>): EventBody => ({ type: "agent", event: { type: "tokens", tokens: tokens(input, false) }, ...run(...args) });
const at = { step: "s", round: 1 };
const asked: EventBody = { type: "question_asked", agent: "coder", question: "Which?", ...at };
const answered: EventBody = { type: "question_answered", agent: "coder", answer: "This.", ...at };
const finish = (status: "passed" | "stopped" | "needs_input"): EventBody => ({ type: "goal_finished", status, tokens: tokens(0), agentRuns: 0, minutes: 0 });

it("adds up a run by step, agent and round", () => {
  const stats = summarize(
    log(
      [0, start()],
      [0, { type: "round_started", maxRounds: 2, ...at }],
      [0, begin(3)],
      [1, soFar(5, 3)],
      [2, soFar(9, 3)], // a running total, so not added to the one before
      [3, end(10, 3000, 3)],
      [3, begin(7, "review")],
      [5, end(20, 2000, 7, "review")],
      [5, { type: "gate_finished", gate: "review", index: 0, passed: false, findings: "No.", ...at }],
      [5, { type: "round_started", step: "s", round: 2, maxRounds: 2 }],
      [5, begin(11, "work", 2)],
      [9, end(30, 4000, 11, "work", 2)],
      [9, { type: "approval_asked", summary: "", changes: [], step: "s", round: 2 }],
      [69, { type: "approval_given", approved: true, feedback: "", step: "s", round: 2 }],
      [69, { type: "gate_finished", gate: "approval", index: 1, passed: true, findings: "", step: "s", round: 2 }],
      [70, { type: "step_passed", step: "s" }],
      [70, finish("passed")],
    ),
  );
  expect(stats).toMatchObject({
    runId: "r", goal: "g", status: "passed", workMs: 10_000, waitingMs: 60_000, questions: 0, approvals: { asked: 1, sentBack: 0 },
    agentRuns: 3, tokens: { input: 60, output: 3, cacheRead: 300, complete: true }, costUsd: 1.5, turns: 6, agentMs: 9000,
    used: { tokens: 63, minutes: 10 / 60 }, // not what was read from the cache, nor the wait
  });
  expect(stats?.steps).toMatchObject([
    {
      step: "s",
      passed: true,
      agentRuns: 3,
      rounds: [
        { round: 1, agentRuns: 2, tokens: { input: 30 }, gates: [{ gate: "review", passed: false }] },
        { round: 2, agentRuns: 1, tokens: { input: 30 }, gates: [{ gate: "approval", passed: true }] },
      ],
      agents: [
        { agent: "coder", role: "work", model: "m", agentRuns: 2, tokens: { input: 40 } },
        { agent: "reviewer", role: "review", agentRuns: 1, tokens: { input: 20 } },
      ],
    },
  ]);
});

it("uses what's known of an agent that was cut off, and says it's low", () => {
  const killed = log([0, start()], [0, begin(2)], [4, soFar(7, 2)]);
  expect(summarize(killed)).toMatchObject({ status: "running", tokens: { input: 7, complete: false }, agentMs: 4000, agentRuns: 1 });
  expect(summarize(killed)).not.toHaveProperty("costUsd");
  // Resumed an hour later: that hour isn't work.
  const resumed = [...killed, ...log([3600, start(true)], [3600, begin(5)], [3601, end(10, 1000, 5)], [3601, finish("passed")])];
  expect(summarize(resumed)).toMatchObject({ status: "passed", tokens: { input: 17, complete: false }, workMs: 5000, agentRuns: 2, costUsd: 0.5 });
});

it("counts an agent that paused for a question once, without the wait", () => {
  const paused: EventBody = { type: "agent_paused", ms: 3000, tokens: tokens(10), costUsd: 0.5, turns: 2, denied: [], ...run(2) };
  const resumed: EventBody = { type: "agent_resumed", prompt: "This.", ...run(2) };
  const events = log([0, start()], [0, begin(2)], [3, paused], [3, asked], [63, answered], [63, resumed], [64, soFar(12, 2)], [65, end(15, 5000, 2)]);
  expect(summarize(events)).toMatchObject({ agentRuns: 1, tokens: { input: 15, complete: true }, costUsd: 0.5, agentMs: 5000, waitingMs: 60_000 });
  expect(summarize(events.slice(0, 4))).toMatchObject({ agentRuns: 1, tokens: { input: 10, complete: true }, agentMs: 3000 });
  expect(summarize(events.slice(0, 7))).toMatchObject({ agentRuns: 1, tokens: { input: 12, complete: false }, agentMs: 4000 }); // killed there
});

it("counts a question once when resuming asks it again", () => {
  const events = log([0, start()], [1, asked], [2, finish("needs_input")], [100, start(true)], [100, asked], [103, answered], [103, asked], [104, answered], [104, finish("passed")]);
  expect(summarize(events)).toMatchObject({ questions: 2, waitingMs: 5000, workMs: 1000 });
});

it("has nothing to say about no events", () => {
  expect(summarize([])).toBeUndefined();
});
