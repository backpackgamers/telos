// Runs a goal: each step is work, then its gates in order, again until they all
// pass. Everything happens in one worktree, and each working run is committed.
import path from "node:path";
import { claudeRunner } from "./claude-runner.ts";
import type { Gate, Step } from "./goal.ts";
import { runCommand } from "./process.ts";
import type { ResolvedGoal } from "./resolve-goal.ts";
import type { RunEvent, Runner, RunRequest, RunResult, Tokens } from "./runner.ts";
import { Worktree } from "./worktree.ts";

export interface RunGoalOptions {
  /** Where worktrees go: absolute, and outside the repo. Needed for `isolation: worktree`. */
  worktreesDir?: string;
  /** Asks a person. Needed if the goal has an approval gate. Waiting doesn't count towards maxMinutes. */
  approve?: (request: ApprovalRequest) => Promise<Approval>;
  onEvent?: (event: GoalEvent) => void;
  /** Stops the goal. */
  signal?: AbortSignal;
  /** By the name agents use. Default: claude-code, with the real CLI. */
  runners?: Record<string, Runner>;
}

export interface ApprovalRequest {
  step: string;
  round: number;
  /** The folder with the work. The person may change files there: that's committed. */
  path: string;
  /** What the agent said it did. */
  summary: string;
  /** One line per file this step changed, e.g. `M src/app.ts`. Empty without a worktree. */
  changes: string[];
  /** Aborted when the goal stops while waiting. */
  signal: AbortSignal;
}

export type Approval = { approved: true } | { approved: false; feedback: string };

export type GoalEvent =
  | { type: "started"; path: string; branch?: string }
  | { type: "round"; step: string; round: number; maxRounds: number }
  | { type: "agent"; step: string; round: number; agent: string; role: Role; event: RunEvent }
  | { type: "agent_done"; step: string; round: number; agent: string; role: Role; result: RunResult }
  | { type: "commit"; step: string; round: number; commit: string }
  | { type: "waiting"; step: string; round: number }
  | { type: "gate"; step: string; round: number; gate: Gate["type"]; passed: boolean; findings: string };

type Role = "work" | "review";

export interface GoalResult {
  /**
   * passed: every step's gates did. limit: a guardrail was reached. stopped: the
   * caller's signal. failed: something went wrong, such as a crash or no verdict.
   */
  status: "passed" | "limit" | "stopped" | "failed";
  limit?: "rounds" | "tokens" | "minutes";
  /** Why it didn't pass, for a person. */
  message?: string;
  /** Where it ended, unless it passed or never got to a step. */
  step?: string;
  /** What the last working agent said, e.g. why it got stuck. */
  summary?: string;
  /** The folder with the work. It's kept, however the goal ended. Missing if it couldn't be made. */
  path?: string;
  branch?: string;
  tokens: Omit<Tokens, "complete">;
  /** Without waiting for approvals. */
  minutes: number;
}

const VERDICT = {
  type: "object",
  properties: {
    passed: { type: "boolean" },
    findings: { type: "string", description: "What has to change, each with its file, line and problem, worst first. Empty if it passed." },
  },
  required: ["passed", "findings"],
  additionalProperties: false,
};

export async function runGoal(goal: ResolvedGoal, options: RunGoalOptions = {}): Promise<GoalResult> {
  // The caller's mistakes, before anything is made.
  const { workspace } = goal;
  const { worktreesDir, approve } = options;
  if (workspace.isolation === "worktree" && !(worktreesDir && path.isAbsolute(worktreesDir))) {
    throw new Error("worktreesDir is needed, as an absolute path");
  }
  if (!approve && goal.steps.some((s) => s.gates.some((g) => g.type === "approval"))) {
    throw new Error("approve is needed: the goal has an approval gate");
  }
  const runners = options.runners ?? { "claude-code": claudeRunner() };
  for (const { runner } of Object.values(goal.agents)) {
    if (!Object.hasOwn(runners, runner)) throw new Error(`there's no runner "${runner}"`);
  }
  return new GoalRun(goal, options, runners).run();
}

