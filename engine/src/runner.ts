// What every vendor's runner does: run one agent once, and say how it went.
// Steps, gates and limits are runGoal's job, so a runner knows nothing of them.
import type { ResolvedAgent } from "./resolve-goal.ts";

export interface Runner {
  run(request: RunRequest): Promise<RunResult>;
}

export interface RunRequest {
  agent: ResolvedAgent;
  /** Added to the agent's own: the goal's instruction files. */
  instructions: string[];
  prompt: string;
  /** The folder to work in. Absolute. */
  cwd: string;
  /** A JSON schema the agent has to answer in, e.g. a review's verdict. */
  answerSchema?: object;
  /** Stops the run, and everything it started. */
  signal?: AbortSignal;
  onEvent?: (event: RunEvent) => void;
}

/** What the agent is doing, for showing to a person. */
export type RunEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: unknown }
  | { type: "tool_result"; ok: boolean; text: string }
  /** The run's tokens so far. Can be low until the run ends. */
  | { type: "tokens"; tokens: Tokens };

export interface RunResult {
  /** `failed` covers everything but the agent finishing: a crash, an API error. */
  status: "done" | "failed" | "stopped";
  /** The agent's last message. */
  text: string;
  /** Matches `answerSchema`, if that was given. Missing if the agent finished without giving one. */
  answer?: unknown;
  /** Why it failed. */
  error?: string;
  tokens: Tokens;
  /** Tools the agent tried to use and wasn't allowed to. */
  denied: string[];
}

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** False: the run ended early, so these are what was seen until then, and may be low. */
  complete: boolean;
}
