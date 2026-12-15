// Runs a goal: each step is work, then its gates in order, again until they all
// pass. Everything happens in one worktree, and each working run is committed.
import path from "node:path";
import { claudeRunner } from "./claude-runner.ts";
import type { Gate, Step } from "./goal.ts";
import { runCommand } from "./process.ts";
import type { ResolvedGoal } from "./resolve-goal.ts";
import type { RunEvent, Runner, RunRequest, RunResult, Tokens } from "./runner.ts";
import type { GoalState, StepState } from "./state.ts";
import { Worktree } from "./worktree.ts";

export interface RunGoalOptions {
  /** Where worktrees go: absolute, and outside the repo. Needed for `isolation: worktree`. */
  worktreesDir?: string;
  /**
   * These ask a person. Waiting for them doesn't count towards maxMinutes. Without
   * one, the goal ends as `needs_input` when it needs it, to be resumed later.
   */
  approve?: (request: ApprovalRequest) => Promise<Approval>;
  answer?: (request: QuestionRequest) => Promise<string>;
  onEvent?: (event: GoalEvent) => void;
  /**
   * Keeps how far the goal is, each time that changes. Give the last one to
   * resolveGoal to go on from there. The goal waits for it, and fails if it throws.
   */
  save?: (state: GoalState) => void | Promise<void>;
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

export interface QuestionRequest {
  step: string;
  round: number;
  /** Who asks: the agent doing the work, or a reviewer. */
  agent: string;
  question: string;
  /** The folder with the work so far. */
  path: string;
  /** Aborted when the goal stops while waiting. */
  signal: AbortSignal;
}

export type Approval = { approved: true } | { approved: false; feedback: string };

export type GoalEvent =
  | { type: "started"; path: string; branch?: string }
  | { type: "round"; step: string; round: number; maxRounds: number }
  | { type: "agent"; step: string; round: number; agent: string; role: Role; event: RunEvent }
  | { type: "agent_done"; step: string; round: number; agent: string; role: Role; result: RunResult; reply: string }
  | { type: "commit"; step: string; round: number; commit: string }
  | { type: "waiting"; step: string; round: number; for: "approval" | "answer" }
  | { type: "gate"; step: string; round: number; gate: Gate["type"]; passed: boolean; findings: string };

type Role = "work" | "review";

export interface GoalResult {
  /**
   * passed: every step's gates did. limit: a guardrail was reached. stopped: the
   * caller's signal. needs_input: it needs a person, and the caller gave no way to
   * ask one. failed: something went wrong, such as a crash or no verdict.
   */
  status: "passed" | "limit" | "stopped" | "needs_input" | "failed";
  limit?: "rounds" | "tokens" | "minutes";
  /** Why it didn't pass, for a person. The question, if it has one. */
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

/** What a working agent ends with. */
const WORK = {
  type: "object",
  properties: {
    reply: { type: "string", description: "Your whole final reply: what you did, or the answer if that's the task. Nothing else you say is passed on." },
    question: { type: "string", description: "Empty, unless you need a person to go on." },
  },
  required: ["reply", "question"],
  additionalProperties: false,
};

const VERDICT = {
  type: "object",
  properties: {
    passed: { type: "boolean" },
    findings: { type: "string", description: "What has to change, each with its file, line and problem, worst first. Empty if it passed." },
    question: { type: "string", description: "Empty, unless you need a person to be able to judge." },
  },
  required: ["passed", "findings", "question"],
  additionalProperties: false,
};

export async function runGoal(goal: ResolvedGoal, options: RunGoalOptions = {}): Promise<GoalResult> {
  // The caller's mistakes, before anything is made.
  const { workspace } = goal;
  const { worktreesDir } = options;
  if (workspace.isolation === "worktree" && !(worktreesDir && path.isAbsolute(worktreesDir))) {
    throw new Error("worktreesDir is needed, as an absolute path");
  }
  const runners = options.runners ?? { "claude-code": claudeRunner() };
  for (const { runner } of Object.values(goal.agents)) {
    if (!Object.hasOwn(runners, runner)) throw new Error(`there's no runner "${runner}"`);
  }
  return new GoalRun(goal, options, runners).run();
}

/** Ends the goal from anywhere in it. */
class End extends Error {
  // Error's own, but it can be added to.
  declare message: string;
  readonly status: Exclude<GoalResult["status"], "passed">;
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
  readonly #state: GoalState;
  /** Missing with `isolation: none`: then nothing is committed or put back. */
  #worktree: Worktree | undefined;
  #path = "";
  #summary = "";

