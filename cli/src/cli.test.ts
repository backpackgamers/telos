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
agents:
  coder:
    runner: claude-code
    model: haiku
    tools: [read, write]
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
  request.onEvent?.({ type: "tool", id: "1", name: "Write", input: {}, detail: "made.txt" });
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

it("shows what a reviewer checked when it passes the work", async () => {
  write("goals/demo.yaml", GOAL.replace("- type: approval", "- type: review\n        agent: coder\n        prompt: Review it."));
  const { code, output } = await run(["run", "goals/demo.yaml"], {
    act: (request) => ({ answer: request.prompt.includes("# The worker's work") ? { reply: "Read it all.\nCouldn't run the tests.", outcome: "passed" } : { reply: "Built it.", outcome: "done" } }),
  });
  expect(code, output).toBe(0);
  expect(output).toContain("✓ review passed\n    Read it all.\n    Couldn't run the tests.");
});

it("runs a goal, with a person sending it back once", async () => {
  const { code, output } = await run(["run", "goals/demo.yaml"], { answers: ["what?", "n", "", "Shorter.", "y"] });
  expect(code, output).toBe(0);
  expect(output).toContain("demo: Make it work.");
  expect(output).toContain("build · round 2 of 2");
  expect(output).toContain(`  coder: Write made.txt\n  coder: Built it.\n  coder finished (5,123 tokens, 5,000 of them cached)`);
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

it("says whether git and the vendors are ready, and checks a goal's before it runs", async () => {
  const run_ = async () => ({ status: "done" as const, text: "", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, complete: true }, denied: [] });
  const runners = (state: "ready" | "signed_out"): Record<string, Runner> => ({
    "claude-code": { run: run_, status: async () => (state === "ready" ? { state, version: "2.1", account: "ada@example.com", plan: "pro", models: ["haiku"] } : { state, problem: "Sign in." }) },
    other: { run: run_, status: async () => ({ state: "not_installed", problem: "Not here." }) },
  });
  const ready = await run(["doctor"], { runners: runners("ready") });
  expect(ready.output).toMatch(/^[✓✗] git  /);
  expect(ready.output).toContain("✓ claude-code  2.1 · ada@example.com · pro plan");
  expect(ready.output).toContain("✗ other        Not here.");
  const out = await run(["doctor"], { runners: runners("signed_out") });
  expect(out.code).toBe(1);

  expect((await run(["check", "goals/demo.yaml"], { runners: runners("ready") })).code).toBe(0);
  const checked = await run(["check", "goals/demo.yaml"], { runners: runners("signed_out") });
  expect(checked.code).toBe(2);
  expect(checked.output).toContain("it can't start here:\n- Sign in.");
  // A name that isn't on a list that's incomplete only warns.
  const unsure = { "claude-code": { run: run_, status: async () => ({ state: "ready" as const, models: ["opus"], moreModels: true }) } };
  const warned = await run(["check", "goals/demo.yaml"], { runners: unsure });
  expect(warned.code).toBe(0);
  expect(warned.output).toContain('! agents.coder: "haiku" isn\'t one of the models');
  // Running it says so too. Nothing was made, so it's just run again.
  const failed = await run(["run", "goals/demo.yaml"], { runners: runners("signed_out") });
  expect(failed.output).toContain("- Sign in.");
  const again = await run(["run", "goals/demo.yaml"], { answers: ["y"] });
  expect(again.code, again.output).toBe(0);
});

it("names an agent as the goal does", async () => {
  write("goals/demo.yaml", GOAL.replace("  coder:\n", "  coder:\n    name: engineer\n"));
  const checked = await run(["check", "goals/demo.yaml"]);
  expect(checked.output).toContain("build: engineer as coder (haiku) → approval\n");
  const { output } = await run(["run", "goals/demo.yaml"]);
  expect(output).toContain("  engineer: Built it.\n  engineer finished (");
});

it("checks a goal without running it", async () => {
  const { code, output } = await run(["check", "goals/demo.yaml"]);
  expect(code, output).toBe(0);
  expect(output).toContain("build: coder (haiku) → approval\n");
  expect(output).toContain("at most 2 rounds per step, ");
  expect(output).toContain("ready to run");
  expect(existsSync(at("worktrees"))).toBe(false);
});

it("runs a goal without some limits, and says so", async () => {
  write("goals/demo.yaml", GOAL.replace("  maxRounds: 2\n", ""));
  const { code, output } = await run(["run", "goals/demo.yaml"], { answers: ["n", "Shorter.", "n", "Again.", "y"] });
  expect(code, output).toBe(0);
  expect(output).toContain("  at most 1,000 uncached tokens and 5 minutes, no limit on rounds\n");
  expect(output).toContain("build · round 3\n");
  write("goals/demo.yaml", GOAL.slice(0, GOAL.indexOf("guardrails:")).replace("goals/demo", "goals/other"));
  expect((await run(["check", "goals/demo.yaml", "--workspace", "app"])).output).toContain("  no limit on rounds, tokens and minutes\n");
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
  const asking = () => ({ answer: { reply: "Dash or\u0007 underscore?", outcome: "question" } });
  const paused = await run(["run", "goals/demo.yaml"], { act: asking });
  expect(paused.code, paused.output).toBe(3);
  expect(paused.output).toContain('Waiting for you in step "build"\n  "coder" asks:\n  Dash or underscore?');
  expect(paused.output).toContain("telos resume goals/demo.yaml");

  const approving = await run(["resume", "goals/demo.yaml"], { answers: ["", "underscore", "y"] });
  expect(approving.code, approving.output).toBe(0);
  expect(approving.output).toContain("which has a question for you");
  expect(approving.output).toContain("coder needs your input:\n\n  Dash or underscore?\n\nYour answer: \nYour answer: underscore");
  expect(readFileSync(at("worktrees/app-goals-demo/made.txt"), "utf8")).toContain("A person answered: underscore");
});

it("asks for a reply each time an interactive step's agent finishes, until it's done", async () => {
  write("goals/demo.yaml", GOAL.replace("    gates:\n      - type: approval\n", "    interactive: true\n"));
  expect((await run(["check", "goals/demo.yaml"])).output).toContain("build: coder (haiku), with you\n");
  const paused = await run(["run", "goals/demo.yaml"]);
  expect(paused.code, paused.output).toBe(3);
  expect(paused.output).toContain("telos resume goals/demo.yaml");
  const { code, output } = await run(["resume", "goals/demo.yaml"], { answers: ["", "Shorter.", "Done"] });
  expect(code, output).toBe(0);
  expect(output).toContain("which waits for your reply");
  expect(output).toMatch(/coder finished, and says:\n\n  Built it\.\n\nChanged files, in .*\n  A\tmade\.txt\n\nYour reply, or "done": \nYour reply, or "done": Shorter\./);
  expect(readFileSync(at("worktrees/app-goals-demo/made.txt"), "utf8")).toContain("A person replied: Shorter.");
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
  expect(during).toEqual(["001-build-1-work", "events.jsonl", "run.json", "scratch"]); // not the agent run from before
});

it("keeps a goal's progress and its agent runs in a folder, until it passes", async () => {
  const failed = await run(["run", "goals/demo.yaml"], { answers: [], act: () => ({ status: "failed" }) });
  const [folder] = readdirSync(at("runs"));
  expect(folder).toMatch(/^demo-[0-9a-f]{12}$/);
  expect(failed.output).toContain(`  Its runs:  ${at("runs", folder!)}`);
  expect(readdirSync(at("runs", folder!))).toEqual(["001-build-1-work", "events.jsonl", "run.json", "scratch"]);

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
  expect(readdirSync(archived)).toEqual(["001-build-1-work", "002-build-1-work", "events.jsonl", "result.json", "scratch"]);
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

describe("telos changes", () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: at("app"), encoding: "utf8" });

  it("shows what a goal's branch changed, before and after it's merged", async () => {
    expect(await run(["changes", "goals/demo.yaml"])).toEqual({ code: 2, output: `There's no branch goals/demo in ${at("app")}: the goal hasn't started, or the branch was deleted.` });

    const act = (request: RunRequest) => (writeFileSync(path.join(request.cwd, "a.txt"), "b\u001b[2J\n"), writeFileSync(path.join(request.cwd, "logo.png"), Buffer.from([0, 1, 2])), coder(request));
    const ran = await run(["run", "goals/demo.yaml"], { answers: ["y"], act });
    expect(ran.output).toContain("  See it:    telos changes goals/demo.yaml\n");
    // Later work on main isn't the goal's.
    write("app/later.txt", "later");
    git("add", ".");
    git("commit", "-q", "-m", "later");

    const { code, output } = await run(["changes", "goals/demo.yaml"]);
    expect(code, output).toBe(0);
    expect(output).toMatch(/^goals\/demo: 1 commit that main doesn't have\n\n  M  a\.txt     \+1 -1\n  A  logo\.png  binary\n  A  made\.txt  \+\d+ -0\n3 files, \+\d+ -1\n\nSee the diffs:  telos changes goals\/demo\.yaml --diff$/);

    const diffs = await run(["changes", "demo.yaml", "--diff", "--workspace", "../app"], { cwd: at("goals") });
    expect(diffs.output).toContain("diff --git a/a.txt b/a.txt");
    expect(diffs.output).toContain("\n-a\n");
    expect(diffs.output).toContain("\n+b\n");
    expect(diffs.output).not.toMatch(/\u001b/);

    git("merge", "-q", "--no-edit", "goals/demo");
    expect((await run(["changes", "goals/demo.yaml"])).output).toBe("goals/demo: main has all of it, so there's nothing to show");
  });

  it("shows a goal that's partway, with what isn't committed", async () => {
    await run(["run", "goals/demo.yaml"]); // waits for an approval
    writeFileSync(at("worktrees/app-goals-demo/mine.txt"), "mine");
    git("merge", "-q", "goals/demo");
    const { output } = await run(["changes", "goals/demo.yaml"]);
    // Its progress says where it started, so what's merged still shows.
    expect(output).toContain("goals/demo: all of it is in main\n\n  A  made.txt");
    expect(output).toContain(`Not committed, in ${at("worktrees", "app-goals-demo")}:\n  mine.txt`);
  });

  it("says why there's nothing to compare", async () => {
    write("goals/demo.yaml", GOAL.replace("  base: main\n", ""));
    expect(await run(["changes", "goals/demo.yaml"])).toMatchObject({ code: 2, output: expect.stringContaining("doesn't say what that was made from") });
    write("goals/demo.yaml", GOAL.replace("isolation: worktree\n  branch: goals/demo\n  base: main", "isolation: none"));
    expect(await run(["changes", "goals/demo.yaml"])).toMatchObject({ code: 2, output: expect.stringContaining("works in the folder itself") });
    expect((await run(["check", "goals/demo.yaml", "--diff"])).output).toContain("--diff isn't for telos check");
  });
});

describe("telos merge and push", () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: at("app"), encoding: "utf8" });

  it("merges a goal that passed, once the folder is ready for it", async () => {
    const waiting = await run(["run", "goals/demo.yaml"]);
    expect(waiting.code).toBe(3);
    expect(await run(["merge", "goals/demo.yaml"])).toMatchObject({ code: 2, output: expect.stringContaining("hasn't passed") });
    expect(git("branch", "--no-merged", "main")).toContain("goals/demo");
    const passed = await run(["resume", "goals/demo.yaml"], { answers: ["y"] });
    expect(passed.output).toContain("  Merge it:  telos merge goals/demo.yaml\n  Push it:   telos push goals/demo.yaml");

    write("app/a.txt", "mine");
    expect(await run(["merge", "goals/demo.yaml"])).toMatchObject({ code: 1, output: expect.stringMatching(/^Nothing was merged in .*uncommitted changes on main.*\n  a\.txt$/) });
    git("checkout", "-q", "a.txt");

    writeFileSync(at("worktrees/app-goals-demo/mine.txt"), "mine");
    const merged = await run(["merge", "goals/demo.yaml"]);
    expect(merged.code, merged.output).toBe(0);
    expect(merged.output).toContain("Merged goals/demo into main: 1 commit. Nothing was pushed.");
    expect(merged.output).toContain("  mine.txt\nThat isn't in main.");
    expect(existsSync(at("app/made.txt"))).toBe(true);

    rmSync(at("worktrees/app-goals-demo/mine.txt"));
    const again = await run(["merge", "goals/demo.yaml"]);
    expect(again.output).toBe(`main has all of goals/demo already.\n\nClean up:\n  git -C "${at("app")}" worktree remove "${at("worktrees", "app-goals-demo")}"\n  git -C "${at("app")}" branch -d goals/demo`);
  });

  it("says which files conflict, and leaves the folder as it was", async () => {
    await run(["run", "goals/demo.yaml"], { answers: ["y"] });
    write("app/made.txt", "mine");
    git("add", ".");
    git("commit", "-q", "-m", "mine");
    expect(await run(["merge", "goals/demo.yaml"])).toMatchObject({ code: 1, output: expect.stringMatching(/conflicts.*\n  made\.txt$/) });
    expect(git("status", "--porcelain")).toBe("");
  });

  it("pushes a goal that passed", async () => {
    await run(["run", "goals/demo.yaml"]);
    expect(await run(["push", "goals/demo.yaml"])).toMatchObject({ code: 2, output: expect.stringContaining("hasn't passed") });
    await run(["resume", "goals/demo.yaml"], { answers: ["y"] });
    expect(await run(["push", "goals/demo.yaml"])).toMatchObject({ code: 1, output: expect.stringContaining("no remote to push to") });
    git("init", "-q", "--bare", at("remote.git"));
    git("remote", "add", "origin", at("remote.git"));
    expect(await run(["push", "goals/demo.yaml"])).toEqual({ code: 0, output: "Pushed goals/demo to origin." });
    expect(git("ls-remote", "--heads", "origin")).toMatch(/refs\/heads\/goals\/demo\n$/);
    expect((await run(["push", "goals/demo.yaml", "--diff"])).output).toContain("--diff isn't for telos push");
  });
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

