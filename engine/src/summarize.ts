// A run's events → its stats. Touches nothing else, so it works on a run that's
// still going and on one from last year.
import type { GoalEvent } from "./events.ts";
import type { Gate } from "./goal.ts";
import type { GoalResult } from "./run-goal.ts";
import type { Tokens } from "./runner.ts";
import { countedTokens } from "./tokens.ts";

/** What agents used. */
export interface Usage {
  /** One that was paused for a person and resumed counts once. */
  agentRuns: number;
  /** `complete` is false if an agent is still running or was cut off: then they're low. */
  tokens: Tokens;
  /** An estimate, of the agent runs whose vendor gives one. Missing if none did. */
  costUsd?: number;
  turns?: number;
  /** How long agents ran, without waiting for answers. */
  agentMs: number;
}

export interface GoalStats extends Usage {
  runId: string;
  goal: string;
  /** Also `running` if the program was killed: events can't tell. */
  status: GoalResult["status"] | "running";
  startedAt: string;
  /** Of the last event. */
  updatedAt: string;
  /** While the goal was running. Time between stopping and resuming is in neither. */
  workMs: number;
  waitingMs: number;
  /** What counts toward the goal's maxTokens and maxMinutes. */
  used: { tokens: number; minutes: number };
  questions: number;
  approvals: { asked: number; sentBack: number };
  steps: StepStats[];
}

export interface StepStats extends Usage {
  step: string;
  passed: boolean;
  agents: AgentStats[];
  rounds: RoundStats[];
}

export interface AgentStats extends Usage {
  agent: string;
  role: "work" | "review";
  model: string;
}

export interface RoundStats extends Usage {
  round: number;
  gates: { gate: Gate["type"]; passed: boolean }[];
}

interface AgentRun {
  step: string;
  round: number;
  agent: string;
  role: "work" | "review";
  model: string;
  ms: number;
  /** When it started or resumed, unless it's paused or done. */
  since?: string | undefined;
  /** Of its last event. */
  lastAt: string;
  tokens: Tokens;
  costUsd?: number | undefined;
  turns?: number | undefined;
}

/** `events` are one run's, all of them, in order. Undefined if there are none. */
export function summarize(events: readonly GoalEvent[]): GoalStats | undefined {
  const [first] = events;
  if (!first) return undefined;
  const stats: GoalStats = {
    runId: first.runId,
    goal: "",
    status: "running",
    startedAt: first.at,
    updatedAt: first.at,
    workMs: 0,
    waitingMs: 0,
    used: { tokens: 0, minutes: 0 },
    questions: 0,
    approvals: { asked: 0, sentBack: 0 },
    steps: [],
    ...noUsage(),
  };
  const runs = new Map<number, AgentRun>();
  /** Asked, and not answered yet. It stays open when the goal stops, and is asked again. */
  let open: "question" | "approval" | undefined;
  let waiting = false;

  const stepOf = (id: string) =>
    found(stats.steps, (s) => s.step === id, () => ({ step: id, passed: false, agents: [], rounds: [], ...noUsage() }));
  const roundOf = (e: { step: string; round: number }) =>
    found(stepOf(e.step).rounds, (r) => r.round === e.round, () => ({ round: e.round, gates: [], ...noUsage() }));

  for (const e of events) {
    // Until a goal_started, nothing was running.
    if (e.type !== "goal_started") stats[waiting ? "waitingMs" : "workMs"] += between(stats.updatedAt, e.at);
    stats.updatedAt = e.at;

    switch (e.type) {
      case "goal_started":
        stats.goal = e.goal;
        stats.status = "running";
        waiting = false;
        break;
      case "round_started":
        roundOf(e);
        break;
      case "agent_started": {
        const { step, round, agent, role, model } = e;
        const tokens = { ...noUsage().tokens, complete: false };
        runs.set(e.agentRun, { step, round, agent, role, model, tokens, ms: 0, since: e.at, lastAt: e.at });
        break;
      }
      case "agent": {
        const run = runs.get(e.agentRun);
        if (!run) break;
        run.lastAt = e.at;
        // They're all of the run's so far, so the last one counts. Its end has the real ones.
        if (e.event.type === "tokens") run.tokens = { ...e.event.tokens, complete: false };
        break;
      }
      case "agent_resumed": {
        const run = runs.get(e.agentRun);
        if (run) Object.assign(run, { since: e.at, lastAt: e.at, tokens: { ...run.tokens, complete: false } });
        break;
      }
      case "agent_paused":
      case "agent_finished": {
        const run = runs.get(e.agentRun);
        if (run) Object.assign(run, { since: undefined, ms: e.ms, tokens: e.tokens, costUsd: e.costUsd, turns: e.turns });
        break;
      }
      case "question_asked":
        if (open !== "question") stats.questions++;
        open = "question";
        waiting = true;
        break;
      case "approval_asked":
        if (open !== "approval") stats.approvals.asked++;
        open = "approval";
        waiting = true;
        break;
      case "approval_given":
        if (!e.approved) stats.approvals.sentBack++;
        open = undefined;
        waiting = false;
        break;
      case "question_answered":
        open = undefined;
        waiting = false;
        break;
      case "reply_asked":
        waiting = true;
        break;
      case "reply_given":
        waiting = false;
        break;
      case "gate_finished":
        roundOf(e).gates.push({ gate: e.gate, passed: e.passed });
        break;
      case "step_passed":
        stepOf(e.step).passed = true;
        break;
      case "goal_finished":
        stats.status = e.status;
        waiting = false;
        break;
    }
  }

  for (const run of runs.values()) {
    const { agent, role, model } = run;
    const step = stepOf(run.step);
    const agentStats = found(
      step.agents,
      (a) => a.agent === agent && a.role === role && a.model === model,
      () => ({ agent, role, model, ...noUsage() }),
    );
    for (const usage of [stats, step, agentStats, roundOf(run)]) add(usage, run);
  }
  stats.used = { tokens: countedTokens(stats.tokens), minutes: stats.workMs / 60_000 };
  return stats;
}

const noUsage = (): Usage => ({ agentRuns: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, complete: true }, agentMs: 0 });

function add(usage: Usage, run: AgentRun): void {
  usage.agentRuns++;
  for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) usage.tokens[key] += run.tokens[key];
  usage.tokens.complete &&= run.tokens.complete;
  if (run.costUsd !== undefined) usage.costUsd = (usage.costUsd ?? 0) + run.costUsd;
  if (run.turns !== undefined) usage.turns = (usage.turns ?? 0) + run.turns;
  usage.agentMs += run.ms + (run.since ? between(run.since, run.lastAt) : 0);
}

/** Never below 0: a computer's clock can be set back. */
const between = (from: string, to: string) => Math.max(0, Date.parse(to) - Date.parse(from));

function found<T>(list: T[], matches: (item: T) => boolean, create: () => T): T {
  const existing = list.find(matches);
  if (existing) return existing;
  const item = create();
  list.push(item);
  return item;
}
