// A goal's events, laid out for showing: each step's rounds, a part per column (the
// work, then each gate), and log lines. Only for showing: what happened, and whether
// it passed, is what the engine said in its events.
import type { GoalEvent, Plan, Step } from "./api.ts";

export type Tone = "idle" | "working" | "validating" | "reviewing" | "waiting" | "success" | "error";

export interface Part {
  kind: "work" | "check" | "review" | "approval";
  /** The agent, the command, or you. */
  who: string;
  status: string;
  tone: Tone;
  /** Going on now. */
  busy: boolean;
  /** Such as turns and time. */
  nums: string[];
  events: GoalEvent[];
  /** What its agent was told, in order: its instructions and its task, then what came after each answer. */
  told: { what: string; text: string }[];
  /** What a review found, or the feedback it was sent back with. */
  findings?: string;
}

export interface Round {
  round: number;
  /** One per column. Missing: not reached. */
  parts: (Part | undefined)[];
}

export interface StepView {
  id: string;
  /** What each part of a round is: the work, then each gate. */
  kinds: Part["kind"][];
  /** Who does each part, before it runs. */
  whos: string[];
  rounds: Round[];
  passed: boolean;
}

export interface Timeline {
  steps: StepView[];
  /** What happened outside the steps, such as setting up the workspace. */
  goal: GoalEvent[];
}

/**
 * `live`: it's running, so a part that hasn't ended is still going. `agents` are the goal
 * file's: a part that hasn't run shows its agent's name from there, and one that has, from
 * its events.
 */
