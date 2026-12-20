import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GoalEvent, Runner, RunRequest, RunResult } from "@telos/engine";
import { telos, type Terminal } from "./cli.ts";

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};

const GOAL = `apiVersion: goals/v1alpha1
kind: Goal
metadata:
  name: demo
objective: Make it work.
workspace:
  path: ../app
  isolation: worktree
  branch: goals/demo
  base: main
runner: claude-code
agents:
  coder:
    model: haiku
    tools: [read, edit]
    instructions: You code.
steps:
  - id: build
    agent: coder
    prompt: Build it.
    gates:
      - type: approval
guardrails:
  maxRounds: 2
  maxTokens: 1000
  maxMinutes: 5
`;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-cli-")));
  write("goals/demo.yaml", GOAL);
  write("app/a.txt", "a");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: at("app"), stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

/** An agent that writes a file and says something nasty. */
function coder(request: RunRequest): Partial<RunResult> {
  writeFileSync(path.join(request.cwd, "made.txt"), request.prompt);
  request.onEvent?.({ type: "tool", id: "1", name: "Write", input: { file_path: path.join(request.cwd, "made.txt") } });
  request.onEvent?.({ type: "tool", id: "2", name: "Grep", input: { pattern: "x", path: path.dirname(request.cwd) } });
  return { text: "Built it.\u001b[2J\u0007" };
}

async function run(args: string[], { answers, act = coder, ...options }: Partial<Terminal> & { answers?: string[]; act?: typeof coder } = {}) {
  const printed: string[] = [];
  const runner: Runner = {
    run: async (request) => ({
      status: "done",
      text: "",
      tokens: { input: 1000 / 10, output: 20, cacheRead: 5000, cacheWrite: 3, complete: true },
      denied: [],
      ...act(request),
    }),
  };
  const code = await telos(args, {
    cwd: root,
    print: (text) => printed.push(text),
    color: false,
    signal: new AbortController().signal,
    worktreesDir: at("worktrees"),
    runsDir: at("runs"),
    historyDir: at("history"),
    configDir: at("config"),
    runners: { "claude-code": runner },
    ...(answers && {
      ask: async (question) => {
        const answer = answers.shift();
        if (answer === undefined) throw new Error(`nobody answers: ${question}`);
        printed.push(question + answer);
        return answer;
      },
    }),
    ...options,
  });
  return { code, output: printed.join("\n") };
}

it("runs a goal, with a person sending it back once", async () => {
  const { code, output } = await run(["run", "goals/demo.yaml"], { answers: ["what?", "n", "", "Shorter.", "y"] });
  expect(code, output).toBe(0);
  expect(output).toContain("demo: Make it work.");
  expect(output).toContain("build · round 2 of 2");
  expect(output).toContain(`  coder: Write made.txt\n  coder: Grep x in ${at("worktrees")}\n  coder: Built it.\n  coder finished (5,123 tokens, 5,000 of them cached)`);
  expect(output).toContain("The agent says:\n\n  Built it.\n");
  expect(output).toContain("  A\tmade.txt");
  expect(output).toContain("✗ approval sent it back\n    Shorter.");
  expect(output).toContain("✓ The goal passed\n2 agent runs\n10,246 tokens, 10,000 of them cached\n");
  expect(output).toContain("merge goals/demo");
  expect(output).not.toMatch(/[\u001b\u0007]/);
});

it("adds up agent runs, turns and the estimated cost, also after resuming", async () => {
  const act = () => ({ text: "Built it.", turns: 2, costUsd: 0.006 });
  const first = await run(["run", "goals/demo.yaml"], { act });
  expect(first.code, first.output).toBe(3);
  expect(first.output).toContain("\n1 agent run · 2 turns · est. cost under $0.01\n");
  const second = await run(["resume", "goals/demo.yaml"], { act, answers: ["n", "Shorter.", "", "y"] });
  expect(second.code, second.output).toBe(0);
  expect(second.output).toContain("\n2 agent runs · 4 turns · est. cost $0.01\n");
});

it("checks a goal without running it", async () => {
  const { code, output } = await run(["check", "goals/demo.yaml"]);
  expect(code, output).toBe(0);
  expect(output).toContain("build: coder (haiku) → approval\n");
  expect(output).toContain("at most 2 rounds per step, ");
  expect(output).toContain("ready to run");
  expect(existsSync(at("worktrees"))).toBe(false);
});

