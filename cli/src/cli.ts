// The `telos` command, apart from the real terminal (main.ts), so tests can run it.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { checkSetup, checkStart, costText, expandHome, parseGoal, resolveGoal, runGoal, type Approval, type ApprovalRequest, type GoalResult, type PersonReply, type QuestionRequest, type ReplyRequest, type ResolvedGoal, type Runner, type Setup } from "@telos/engine";
import { build } from "./build.ts";
import { buildErrorText, configFile, libraryDir, readConfig, setLibrary, type Config } from "@telos/builder";
import { startBoard } from "./board.ts";
import { branchOf, changesText, merge, push } from "./branch.ts";
import { archiveRun, deleteRun, isRunning, loadRun, runFolder, saveEvent, saveRun, type Run } from "./runs.ts";
import { update, versionOf } from "./update.ts";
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
  telos changes <file>  Show what the goal's branch changed
  telos merge <file>    Merge the branch of a goal that passed into its base, here only
  telos push <file>     Push the branch of a goal that passed, for a pull request
  telos doctor          Check that git, Claude Code and Copilot are installed, signed
                        in and have a plan that can run agents. Uses no tokens
  telos board           Run goals on a board, in your browser. Ctrl+C stops it
  telos update          Get the newest release. Your agents, loops, goals and settings stay
  telos --version       Show which release this is
  telos build <name>    Make a goal, <name>.yaml, in this folder
  telos config          Show your settings, from ~/.telos/config.yaml
  telos config library <folder>
                        Where the board keeps your agents and loops (default: ~/.telos)

Options for run, resume and check
  --workspace <folder>  Work in this repo instead of the goal's workspace.path
  --worktrees <folder>  Where worktrees go (default: ~/.telos/worktrees)
  --new                 With run: start over, forgetting how far the goal was
  --verbose             Show everything agents say, and tool errors
  --archive             With run or resume: once the goal passes, keep what each agent
                        was told, its skills and the events, in ~/.telos/history

Options for changes, merge and push
  --diff                With changes: show the diffs, not just the files
  --workspace <folder>  As it was run with

Options for board
  --port <number>       Where it is (default: 4625, or TELOS_BOARD_PORT)
  --no-open             Don't open the browser

Options for update
  --latest              Get the newest code instead, released or not

Options for build
  --project <file>      The project it's for: the repo, limits and vars (required)
  --loop <file>         The steps and their gates (required)
  --team <file>         Who plays each role the loop names (required): an agent defined
                        there, an agent file, or the repo's agent by name, such as
                        .claude/agents/<name>.md or
                        .github/agents/<name>.agent.md
  --objective <file>    What you want, in a text file such as Markdown (required)
  --force               Replace <name>.yaml if it exists

Ctrl+C stops a run and keeps its work, to resume later. Twice quits at once.