export function timeline(steps: Step[], events: readonly GoalEvent[], live: boolean, agents: Plan["agents"] = {}): Timeline {
  const named = (role: string) => agents[role]?.name ?? role;
  const views = steps.map(
    (step): StepView => ({
      id: step.id,
      kinds: ["work", ...step.gates.map((g) => g.type)],
      whos: [named(step.agent), ...step.gates.map((g) => (g.type === "check" ? g.command : g.type === "review" ? named(g.agent) : "You"))],
      rounds: [],
      passed: false,
    }),
  );
  const goal: GoalEvent[] = [];
  /** The column events go to, in each step's latest round. */
  const cursor = new Map<string, number>();
  const exitCodes = new Map<Part, number | null>();
  const ms = new Map<Part, Map<number, number>>();

  const roundOf = (step: string, round: number): Round | undefined => {
    const view = views.find((v) => v.id === step);
    if (!view) return undefined;
    let found = view.rounds.find((r) => r.round === round);
    if (!found) {
      found = { round, parts: view.kinds.map(() => undefined) };
      view.rounds.push(found);
      view.rounds.sort((a, b) => a.round - b.round);
    }
    return found;
  };
  const make = (step: string, index: number, kind: Part["kind"]): Part => {
    const view = views.find((v) => v.id === step)!;
    return { kind, who: view.whos[index] ?? "", status: "", tone: "idle", busy: false, nums: [], events: [], told: [] };
  };

  for (const event of events) {
    if (event.type === "step_passed") {
      const view = views.find((v) => v.id === event.step);
      if (view) view.passed = true;
      continue;
    }
    if (!("step" in event) || event.step === undefined || !("round" in event) || event.round === undefined) {
      goal.push(event);
      continue;
    }
    const { step, round: n } = event;
    const round = roundOf(step, n);
    if (!round) {
      goal.push(event);
      continue;
    }
    const key = `${step}#${n}`;
    if (event.type === "round_started" || (event.type === "agent_started" && event.role === "work")) cursor.set(key, 0);
    if (event.type === "gate_started") cursor.set(key, event.index + 1);
    const index = cursor.get(key) ?? 0;
    const kind: Part["kind"] = index === 0 ? "work" : (steps.find((s) => s.id === step)?.gates[index - 1]?.type ?? "check");
    const part = (round.parts[index] ??= make(step, index, kind));
    part.events.push(event);

    switch (event.type) {
      case "agent_started":
        part.told.push({ what: "The task", text: event.prompt });
        Object.assign(part, { who: event.name ?? event.agent, busy: true }, kind === "work" ? { status: "Working", tone: "working" } : { status: "Reviewing", tone: "reviewing" });
        break;
      case "agent":
        // They come once it has started, but it reads them first.
        if (event.event.type === "instructions") part.told.splice(-1, 0, { what: "Its instructions", text: event.event.text });
        break;
      case "agent_resumed":
        part.told.push({ what: "After your answer", text: event.prompt });
        Object.assign(part, { busy: true }, kind === "work" ? { status: "Working", tone: "working" } : { status: "Reviewing", tone: "reviewing" });
        break;
      case "question_asked":
        Object.assign(part, { status: "Asks you", tone: "waiting", busy: true });
        break;
      case "agent_paused":
      case "agent_finished": {
        const runs = ms.get(part) ?? new Map<number, number>();
        runs.set(event.agentRun, (runs.get(event.agentRun) ?? 0) + event.ms);
        ms.set(part, runs);
        const total = [...runs.values()].reduce((a, b) => a + b, 0);
        part.nums = [...(event.turns !== undefined ? [`${event.turns} turns`] : []), duration(total)];
        if (event.type === "agent_finished") {
          part.busy = kind === "review" && event.status === "done";
          if (event.status === "failed") Object.assign(part, { status: "Failed", tone: "error", busy: false });
          else if (event.status === "stopped") Object.assign(part, { status: "Stopped", tone: "idle", busy: false });
          else if (kind === "work") Object.assign(part, { status: "Done", tone: "success" });
        }
        break;
      }
      case "gate_started":
        if (kind === "check") Object.assign(part, { status: "Checking", tone: "validating", busy: true });
        if (kind === "approval") Object.assign(part, { status: "Waiting", tone: "waiting", busy: true });
        break;
      case "command_finished":
        exitCodes.set(part, event.exitCode);
        break;
      case "approval_asked":
        Object.assign(part, { status: "Waiting", tone: "waiting", busy: true });
        break;
      case "approval_given":
        if (!event.approved) part.findings = event.feedback;
        break;
      case "gate_finished": {
        const code = exitCodes.get(part);
        const failed = kind === "check" ? (code === undefined || code === null ? "Failed" : `Failed, exit ${code}`) : "Sent back";
        Object.assign(part, { status: event.passed ? (kind === "approval" ? "Approved" : "Passed") : failed, tone: event.passed ? "success" : "error", busy: false });
        if (event.findings) part.findings = event.findings;
        break;
      }
    }
  }

  if (!live) {
    // Nothing is going on now: what was cut off says how it ended.
    const end = [...events].reverse().find((e) => e.type === "goal_finished");
    for (const view of views)
      for (const round of view.rounds)
        for (const part of round.parts) {
          if (!part?.busy) continue;
          part.busy = false;
          if (end?.type === "goal_finished" && end.status === "limit") Object.assign(part, { status: "Stopped at the limit", tone: "error" });
          else if (end?.type === "goal_finished" && end.status === "failed") Object.assign(part, { status: "Failed", tone: "error" });
          else Object.assign(part, { status: "Stopped", tone: "idle" });
        }
  }
  return { steps: views, goal };
}

/** The part that's going on now, or else the last one that ran. */
export function latestPart(view: Timeline): { step: string; round: number; index: number } | undefined {
  const parts = view.steps.flatMap((step) =>
    step.rounds.flatMap((round) =>
      round.parts.flatMap((part, index) => (part ? [{ step: step.id, round: round.round, index, busy: part.busy, seq: part.events.at(-1)?.seq ?? -1 }] : [])),
    ),
  );
  const busy = parts.filter((p) => p.busy);
  const latest = (busy.length > 0 ? busy : parts).reduce<(typeof parts)[number] | undefined>((a, b) => (!a || b.seq > a.seq ? b : a), undefined);
  return latest && { step: latest.step, round: latest.round, index: latest.index };
}

