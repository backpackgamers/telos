// The `telos` command, apart from the real terminal (main.ts), so tests can run it.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { parseGoal, resolveGoal, runGoal, supportedRunners, type Approval, type ApprovalRequest, type GoalResult, type QuestionRequest, type ResolvedGoal, type Runner } from "@telos/engine";
import { build } from "./build.ts";
import { configFile, libraryDir, readConfig, saveConfig, type Config } from "@telos/builder";
import { archiveRun, deleteRun, isRunning, loadRun, runFolder, saveEvent, saveRun, type Run } from "./runs.ts";
import { clean, indent, painter, progress, tokensText, usageText } from "./show.ts";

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
  /** Where progress is kept, for `telos resume`. */
  runsDir: string;
  /** Where goals run with --archive are kept once they pass. */
  historyDir: string;
  /** Where the user's settings are: config.yaml. */
  configDir: string;
  /** For tests: instead of the real Claude Code CLI. */
  runners?: Record<string, Runner>;
}

const HELP = `telos: build and run goals, described in YAML files.

  telos run <file>      Run the goal
  telos resume <file>   Go on with a goal that stopped. Reads the file again, so you
                        can change it first; steps that passed stay passed
  telos check <file>    Check the goal, its agents and its skills, without running it
  telos build <name>    Make a goal, <name>.yaml, in this folder
  telos config          Show your settings, from ~/.telos/config.yaml
  telos config default-runner <name>
                        The runner telos build uses when no file names one
  telos config library <folder>
                        Where your agents, loops and skills are (default: ~/.telos/library)

Options for run, resume and check
  --workspace <folder>  Work in this repo instead of the goal's workspace.path
  --worktrees <folder>  Where worktrees go (default: ~/.telos/worktrees)
  --new                 With run: start over, forgetting how far the goal was
  --verbose             Show everything agents say, and tool errors
  --archive             With run or resume: once the goal passes, keep what each agent
                        was told, its skills and the events, in ~/.telos/history

Options for build
  --project <file>      The project it's for: the repo, limits and vars (required)
  --loop <file|name>    The steps and their gates (required). A plain name, such as
                        build-and-review, is a loop in your library
  --agents <file>       The agents the loop names, and their runner (required). In it,
                        <role>: <name> is an agent in your library
  --objective <file>    What you want, in a text file such as Markdown (required)
  --force               Replace <name>.yaml if it exists

Ctrl+C stops a run and keeps its work, to resume later. Twice quits at once.

Exit codes: 0 passed, 1 didn't pass, 2 a mistake in the command or the goal,
3 waiting for your answer or approval, 130 stopped.`;

const BUILD_OPTIONS = ["project", "agents", "loop", "objective", "force"];
const RUN_OPTIONS = ["workspace", "worktrees", "new", "verbose", "archive"];

const PASSED = 0;
const NOT_PASSED = 1;
const MISTAKE = 2;
const WAITING = 3;
const STOPPED = 130;