describe("settings", () => {
  it("are shown and changed with telos config", async () => {
    expect(await run(["config"])).toEqual({ code: 0, output: `Settings in ${at("config/config.yaml")}\n  library: ${at("config")}` });
    expect(await run(["config", "library", "lib"])).toEqual({ code: 0, output: `Library: ${at("lib")}, saved in ${at("config/config.yaml")}` });
    expect(readFileSync(at("config/config.yaml"), "utf8")).toBe(`library: ${at("lib")}\n`);
    expect(await run(["config", "library", "config/config.yaml"])).toEqual({ code: 2, output: `that's a file, not a folder: ${at("config/config.yaml")}` });
    expect(await run(["config", "colour", "red"])).toEqual({ code: 2, output: 'unknown setting "colour"; there\'s library' });
    // Earlier versions saved a default runner: it's no longer used, and drops out when settings are saved.
    write("config/config.yaml", "defaultRunner: claude-code\n");
    expect((await run(["config", "library", "lib"])).code).toBe(0);
    expect(readFileSync(at("config/config.yaml"), "utf8")).toBe(`library: ${at("lib")}\n`);
    write("config/config.yaml", "colour: red\n");
    expect(await run(["config"])).toMatchObject({ code: 2, output: expect.stringContaining("has a setting telos doesn't know: colour") });
    write("config/config.yaml", "library: lib\n");
    expect(await run(["config"])).toMatchObject({ code: 2, output: expect.stringContaining("library must be a folder's absolute path") });
  });
});

