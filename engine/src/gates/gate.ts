// What a gate is to the engine. Each kind has its own file here, with how it judges and
// what it says. The engine knows only this, and `gates` in index.ts lists them.
import type { Worktree } from "@telos/git";
import type { EventBody } from "../events.ts";
import type { Gate, Step } from "../goal.ts";
import type { RunRequest, RunResult } from "../runner.ts";
import type { Session, StepState } from "../state.ts";
import type { Approval, ApprovalRequest } from "./approval.ts";

export interface GateKind<G extends Gate> {
  judge(gate: G, run: GateRun): Promise<Verdict>;
  /** Its findings are a person's words, so agents are told them for the rest of the step. Others' are only for the next round: they look again. */
  fromPerson?: true;
  /** What the worker is told to do in the next round, when this gate sent the work back. */
  whatToDo(findings: string): string;
}

export interface Verdict {
  passed: boolean;
  findings: string;
}

/** How an agent's run ended. */
export interface AgentStop {
  result: RunResult;
  /** What it stopped to ask a person. Missing if it didn't. */
  question: string | undefined;
  /** To go on in once a person has answered or replied, if the vendor can. */
  session?: Session;
}

/** The work a gate judges, and what the engine does for it. */
export interface GateRun {
  objective: string;
  step: Step;
  current: Readonly<StepState>;
  /** The folder with the work. */
  path: string;
  /** Missing with `isolation: none`. */
  worktree: Worktree | undefined;
  /** Runs it in the folder with the work, and puts back what it changes there. */
  runCommand(command: string): Promise<{ ok: boolean; output: string }>;
  /** `task` is what the goal file tells it. */
  runAgent(name: string, request: Pick<RunRequest, "prompt" | "rules" | "answerSchema">, task: string): Promise<AgentStop>;
  /** Ends the goal unless the agent finished. */
  mustBeDone(result: RunResult, name: string): void;
  /** Gets an agent's question answered. Its next `runAgent` then goes on in `session`. */
  askQuestion(agent: string, question: string, session: Session | undefined): Promise<void>;
  /** Waits for a person, with the clock stopped. */
  askPerson<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Missing when there's nobody to ask. */
  approve: ((request: ApprovalRequest) => Promise<Approval>) | undefined;
  /** Commits what was changed, if anything was. `why` ends the commit's message. */
  commit(why: string): Promise<void>;
  emit(event: EventBody): void;
}