  constructor(goal: ResolvedGoal, options: RunGoalOptions, runners: Record<string, Runner>) {
    this.#goal = goal;
    this.#options = options;
    this.#runners = runners;
    this.#emit = (event) => options.onEvent?.(event);
    const { workspace } = goal;
    this.#state = goal.resume
      ? structuredClone(goal.resume)
      : {
          version: 1,
          workspace: {
            path: workspace.path,
            isolation: workspace.isolation,
            ...(workspace.isolation === "worktree" && { branch: workspace.branch, startCommit: workspace.startCommit }),
          },
          passedSteps: [],
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          minutes: 0,
        };
    const { maxMinutes } = goal.guardrails;
    this.#clock = new Clock(maxMinutes, this.#state.minutes, () =>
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
        if (this.#state.passedSteps.includes(step.id)) continue;
        current = step;
        await this.#runStep(step);
      }
    } catch (err) {
      end = err instanceof End ? err : new End("failed", err instanceof Error ? err.message : String(err));
    } finally {
      this.#clock.stop();
      signal?.removeEventListener("abort", onAbort);
    }
    try {
      await this.#save();
    } catch (err) {
      // It doesn't change how the goal ended, but resuming would redo some of it.
      if (end) end.message += `\n(Its progress couldn't be saved: ${err instanceof Error ? err.message : String(err)})`;
    }
    return {
      status: end?.status ?? "passed",
      ...(end && { message: end.message }),
      ...(end?.limit && { limit: end.limit }),
      ...(end && current && { step: current.id }),
      ...(this.#summary && { summary: this.#summary }),
      ...(this.#path && { path: this.#path }),
      ...(this.#worktree && { branch: this.#worktree.branch }),
      tokens: this.#state.tokens,
      minutes: this.#clock.minutes(),
    };
  }

  async #open(): Promise<void> {
    this.#stop.signal.throwIfAborted();
    const { workspace } = this.#goal;
    if (workspace.isolation === "worktree") {
      this.#worktree = await Worktree.open(workspace, this.#options.worktreesDir ?? "", this.#goal.resume !== undefined);
    }
    this.#path = this.#worktree?.path ?? workspace.path;
    this.#emit({ type: "started", path: this.#path, ...(this.#worktree && { branch: this.#worktree.branch }) });
    await this.#save();

    const { current } = this.#state;
    // Left by a program that was cut off, or changed by a person since. There's
    // none in a new goal: its worktree is clean.
    const step = current?.step ?? "between steps";
    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step}, before resuming`);
    if (commit) this.#emit({ type: "commit", step, round: current?.round ?? 0, commit });
    if (current) {
      const head = await this.#worktree?.head();
      // Those gates passed something else. Without git there's no telling.
      if (!head || head !== current.judged) current.passedGates = [];
    }

    if (!workspace.setup) return;
    const head = await this.#worktree?.head();
    const { ok, output } = await this.#command(workspace.setup, head);
    if (!ok) throw new End("failed", `the setup command failed: ${output}`);
  }

  async #save(): Promise<void> {
    if (!this.#path) return; // it never got a place to work in, so there's nothing to go on with
    this.#state.minutes = this.#clock.minutes();
    await this.#options.save?.(structuredClone(this.#state));
  }

  /** Where the step is: from before if it was cut off, or at its start. */
  async #enter(step: Step): Promise<StepState> {
    const { current } = this.#state;
    if (current?.step === step.id) {
      // It had used up its rounds. Someone chose to go on, so it gets them again.
      if (current.round > this.#goal.guardrails.maxRounds + current.extraRounds) current.extraRounds = current.round - 1;
      return current;
    }
    const startCommit = await this.#worktree?.head();
    const fresh: StepState = {
      step: step.id,
      ...(startCommit && { startCommit }),
      round: 1,
      extraRounds: 0,
      stage: "work",
      started: false,
      feedback: "",
      summary: "",
      answers: [],
      passedGates: [],
    };
    this.#state.current = fresh;
    return fresh;
  }

  async #runStep(step: Step): Promise<void> {
    const current = await this.#enter(step);
    await this.#settle(current); // asked before it was resumed
    for (;;) {
      const { round } = current;
      const maxRounds = this.#goal.guardrails.maxRounds + current.extraRounds;
      this.#emit({ type: "round", step: step.id, round, maxRounds });
      if (current.stage === "work") await this.#work(step, current);
      const failed = await this.#judge(step, current);
      if (!failed) {
        this.#state.passedSteps.push(step.id);
        delete this.#state.current;
        return this.#save();
      }

      // A person who sends work back wants it changed, limit or not.
      if (failed.gate === "approval" && round >= maxRounds) current.extraRounds++;
      current.round++;
      current.stage = "work";
      current.feedback = `${HEADINGS[failed.gate]}\n\n${failed.findings}`;
      await this.#save();
      if (current.round > this.#goal.guardrails.maxRounds + current.extraRounds) {
        throw new End("limit", `step "${step.id}" didn't pass in ${round} round${round === 1 ? "" : "s"}. Last, from the ${failed.gate}:\n${failed.findings}`, "rounds");
      }
    }
  }