/** Returns the exit code. */
export async function telos(args: string[], terminal: Terminal): Promise<number> {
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
      tokens: true,
      options: {
        workspace: { type: "string" },
        worktrees: { type: "string" },
        new: { type: "boolean", default: false },
        verbose: { type: "boolean", default: false },
        archive: { type: "boolean", default: false },
        project: { type: "string" },
        agents: { type: "string" },
        loop: { type: "string" },
        objective: { type: "string" },
        force: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    return mistake(`${messageOf(err)}\nSee telos --help`);
  }
  const { values, positionals } = parsed;
  const [command, file, ...rest] = positionals;
  if (values.help || !command) {
    print(HELP);
    return values.help ? PASSED : MISTAKE;
  }
  if (!["run", "resume", "check", "build", "config"].includes(command)) return mistake(`unknown command "${command}"\nSee telos --help`);
  const others = command === "build" ? RUN_OPTIONS : command === "config" ? [...RUN_OPTIONS, ...BUILD_OPTIONS] : BUILD_OPTIONS;
  const misplaced = parsed.tokens.find((t) => t.kind === "option" && others.includes(t.name));
  if (misplaced?.kind === "option") return mistake(`--${misplaced.name} isn't for telos ${command}\nSee telos --help`);

  if (command === "build") {
    if (!file || rest.length > 0) return mistake("give one name: telos build <name> --project <file> --agents <file> --loop <file> --objective <file>");
    const { project, agents, loop, objective, force } = values;
    if (project === undefined) return mistake("say which project it's for: --project <file>");
    if (agents === undefined) return mistake("say which agents to use: --agents <file>");
    if (loop === undefined) return mistake("say which loop to use: --loop <file>");
    if (objective === undefined) return mistake("say what you want, in a file: --objective <file>");
    let config: Config;
    try {
      config = await readConfig(terminal.configDir);
    } catch (err) {
      return mistake(messageOf(err));
    }
    const args = { name: file, project, agents, objective, loop, force, library: libraryDir(terminal.configDir, config) };
    let built = await build({ ...args, ...(config.defaultRunner !== undefined && { defaultRunner: config.defaultRunner }) }, terminal.cwd);
    // Nothing named a runner, and there's no default yet: choose one, the first time it's needed.
    if (!built.ok && built.noRunner && config.defaultRunner === undefined) {
      const chosen = await chooseRunner(terminal);
      if (!chosen) return mistake(`${built.message}\nTo set a default runner: telos config default-runner <name>, with one of ${runnersOf(terminal).join(", ")}`);
      await saveConfig(terminal.configDir, { ...config, defaultRunner: chosen });
      print(`Default runner: ${chosen}, saved in ${configFile(terminal.configDir)}. To change it: telos config default-runner <name>`);
      built = await build({ ...args, defaultRunner: chosen }, terminal.cwd);
    }
    if (!built.ok) return mistake(built.message);
    print(`${paint("green", `Built ${built.file}`)}\n  Check it:  telos check ${built.file}\n  Run it:    telos run ${built.file}`);
    return PASSED;
  }
  if (command === "config") return configure(file, rest, terminal, mistake);
  if (!file || rest.length > 0) return mistake(`give one goal file: telos ${command} <file>`);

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
  const goalDir = path.dirname(goalFile);
  const workspacePath = values.workspace !== undefined ? path.resolve(terminal.cwd, values.workspace) : undefined;

  const savedIn = runFolder(terminal.runsDir, goalFile, workspacePath ?? path.resolve(goalDir, parsedGoal.goal.workspace.path ?? ""));
  const again = `${file}${values.workspace !== undefined ? ` --workspace "${values.workspace}"` : ""}`;
  let before: Run | undefined;
  try {
    before = await loadRun(savedIn);
  } catch (err) {
    if (!values.new) return mistake(`couldn't read how far this goal was: ${messageOf(err)}\nStart over with: telos run ${again} --new`);
  }
  if (before && command !== "check" && isRunning(before)) {
    return mistake(`This goal is running already, in process ${before.pid}. Wait for it, or stop it first.`);
  }
  if (command === "run" && before && !values.new) {
    const { current } = before.state;
    return mistake(`This goal was started before, and stopped${current ? ` in step "${current.step}"` : ""}.\n  Go on:       telos resume ${again}\n  Start over:  telos run ${again} --new`);
  }
  if (command === "resume" && !before) return mistake(`There's nothing to resume: this goal isn't partway. Use: telos run ${again}`);
  if (command === "check" && values.archive) return mistake("--archive is for telos run and telos resume\nSee telos --help");
  // Remembered, since a goal often passes in a later resume.
  const archive = values.archive || (command === "resume" && before?.archive === true);
  const resume = command === "run" ? undefined : before?.state;

  const resolved = await resolveGoal(parsedGoal.goal, {
    goalDir,
    ...(workspacePath !== undefined && { workspacePath }),
    ...(resume && { resume }),
  });
  if (!resolved.ok) return mistake(resolved.errors.map((e) => `${file}  ${e.path}: ${e.message}`).join("\n"));
  const { goal } = resolved;

  print(describe(goal));
  if (command === "check") {
    print(`\n${paint("green", `The goal is ready to ${resume ? "resume" : "run"}.`)}`);
    return PASSED;
  }

  const { ask } = terminal;
  const worktreesDir =
    values.worktrees !== undefined ? path.resolve(terminal.cwd, values.worktrees) : ((resume && before?.worktreesDir) ?? terminal.worktreesDir);
  let last: Run | undefined;
  const show = progress(print, paint, values.verbose);
  // Starting over: the agent runs from before don't belong to this one.
  if (command === "run") await deleteRun(savedIn);
  const result = await runGoal(goal, {
    worktreesDir,
    agentRunsDir: savedIn,
    save: (state) => saveRun(savedIn, (last = { goalFile, worktreesDir, pid: process.pid, ...(archive && { archive }), state })),
    signal: terminal.signal,
    onEvent: (event) => {
      saveEvent(savedIn, event);
      show(event);
    },
    ...(ask && { approve: (request) => approve(request, print, ask), answer: (request) => answer(request, print, ask) }),
    ...(terminal.runners && { runners: terminal.runners }),
  });

  let archived: string | undefined;
  if (result.status !== "passed") {
    if (last) await saveRun(savedIn, { goalFile, worktreesDir, ...(archive && { archive }), state: last.state });
  } else if (archive) archived = await archiveRun(savedIn, terminal.historyDir, goalFile, result);
  else await deleteRun(savedIn);

  print(`\n${paint(result.status === "passed" ? "green" : "red", HEADLINES[result.status])}${result.step ? ` in step "${result.step}"` : ""}`);
  if (result.message) print(indent(clean(result.message)));
  // Progress shows only its first line, and this often says what went wrong.
  if (result.status !== "passed" && result.summary) print(`\nThe agent's last words:\n\n${indent(clean(result.summary))}\n`);
  print(`${usageText(result)}\n${tokensText(result.tokens)}\n${result.minutes.toFixed(1)} minutes`);
  if (result.eventError) print(`\nSome of what happened couldn't be shown: ${clean(result.eventError)}`);
  const next = whatNext(goal, result);
  if (next) print(`\n${next}`);
  if (archived) print(`${next ? "" : "\n"}  Its runs:  ${archived}`);
  if (result.status !== "passed" && last) {
    const raise = result.limit === "tokens" ? " (raise maxTokens in the goal file first)" : result.limit === "minutes" ? " (raise maxMinutes in the goal file first)" : "";
    print(`${next ? "" : "\n"}  Go on:     telos resume ${again}${raise}`);
    print(`  Its runs:  ${savedIn}`);
  }
  return EXIT_CODES[result.status];
}