Exit codes: 0 passed, 1 didn't pass, merge or push, 2 a mistake in the command or
the goal, 3 waiting for your answer or approval, 130 stopped.`;

/** The folder telos is installed from. */
const ROOT = path.join(import.meta.dirname, "../..");

const BUILD_OPTIONS = ["project", "team", "loop", "objective", "force"];
const RUN_OPTIONS = ["workspace", "worktrees", "new", "verbose", "archive"];

const BRANCH_OPTIONS: Record<string, string[]> = { changes: ["workspace", "diff"], merge: ["workspace"], push: ["workspace"] };

const BOARD_OPTIONS = ["port", "no-open"];

const UPDATE_OPTIONS = ["latest"];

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
        diff: { type: "boolean", default: false },
        project: { type: "string" },
        team: { type: "string" },
        loop: { type: "string" },
        objective: { type: "string" },
        force: { type: "boolean", default: false },
        port: { type: "string" },
        "no-open": { type: "boolean", default: false },
        latest: { type: "boolean", default: false },
        version: { type: "boolean", short: "v", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    return mistake(`${messageOf(err)}\nSee telos --help`);
  }
  const { values, positionals } = parsed;
  const [command, file, ...rest] = positionals;
  if (values.version && !values.help && !command) {
    print(`telos ${await versionOf(ROOT)}`);
    return PASSED;
  }
  if (values.help || !command) {
    print(HELP);
    return values.help ? PASSED : MISTAKE;
  }
  if (!["run", "resume", "check", "changes", "merge", "push", "build", "config", "doctor", "update", "board"].includes(command)) return mistake(`unknown command "${command}"\nSee telos --help`);
  const allowed = command === "build" ? BUILD_OPTIONS : command === "board" ? BOARD_OPTIONS : command === "update" ? UPDATE_OPTIONS : ["run", "resume", "check"].includes(command) ? RUN_OPTIONS : (BRANCH_OPTIONS[command] ?? []);
  const misplaced = parsed.tokens.find((t) => t.kind === "option" && !allowed.includes(t.name));
  if (misplaced?.kind === "option") return mistake(`--${misplaced.name} isn't for telos ${command}\nSee telos --help`);

  if (command === "build") {
    if (!file || rest.length > 0) return mistake("give one name: telos build <name> --project <file> --team <file> --loop <file> --objective <file>");
    const { project, team, loop, objective, force } = values;
    if (project === undefined) return mistake("say which project it's for: --project <file>");
    if (team === undefined) return mistake("say who plays each role: --team <file>");
    if (loop === undefined) return mistake("say which loop to use: --loop <file>");
    if (objective === undefined) return mistake("say what you want, in a file: --objective <file>");
    const built = await build({ name: file, project, team, objective, loop, force }, terminal.cwd);
    if (!built.ok) return mistake(built.message);
    print(`${paint("green", `Built ${built.file}`)}\n  Check it:  telos check ${built.file}\n  Run it:    telos run ${built.file}`);
    return PASSED;
  }
  if (command === "doctor") {
    if (file) return mistake("telos doctor takes nothing after it");
    const setup = await checkSetup(terminal.runners);
    print(setupText(setup, paint));
    return setup.ok ? PASSED : NOT_PASSED;
  }
  if (command === "board") {
    if (file) return mistake("telos board takes only options after it");
    const port = Number(values.port ?? process.env["TELOS_BOARD_PORT"] ?? 4625);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return mistake("--port must be a number from 1 to 65535");
    const board = await startBoard({ root: ROOT, boardFile: path.join(terminal.configDir, "board.json"), port, open: !values["no-open"], print, signal: terminal.signal });
    if (board.ok) return board.exitCode;
    print(paint("red", board.message));
    return NOT_PASSED;
  }
  if (command === "update") {
    if (file) return mistake("telos update takes only --latest after it");
    const updated = await update({ root: ROOT, runsDir: terminal.runsDir, boardFile: path.join(terminal.configDir, "board.json"), latest: values.latest, print });
    if (!updated.ok) {
      print(paint("red", updated.message));
      return NOT_PASSED;
    }
    print("");
    // The new one's, in a process of its own: this one is still the old.
    return new Promise((resolve) => {
      spawn(process.execPath, [path.join(ROOT, "cli/src/main.ts"), "doctor"], { stdio: "inherit" }).on("close", () => resolve(PASSED)).on("error", () => resolve(PASSED));
    });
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
    return mistake(parsedGoal.errors.map((e) => buildErrorText({ file, ...e })).join("\n"));
  }
  const goalDir = path.dirname(goalFile);
  const workspacePath = values.workspace !== undefined ? path.resolve(terminal.cwd, values.workspace) : undefined;

  const folder = workspacePath ?? path.resolve(goalDir, parsedGoal.goal.workspace.path ?? "");
  const savedIn = runFolder(terminal.runsDir, goalFile, folder);
  const again = `${file}${values.workspace !== undefined ? ` --workspace "${values.workspace}"` : ""}`;
  if (command === "changes") {
    // Progress that can't be read only means not knowing where the goal started.
    const its = branchOf(parsedGoal.goal, folder, await loadRun(savedIn).catch(() => undefined));
    if (!its.ok) return mistake(its.error);
    const shown = await changesText(its.branch, { diff: values.diff, again, paint });
    if (!shown.ok) return mistake(shown.error);
    print(shown.text);
    return PASSED;
  }
  let before: Run | undefined;
  try {
    before = await loadRun(savedIn);
  } catch (err) {
    if (command === "merge" || command === "push") return mistake(`couldn't read how far this goal was, so whether it passed: ${messageOf(err)}`);
    if (!values.new) return mistake(`couldn't read how far this goal was: ${messageOf(err)}\nStart over with: telos run ${again} --new`);
  }
  if (command === "merge" || command === "push") {
    const its = branchOf(parsedGoal.goal, folder, before);
    if (!its.ok) return mistake(its.error);
    if (before) {
      if (isRunning(before)) return mistake(`This goal is running, in process ${before.pid}: ${command} it once it has passed.`);
      return mistake(`This goal hasn't passed, so ${command} it yourself with git if you want it as it is: it's on ${its.branch.branch}, in ${folder}.\n  Go on:  telos resume ${again}`);
    }
    const done = await (command === "merge" ? merge : push)(its.branch);
    print(done.ok ? done.text : paint("red", done.error));
    return done.ok ? PASSED : NOT_PASSED;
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
  if (!resolved.ok) return mistake(resolved.errors.map((e) => buildErrorText({ file, ...e })).join("\n"));
  const { goal } = resolved;

  print(describe(goal));
  if (command === "check") {
    const { problems, warnings } = await checkStart(goal, terminal.runners);
    for (const warning of warnings) print(`! ${clean(warning)}`);
    if (problems.length > 0) return mistake(`\nThe goal is right, but it can't start here:\n${problems.map((p) => `- ${clean(p)}`).join("\n")}\nSee telos doctor`);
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
    ...(ask && { approve: (request) => approve(request, print, ask), answer: (request) => answer(request, print, ask), respond: (request) => respond(request, print, ask) }),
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
  // From the file: a resumed goal's branch is there already, so what's resolved has no base.
  const { workspace } = parsedGoal.goal;
  const hasBase = workspace.isolation === "worktree" && workspace.base !== undefined;
  const next = whatNext(goal, result, hasBase ? again : undefined);
  if (next) print(`\n${next}`);
  if (archived) print(`${next ? "" : "\n"}  Its runs:  ${archived}`);
  if (result.status !== "passed" && last) {
    const raise = result.limit ? ` (raise ${{ rounds: "maxRounds", tokens: "maxTokens", minutes: "maxMinutes", cost: "maxCostUsd" }[result.limit]} in the goal file first, or leave it out)` : "";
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
  // Who plays the role, as the goal names it: steps name the role.
  const who = (role: string) => (agents[role]?.name ? `${agents[role].name} as ${role}` : role);
  for (const step of steps) {
    const gates = step.gates.map((g) => (g.type === "check" ? `check (${g.command})` : g.type === "review" ? `review (${who(g.agent)}, ${agents[g.agent]?.model})` : "approval"));
    lines.push(`  ${step.id}: ${who(step.agent)} (${agents[step.agent]?.model})${step.interactive ? ", with you" : ""}${gates.map((g) => ` → ${g}`).join("")}`);
  }
  const { resume } = goal;
  if (resume) {
    const { passedSteps, current } = resume;
    lines.push(`  going on ${current ? `in step "${current.step}", round ${current.round}` : "with the next step"}${current?.question ? (current.question.finished ? ", which waits for your reply" : ", which has a question for you") : ""}${passedSteps.length > 0 ? `; passed before: ${passedSteps.join(", ")}` : ""}`);
  }
  lines.push(`  ${limitsText(guardrails)}`);
  return lines.join("\n");
}

function limitsText({ maxRounds, maxTokens, maxMinutes, maxCostUsd }: ResolvedGoal["guardrails"]): string {
  const and = new Intl.ListFormat("en-GB");
  const count = (n: number, what: string) => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`;
  const most = [
    ...(maxRounds !== undefined ? [`${count(maxRounds, "round")} per step`] : []),
    ...(maxTokens !== undefined ? [count(maxTokens, "uncached token")] : []),
    ...(maxMinutes !== undefined ? [count(maxMinutes, "minute")] : []),
    ...(maxCostUsd !== undefined ? [costText(maxCostUsd)] : []),
  ];
  // Not cost: tokens usually stand in for it.
  const none = [...(maxRounds === undefined ? ["rounds"] : []), ...(maxTokens === undefined ? ["tokens"] : []), ...(maxMinutes === undefined ? ["minutes"] : [])];
  return [...(most.length > 0 ? [`at most ${and.format(most)}`] : []), ...(none.length > 0 ? [`no limit on ${and.format(none)}`] : [])].join(", ");
}

/** A line for git and each vendor, and what to do about one that isn't ready. */
function setupText({ git, runners, ok }: Setup, paint: ReturnType<typeof painter>): string {
  const rows = [
    { ...git, name: "git", who: git.state === "ready" ? [`${git.name} <${git.email}>`] : [] },
    ...Object.entries(runners).map(([name, status]) => ({ name, ...status, who: [status.account, status.plan && `${status.plan} plan`] })),
  ];
  const width = Math.max(...rows.map((row) => row.name.length));
  const lines = rows.map(({ name, state, version, problem, who }) => {
    const mark = state === "ready" ? paint("green", "✓") : state === "unknown" ? "?" : paint("red", "✗");
    const said = [version, ...who].filter(Boolean).join(" · ");
    return `${mark} ${name.padEnd(width)}  ${clean(said)}${problem ? `${said ? "\n" + " ".repeat(width + 4) : ""}${clean(problem)}` : ""}`;
  });
  const models = Object.entries(runners).flatMap(([name, status]) => (status.models ? [`Models for ${name}: ${clean(status.models.join(", "))}${status.moreModels ? ", and maybe others" : ""}`] : []));
  const verdict = ok ? paint("green", "Ready to run goals.") : paint("red", git.state === "ready" ? "No vendor is ready, so goals can't run." : "Git isn't ready, so goals can't commit their work.");
  return [...lines, ...(models.length > 0 ? ["", ...models] : []), "", verdict].join("\n");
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

async function answer({ agent, name, question, signal }: QuestionRequest, print: Terminal["print"], ask: NonNullable<Terminal["ask"]>): Promise<string> {
  print(`\n${name ?? agent} needs your input:\n\n${indent(clean(question))}\n`);
  let given = "";
  while (!given) given = (await ask("Your answer: ", signal)).trim();
  return given;
}

async function respond({ agent, name, summary, changes, sentBack, path: folder, signal }: ReplyRequest, print: Terminal["print"], ask: NonNullable<Terminal["ask"]>): Promise<PersonReply> {
  if (sentBack) print(`\nThe ${sentBack.gate} had failed, so it worked on this:\n\n${indent(clean(sentBack.findings))}`);
  print(`\n${name ?? agent} finished, and says:\n\n${indent(clean(summary))}\n`);
  if (changes.length > 0) print(`Changed files, in ${folder}:\n${indent(changes.join("\n"))}\n`);
  let reply = "";
  while (!reply) reply = (await ask('Your reply, or "done": ', signal)).trim();
  return reply.toLowerCase() === "done" ? { done: true } : { done: false, reply };
}

/** `again` is the goal as it was given, for the telos commands that need its branch's base. Without a base, it gives git's. */
function whatNext(goal: ResolvedGoal, result: GoalResult, again: string | undefined): string | undefined {
  const { workspace } = goal;
  if (!result.path || workspace.isolation !== "worktree") return undefined;
  const git = `git -C "${workspace.path}"`;
  const lines = [
    `The work is on branch ${workspace.branch}, in ${result.path}`,
    `  See it:    ${again === undefined ? `${git} diff ${workspace.startCommit.slice(0, 10)}...${workspace.branch}` : `telos changes ${again}`}`,
  ];
  if (result.status === "passed") {
    if (again === undefined) lines.push(`  Merge it:  ${git} merge ${workspace.branch}`, `  Clean up:  ${git} worktree remove "${result.path}"`);
    else lines.push(`  Merge it:  telos merge ${again}`, `  Push it:   telos push ${again}`);
  }
  return lines.join("\n");
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
    terminal.print(`Settings in ${file}\n  library: ${libraryDir(terminal.configDir, config)}`);
    return PASSED;
  }
  if (setting !== "library") return mistake(`unknown setting "${setting}"; there's library`);
  const [folder, ...more] = rest;
  if (folder === undefined || more.length > 0) return mistake("give one folder: telos config library <folder>");
  const library = path.resolve(terminal.cwd, expandHome(folder));
  const set = await setLibrary(terminal.configDir, library);
  if (!set.ok) return mistake(set.errors.join("\n"));
  terminal.print(`Library: ${library}, saved in ${file}`);
  return PASSED;
}