describe("building from shared files", () => {
  beforeEach(() => {
    write("lib/loops/build-it.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - { id: build, agent: coder, prompt: Build it. }\n");
    write("lib/agents/coder.md", "---\napiVersion: goals/v1alpha1\nkind: Agent\nrunner: claude-code\nmodel: haiku\ntools: [read, write]\n---\nYou code.\n");
    write("team.yaml", "apiVersion: goals/v1alpha1\nkind: Team\nagents:\n  coder: ./lib/agents/coder.md\n");
    write("project.yaml", "apiVersion: goals/v1alpha1\nkind: Project\nworkspace: { path: ./app, isolation: worktree, base: main }\nguardrails: { maxRounds: 2, maxTokens: 1000, maxMinutes: 5 }\n");
    write("goals/login.md", "Limit logins.\n");
  });

  it("takes loops and agent files by path, never by name", async () => {
    const args = ["build", "login", "--project", "../project.yaml", "--team", "../team.yaml", "--loop", "../lib/loops/build-it.yaml", "--objective", "login.md"];
    const built = await run(args, { cwd: at("goals") });
    expect(built.code, built.output).toBe(0);
    expect(readFileSync(at("goals/login.yaml"), "utf8")).toContain("# Built from project.yaml, team.yaml, coder.md, build-it.yaml, login.md.");
    const checked = await run(["check", "login.yaml"], { cwd: at("goals") });
    expect(checked.code, checked.output).toBe(0);

    const byName = await run([...args.slice(0, 7), "build-it", ...args.slice(8)], { cwd: at("goals") });
    expect(byName).toMatchObject({ code: 2, output: "build-it  isn't there" });
  });

  it("takes the repo's own agents by name", async () => {
    write("app/.claude/agents/engineer.md", "---\nname: engineer\ndescription: Codes.\nmodel: haiku\ntools: Read, Edit\n---\nYou code.\n");
    execFileSync("git", ["add", "."], { cwd: at("app") });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "agent"], { cwd: at("app") });
    write("shared/team.yaml", "apiVersion: goals/v1alpha1\nkind: Team\nagents:\n  coder: engineer\n");
    const built = await run(["build", "login", "--project", "../project.yaml", "--team", "../shared/team.yaml", "--loop", "../lib/loops/build-it.yaml", "--objective", "login.md"], { cwd: at("goals") });
    expect(built.code, built.output).toBe(0);
    expect(readFileSync(at("goals/login.yaml"), "utf8")).toContain("  coder:\n    name: engineer\n    runner: claude-code\n    model: haiku\n");
  });
});