it("says where the mistakes in a goal are", async () => {
  write("goals/demo.yaml", GOAL.replace("type: approval", "type: aproval").replace("maxRounds: 2", "maxRounds: 0"));
  expect(await run(["run", "goals/demo.yaml"])).toEqual({
    code: 2,
    output: "goals/demo.yaml:22  steps[0].gates[0].type: must be check, review or approval\ngoals/demo.yaml:24  guardrails.maxRounds: must be at least 1",
  });
  write("goals/demo.yaml", GOAL.replace("../app", "../nope"));
  expect(await run(["check", "goals/demo.yaml"])).toEqual({ code: 2, output: `goals/demo.yaml  workspace.path: ${at("nope")} isn't a folder` });
});

it("takes another workspace and worktrees folder, from where it's run", async () => {
  write("goals/demo.yaml", GOAL.replace("../app", "../nope"));
  const { code, output } = await run(["run", "demo.yaml", "--workspace", "../app", "--worktrees", "../trees"], { cwd: at("goals"), answers: ["y"] });
  expect(code, output).toBe(0);
  expect(existsSync(at("trees/app-goals-demo/made.txt"))).toBe(true);
});

it("pauses when nobody can answer, and asks on resuming", async () => {
  const asking = () => ({ answer: { reply: "", question: "Dash or\u0007 underscore?" } });
  const paused = await run(["run", "goals/demo.yaml"], { act: asking });
  expect(paused.code, paused.output).toBe(3);
  expect(paused.output).toContain('Waiting for you in step "build"\n  "coder" asks:\n  Dash or underscore?');
  expect(paused.output).toContain("telos resume goals/demo.yaml");

  const approving = await run(["resume", "goals/demo.yaml"], { answers: ["", "underscore", "y"] });
  expect(approving.code, approving.output).toBe(0);
  expect(approving.output).toContain("which has a question for you");
  expect(approving.output).toContain("coder needs your input:\n\n  Dash or underscore?\n\nYour answer: \nYour answer: underscore");
  expect(readFileSync(at("worktrees/app-goals-demo/made.txt"), "utf8")).toContain("The answer: underscore");
});

it("pauses at an approval when nobody can give it", async () => {
  const { code, output } = await run(["run", "goals/demo.yaml"]);
  expect(code, output).toBe(3);
  expect(output).toContain('step "build" needs a person\'s approval');
});

it("says why a goal didn't pass", async () => {
  const { code, output } = await run(["run", "goals/demo.yaml"], { answers: [], act: () => ({ status: "failed", text: "The task and the check disagree.", error: "overloaded" }) });
  expect(code).toBe(1);
  expect(output).toContain('✗ Failed in step "build"\n  the agent "coder" failed: overloaded');
  expect(output).toContain("The agent's last words:\n\n  The task and the check disagree.");
  expect(output).not.toContain("Merge it");
});

it("stops on Ctrl+C while asking", async () => {
  const stop = new AbortController();
  const { code, output } = await run(["run", "goals/demo.yaml"], {
    signal: stop.signal,
    // Like readline: it rejects with its own error.
    ask: (_, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("The operation was aborted")));
        stop.abort();
      }),
  });
  expect(code, output).toBe(130);
  expect(output).toContain('✗ Stopped in step "build"');
});

it("resumes a goal that failed, after its file was changed", async () => {
  const failed = await run(["run", "goals/demo.yaml", "--worktrees", "trees"], { answers: [], act: () => ({ status: "failed", error: "overloaded" }) });
  expect(failed.output).toContain("  Go on:     telos resume goals/demo.yaml");

  expect(await run(["run", "goals/demo.yaml"])).toEqual({
    code: 2,
    output:
      'This goal was started before, and stopped in step "build".\n  Go on:       telos resume goals/demo.yaml\n  Start over:  telos run goals/demo.yaml --new',
  });
  expect((await run(["check", "goals/demo.yaml"])).output).toContain("ready to resume");

  write("goals/demo.yaml", GOAL.replace("prompt: Build it.", "prompt: Build it well."));
  const { code, output } = await run(["resume", "goals/demo.yaml"], { answers: ["y"] });
  expect(code, output).toBe(0);
  expect(output).toContain('going on in step "build", round 1');
  expect(readFileSync(at("trees/app-goals-demo/made.txt"), "utf8")).toContain("Build it well."); // in the same worktree
  expect(readdirSync(at("runs"))).toEqual([]);
  expect(await run(["resume", "goals/demo.yaml"])).toMatchObject({ code: 2, output: expect.stringContaining("nothing to resume") });
});