  /** Gets the open question answered, if there is one. */
  async #settle(current: StepState): Promise<void> {
    const { question, step, round } = current;
    if (!question) return;
    const { answer } = this.#options;
    if (!answer) throw new End("needs_input", `"${question.agent}" asks:\n${question.text}`);
    const given = await this.#person(current, "answer", (signal) =>
      answer({ step, round, agent: question.agent, question: question.text, path: this.#path, signal }),
    );
    current.answers.push({ agent: question.agent, question: question.text, answer: given.trim() || "(No answer. Use your own judgment.)" });
    delete current.question;
    await this.#save();
  }

  /** The step's agent works until it's done. Each run is committed. */
  async #work(step: Step, current: StepState): Promise<void> {
    const { round, feedback } = current;
    const partway = current.started; // cut off, or stopped to ask
    current.started = true;
    await this.#save();

    const prompt = [
      `# The goal\n\n${this.#goal.objective}`,
      `# Your task\n\n${step.prompt}`,
      ...(feedback
        ? [
            `# Your task so far\n\nYou worked on this in an earlier round, and any files from it are in this folder. It wasn't accepted yet. Fix what's below.`,
            `## What you replied then\n\n${quote(current.summary)}`,
            feedback,
          ]
        : []),
      ...answersFor(current),
      ...(partway ? ["An earlier run on this stopped partway. Anything it changed is in this folder: check it, and go on from there."] : []),
      ...(this.#worktree ? ["Your changes are committed for you when you finish: don't commit them or switch branches."] : []),
      "If you can't go on without a decision or information that only a person has, and a wrong guess would waste the work, stop and put it in `question`, with what they need to know to answer. First find out yourself what you can. Don't ask for permission, or whether the work is good: others check that.",
    ].join("\n\n");
    const result = await this.#agent(step, round, "work", step.agent, { prompt, answerSchema: WORK });
    const question = questionIn(result);
    const reply = replyIn(result);
    this.#summary = reply;

    // Unfinished work too: it's kept, and doesn't get in the way of going on later.
    const unfinished = result.status === "done" && !question ? "" : " (unfinished)";
    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step.id}, round ${round}${unfinished}`);
    if (commit) this.#emit({ type: "commit", step: step.id, round, commit });
    this.#mustBeDone(result, step.agent);

    if (question) {
      current.question = { agent: step.agent, text: question };
      await this.#save();
      await this.#settle(current);
      return this.#work(step, current);
    }
    current.summary = reply;
    current.started = false;
    current.stage = "gates";
    current.passedGates = [];
    await this.#save();
  }

  /** The first gate that fails, or undefined if they all pass. */
  async #judge(step: Step, current: StepState): Promise<{ gate: Gate["type"]; findings: string } | undefined> {
    const { round, summary, startCommit, passedGates } = current;
    this.#summary ||= summary; // when resumed here
    // Only those still the same, in the same place: the goal file may have changed.
    const changed = step.gates.findIndex((gate, i) => JSON.stringify(gate) !== JSON.stringify(passedGates[i]));
    const first = changed === -1 ? step.gates.length : changed;
    for (const [i, gate] of step.gates.entries()) {
      if (i < first) continue;
      this.#stop.signal.throwIfAborted();
      const verdict =
        gate.type === "check"
          ? await this.#check(gate.command)
          : gate.type === "review"
            ? await this.#review(step, gate, current)
            : await this.#approval(current);
      this.#emit({ type: "gate", step: step.id, round, gate: gate.type, ...verdict });
      if (!verdict.passed) return { gate: gate.type, findings: verdict.findings };

      current.passedGates = step.gates.slice(0, i + 1);
      const judged = await this.#worktree?.head();
      if (judged) current.judged = judged;
      await this.#save();
    }
    return undefined;
  }

  async #check(command: string): Promise<Verdict> {
    const { ok, output } = await this.#command(command, await this.#worktree?.head());
    return { passed: ok, findings: ok ? "" : `\`${command}\` failed:\n\n${output}` };
  }

  async #review(step: Step, gate: Extract<Gate, { type: "review" }>, current: StepState): Promise<Verdict> {
    const { round, startCommit: start, summary } = current;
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
      ...answersFor(current),
      "Judge the work, and don't change it: a review that changes files doesn't count. Your findings are all the agent doing the work will see.",
      "If you can't judge it without something only a person has, put that in `question` instead of failing the work for it.",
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

    const question = questionIn(result);
    if (question) {
      current.question = { agent: gate.agent, text: question };
      await this.#save();
      await this.#settle(current);
      return this.#review(step, gate, current);
    }
    const { passed, findings } = (result.answer ?? {}) as Partial<Verdict>;
    if (typeof passed !== "boolean") throw new End("failed", `the reviewer "${gate.agent}" gave no verdict`);
    return { passed, findings: findings?.trim() || (passed ? "" : "The review failed without saying why.") };
  }

  async #approval(current: StepState): Promise<Verdict> {
    const { step, round, startCommit: start, summary } = current;
    const { approve } = this.#options;
    if (!approve) throw new End("needs_input", `step "${step}" needs a person's approval`);
    const changes = this.#worktree && start ? await this.#worktree.changes(start) : [];
    const answer = await this.#person(current, "approval", (signal) => approve({ step, round, path: this.#path, summary, changes, signal }));

    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step}, round ${round}, changed during approval`);
    if (commit) this.#emit({ type: "commit", step, round, commit });
    if (answer.approved) return { passed: true, findings: "" };
    return { passed: false, findings: answer.feedback.trim() || "It was sent back without saying why." };
  }

  /** Waits for a person, with the clock stopped. */
  async #person<T>({ step, round }: StepState, what: "approval" | "answer", ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { signal } = this.#stop;
    this.#emit({ type: "waiting", step, round, for: what });
    signal.throwIfAborted(); // the listener below only hears later ones
    this.#clock.stop();
    try {
      return await Promise.race([
        // First, so a stop from inside `ask` is heard too.
        new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
        ask(signal),
      ]);
    } catch (err) {
      signal.throwIfAborted(); // then that's why, whatever `ask` made of it
      throw err;
    } finally {
      this.#clock.start();
    }
  }

  async #agent(step: Step, round: number, role: Role, name: string, request: Pick<RunRequest, "prompt" | "answerSchema">): Promise<RunResult> {
    const { maxTokens } = this.#goal.guardrails;
    const tooMany = () => new End("limit", `reached the limit of ${maxTokens} uncached tokens`, "tokens");
    if (counted(this.#state.tokens) >= maxTokens) this.#stop.abort(tooMany());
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
        if (event.type === "tokens" && counted(this.#state.tokens) + counted(event.tokens) >= maxTokens) this.#stop.abort(tooMany());
      },
    });
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) this.#state.tokens[key] += result.tokens[key];
    this.#emit({ type: "agent_done", step: step.id, round, agent: name, role, result, reply: role === "work" ? replyIn(result) : "" });
    return result;
  }

  #mustBeDone(result: RunResult, agent: string): void {
    if (result.status === "done") return;
    this.#stop.signal.throwIfAborted(); // that's why it isn't
    throw new End("failed", `the agent "${agent}" failed: ${result.error ?? result.status}`);
  }

  /** What it writes, such as a report, isn't part of the work: the worktree goes back to `head`. */
  async #command(command: string, head: string | undefined): Promise<{ ok: boolean; output: string }> {
    const result = await runCommand(command, this.#path, this.#stop.signal);
    if (head) await this.#worktree?.resetTo(head);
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

/** A person's answers in this step, for everyone who works on it. */
function answersFor({ answers }: StepState): string[] {
  if (answers.length === 0) return [];
  const each = answers.map((a) => `"${a.agent}" asked:\n\n${quote(a.question)}\n\nThe answer: ${a.answer}`);
  return [`# Decided by a person\n\nWhere these differ from the task, they win.\n\n${each.join("\n\n")}`];
}

const field = (result: RunResult, name: string): string | undefined => {
  const value = (result.answer as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" ? value.trim() : undefined;
};
const questionIn = (result: RunResult) => field(result, "question") || undefined;
/** An agent that didn't answer in the form asked for still said something. */
const replyIn = (result: RunResult) => field(result, "reply") || result.text;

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
  #usedMs: number;
  #startedAt: number | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(maxMinutes: number, usedMinutes: number, onLimit: () => void) {
    this.#maxMs = maxMinutes * 60_000;
    this.#usedMs = usedMinutes * 60_000;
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
    const running = this.#startedAt === undefined ? 0 : performance.now() - this.#startedAt;
    return (this.#usedMs + running) / 60_000;
  }
}