const HEADLINES: Record<GoalResult["status"], string> = {
  passed: "✓ The goal passed",
  limit: "✗ Reached a limit",
  stopped: "✗ Stopped",
  needs_input: "Waiting for you",
  failed: "✗ Failed",
};

const EXIT_CODES: Record<GoalResult["status"], number> = {
  passed: PASSED,
  limit: NOT_PASSED,
  stopped: STOPPED,
  needs_input: WAITING,
  failed: NOT_PASSED,
};

function describe(goal: ResolvedGoal): string {
  const { workspace, steps, agents, guardrails } = goal;
  const lines = [
    `${goal.name}: ${clean(goal.objective).split("\n")[0]}`,
    `  in ${workspace.path}${workspace.isolation === "worktree" ? `, on ${workspace.create ? "a new" : "the existing"} branch ${workspace.branch}` : ", in the folder itself"}`,
  ];
  for (const step of steps) {
    const gates = step.gates.map((g) => (g.type === "check" ? `check (${g.command})` : g.type === "review" ? `review (${g.agent}, ${agents[g.agent]?.model})` : "approval"));
    lines.push(`  ${step.id}: ${step.agent} (${agents[step.agent]?.model})${gates.map((g) => ` → ${g}`).join("")}`);
  }
  const { resume } = goal;
  if (resume) {
    const { passedSteps, current } = resume;
    lines.push(`  going on ${current ? `in step "${current.step}", round ${current.round}` : "with the next step"}${current?.question ? ", which has a question for you" : ""}${passedSteps.length > 0 ? `; passed before: ${passedSteps.join(", ")}` : ""}`);
  }
  lines.push(`  at most ${guardrails.maxRounds} round${guardrails.maxRounds === 1 ? "" : "s"} per step, ${guardrails.maxTokens.toLocaleString("en-US")} uncached tokens and ${guardrails.maxMinutes} minutes`);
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

async function answer({ agent, question, signal }: QuestionRequest, print: Terminal["print"], ask: NonNullable<Terminal["ask"]>): Promise<string> {
  print(`\n${agent} needs your input:\n\n${indent(clean(question))}\n`);
  let given = "";
  while (!given) given = (await ask("Your answer: ", signal)).trim();
  return given;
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
  }
  return lines.join("\n");
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The runners this telos can use: the ones it was given, or the real ones. */
function runnersOf(terminal: Terminal): string[] {
  return terminal.runners ? Object.keys(terminal.runners) : supportedRunners();
}

/** The only one there is, or the one the person chooses. Undefined if nobody can choose. */
async function chooseRunner(terminal: Terminal): Promise<string | undefined> {
  const runners = runnersOf(terminal);
  if (runners.length === 1) return runners[0];
  if (!terminal.ask) return undefined;
  const answer = (await terminal.ask(`Which runner should telos use when no file names one? (${runners.join(", ")}) `, terminal.signal)).trim();
  return runners.includes(answer) ? answer : undefined;
}

/** `telos config`: shows the settings, or changes one. */
async function configure(setting: string | undefined, rest: string[], terminal: Terminal, mistake: (message: string) => number): Promise<number> {
  let config: Config;
  try {
    config = await readConfig(terminal.configDir);
  } catch (err) {
    return mistake(messageOf(err));
  }
  const file = configFile(terminal.configDir);
  if (setting === undefined) {
    terminal.print(`Settings in ${file}\n  default-runner: ${config.defaultRunner ?? "(not set)"}\n  library: ${libraryDir(terminal.configDir, config)}`);
    return PASSED;
  }
  if (setting === "library") {
    const [folder, ...more] = rest;
    if (folder === undefined || more.length > 0) return mistake("give one folder: telos config library <folder>");
    const library = path.resolve(terminal.cwd, folder);
    await saveConfig(terminal.configDir, { ...config, library });
    terminal.print(`Library: ${library}, saved in ${file}`);
    return PASSED;
  }
  if (setting !== "default-runner") return mistake(`unknown setting "${setting}"; there's default-runner or library`);
  const [runner, ...more] = rest;
  const runners = runnersOf(terminal);
  if (runner === undefined || more.length > 0) return mistake(`give one runner: telos config default-runner <name>, with one of ${runners.join(", ")}`);
  if (!runners.includes(runner)) return mistake(`there's no runner "${runner}"; use ${runners.join(", ")}`);
  await saveConfig(terminal.configDir, { ...config, defaultRunner: runner });
  terminal.print(`Default runner: ${runner}, saved in ${file}`);
  return PASSED;
}