it("starts over with --new", async () => {
  write("goals/demo.yaml", GOAL.replace("isolation: worktree\n  branch: goals/demo\n  base: main", "isolation: none"));
  await run(["run", "goals/demo.yaml"], { answers: [], act: () => ({ status: "failed" }) });
  let during: string[] = [];
  const { code, output } = await run(["run", "goals/demo.yaml", "--new"], {
    answers: ["y"],
    act: (request) => ((during = readdirSync(path.dirname(request.filesDir!))), coder(request)),
  });
  expect(code, output).toBe(0);
  expect(output).not.toContain("going on");
  expect(during).toEqual(["001-build-1-work", "events.jsonl", "run.json"]); // not the agent run from before
});

it("keeps a goal's progress and its agent runs in a folder, until it passes", async () => {
  const failed = await run(["run", "goals/demo.yaml"], { answers: [], act: () => ({ status: "failed" }) });
  const [folder] = readdirSync(at("runs"));
  expect(folder).toMatch(/^demo-[0-9a-f]{12}$/);
  expect(failed.output).toContain(`  Its runs:  ${at("runs", folder!)}`);
  expect(readdirSync(at("runs", folder!))).toEqual(["001-build-1-work", "events.jsonl", "run.json"]);

  // Where it was kept before: it's found, and moved.
  renameSync(at("runs", folder!, "run.json"), at("runs", `${folder}.json`));
  rmSync(at("runs", folder!), { recursive: true });
  const failedAgain = await run(["resume", "goals/demo.yaml"], { answers: [], act: () => ({ status: "failed" }) });
  expect(failedAgain.output).toContain("going on");
  expect(readdirSync(at("runs"))).toEqual([folder]);

  const { code, output } = await run(["resume", "goals/demo.yaml"], { answers: ["y"] });
  expect(code, output).toBe(0);
  expect(readdirSync(at("runs"))).toEqual([]);
  expect(existsSync(at("history"))).toBe(false); // without --archive
});

