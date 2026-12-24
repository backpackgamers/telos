// Runs a goal: each step is work, then its gates in order, again until they all
// pass. Everything happens in one worktree, and each working run is committed.
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EventBody, GoalEvent } from "./events.ts";
import type { Gate, Step } from "./goal.ts";
import { runCommand } from "./process.ts";
import type { ResolvedAgent, ResolvedGoal, ResolvedSkill } from "./resolve-goal.ts";
import { countedTokens, skillFolder, type Runner, type RunRequest, type RunResult, type Tokens } from "./runner.ts";
import { builtInRunners, checkStart } from "./setup.ts";
import { extraRounds, type GoalState, type Session, type StepState } from "./state.ts";
import { Worktree } from "@telos/git";

export interface RunGoalOptions {
  /** Where worktrees go: absolute, and outside the repo. Needed for `isolation: worktree`. */
  worktreesDir?: string;
  /**
   * These ask a person. Waiting for them doesn't count towards maxMinutes. Without
   * one, the goal ends as `needs_input` when it needs it, to be resumed later.
   */
  approve?: (request: ApprovalRequest) => Promise<Approval>;
  answer?: (request: QuestionRequest) => Promise<string>;
  /**
   * Everything that happens, as it happens: see events.ts. The goal doesn't wait for
   * it, and goes on if it fails: see `eventError`.
   */
  onEvent?: (event: GoalEvent) => void | Promise<void>;
  /**
   * Keeps how far the goal is, each time that changes. Give the last one to
   * resolveGoal to go on from there. The goal waits for it, and fails if it throws.
   */
  save?: (state: GoalState) => void | Promise<void>;
  /** Stops the goal. */
  signal?: AbortSignal;
  /** By the name agents use. Default: claude-code and copilot, with the real CLIs. */
  runners?: Record<string, Runner>;
  /**
   * Where each agent run gets a folder: what it was told, and the copies of its skills
   * it could read. Absolute. The engine never deletes them: that's for the caller,
   * once it won't resume the goal, since a paused agent's session needs its folder.
   */
  agentRunsDir: string;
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
  /**
   * Where that work is in the repo: the commits the step and this round started from, and
   * the last one. `round` is missing if it isn't known. Missing without a worktree.
   */
  commits?: { step: string; round?: string; last: string };
  /** Aborted when the goal stops while waiting. */
  signal: AbortSignal;
}

export interface QuestionRequest {
  step: string;
  round: number;
  /** Who asks: the agent doing the work, or a reviewer, by its key. */
  agent: string;
  /** Who that agent is, when the goal says. */
  name?: string;
  question: string;
  /** The folder with the work so far. */
  path: string;
  /** Aborted when the goal stops while waiting. */
  signal: AbortSignal;
}

export type Approval = { approved: true } | { approved: false; feedback: string };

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
  /** One that was paused for a question and resumed counts once. */
  agentRuns: number;
  /** An estimate, of the agent runs whose vendor gives one: low if one was cut off. Missing if none did. */
  costUsd?: number;
  /** Likewise. */
  turns?: number;
  /** Without waiting for a person. */
  minutes: number;
  /** The first error from `onEvent`, if it had any: what it does with events may have missed some. */
  eventError?: string;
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

export async function runGoal(goal: ResolvedGoal, options: RunGoalOptions): Promise<GoalResult> {
  // The caller's mistakes, before anything is made.
  const { workspace } = goal;
  const { worktreesDir, agentRunsDir } = options;
  if (!(agentRunsDir && path.isAbsolute(agentRunsDir))) throw new Error("agentRunsDir is needed, as an absolute path");
  if (workspace.isolation === "worktree" && !(worktreesDir && path.isAbsolute(worktreesDir))) {
    throw new Error("worktreesDir is needed, as an absolute path");
  }
  const runners = options.runners ?? builtInRunners();
  for (const { runner } of Object.values(goal.agents)) {
    if (!Object.hasOwn(runners, runner)) throw new Error(`there's no runner "${runner}"`);
  }
  return new GoalRun(goal, options, runners).run();
}

/**
 * For a goal that won't be resumed, from its last saved progress: deletes the session its
 * vendor kept for an agent whose question wasn't answered. Only tidying up, so it never
 * fails. Call it before deleting `agentRunsDir`, and not while the goal runs.
 */
