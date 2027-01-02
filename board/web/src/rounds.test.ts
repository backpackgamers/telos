import { expect, it } from "vitest";
import type { GoalEvent, Step } from "./api.ts";
import { latestPart, logLines, timeline } from "./rounds.ts";

const STEPS: Step[] = [
  { id: "build", agent: "coder", prompt: "Build it.", gates: [{ type: "check", command: "pnpm test" }, { type: "review", agent: "reviewer", prompt: "Review it." }] },
  { id: "docs", agent: "coder", prompt: "Write it up.", gates: [] },
];

let seq = 0;
const at = (body: Record<string, unknown>) => ({ runId: "r", seq: ++seq, at: "2026-12-20T12:00:00.000Z", ...body }) as GoalEvent;
const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, complete: true };
const place = (round: number) => ({ step: "build", round });
const work = (round: number) => ({ ...place(round), agentRun: round * 100, agent: "coder", role: "work" });
const review = (round: number) => ({ ...place(round), agentRun: round * 100 + 50, agent: "reviewer", role: "review" });

/** Round 1: the check fails. Round 2: it passes, and the reviewer is reviewing. */
const EVENTS: GoalEvent[] = [
  at({ type: "goal_started", goal: "g", path: "/w", resumed: false }),
  at({ type: "workspace_ready", path: "/w", branch: "goals/g" }),
  at({ type: "round_started", maxRounds: 3, ...place(1) }),
  at({ type: "agent_started", model: "m", prompt: "Build it.", ...work(1) }),
  at({ type: "agent", event: { type: "tool", id: "1", name: "Edit", input: { file_path: "a.ts" }, detail: "a.ts" }, ...work(1) }),
  at({ type: "agent_finished", model: "m", ms: 65_000, reply: "Built it.", status: "done", tokens, turns: 4, denied: [], ...work(1) }),
  at({ type: "gate_started", gate: "check", index: 0, ...place(1) }),
  at({ type: "command_started", for: "check", command: "pnpm test", ...place(1) }),
  at({ type: "command_finished", exitCode: 1, ...place(1) }),
  at({ type: "gate_finished", gate: "check", index: 0, passed: false, findings: "2 failed", ...place(1) }),
  at({ type: "round_started", maxRounds: 3, ...place(2) }),
  at({ type: "agent_started", model: "m", prompt: "Fix it.", ...work(2) }),
  at({ type: "agent_finished", model: "m", ms: 5_000, reply: "Fixed.", status: "done", tokens, denied: [], ...work(2) }),
  at({ type: "gate_started", gate: "check", index: 0, ...place(2) }),
  at({ type: "command_finished", exitCode: 0, ...place(2) }),
  at({ type: "gate_finished", gate: "check", index: 0, passed: true, findings: "", ...place(2) }),
  at({ type: "gate_started", gate: "review", index: 1, ...place(2) }),
  at({ type: "agent_started", model: "m", prompt: "Review it.", ...review(2) }),
];

it("lays out each step's rounds, a part per column", () => {
  const view = timeline(STEPS, EVENTS, true);
  expect(view.goal.map((e) => e.type)).toEqual(["goal_started", "workspace_ready"]);
  const [build, docs] = view.steps;
  expect(build!.kinds).toEqual(["work", "check", "review"]);
  expect(docs!.rounds).toEqual([]);
  const [one, two] = build!.rounds;
  expect(one!.parts.map((p) => p && [p.kind, p.who, p.status, p.tone, p.busy])).toEqual([
    ["work", "coder", "Done", "success", false],
    ["check", "pnpm test", "Failed, exit 1", "error", false],
    undefined,
  ]);
  expect(one!.parts[0]!.nums).toEqual(["2 tokens", "4 turns", "1m 05s"]);
  expect(one!.parts[1]!.findings).toBe("2 failed");
  expect(two!.parts.map((p) => p && [p.status, p.busy])).toEqual([["Done", false], ["Passed", false], ["Reviewing", true]]);
  expect(two!.parts[2]!.told).toEqual([{ what: "The task", text: "Review it." }]);
  expect(latestPart(view)).toEqual({ step: "build", round: 2, index: 2 });
});

it("shows what a part has used, as it works and over a question", () => {
  const used = (input: number) => ({ input, output: 500, cacheRead: 900_000, cacheWrite: 500, complete: true });
  const events = [
    at({ type: "round_started", maxRounds: 3, ...place(1) }),
    at({ type: "agent_started", model: "m", prompt: "Build it.", ...work(1) }),
    at({ type: "agent", event: { type: "tokens", tokens: used(1000) }, ...work(1) }),
    at({ type: "agent", event: { type: "tokens", tokens: used(4000) }, ...work(1) }),
    at({ type: "agent_paused", ms: 10_000, tokens: used(5000), turns: 1, denied: [], ...work(1) }),
    at({ type: "agent_resumed", prompt: "Blue.", ...work(1) }),
    at({ type: "agent_finished", model: "m", ms: 30_000, reply: "", status: "done", tokens: used(9000), turns: 3, denied: [], ...work(1) }),
    // Another agent run in the same part, as when its session was lost.
    at({ type: "agent_started", model: "m", prompt: "Go on.", ...work(1), agentRun: 101 }),
    at({ type: "agent", event: { type: "tokens", tokens: used(1000) }, ...work(1), agentRun: 101 }),
  ];
  const nums = (count: number) => timeline(STEPS, events.slice(0, count), true).steps[0]!.rounds[0]!.parts[0]!.nums;
  expect(nums(2)).toEqual([]);
  expect(nums(3)).toEqual(["2k tokens"]); // cache reads don't count
  expect(nums(4)).toEqual(["5k tokens"]); // so far, not added up
  expect(nums(5)).toEqual(["6k tokens", "1 turn", "10s"]);
  expect(nums(7)).toEqual(["10k tokens", "3 turns", "30s"]);
  expect(nums(9)).toEqual(["12k tokens", "3 turns", "30s"]);
});