export interface LogLine {
  at: string;
  kind: "text" | "tool" | "denied" | "muted" | "waiting" | "success" | "error";
  text: string;
}

/** Events as log lines. Tool results that went well are left out: the tool call says what was done. */
export function logLines(events: readonly GoalEvent[]): LogLine[] {
  const lines: LogLine[] = [];
  const add = (event: GoalEvent, kind: LogLine["kind"], text: string) => text.trim() && lines.push({ at: event.at, kind, text: text.trim() });
  for (const event of events) {
    switch (event.type) {
      case "goal_started":
        add(event, "muted", event.resumed ? "Resumed" : `Started, in ${event.path}`);
        break;
      case "workspace_ready":
        add(event, "muted", `The workspace is ready: ${event.path}${event.branch ? `, on ${event.branch}` : ""}`);
        break;
      case "warning":
        add(event, "waiting", event.message);
        break;
      case "round_started":
        add(event, "muted", `Round ${event.round} of ${event.maxRounds} of ${event.step}`);
        break;
      case "agent_started":
        add(event, "muted", `${event.name ?? event.agent} started, with ${event.model}`);
        break;
      case "agent_resumed":
        add(event, "muted", `${event.name ?? event.agent} goes on`);
        break;
      case "agent":
        if (event.event.type === "text") add(event, "text", event.event.text);
        else if (event.event.type === "tool") add(event, "tool", `${event.event.name} · ${toolInput(event.event.input)}`);
        else if (event.event.type === "tool_result" && !event.event.ok) add(event, "denied", clip(event.event.text, 400));
        break;
      case "agent_paused":
        if (event.denied.length > 0) add(event, "denied", `Refused: ${event.denied.join(", ")}`);
        break;
      case "agent_finished":
        if (event.denied.length > 0) add(event, "denied", `Refused: ${event.denied.join(", ")}`);
        if (event.status === "failed") add(event, "error", `Failed${event.error ? `: ${event.error}` : ""}`);
        else if (event.reply) add(event, "text", event.reply);
        break;
      case "command_started":
        add(event, "tool", `$ ${event.command}`);
        break;
      case "command_output":
        add(event, "muted", clip(event.text, 4000));
        break;
      case "command_finished":
        add(event, event.exitCode === 0 ? "muted" : "error", `Exit ${event.exitCode ?? "(none)"}`);
        break;
      case "question_asked":
        add(event, "waiting", `${event.name ?? event.agent} asks: ${event.question}`);
        break;
      case "question_answered":
        add(event, "text", `You: ${event.answer}`);
        break;
      case "approval_asked":
        add(event, "waiting", "Waiting for your approval");
        break;
      case "approval_given":
        add(event, event.approved ? "success" : "error", event.approved ? "You approved it" : `You sent it back: ${event.feedback}`);
        break;
      case "gate_finished":
        add(event, event.passed ? "success" : "error", `${event.gate} ${event.passed ? "passed" : "failed"}${event.findings ? `: ${event.findings}` : ""}`);
        break;
      case "commit":
        add(event, "muted", `Committed ${event.commit.slice(0, 10)}`);
        break;
      case "step_passed":
        add(event, "success", `${event.step} passed`);
        break;
      case "goal_finished":
        add(event, event.status === "passed" ? "success" : "error", `The goal ${event.status === "passed" ? "passed" : `ended: ${event.status}`}${event.message ? `. ${event.message}` : ""}`);
        break;
    }
  }
  return lines;
}

/** A tool call's input in a line: its command, path or address if it has one. */
function toolInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return clip(String(input ?? ""), 200);
  const fields = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "pattern", "url", "query"]) {
    if (typeof fields[key] === "string") return clip(fields[key], 200);
  }
  return clip(JSON.stringify(input), 200);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export type { Plan };