it("builds a goal that's ready to run", async () => {
  write("shared/team.yaml", "apiVersion: goals/v1alpha1\nkind: Team\nagents:\n  coder: { runner: claude-code, model: haiku, tools: [read, write], instructions: You code. }\n");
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
  const args = ["build", "login", "--project", "../project.yaml", "--loop", "../shared/loop.yaml", "--team", "../shared/team.yaml"];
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
  const replacing = await run(["build", "project", "--project", "project.yaml", "--loop", "shared/loop.yaml", "--team", "shared/team.yaml", "--objective", "goals/login.md", "--force"]);
  expect(replacing).toMatchObject({ code: 2, output: expect.stringContaining("choose another name") });
  expect(readFileSync(at("project.yaml"), "utf8")).toBe(project);
});

it("explains mistakes in building", async () => {
  write("project.yaml", "apiVersion: goals/v1alpha1\nkind: Goal\n");
  write("y.md", "An objective.");
  write("loop.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps: [{ id: build, agent: coder, prompt: Build it. }]\n");
  write("team.yaml", "apiVersion: goals/v1alpha1\nkind: Team\nagents:\n  coder: { runner: claude-code, model: haiku, tools: [read], instructions: You code. }\n");
  const project = ["--project", "project.yaml", "--team", "team.yaml", "--loop", "loop.yaml"];
  for (const [args, message] of [
    [["build"], "give one name"],
    [["build", "x", "--team", "team.yaml", "--loop", "loop.yaml", "--objective", "y.md"], "which project"],
    [["build", "x", "--project", "project.yaml", "--loop", "loop.yaml", "--objective", "y.md"], "who plays each role"],
    [["build", "x", "--project", "project.yaml", "--team", "team.yaml", "--objective", "y.md"], "which loop"],
    [["build", "x", ...project], "say what you want"],
    [["build", "x", ...project, "--objective-file", "y.md"], "Unknown option"],
    [["build", "x", ...project, "--objective", "nope.md"], "nope.md  isn't there"],
    [["build", "x", ...project, "--objective", "y.md", "--new"], "--new isn't for telos build"],
    [["run", "goals/demo.yaml", "--force"], "--force isn't for telos run"],
    [["build", "x", ...project, "--objective", "y.md"], "project.yaml:2  kind: must be Project"],
  ] as const) {
    expect(await run([...args])).toMatchObject({ code: 2, output: expect.stringContaining(message) });
  }
  expect(existsSync(at("x.yaml"))).toBe(false);
});

it("explains itself, and mistakes in the command", async () => {
  expect(await run(["--version"])).toMatchObject({ code: 0, output: expect.stringMatching(/^telos (v\d|[0-9a-f]{7}|an unknown)/) });
  expect(await run(["check", "goal.yaml", "--latest"])).toMatchObject({ code: 2, output: expect.stringContaining("--latest isn't for telos check") });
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