it("keeps all an agent was told, in the order it reads it", () => {
  const events = [
    at({ type: "round_started", maxRounds: 3, ...place(1) }),
    at({ type: "agent_started", model: "m", prompt: "Build it.", ...work(1) }),
    at({ type: "agent", event: { type: "instructions", text: "You code." }, ...work(1) }),
    at({ type: "agent_paused", ms: 1, tokens, denied: [], ...work(1) }),
    at({ type: "agent_resumed", prompt: "A person answered.", ...work(1) }),
  ];
  const part = timeline(STEPS, events, true).steps[0]!.rounds[0]!.parts[0]!;
  expect(part.told.map((t) => t.text)).toEqual(["You code.", "Build it.", "A person answered."]);
  expect(logLines(part.events).map((l) => l.text).join()).not.toContain("You code.");
});

it("shows an interactive step's replies, and what the agent said only once", () => {
  const who = { ...place(1), agent: "coder" };
  const said = { ms: 1, tokens, denied: [] };
  const events = [
    at({ type: "round_started", ...place(1) }),
    at({ type: "agent_started", model: "m", prompt: "Build it.", ...work(1) }),
    at({ type: "agent_paused", ...said, ...work(1) }),
    at({ type: "reply_asked", summary: "Built it.", changes: [], ...who }),
    at({ type: "reply_given", done: false, reply: "Why?", ...who }),
    at({ type: "agent_resumed", prompt: "A person replied.", ...work(1) }),
    at({ type: "agent_paused", ...said, ...work(1) }),
    at({ type: "reply_asked", summary: "Because.", changes: [], ...who }),
    at({ type: "reply_given", done: true, reply: "", ...who }),
    at({ type: "agent_finished", model: "m", reply: "Because.", status: "done", ...said, ...work(1) }),
  ];
  const part = (count: number) => timeline(STEPS, events.slice(0, count), true).steps[0]!.rounds[0]!.parts[0]!;
  expect([4, 6, 8, 9, 10].map((n) => [part(n).status, part(n).busy])).toEqual([["Waits for you", true], ["Working", true], ["Waits for you", true], ["Done", false], ["Done", false]]);
  expect(logLines(part(10).events).map((l) => l.text)).toEqual(["Round 1 of build", "coder started, with m", "Built it.", "Waiting for your reply", "You: Why?", "coder goes on", "Because.", "Waiting for your reply", "You said it's done"]);
  // A vendor that can't reopen sessions finishes each time, before you're asked.
  const lost = [events[1]!, at({ type: "agent_finished", model: "m", reply: "Built it.", status: "done", ...said, ...work(1) }), events[3]!];
  expect(logLines(lost).map((l) => l.text)).toEqual(["coder started, with m", "Built it.", "Waiting for your reply"]);
});

it("names each agent as the goal file does: from its events once it runs, from the file before", () => {
  const agents = { coder: { name: "software-engineer", runner: "r", model: "m" }, reviewer: { name: "code-reviewer", runner: "r", model: "m" } };
  const named = EVENTS.map((e) => (e.type === "agent_started" ? { ...e, name: agents[e.agent as "coder" | "reviewer"].name } : e));
  const view = timeline(STEPS, named, true, agents);
  expect(view.steps[0]!.rounds[1]!.parts.map((p) => p?.who)).toEqual(["software-engineer", "pnpm test", "code-reviewer"]);
  expect(view.steps[1]!.whos).toEqual(["software-engineer"]);
  // A goal file from before names, and its events: the key.
  expect(timeline(STEPS, EVENTS, true).steps[0]!.rounds[0]!.parts[0]!.who).toBe("coder");
});

it("says how a part that was cut off ended", () => {
  const ended = [...EVENTS, at({ type: "goal_finished", status: "limit", limit: "tokens", tokens, agentRuns: 3, minutes: 1 })];
  const part = timeline(STEPS, ended, false).steps[0]!.rounds[1]!.parts[2]!;
  expect([part.status, part.tone, part.busy]).toEqual(["Stopped at the limit", "error", false]);
});

it("makes log lines, leaving out what only adds noise", () => {
  expect(logLines(EVENTS.slice(3, 9)).map((l) => [l.kind, l.text])).toEqual([
    ["muted", "coder started, with m"],
    ["tool", "Edit · a.ts"],
    ["text", "Built it."],
    ["tool", "$ pnpm test"],
    ["error", "Exit 1"],
  ]);
});