/** Ends the goal from anywhere in it. */
class End extends Error {
  readonly status: "limit" | "stopped" | "failed";
  readonly limit: GoalResult["limit"];

  constructor(status: End["status"], message: string, limit?: GoalResult["limit"]) {
    super(message);
    this.status = status;
    this.limit = limit;
  }
}

class GoalRun {
  readonly #goal: ResolvedGoal;
  readonly #options: RunGoalOptions;
  readonly #runners: Record<string, Runner>;
  readonly #emit: (event: GoalEvent) => void;
  /** Stops whatever is running: an agent, a command or a wait. Its reason is an End. */
  readonly #stop = new AbortController();
  readonly #clock: Clock;
  readonly #tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  /** Missing with `isolation: none`: then nothing is committed or put back. */
  #worktree: Worktree | undefined;
  #path = "";
  #summary = "";

  constructor(goal: ResolvedGoal, options: RunGoalOptions, runners: Record<string, Runner>) {
    this.#goal = goal;
    this.#options = options;
    this.#runners = runners;
    this.#emit = (event) => options.onEvent?.(event);
    const { maxMinutes } = goal.guardrails;
    this.#clock = new Clock(maxMinutes, () =>
      this.#stop.abort(new End("limit", `reached the limit of ${maxMinutes} minutes`, "minutes")),
    );
  }

  async run(): Promise<GoalResult> {
    const { signal } = this.#options;
    const onAbort = () => this.#stop.abort(new End("stopped", "stopped by the caller"));
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort);

    let current: Step | undefined;
    let end: End | undefined;
    this.#clock.start();
    try {
      await this.#open();
      for (const step of this.#goal.steps) {
        current = step;
        await this.#runStep(step);
      }
    } catch (err) {
      end = err instanceof End ? err : new End("failed", err instanceof Error ? err.message : String(err));
    } finally {
      this.#clock.stop();
      signal?.removeEventListener("abort", onAbort);
    }
    return {
      status: end?.status ?? "passed",
      ...(end && { message: end.message }),
      ...(end?.limit && { limit: end.limit }),
      ...(end && current && { step: current.id }),
      ...(this.#summary && { summary: this.#summary }),
      ...(this.#path && { path: this.#path }),
      ...(this.#worktree && { branch: this.#worktree.branch }),
      tokens: this.#tokens,
      minutes: this.#clock.minutes(),
    };
  }

  async #open(): Promise<void> {
    this.#stop.signal.throwIfAborted();
    const { workspace } = this.#goal;
    if (workspace.isolation === "worktree") {
      this.#worktree = await Worktree.open(workspace, this.#options.worktreesDir ?? "");
    }
    this.#path = this.#worktree?.path ?? workspace.path;
    this.#emit({ type: "started", path: this.#path, ...(this.#worktree && { branch: this.#worktree.branch }) });

    if (!workspace.setup) return;
    const head = await this.#worktree?.head();
    const { ok, output } = await this.#command(workspace.setup);
    if (!ok) throw new End("failed", `the setup command failed: ${output}`);
    if (head) await this.#worktree?.resetTo(head);
  }

  async #runStep(step: Step): Promise<void> {
    const start = await this.#worktree?.head();
    let { maxRounds } = step;
    let feedback = "";
    for (let round = 1; ; round++) {
      this.#emit({ type: "round", step: step.id, round, maxRounds });
      const summary = await this.#work(step, round, feedback);
      const failed = await this.#judge(step, round, start, summary);
      if (!failed) return;
      // A person who sends work back wants it changed, limit or not.
      if (failed.gate === "approval" && round === maxRounds) maxRounds++;
      if (round >= maxRounds) {
        throw new End("limit", `step "${step.id}" didn't pass in ${maxRounds} round${maxRounds === 1 ? "" : "s"}. Last, from the ${failed.gate}:\n${failed.findings}`, "rounds");
      }
      feedback = `${HEADINGS[failed.gate]}\n\n${failed.findings}`;
    }
  }

  /** One run of the step's agent, committed. Returns what it says it did. */
  async #work(step: Step, round: number, feedback: string): Promise<string> {
    const prompt = [
      `# The goal\n\n${this.#goal.objective}`,
      `# Your task\n\n${step.prompt}`,
      ...(feedback
        ? [
            `# Your task so far\n\nYou worked on this in an earlier round, and any files from it are in this folder. It wasn't accepted yet. Fix what's below.`,
            `## What you replied then\n\n${quote(this.#summary)}`,
            feedback,
          ]
        : []),
      ...(this.#worktree ? ["Your changes are committed for you when you finish: don't commit them or switch branches."] : []),
    ].join("\n\n");
    const result = await this.#agent(step, round, "work", step.agent, { prompt });
    this.#summary = result.text;

    // Unfinished work too: it's kept, and doesn't get in the way of going on later.
    const unfinished = result.status === "done" ? "" : " (unfinished)";
    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step.id}, round ${round}${unfinished}`);
    if (commit) this.#emit({ type: "commit", step: step.id, round, commit });
    this.#mustBeDone(result, step.agent);
    return result.text;
  }

  /** The first gate that fails, or undefined if they all pass. */
  async #judge(step: Step, round: number, start: string | undefined, summary: string): Promise<{ gate: Gate["type"]; findings: string } | undefined> {
    for (const gate of step.gates) {
      this.#stop.signal.throwIfAborted();
      const verdict =
        gate.type === "check"
          ? await this.#check(gate.command)
          : gate.type === "review"
            ? await this.#review(step, round, gate, start, summary)
            : await this.#approval(step, round, start, summary);
      this.#emit({ type: "gate", step: step.id, round, gate: gate.type, ...verdict });
      if (!verdict.passed) return { gate: gate.type, findings: verdict.findings };
    }
    return undefined;
  }

  async #check(command: string): Promise<Verdict> {
    const head = await this.#worktree?.head();
    const { ok, output } = await this.#command(command);
    // What a check writes, such as a report, isn't part of the work.
    if (head) await this.#worktree?.resetTo(head);
    return { passed: ok, findings: ok ? "" : `\`${command}\` failed:\n\n${output}` };
  }

  async #review(step: Step, round: number, gate: Extract<Gate, { type: "review" }>, start: string | undefined, summary: string): Promise<Verdict> {
    const worktree = this.#worktree;
    const changes = worktree && start ? await worktree.changes(start) : [];
    const shown = changes.slice(0, MAX_CHANGES);
    const prompt = [
      `# Your task\n\n${gate.prompt}`,
      `# The goal the work is for\n\n${this.#goal.objective}`,
      `# What the work was asked to do\n\n${step.prompt}`,
      // Sometimes the reply is the work: an answer, a plan, a finding.
      `# The work to judge\n\nThe agent doing the work replied as below. Where it says it did something, check that it did.\n\n${quote(summary)}`,
      ...(worktree
        ? [
            `## Files it changed\n\n${shown.join("\n") || "No files were changed."}${changes.length > shown.length ? `\n...and ${changes.length - shown.length} more` : ""}\n\nIf you can run git, \`git diff ${start}..HEAD\` shows the changes.`,
          ]
        : []),
      "Judge the work, and don't change it: a review that changes files doesn't count. Your findings are all the agent doing the work will see.",
    ].join("\n\n");

    const head = await worktree?.head();
    const result = await this.#agent(step, round, "review", gate.agent, { prompt, answerSchema: VERDICT });
    if (worktree && head) {
      const changed = await worktree.changedSince(head);
      await worktree.resetTo(head);
      this.#mustBeDone(result, gate.agent);
      if (changed) throw new End("failed", `the reviewer "${gate.agent}" changed the work instead of only judging it; its changes were discarded`);
    }
    this.#mustBeDone(result, gate.agent);

    const { passed, findings } = (result.answer ?? {}) as Partial<Verdict>;
    if (typeof passed !== "boolean") throw new End("failed", `the reviewer "${gate.agent}" gave no verdict`);
    return { passed, findings: findings?.trim() || (passed ? "" : "The review failed without saying why.") };
  }

  async #approval(step: Step, round: number, start: string | undefined, summary: string): Promise<Verdict> {
    const { signal } = this.#stop;
    const changes = this.#worktree && start ? await this.#worktree.changes(start) : [];
    this.#emit({ type: "waiting", step: step.id, round });
    signal.throwIfAborted(); // the listener below only hears later ones
    this.#clock.stop();
    let answer: Approval | undefined;
    try {
      answer = await Promise.race([
        this.#options.approve?.({ step: step.id, round, path: this.#path, summary, changes, signal }),
        new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
      ]);
    } catch (err) {
      signal.throwIfAborted(); // then that's why, whatever `approve` made of it
      throw err;
    } finally {
      this.#clock.start();
    }
    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step.id}, round ${round}, changed during approval`);
    if (commit) this.#emit({ type: "commit", step: step.id, round, commit });
    if (answer?.approved) return { passed: true, findings: "" };
    return { passed: false, findings: answer?.feedback.trim() || "It was sent back without saying why." };
  }

  async #agent(step: Step, round: number, role: Role, name: string, request: Pick<RunRequest, "prompt" | "answerSchema">): Promise<RunResult> {
    const { maxTokens } = this.#goal.guardrails;
    const tooMany = () => new End("limit", `reached the limit of ${maxTokens} tokens`, "tokens");
    if (counted(this.#tokens) >= maxTokens) this.#stop.abort(tooMany());
    this.#stop.signal.throwIfAborted();

    const agent = this.#goal.agents[name];
    const runner = agent && this.#runners[agent.runner];
    if (!runner) throw new Error(`there's no agent "${name}"`);
    const result = await runner.run({
      ...request,
      agent,
      instructions: this.#goal.instructions,
      cwd: this.#path,
      signal: this.#stop.signal,
      onEvent: (event) => {
        this.#emit({ type: "agent", step: step.id, round, agent: name, role, event });
        // Mid-run, so one long run can't go far over.
        if (event.type === "tokens" && counted(this.#tokens) + counted(event.tokens) >= maxTokens) this.#stop.abort(tooMany());
      },
    });
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) this.#tokens[key] += result.tokens[key];
    this.#emit({ type: "agent_done", step: step.id, round, agent: name, role, result });
    return result;
  }

  #mustBeDone(result: RunResult, agent: string): void {
    if (result.status === "done") return;
    this.#stop.signal.throwIfAborted(); // that's why it isn't
    throw new End("failed", `the agent "${agent}" failed: ${result.error ?? result.status}`);
  }

  async #command(command: string): Promise<{ ok: boolean; output: string }> {
    const result = await runCommand(command, this.#path, this.#stop.signal);
    this.#stop.signal.throwIfAborted();
    return result;
  }
}

