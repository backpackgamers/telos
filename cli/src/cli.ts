// The `goals` command, apart from the real terminal (main.ts), so tests can run it.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { parseGoal, resolveGoal, runGoal, type Approval, type ApprovalRequest, type GoalResult, type ResolvedGoal, type Runner } from "@goals/engine";
import { clean, indent, painter, progress, totalTokens } from "./show.ts";

export interface Terminal {
  /** Where the command was run. */
  cwd: string;
  print: (text: string) => void;
  /** Missing when nobody is there to answer, e.g. in a script. */
  ask?: (question: string, signal: AbortSignal) => Promise<string>;
  color: boolean;
  /** Aborted by Ctrl+C. */
  signal: AbortSignal;
  /** Where worktrees go unless --worktrees says otherwise. */
  worktreesDir: string;
  /** For tests: instead of the real Claude Code CLI. */
  runners?: Record<string, Runner>;
}

const HELP = `goals: run a goal, described in a YAML file.

  goals run <file>      Run the goal
  goals check <file>    Check the goal, its agents and its skills, without running it

Options
  --workspace <folder>  Work in this repo instead of the goal's workspace.path
  --worktrees <folder>  Where worktrees go (default: ~/.goals/worktrees)
  --verbose             Show everything agents say, and tool errors
  --help                Show this

Ctrl+C stops a run and keeps its work. Twice quits at once.

Exit codes: 0 passed, 1 didn't pass, 2 a mistake in the command or the goal, 130 stopped.`;

const PASSED = 0;
const NOT_PASSED = 1;
const MISTAKE = 2;
const STOPPED = 130;

/** Returns the exit code. */
export async function goals(args: string[], terminal: Terminal): Promise<number> {
  const { print } = terminal;
  const paint = painter(terminal.color);
  const mistake = (message: string) => {
    print(paint("red", message));
    return MISTAKE;
  };

  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        workspace: { type: "string" },
        worktrees: { type: "string" },
        verbose: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    return mistake(`${messageOf(err)}\nSee goals --help`);
  }
  const { values, positionals } = parsed;
  const [command, file, ...rest] = positionals;
  if (values.help || !command) {
    print(HELP);
    return values.help ? PASSED : MISTAKE;
  }
  if (command !== "run" && command !== "check") return mistake(`unknown command "${command}"\nSee goals --help`);
  if (!file || rest.length > 0) return mistake(`give one goal file: goals ${command} <file>`);

  const goalFile = path.resolve(terminal.cwd, file);
  let text: string;
  try {
    text = await readFile(goalFile, "utf8");
  } catch (err) {
    return mistake(`couldn't read ${goalFile}: ${messageOf(err)}`);
  }
  const parsedGoal = parseGoal(text);
  if (!parsedGoal.ok) {
    return mistake(parsedGoal.errors.map((e) => `${file}:${e.line}  ${e.path ? `${e.path}: ` : ""}${e.message}`).join("\n"));
  }
  const resolved = await resolveGoal(parsedGoal.goal, {
    goalDir: path.dirname(goalFile),
    ...(values.workspace !== undefined && { workspacePath: path.resolve(terminal.cwd, values.workspace) }),
  });
  if (!resolved.ok) return mistake(resolved.errors.map((e) => `${file}  ${e.path}: ${e.message}`).join("\n"));
  const { goal } = resolved;

  print(describe(goal));
  if (command === "check") {
    print(`\n${paint("green", "The goal is ready to run.")}`);
    return PASSED;
  }

  const { ask } = terminal;
  if (!ask && goal.steps.some((s) => s.gates.some((g) => g.type === "approval"))) {
    return mistake("\nThis goal has an approval gate, so run it in a terminal where you can answer.");
  }
  const result = await runGoal(goal, {
    worktreesDir: values.worktrees !== undefined ? path.resolve(terminal.cwd, values.worktrees) : terminal.worktreesDir,
    signal: terminal.signal,
    onEvent: progress(print, paint, values.verbose),
    ...(ask && { approve: (request) => approve(request, print, ask) }),
    ...(terminal.runners && { runners: terminal.runners }),
  });

  print(`\n${paint(result.status === "passed" ? "green" : "red", HEADLINES[result.status])}${result.step ? ` in step "${result.step}"` : ""}`);
  if (result.message) print(indent(clean(result.message)));
  // Progress shows only its first line, and this often says what went wrong.
  if (result.status !== "passed" && result.summary) print(`\nThe agent's last words:\n\n${indent(clean(result.summary))}\n`);
  print(`${totalTokens(result.tokens)} tokens, ${result.minutes.toFixed(1)} minutes`);
  const next = whatNext(goal, result);
  if (next) print(`\n${next}`);
  return result.status === "passed" ? PASSED : result.status === "stopped" ? STOPPED : NOT_PASSED;
}

const HEADLINES: Record<GoalResult["status"], string> = {
  passed: "✓ The goal passed",
  limit: "✗ Reached a limit",
  stopped: "✗ Stopped",
  failed: "✗ Failed",
};

function describe(goal: ResolvedGoal): string {
  const { workspace, steps, agents, guardrails } = goal;
  const lines = [
    `${goal.name}: ${clean(goal.objective).split("\n")[0]}`,
    `  in ${workspace.path}${workspace.isolation === "worktree" ? `, on ${workspace.create ? "a new" : "the existing"} branch ${workspace.branch}` : ", in the folder itself"}`,
  ];
  for (const step of steps) {
    const gates = step.gates.map((g) => (g.type === "check" ? `check (${g.command})` : g.type === "review" ? `review (${g.agent}, ${agents[g.agent]?.model})` : "approval"));
    lines.push(`  ${step.id}: ${step.agent} (${agents[step.agent]?.model})${gates.map((g) => ` → ${g}`).join("")}, up to ${step.maxRounds} round${step.maxRounds === 1 ? "" : "s"}`);
  }
  lines.push(`  at most ${guardrails.maxTokens.toLocaleString("en-US")} tokens and ${guardrails.maxMinutes} minutes`);
  return lines.join("\n");
}

async function approve(request: ApprovalRequest, print: Terminal["print"], ask: NonNullable<Terminal["ask"]>): Promise<Approval> {
  const { step, summary, changes, path: folder, signal } = request;
  print(`\nYour approval is needed for "${step}". The agent says:\n\n${indent(clean(summary))}\n`);
  if (changes.length > 0) print(`Changed files, in ${folder}:\n${indent(changes.join("\n"))}\n`);
  for (;;) {
    const answer = (await ask("Approve it? (y/n) ", signal)).trim().toLowerCase();
    if (["y", "yes"].includes(answer)) return { approved: true };
    if (!["n", "no"].includes(answer)) continue;
    let feedback = "";
    while (!feedback) feedback = (await ask("What should change? ", signal)).trim();
    return { approved: false, feedback };
  }
}

function whatNext(goal: ResolvedGoal, result: GoalResult): string | undefined {
  const { workspace } = goal;
  if (!result.path || workspace.isolation !== "worktree") return undefined;
  const git = `git -C "${workspace.path}"`;
  const lines = [
    `The work is on branch ${workspace.branch}, in ${result.path}`,
    `  See it:    ${git} diff ${workspace.startCommit.slice(0, 10)}...${workspace.branch}`,
  ];
  if (result.status === "passed") {
    lines.push(`  Merge it:  ${git} merge ${workspace.branch}`, `  Clean up:  ${git} worktree remove "${result.path}"`);
  } else {
    lines.push("  Go on:     leave workspace.base out of the goal file, and run it again (it starts from the first step)");
  }
  return lines.join("\n");
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
