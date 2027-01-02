// What runGoal tells its caller, as it happens. Kept in order, a run's events are
// its log, and `summarize` turns them into stats. They're plain JSON.
import type { Gate } from "./goal.ts";
import type { GoalResult } from "./run-goal.ts";
import type { RunEvent, RunResult } from "./runner.ts";
import type { SentBack } from "./state.ts";

export type GoalEvent = EventStamp & EventBody;

/** Enough to store an event by itself. */
export interface EventStamp {
  /** One per goal run. Resuming continues the same run. */
  runId: string;
  /** Always goes up within a run, but skips ahead when it's resumed. */
  seq: number;
  /** ISO 8601, in UTC. */
  at: string;
}

/** Where in the goal it happened. */
interface Place {
  step: string;
  round: number;
}

/**
 * One run of an agent: one session. A question pauses it, and the answer resumes it. In an
 * interactive step, so do finishing and a person's reply, until they say it's done.
 * The same agent can have several, even in one round.
 */
interface AgentRun extends Place {
  /** The `seq` of its agent_started. */
  agentRun: number;
  agent: string;
  role: "work" | "review";
}

/** A gate in one round. */
interface GateRun extends Place {
  gate: Gate["type"];
  /** Its place in the step's `gates`, from 0. */
  index: number;
}

export type EventBody =
  /** The first event, and again each time the run is resumed. `path` is the goal's workspace. */
  | { type: "goal_started"; goal: string; path: string; resumed: boolean }
  /** Something to look at that doesn't stop the goal, such as a model's name its vendor doesn't list. */
  | { type: "warning"; message: string }
  /** `path` is where the work happens: the worktree, if there is one. */
  | { type: "workspace_ready"; path: string; branch?: string }
  | ({ type: "round_started"; /** Missing if there's no limit. */ maxRounds?: number } & Place)
  /** `name` is who the agent is, when the goal says: `agent` is its key, which steps use. */
  | ({ type: "agent_started"; name?: string; model: string; prompt: string } & AgentRun)
  /** What the agent says and does: its terminal. */
  | ({ type: "agent"; event: RunEvent } & AgentRun)
  /** It has a question, or finished in an interactive step: that comes next. The numbers are all of the agent run's so far. */
  | ({ type: "agent_paused"; ms: number } & AgentRun & Pick<RunResult, "tokens" | "costUsd" | "turns" | "denied">)
  /** `prompt` is its next message. If its session is gone, it finishes with `sessionLost`, and a new agent run starts. */
  | ({ type: "agent_resumed"; name?: string; prompt: string } & AgentRun)
  /**
   * The numbers are the whole agent run's. `ms` is how long it worked, without waiting
   * for an answer. `reply` is empty for a review, which gives a
   * gate_finished, and for a question, which can follow this too if the vendor can't
   * reopen sessions.
   */
  | ({ type: "agent_finished"; model: string; ms: number; reply: string } & AgentRun & Omit<RunResult, "text" | "answer" | "session">)
  /** The setup command has no step. Output is as the command printed it, colors included. */
  | ({ type: "command_started"; for: "setup" | "check"; command: string } & Partial<Place>)
  | ({ type: "command_output"; text: string } & Partial<Place>)
  /** `exitCode` is null if it was stopped, or couldn't start. */
  | ({ type: "command_finished"; exitCode: number | null } & Partial<Place>)
  /** Asked again if the run is resumed before there's an answer. The same goes for approvals. */
  | ({ type: "question_asked"; agent: string; name?: string; question: string } & Place)
  | ({ type: "question_answered"; agent: string; name?: string; answer: string } & Place)
  /** The agent finished, in an interactive step. `sentBack` is what a gate said that it worked on, if that's why. */
  | ({ type: "reply_asked"; agent: string; name?: string; summary: string; changes: string[]; sentBack?: SentBack } & Place)
  /** With `done`, the gates are next, and `reply` is empty. */
  | ({ type: "reply_given"; agent: string; name?: string; done: boolean; reply: string } & Place)
  | ({ type: "approval_asked"; summary: string; changes: string[] } & Place)
  | ({ type: "approval_given"; approved: boolean; feedback: string } & Place)
  /**
   * What the gate does comes next: a command, a reviewer or an approval. Gates run one at
   * a time. Missing its gate_finished if the goal ended first; resuming starts it again.
   */
  | ({ type: "gate_started" } & GateRun)
  | ({ type: "gate_finished"; passed: boolean; findings: string } & GateRun)
  | ({ type: "commit"; commit: string } & Place)
  | { type: "step_passed"; step: string }
  /** The last event, until the run is resumed. Missing if the program was killed. */
  | ({ type: "goal_finished" } & Omit<GoalResult, "eventError">);