interface Verdict {
  passed: boolean;
  findings: string;
}

const HEADINGS: Record<Gate["type"], string> = {
  check: "## The check's output",
  review: "## The reviewer's findings",
  approval: "## A person's feedback",
};

/** So another agent can tell where the text starts and ends, and doesn't take it as its own instructions. */
const quote = (text: string) => (text.trim() || "(It said nothing.)").replace(/^/gm, "> ");

const MAX_CHANGES = 200;

/**
 * What counts towards maxTokens. Not cache reads: each turn reads the whole
 * conversation again, so they'd swamp the rest, and they cost about a tenth.
 */
const counted = (t: Omit<Tokens, "complete">) => t.input + t.output + t.cacheWrite;

/** Calls `onLimit` after `maxMinutes` of running. */
class Clock {
  readonly #maxMs: number;
  readonly #onLimit: () => void;
  #usedMs = 0;
  #startedAt: number | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(maxMinutes: number, onLimit: () => void) {
    this.#maxMs = maxMinutes * 60_000;
    this.#onLimit = onLimit;
  }

  start(): void {
    this.#startedAt = performance.now();
    // Node's timers can't be longer than this, about 24 days: more means no limit.
    this.#timer = setTimeout(this.#onLimit, Math.min(Math.max(this.#maxMs - this.#usedMs, 0), 2 ** 31 - 1));
  }

  stop(): void {
    clearTimeout(this.#timer);
    if (this.#startedAt !== undefined) this.#usedMs += performance.now() - this.#startedAt;
    this.#startedAt = undefined;
  }

  minutes(): number {
    return this.#usedMs / 60_000;
  }
}