it("with --archive, keeps a goal's folder once it passes, also after resuming, and its events", async () => {
  write("goals/demo.yaml", GOAL.replace("isolation: worktree\n  branch: goals/demo\n  base: main", "isolation: none"));
  const failed = await run(["run", "goals/demo.yaml", "--archive"], { answers: [], act: () => ({ status: "failed" }) });
  expect(failed.code).toBe(1);
  const [folder] = readdirSync(at("runs"));
  expect(readdirSync(at("runs", folder!))).toContain("events.jsonl");

  // Remembered from the run.
  const { code, output } = await run(["resume", "goals/demo.yaml"], { answers: ["y"] });
  expect(code, output).toBe(0);
  expect(readdirSync(at("runs"))).toEqual([]);
  const [when] = readdirSync(at("history", folder!));
  expect(when).toMatch(/^\d{4}-\d{2}-\d{2}-\d{6}$/);
  const archived = at("history", folder!, when!);
  expect(output).toContain(`  Its runs:  ${archived}`);
  expect(readdirSync(archived)).toEqual(["001-build-1-work", "002-build-1-work", "events.jsonl", "result.json"]);
  expect(readFileSync(path.join(archived, "002-build-1-work", "prompt.md"), "utf8")).toContain("Build it.");
  expect(JSON.parse(readFileSync(path.join(archived, "result.json"), "utf8"))).toMatchObject({ goalFile: at("goals", "demo.yaml"), status: "passed" });
  // Both programs' events, in order.
  const events = readFileSync(path.join(archived, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as GoalEvent);
  expect(events.filter((e) => e.type === "goal_started")).toHaveLength(2);
  expect(events.at(-1)?.type).toBe("goal_finished");

  // Running it again starts afresh, and keeps the one before.
  expect((await run(["run", "goals/demo.yaml", "--archive"], { answers: ["y"] })).code).toBe(0);
  expect(readdirSync(at("history", folder!))).toHaveLength(2);
});

it("has --archive only for run and resume", async () => {
  expect((await run(["check", "goals/demo.yaml", "--archive"])).output).toContain("--archive is for telos run and telos resume");
});

it("doesn't run a goal twice at once", async () => {
  let second: Awaited<ReturnType<typeof run>> | undefined;
  const { code } = await run(["run", "goals/demo.yaml"], {
    ask: async () => {
      second = await run(["resume", "goals/demo.yaml"], { answers: [] });
      return "y";
    },
  });
  expect(code).toBe(0);
  expect(second).toMatchObject({ code: 2, output: expect.stringContaining("running already") });
});

describe("a default runner", () => {
  beforeEach(() => {
    write("shared/loop.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - { id: build, agent: coder, prompt: Build it. }\n");
    // No runner, so it takes the default.
    write("shared/agents.yaml", "apiVersion: goals/v1alpha1\nkind: Agents\nagents:\n  coder: { model: haiku, tools: [read, edit], instructions: You code. }\n");
    write("project.yaml", "apiVersion: goals/v1alpha1\nkind: Project\nworkspace: { path: ./app, isolation: worktree, base: main }\nguardrails: { maxRounds: 2, maxTokens: 1000, maxMinutes: 5 }\n");
    write("goals/login.md", "Limit logins.\n");
  });
  const args = ["build", "login", "--project", "../project.yaml", "--agents", "../shared/agents.yaml", "--loop", "../shared/loop.yaml", "--objective", "login.md"];
  const config = () => readFileSync(at("config/config.yaml"), "utf8");

  it("is saved the first time a build needs one, when there's only one runner", async () => {
    const first = await run(args, { cwd: at("goals") });
    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain(`Default runner: claude-code, saved in ${at("config/config.yaml")}`);
    expect(config()).toBe("defaultRunner: claude-code\n");
    expect(readFileSync(at("goals/login.yaml"), "utf8")).toContain("\nrunner: claude-code\n");
    const second = await run([...args, "--force"], { cwd: at("goals") });
    expect(second.output).not.toContain("Default runner");
  });

  it("is asked for when there's more than one, or explained when nobody can answer", async () => {
    const runners = { "claude-code": { run: async () => ({}) }, other: { run: async () => ({}) } } as unknown as Terminal["runners"];
    const chosen = await run(args, { cwd: at("goals"), runners, answers: ["other"] });
    expect(chosen.code, chosen.output).toBe(0);
    expect(chosen.output).toContain("Which runner should telos use when no file names one? (claude-code, other) other");
    expect(config()).toBe("defaultRunner: other\n");

    rmSync(at("config"), { recursive: true });
    const unasked = await run(args, { cwd: at("goals"), runners });
    expect(unasked).toMatchObject({ code: 2, output: expect.stringContaining("To set a default runner: telos config default-runner <name>, with one of claude-code, other") });
    expect(existsSync(at("config"))).toBe(false);
  });

  it("can be shown and changed with telos config", async () => {
    expect(await run(["config"])).toEqual({ code: 0, output: `Settings in ${at("config/config.yaml")}\n  default-runner: (not set)\n  library: ${at("config/library")}` });
    expect(await run(["config", "default-runner", "claude-code"])).toMatchObject({ code: 0 });
    expect(await run(["config"])).toMatchObject({ output: expect.stringContaining("default-runner: claude-code") });
    expect(await run(["config", "default-runner", "nope"])).toEqual({ code: 2, output: 'there\'s no runner "nope"; use claude-code' });
    expect(await run(["config", "colour", "red"])).toEqual({ code: 2, output: 'unknown setting "colour"; there\'s default-runner or library' });
    write("config/config.yaml", "defaultRunner: claude-code\ncolour: red\n");
    expect(await run(["config"])).toMatchObject({ code: 2, output: expect.stringContaining("has a setting telos doesn't know: colour") });
    expect(await run(args, { cwd: at("goals") })).toMatchObject({ code: 2, output: expect.stringContaining("has a setting telos doesn't know: colour") });
  });
});

describe("the library", () => {
  beforeEach(() => {
    write("lib/loops/build-it.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - { id: build, agent: coder, prompt: Build it. }\n");
    write("lib/agents/engineer.yaml", "apiVersion: goals/v1alpha1\nkind: Agent\nmodel: haiku\ntools: [read, edit]\nskills: [house-style]\ninstructions: You code.\n");
    write("lib/skills/house-style/SKILL.md", "---\nname: house-style\ndescription: How we write.\n---\nShort lines.\n");
    write("shared/agents.yaml", "apiVersion: goals/v1alpha1\nkind: Agents\nrunner: claude-code\nagents:\n  coder: { from: engineer }\n");
    write("project.yaml", "apiVersion: goals/v1alpha1\nkind: Project\nworkspace: { path: ./app, isolation: worktree, base: main }\nguardrails: { maxRounds: 2, maxTokens: 1000, maxMinutes: 5 }\n");
    write("goals/login.md", "Limit logins.\n");
  });
  const args = ["build", "login", "--project", "../project.yaml", "--agents", "../shared/agents.yaml", "--loop", "build-it", "--objective", "login.md"];

  it("is set with telos config, and gives loops and agents by name", async () => {
    expect(await run(["config", "library", "lib"])).toEqual({ code: 0, output: `Library: ${at("lib")}, saved in ${at("config/config.yaml")}` });
    expect(readFileSync(at("config/config.yaml"), "utf8")).toBe(`library: ${at("lib")}\n`);
    const built = await run(args, { cwd: at("goals") });
    expect(built.code, built.output).toBe(0);
    const goal = readFileSync(at("goals/login.yaml"), "utf8");
    expect(goal).toContain("# Built from project.yaml, agents.yaml, engineer.yaml, build-it.yaml, login.md.");
    // The library's skills are named for its folder, as the engine names a plugin.
    expect(goal).toContain("    skills:\n      - lib:house-style\n");
    expect(goal).toContain(`plugins:\n  - ${at("lib")}\n`);
    // And the engine finds the skill there.
    const checked = await run(["check", "login.yaml"], { cwd: at("goals") });
    expect(checked.code, checked.output).toBe(0);
  });

  it("is ~/.telos/library unless set, and says when a name isn't in it", async () => {
    expect(await run(args, { cwd: at("goals") })).toMatchObject({
      code: 2,
      output: expect.stringContaining(`the library has no loop "build-it" (no ${path.join(at("config/library"), "loops", "build-it.yaml")})`),
    });
    write("config/config.yaml", "library: lib\n");
    expect(await run(["config"])).toMatchObject({ code: 2, output: expect.stringContaining("library must be a folder's absolute path") });
  });
});

it("builds a goal that's ready to run", async () => {
  write("shared/agents.yaml", "apiVersion: goals/v1alpha1\nkind: Agents\nrunner: claude-code\nagents:\n  coder: { model: haiku, tools: [read, edit], instructions: You code. }\n");
  write("shared/loop.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - { id: build, agent: coder, prompt: Build it., gates: [{ type: approval }] }\n");
  write(
    "project.yaml",
    `apiVersion: goals/v1alpha1
kind: Project
workspace: { path: ./app, isolation: worktree, base: main }
guardrails: { maxRounds: 2, maxTokens: 1000, maxMinutes: 5 }
`,
  );
  const cwd = at("goals");
  const args = ["build", "login", "--project", "../project.yaml", "--loop", "../shared/loop.yaml", "--agents", "../shared/agents.yaml"];
  write("goals/login.md", "Limit logins.\n");
  const withObjective = [...args, "--objective", "login.md"];
  expect(await run(withObjective, { cwd })).toEqual({
    code: 0,
    output: "Built login.yaml\n  Check it:  telos check login.yaml\n  Run it:    telos run login.yaml",
  });
  const ran = await run(["run", "login.yaml"], { cwd, answers: ["y"] });
  expect(ran.code, ran.output).toBe(0);
  expect(ran.output).toContain("login: Limit logins.");

  // It keeps a goal that's there, unless told otherwise.
  write("goals/login.yaml", "mine");
  expect(await run(withObjective, { cwd })).toMatchObject({ code: 2, output: expect.stringContaining("login.yaml exists already") });
  expect(readFileSync(at("goals/login.yaml"), "utf8")).toBe("mine");
  write("goals/notes.md", "From notes.\n\nMore.\n");
  expect((await run([...args, "--objective", "notes.md", "--force"], { cwd })).code).toBe(0);
  expect(readFileSync(at("goals/login.yaml"), "utf8")).toContain("objective: |-\n  From notes.\n\n  More.\n");

  // But never replaces what it's built from.
  const project = readFileSync(at("project.yaml"), "utf8");
  write("goals/notes.yaml", "An objective.");
  const overObjective = await run(["build", "notes", ...args.slice(2), "--objective", "notes.yaml", "--force"], { cwd });
  expect(overObjective).toMatchObject({ code: 2, output: expect.stringContaining("choose another name") });
  expect(readFileSync(at("goals/notes.yaml"), "utf8")).toBe("An objective.");
  const replacing = await run(["build", "project", "--project", "project.yaml", "--loop", "shared/loop.yaml", "--agents", "shared/agents.yaml", "--objective", "goals/login.md", "--force"]);
  expect(replacing).toMatchObject({ code: 2, output: expect.stringContaining("choose another name") });
  expect(readFileSync(at("project.yaml"), "utf8")).toBe(project);
});

it("explains mistakes in building", async () => {
  write("project.yaml", "apiVersion: goals/v1alpha1\nkind: Goal\n");
  write("y.md", "An objective.");
  write("loop.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps: [{ id: build, agent: coder, prompt: Build it. }]\n");
  write("agents.yaml", "apiVersion: goals/v1alpha1\nkind: Agents\nrunner: claude-code\nagents:\n  coder: { model: haiku, tools: [read], instructions: You code. }\n");
  const project = ["--project", "project.yaml", "--agents", "agents.yaml", "--loop", "loop.yaml"];
  for (const [args, message] of [
    [["build"], "give one name"],
    [["build", "x", "--agents", "agents.yaml", "--loop", "loop.yaml", "--objective", "y.md"], "which project"],
    [["build", "x", "--project", "project.yaml", "--loop", "loop.yaml", "--objective", "y.md"], "which agents"],
    [["build", "x", "--project", "project.yaml", "--agents", "agents.yaml", "--objective", "y.md"], "which loop"],
    [["build", "x", ...project], "say what you want"],
    [["build", "x", ...project, "--objective-file", "y.md"], "Unknown option"],
    [["build", "x", ...project, "--objective", "nope.md"], "nope.md  couldn't read"],
    [["build", "x", ...project, "--objective", "y.md", "--new"], "--new isn't for telos build"],
    [["run", "goals/demo.yaml", "--force"], "--force isn't for telos run"],
    [["build", "x", ...project, "--objective", "y.md"], "project.yaml:2  kind: must be Project"],
  ] as const) {
    expect(await run([...args])).toMatchObject({ code: 2, output: expect.stringContaining(message) });
  }
  expect(existsSync(at("x.yaml"))).toBe(false);
});

it("explains itself, and mistakes in the command", async () => {
  expect(await run(["--help"])).toMatchObject({ code: 0, output: expect.stringContaining("telos run <file>") });
  expect((await run([])).code).toBe(2);
  expect(await run(["fly"])).toMatchObject({ code: 2, output: expect.stringContaining('unknown command "fly"') });
  expect(await run(["run"])).toMatchObject({ code: 2, output: expect.stringContaining("give one goal file") });
  expect(await run(["run", "x.yaml", "--fast"])).toMatchObject({ code: 2, output: expect.stringContaining("--fast") });
  expect(await run(["run", "x.yaml"])).toMatchObject({ code: 2, output: expect.stringContaining("couldn't read") });
});

it("starts from another folder, through its command file", () => {
  const cli = path.join(import.meta.dirname, "..");
  const { bin } = JSON.parse(readFileSync(path.join(cli, "package.json"), "utf8"));
  const result = spawnSync(process.execPath, [path.join(cli, bin.telos), "check", "goals/demo.yaml"], { cwd: root, encoding: "utf8" });
  expect(result, result.stderr).toMatchObject({ status: 0, stderr: "", stdout: expect.stringContaining("ready to run") });
});