export async function forgetGoal(state: GoalState, runners: Record<string, Runner> = builtInRunners()): Promise<void> {
  const session = state.current?.question?.session;
  if (session) await forgetSession(runners, session.runner, session.data);
}

async function forgetSession(runners: Record<string, Runner>, runner: string, session: unknown): Promise<void> {
  try {
    await runners[runner]?.forget?.(session);
  } catch {
    // It's left behind, and nothing depends on it.
  }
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
  /** Stops whatever is running: an agent, a command or a wait. Its reason is an End. */
  readonly #stop = new AbortController();
  readonly #clock: Clock;
  readonly #state: GoalState;
  /** Missing with `isolation: none`: then nothing is committed or put back. */
  #worktree: Worktree | undefined;
  #path = "";
  #summary = "";
  #eventError: string | undefined;
  /** Its question was just answered: the next run of that agent goes on in it. */
  #answered: Session | undefined;

  constructor(goal: ResolvedGoal, options: RunGoalOptions, runners: Record<string, Runner>) {
    this.#goal = goal;
    this.#options = options;
    this.#runners = runners;
    const { workspace } = goal;
    this.#state = goal.resume
      ? { ...structuredClone(goal.resume), seq: nextBlock(goal.resume.seq) }
      : {
          version: 1,
          runId: randomUUID(),
          seq: 0,
          workspace: {
            path: workspace.path,
            isolation: workspace.isolation,
            ...(workspace.isolation === "worktree" && { branch: workspace.branch, startCommit: workspace.startCommit }),
          },
          passedSteps: [],
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          agentRuns: 0,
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
      // First, so that resuming it once more can't reuse this one's event numbers.
      if (this.#goal.resume) await this.#save();
      this.#emit({ type: "goal_started", goal: this.#goal.name, path: this.#goal.workspace.path, resumed: this.#goal.resume !== undefined });
      // Before any tokens are spent: a reviewer that can't run would only fail after the work.
      const { problems, warnings } = await checkStart(this.#goal, this.#runners);
      this.#stop.signal.throwIfAborted();
      if (problems.length > 0) throw new End("failed", `It can't start here:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
      for (const message of warnings) this.#emit({ type: "warning", message });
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
      if (this.#answered) await this.#forget(this.#answered.runner, this.#answered.data);
    }
    try {
      await this.#save();
    } catch (err) {
      // It doesn't change how the goal ended, but resuming would redo some of it.
      if (end) end.message += `\n(Its progress couldn't be saved: ${err instanceof Error ? err.message : String(err)})`;
    }
    const result: GoalResult = {
      status: end?.status ?? "passed",
      ...(end && { message: end.message }),
      ...(end?.limit && { limit: end.limit }),
      ...(end && current && { step: current.id }),
      ...(this.#summary && { summary: this.#summary }),
      ...(this.#path && { path: this.#path }),
      ...(this.#worktree && { branch: this.#worktree.branch }),
      tokens: this.#state.tokens,
      agentRuns: this.#state.agentRuns,
      ...(this.#state.costUsd !== undefined && { costUsd: this.#state.costUsd }),
      ...(this.#state.turns !== undefined && { turns: this.#state.turns }),
      minutes: this.#clock.minutes(),
    };
    this.#emit({ type: "goal_finished", ...result });
    return { ...result, ...(this.#eventError !== undefined && { eventError: this.#eventError }) };
  }

  #emit(event: EventBody): void {
    const seq = ++this.#state.seq;
    const failed = (err: unknown) => {
      this.#eventError ??= err instanceof Error ? err.message : String(err);
    };
    try {
      // A copy, since the goal goes on changing some of what's in it.
      const stamped = structuredClone({ runId: this.#state.runId, seq, at: new Date().toISOString(), ...event });
      Promise.resolve(this.#options.onEvent?.(stamped)).catch(failed);
    } catch (err) {
      failed(err);
    }
  }

  async #open(): Promise<void> {
    this.#stop.signal.throwIfAborted();
    const { workspace } = this.#goal;
    if (workspace.isolation === "worktree") {
      this.#worktree = await Worktree.open(workspace, this.#options.worktreesDir ?? "", this.#goal.resume !== undefined);
    }
    this.#path = this.#worktree?.path ?? workspace.path;
    this.#emit({ type: "workspace_ready", path: this.#path, ...(this.#worktree && { branch: this.#worktree.branch }) });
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
    const { ok, output } = await this.#command("setup", workspace.setup, head);
    if (!ok) throw new End("failed", `the setup command failed: ${output}`);
  }

  async #save(): Promise<void> {
    if (!this.#path && !this.#goal.resume) return; // it never got a place to work in, so there's nothing to go on with
    this.#state.minutes = this.#clock.minutes();
    await this.#options.save?.(structuredClone(this.#state));
  }

  /** Where the step is: from before if it was cut off, or at its start. */
  async #enter(step: Step): Promise<StepState> {
    const { current } = this.#state;
    if (current?.step === step.id) {
      const { maxRounds } = this.#goal.guardrails;
      // maxRounds was changed, so it's the total now.
      if (current.extraRounds > 0 && extraRounds(current, maxRounds) === 0) {
        current.extraRounds = 0;
        delete current.extraFor;
      }
      // It had used up its rounds: going on takes a higher maxRounds, as with tokens and minutes.
      const allowed = maxRounds + current.extraRounds;
      if (current.round > allowed) {
        throw new End("limit", `step "${step.id}" has used its ${allowed} round${allowed === 1 ? "" : "s"}: raise maxRounds to go on`, "rounds");
      }
      return current;
    }
    const startCommit = await this.#worktree?.head();
    const fresh: StepState = {
      step: step.id,
      ...(startCommit && { startCommit, roundCommit: startCommit }),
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
      this.#emit({ type: "round_started", step: step.id, round, maxRounds });
      if (current.stage === "work") await this.#work(step, current);
      const failed = await this.#judge(step, current);
      if (!failed) {
        this.#state.passedSteps.push(step.id);
        delete this.#state.current;
        this.#emit({ type: "step_passed", step: step.id });
        return this.#save();
      }

      // A person who sends work back wants it changed, limit or not.
      if (failed.gate === "approval" && round >= maxRounds) {
        current.extraRounds++;
        current.extraFor = this.#goal.guardrails.maxRounds;
      }
      current.round++;
      const head = await this.#worktree?.head();
      if (head) current.roundCommit = head;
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
    const name = this.#goal.agents[question.agent]?.name;
    const named = name && { name };
    this.#emit({ type: "question_asked", step, round, agent: question.agent, ...named, question: question.text });
    if (!answer) throw new End("needs_input", `"${question.agent}" asks:\n${question.text}`);
    const given = await this.#person((signal) =>
      answer({ step, round, agent: question.agent, ...named, question: question.text, path: this.#path, signal }),
    );
    const text = given.trim() || "(No answer. Use your own judgment.)";
    this.#emit({ type: "question_answered", step, round, agent: question.agent, ...named, answer: text });
    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step}, round ${round}, changed while waiting for an answer`);
    if (commit) this.#emit({ type: "commit", step, round, commit });
    current.answers.push({ agent: question.agent, question: question.text, answer: text });
    this.#answered = question.session;
    delete current.question;
    await this.#save();
  }

  async #ask(current: StepState, agent: string, text: string, session: Session | undefined): Promise<void> {
    const head = await this.#worktree?.head();
    current.question = { agent, text, ...(session && { session: { ...session, ...(head && { head }) } }) };
    await this.#save();
    await this.#settle(current);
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
    const { result, session } = await this.#agent(current, "work", step.agent, { prompt, answerSchema: WORK }, step.prompt);
    const question = questionIn(result);
    const reply = replyIn(result);
    this.#summary = reply;

    // Unfinished work too: it's kept, and doesn't get in the way of going on later.
    const unfinished = result.status === "done" && !question ? "" : " (unfinished)";
    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step.id}, round ${round}${unfinished}`);
    if (commit) this.#emit({ type: "commit", step: step.id, round, commit });
    this.#mustBeDone(result, step.agent);

    if (question) {
      await this.#ask(current, step.agent, question, session);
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
      const run = { step: step.id, round, gate: gate.type, index: i };
      this.#emit({ type: "gate_started", ...run });
      const verdict =
        gate.type === "check"
          ? await this.#check(gate.command, { step: step.id, round })
          : gate.type === "review"
            ? await this.#review(step, gate, current)
            : await this.#approval(current);
      this.#emit({ type: "gate_finished", ...run, ...verdict });
      if (!verdict.passed) return { gate: gate.type, findings: verdict.findings };

      current.passedGates = step.gates.slice(0, i + 1);
      const judged = await this.#worktree?.head();
      if (judged) current.judged = judged;
      await this.#save();
    }
    return undefined;
  }

  async #check(command: string, place: { step: string; round: number }): Promise<Verdict> {
    const { ok, output } = await this.#command("check", command, await this.#worktree?.head(), place);
    return { passed: ok, findings: ok ? "" : `\`${command}\` failed:\n\n${output}` };
  }

  async #review(step: Step, gate: Extract<Gate, { type: "review" }>, current: StepState): Promise<Verdict> {
    const { startCommit: start, summary } = current;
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
    const { result, session } = await this.#agent(current, "review", gate.agent, { prompt, answerSchema: VERDICT }, `${step.prompt}\n${gate.prompt}`);
    if (worktree && head) {
      const changed = await worktree.changedSince(head);
      await worktree.resetTo(head);
      this.#mustBeDone(result, gate.agent);
      if (changed) throw new End("failed", `the reviewer "${gate.agent}" changed the work instead of only judging it; its changes were discarded`);
    }
    this.#mustBeDone(result, gate.agent);

    const question = questionIn(result);
    if (question) {
      await this.#ask(current, gate.agent, question, session);
      return this.#review(step, gate, current);
    }
    const { passed, findings } = (result.answer ?? {}) as Partial<Verdict>;
    if (typeof passed !== "boolean") throw new End("failed", `the reviewer "${gate.agent}" gave no verdict`);
    return { passed, findings: findings?.trim() || (passed ? "" : "The review failed without saying why.") };
  }

  async #approval(current: StepState): Promise<Verdict> {
    const { step, round, startCommit: start, roundCommit, summary } = current;
    const { approve } = this.#options;
    const changes = this.#worktree && start ? await this.#worktree.changes(start) : [];
    const last = await this.#worktree?.head();
    const commits = start && last && { step: start, ...(roundCommit && { round: roundCommit }), last };
    this.#emit({ type: "approval_asked", step, round, summary, changes });
    if (!approve) throw new End("needs_input", `step "${step}" needs a person's approval`);
    const answer = await this.#person((signal) => approve({ step, round, path: this.#path, summary, changes, ...(commits && { commits }), signal }));
    this.#emit({ type: "approval_given", step, round, approved: answer.approved, feedback: answer.approved ? "" : answer.feedback.trim() });

    const commit = await this.#worktree?.commit(`${this.#goal.name}: ${step}, round ${round}, changed during approval`);
    if (commit) this.#emit({ type: "commit", step, round, commit });
    if (answer.approved) return { passed: true, findings: "" };
    return { passed: false, findings: answer.feedback.trim() || "It was sent back without saying why." };
  }

  /** Waits for a person, with the clock stopped. */
  async #person<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { signal } = this.#stop;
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

  /**
   * Runs an agent: in the session where it asked its question, if that was just
   * answered, and otherwise in a new one. `task` is what the goal file tells it.
   * Gives the session if the agent has a question now.
   */
  async #agent(
    current: StepState,
    role: "work" | "review",
    name: string,
    request: Pick<RunRequest, "prompt" | "answerSchema">,
    task: string,
  ): Promise<{ result: RunResult; session?: Session }> {
    const agent = this.#goal.agents[name];
    if (!agent) throw new Error(`there's no agent "${name}"`);
    const { step, round, answers } = current;
    const told = createHash("sha256")
      .update(JSON.stringify([step, round, role, name, task, this.#goal.objective, this.#goal.instructions, agent]))
      .digest("hex");

    const earlier = this.#answered;
    const last = answers.at(-1);
    let run: AgentEnd | undefined;
    // Its instructions point to its folder, so without it, it starts again in a new session.
    if (earlier?.told === told && last && earlier.filesDir !== undefined && existsSync(earlier.filesDir)) {
      const changed = earlier.head !== undefined && earlier.head !== (await this.#worktree?.head());
      const prompt = [
        `A person answered your question:\n\n${quote(last.question)}\n\nThe answer: ${last.answer}`,
        ...(changed ? ["Files in this folder were changed while you waited, so look again at those you rely on."] : []),
        "Where the answer differs from the task, it wins. Go on from where you were, and finish as you were told to.",
      ].join("\n\n");
      run = await this.#runAgent(current, role, name, agent, { ...request, prompt }, earlier);
      this.#answered = undefined;
      if (run.result.sessionLost) {
        await this.#forget(agent.runner, earlier.data);
        run = undefined;
      }
    }
    const { result, paused } = run ?? (await this.#runAgent(current, role, name, agent, request));
    if (paused) return { result, session: { ...paused, runner: agent.runner, data: result.session, told } };
    if (result.session !== undefined) await this.#forget(agent.runner, result.session);
    return { result };
  }

  #forget(runner: string, session: unknown): Promise<void> {
    return forgetSession(this.#runners, runner, session);
  }

  async #runAgent(
    { step, round }: StepState,
    role: "work" | "review",
    name: string,
    agent: ResolvedAgent,
    request: Pick<RunRequest, "prompt" | "answerSchema">,
    earlier?: Session,
  ): Promise<AgentEnd> {
    const { maxTokens } = this.#goal.guardrails;
    const tooMany = () => new End("limit", `reached the limit of ${maxTokens} uncached tokens`, "tokens");
    if (countedTokens(this.#state.tokens) >= maxTokens) this.#stop.abort(tooMany());
    this.#stop.signal.throwIfAborted();

    const runner = this.#runners[agent.runner];
    if (!runner) throw new Error(`there's no runner "${agent.runner}"`);
    const run = { step, round, agentRun: earlier?.agentRun ?? this.#state.seq + 1, agent: name, role };
    const { prompt } = request;
    const named = agent.name && { name: agent.name };
    this.#emit(earlier ? { type: "agent_resumed", ...run, ...named, prompt } : { type: "agent_started", ...run, ...named, model: agent.model, prompt });
    const startedAt = performance.now();
    // Going on in the same session, it keeps its folder: a vendor may keep the instructions
    // the session started with, as Claude Code does, and their paths to its skills.
    const filesDir = earlier?.filesDir ?? (await newAgentRunDir(this.#options.agentRunsDir, `${step}-${round}-${role}`));
    await writePrompt(filesDir, request.prompt);
    // A fresh copy for each run: an agent that can edit can change it, and the next one mustn't
    // see that. Its own session already knows what it changed in it.
    const skills = [...agent.skills, ...agent.offeredSkills];
    const skillsDir = skills.length === 0 ? undefined : earlier ? path.join(filesDir, "skills") : await copySkills(skills, filesDir);
    const result = await runner.run({
      ...request,
      ...(earlier && { session: earlier.data }),
      agent,
      instructions: [...agent.repoInstructions, ...this.#goal.instructions],
      cwd: this.#path,
      ...(skillsDir && { skillsDir }),
      filesDir,
      keepSession: true, // it may ask something: there's no telling before it does
      signal: this.#stop.signal,
      onEvent: (event) => {
        const tokens = event.type === "tokens" ? { ...event, tokens: addTokens(event.tokens, earlier?.used.tokens) } : event;
        this.#emit({ type: "agent", ...run, event: tokens });
        // Mid-run, so one long run can't go far over.
        if (event.type === "tokens" && countedTokens(this.#state.tokens) + countedTokens(event.tokens) >= maxTokens) this.#stop.abort(tooMany());
      },
    });
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) this.#state.tokens[key] += result.tokens[key];
    if (!earlier) this.#state.agentRuns++;
    for (const key of ["costUsd", "turns"] as const) {
      const value = result[key];
      if (value !== undefined) this.#state[key] = (this.#state[key] ?? 0) + value;
    }
    const used = addUsed(result, Math.round(performance.now() - startedAt), earlier?.used);
    if (result.status === "done" && questionIn(result) && result.session !== undefined) {
      this.#emit({ type: "agent_paused", ...run, ...used });
      return { result, paused: { agentRun: run.agentRun, used, filesDir } };
    }
    const { text: _, answer: __, session: ___, ...ending } = result;
    this.#emit({ type: "agent_finished", ...run, model: agent.model, ...ending, ...used, reply: role === "work" ? replyIn(result) : "" });
    return { result };
  }

  #mustBeDone(result: RunResult, agent: string): void {
    if (result.status === "done") return;
    this.#stop.signal.throwIfAborted(); // that's why it isn't
    throw new End("failed", `the agent "${agent}" failed: ${result.error ?? result.status}`);
  }

  /** What it writes, such as a report, isn't part of the work: the worktree goes back to `head`. */
  async #command(
    what: "setup" | "check",
    command: string,
    head: string | undefined,
    place: { step?: string; round?: number } = {},
  ): Promise<{ ok: boolean; output: string }> {
    this.#emit({ type: "command_started", ...place, for: what, command });
    const result = await runCommand(command, this.#path, this.#stop.signal, (text) => this.#emit({ type: "command_output", ...place, text }));
    this.#emit({ type: "command_finished", ...place, exitCode: result.exitCode });
    if (head) await this.#worktree?.resetTo(head);
    this.#stop.signal.throwIfAborted();
    return result;
  }
}

/** `paused`: it has a question, and its session can be reopened. */
interface AgentEnd {
  result: RunResult;
  paused?: Pick<Session, "agentRun" | "used" | "filesDir">;
}

const addTokens = (a: Tokens, b?: Tokens): Tokens =>
  b
    ? {
        input: a.input + b.input,
        output: a.output + b.output,
        cacheRead: a.cacheRead + b.cacheRead,
        cacheWrite: a.cacheWrite + b.cacheWrite,
        complete: a.complete && b.complete,
      }
    : a;

/** An agent run's numbers, with those from before its question. */
function addUsed({ tokens, costUsd, turns, denied }: RunResult, ms: number, before?: Session["used"]): Session["used"] {
  const cost = [costUsd, before?.costUsd].filter((n) => n !== undefined);
  const allTurns = [turns, before?.turns].filter((n) => n !== undefined);
  const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);
  return {
    tokens: addTokens(tokens, before?.tokens),
    ...(cost.length > 0 && { costUsd: sum(cost) }),
    ...(allTurns.length > 0 && { turns: sum(allTurns) }),
    denied: [...new Set([...(before?.denied ?? []), ...denied])],
    ms: ms + (before?.ms ?? 0),
  };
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
 * Where a resumed run's events go on from. The program may have been killed after
 * sending events it never got to save, so this skips past any number it can have used.
 */
const nextBlock = (seq: number) => (Math.floor(seq / 1_000_000) + 1) * 1_000_000;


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

/** Numbered, so they list in the order they ran: 001-build-1-work. After the highest, if some were deleted. */
async function newAgentRunDir(parent: string, name: string): Promise<string> {
  await mkdir(parent, { recursive: true });
  const taken = (await readdir(parent)).map((entry) => Number(/^(\d+)-/.exec(entry)?.[1] ?? 0));
  const dir = path.join(parent, `${String(Math.max(0, ...taken) + 1).padStart(3, "0")}-${name.replace(/[^\w.-]/g, "_")}`);
  await mkdir(dir);
  return dir;
}

/** prompt.md, then prompt-2.md and so on for each time it goes on after an answer. */
async function writePrompt(dir: string, prompt: string): Promise<void> {
  const written = (await readdir(dir)).filter((entry) => /^prompt(-\d+)?\.md$/.test(entry)).length;
  await writeFile(path.join(dir, written === 0 ? "prompt.md" : `prompt-${written + 1}.md`), prompt);
}

/** Copies each skill to `skills` in `filesDir`, in `skillFolder(name)`. Gives that folder. */
async function copySkills(skills: ResolvedSkill[], filesDir: string): Promise<string> {
  const dir = path.join(filesDir, "skills");
  for (const skill of skills) {
    for (const [file, content] of Object.entries(skill.files)) {
      const to = path.join(dir, skillFolder(skill.name), file);
      await mkdir(path.dirname(to), { recursive: true });
      await writeFile(to, content);
    }
  }
  return dir;
}
