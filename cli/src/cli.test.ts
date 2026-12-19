import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Runner, RunRequest, RunResult } from "@telos/engine";
import { telos, type Terminal } from "./cli.ts";

let root: string;
const at = (file: string) => path.join(root, file);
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
  const { code, output } = await run(["run", "goals/demo.yaml", "--new"], { answers: ["y"] });
  expect(code, output).toBe(0);
  expect(output).not.toContain("going on");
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
  const replacing = await run(["build", "project", "--project", "project.yaml", "--loop", "shared/loop.yaml", "--objective", "goals/login.md", "--force"]);
  expect(replacing).toMatchObject({ code: 2, output: expect.stringContaining("choose another name") });
  expect(readFileSync(at("project.yaml"), "utf8")).toBe(project);
});

it("explains mistakes in building", async () => {
  write("project.yaml", "apiVersion: goals/v1alpha1\nkind: Goal\n");
  write("y.md", "An objective.");
  write("loop.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps: [{ id: build, agent: coder, prompt: Build it. }]\n");
  const project = ["--project", "project.yaml", "--loop", "loop.yaml"];
  for (const [args, message] of [
    [["build"], "give one name"],
    [["build", "x", "--loop", "loop.yaml", "--objective", "y.md"], "which project"],
    [["build", "x", "--project", "project.yaml", "--objective", "y.md"], "which loop"],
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
