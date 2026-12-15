import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Gate, Step } from "./goal.ts";
import type { ResolvedAgent, ResolvedGoal } from "./resolve-goal.ts";
import { runGoal, type ApprovalRequest, type GoalEvent, type RunGoalOptions } from "./run-goal.ts";
import type { Runner, RunRequest, RunResult } from "./runner.ts";

let root: string;
const app = () => path.join(root, "app");
const worktrees = () => path.join(root, "worktrees");
const git = (...args: string[]) => execFileSync("git", args, { cwd: app(), encoding: "utf8", stdio: "pipe" }).trim();
const log = () => git("log", "--format=%s", "main..goals/g").split("\n").filter(Boolean).reverse();

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "goals-run-")));
  mkdirSync(app());
  writeFileSync(path.join(app(), "a.txt"), "a");
  writeFileSync(path.join(app(), ".gitignore"), "ignored.txt\n");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

type Act = (request: RunRequest, n: number) => Partial<RunResult> | void | Promise<Partial<RunResult> | void>;

/** Agents that do what the test says. Keeps every request, by agent. */
function fakeRunner(acts: Record<string, Act>) {
  const requests: { name: string; request: RunRequest }[] = [];
  const runner: Runner = {
    async run(request) {
      const name = request.agent.instructions;
      requests.push({ name, request });
      const n = requests.filter((r) => r.name === name).length;
      const extra = (await acts[name]?.(request, n)) ?? {};
      return { status: "done", text: `${name} ${n}`, tokens: { input: 1, output: 1, cacheRead: 100, cacheWrite: 1, complete: true }, denied: [], ...extra };
    },
  };
  return { runner, requests };
}
const write = (request: RunRequest, file: string, text: string) => writeFileSync(path.join(request.cwd, file), text);
const pass = { answer: { passed: true, findings: "" } };
const fail = (findings: string) => ({ answer: { passed: false, findings } });
const review: Gate = { type: "review", agent: "reviewer", prompt: "Review it." };
const approval: Gate = { type: "approval" };
const check = (script: string): Gate => ({ type: "check", command: `node -e "${script}"` });

function goal(steps: Partial<Step>[], changes: Partial<ResolvedGoal> = {}): ResolvedGoal {
  const agent = (name: string): ResolvedAgent => ({ runner: "fake", model: "m", instructions: name, tools: { terms: "vendor", allow: [] }, skills: [] });
  return {
    name: "g",
    objective: "The objective.",
    instructions: ["House rules."],
    workspace: { path: app(), isolation: "worktree", branch: "goals/g", create: true, startCommit: git("rev-parse", "main") },
    agents: { coder: agent("coder"), reviewer: agent("reviewer") },
    steps: steps.map((s, i) => ({ id: `s${i + 1}`, agent: "coder", prompt: "Do it.", gates: [], ...s })),
    guardrails: { maxRounds: 3, maxTokens: 1000, maxMinutes: 5 },
    ...changes,
  };
}

async function run(g: ResolvedGoal, acts: Record<string, Act>, options: RunGoalOptions = {}) {
  const { runner, requests } = fakeRunner(acts);
  const events: GoalEvent[] = [];
  const result = await runGoal(g, { worktreesDir: worktrees(), runners: { fake: runner }, onEvent: (e) => events.push(e), ...options });
  return { result, requests, events };
}

describe("one worktree for the whole goal", () => {
  it("is used by every step, round and gate, and kept at the end", async () => {
    const steps = [{ gates: [check("require('fs').accessSync('1.txt')"), review] }, { gates: [review] }];
    const { result, requests } = await run(goal(steps), {
      coder: (r, n) => {
        if (n > 1) expect(readFileSync(path.join(r.cwd, `${n - 1}.txt`), "utf8")).toBe("x"); // the last run's work
        write(r, `${n}.txt`, "x");
        write(r, "ignored.txt", "installed"); // e.g. node_modules
      },
      reviewer: (r, n) => {
        expect(existsSync(path.join(r.cwd, "ignored.txt"))).toBe(true);
        return n === 1 ? fail("Not yet.") : pass;
      },
    });
    const folder = path.join(worktrees(), "app-goals-g");
    expect(result).toMatchObject({ status: "passed", path: folder, branch: "goals/g", tokens: { input: 6, cacheRead: 600 } });
    expect(requests.map((r) => r.name)).toEqual(["coder", "reviewer", "coder", "reviewer", "coder", "reviewer"]);
    expect(new Set(requests.map((r) => r.request.cwd))).toEqual(new Set([folder]));
    expect(existsSync(folder)).toBe(true);
    expect(log()).toEqual(["g: s1, round 1", "g: s1, round 2", "g: s2, round 1"]);
    expect(git("status", "--porcelain")).toBe(""); // the repo's own folder is untouched
  });

  it("is gone on in by a later goal on the same branch", async () => {
    await run(goal([{}]), { coder: (r) => write(r, "1.txt", "x") });
    const next = goal([{}], { workspace: { path: app(), isolation: "worktree", branch: "goals/g", create: false, startCommit: git("rev-parse", "goals/g") } });
    const { result } = await run(next, { coder: (r) => write(r, "2.txt", "x") });
    expect(result.status).toBe("passed");
    expect(log()).toHaveLength(2);

    writeFileSync(path.join(result.path ?? "", "mine.txt"), "x");
    expect((await run(next, {})).result).toMatchObject({ status: "failed", message: expect.stringContaining("uncommitted changes") });
  });

  it("isn't made when the branch is checked out somewhere else", async () => {
    git("switch", "-q", "-c", "goals/g");
    const g = goal([{}], { workspace: { path: app(), isolation: "worktree", branch: "goals/g", create: false, startCommit: git("rev-parse", "HEAD") } });
    expect((await run(g, {})).result).toMatchObject({ status: "failed", message: expect.stringContaining("is checked out in") });
  });

  it("runs the setup command once, first", async () => {
    const { workspace } = goal([]);
    const setup = `node -e "require('fs').appendFileSync('ignored.txt', 'x')"`;
    const { result } = await run(goal([{}, {}], { workspace: { ...workspace, setup } }), {
      coder: (r) => expect(readFileSync(path.join(r.cwd, "ignored.txt"), "utf8")).toBe("x"),
    });
    expect(result).toMatchObject({ status: "passed" });
  });

  it("stops if the setup command fails", async () => {
    const { workspace } = goal([]);
    const { result, requests } = await run(goal([{}], { workspace: { ...workspace, setup: "node -e \"console.log('no network'); process.exit(1)\"" } }), {});
    expect(result).toMatchObject({ status: "failed", message: "the setup command failed: no network\n(exit code 1)" });
    expect(requests).toEqual([]);
  });

  it("works in the folder itself without isolation, and commits nothing", async () => {
    writeFileSync(path.join(app(), "mine.txt"), "mine");
    const g = goal([{ gates: [check("require('fs').writeFileSync('report.txt', '')"), review] }], { workspace: { path: app(), isolation: "none" } });
    const { result } = await run(g, { coder: (r) => write(r, "a.txt", "b"), reviewer: () => pass }, { worktreesDir: undefined });
    expect(result).toMatchObject({ status: "passed", path: app() });
    expect(result.branch).toBeUndefined();
    expect(git("status", "--porcelain").split("\n")).toHaveLength(3);
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
  });
});

describe("gates", () => {
  it("send a failed check's output back, and skip the gates after it", async () => {
    const gate = check("console.log('a is wrong'); process.exit(require('fs').readFileSync('a.txt', 'utf8') === 'b' ? 0 : 1)");
    const { result, requests } = await run(goal([{ gates: [gate, review] }]), {
      coder: (r, n) => (n === 2 ? write(r, "a.txt", "b") : undefined),
      reviewer: () => pass,
    });
    expect(result.status).toBe("passed");
    expect(requests.map((r) => r.name)).toEqual(["coder", "coder", "reviewer"]);
    expect(requests[0]?.request.prompt).not.toContain("so far");
    expect(requests[1]?.request.prompt).toMatch(/The objective\.[^]*Do it\.[^]*The check's output[^]*a is wrong\n\(exit code 1\)/);
  });

  it("throw away what a check writes, but not what git ignores", async () => {
    const gate = check("require('fs').writeFileSync('report.txt', ''); require('fs').writeFileSync('a.txt', 'z'); require('fs').writeFileSync('ignored.txt', '')");
    const { result } = await run(goal([{ gates: [gate] }]), {});
    expect(existsSync(path.join(result.path ?? "", "report.txt"))).toBe(false);
    expect(readFileSync(path.join(result.path ?? "", "a.txt"), "utf8")).toBe("a");
    expect(existsSync(path.join(result.path ?? "", "ignored.txt"))).toBe(true);
  });

  it("tell a reviewer what the step changed in all its rounds, and its findings to the agent", async () => {
    const { requests } = await run(goal([{}, { gates: [review] }]), {
      coder: (r, n) => write(r, `${n}.txt`, "x"),
      reviewer: (_, n) => (n === 1 ? fail("2.txt:1: wrong letter") : pass),
    });
    const prompts = requests.map((r) => r.request.prompt);
    expect(prompts[3]).toContain("wrong letter");
    expect(prompts[4]).toContain("A\t2.txt\nA\t3.txt");
    expect(prompts[4]).not.toContain("1.txt\n"); // an earlier step's
  });

  it("give a reviewer the agent's reply, and the agent its own in the next round", async () => {
    const g = goal([{ gates: [review] }], { workspace: { path: app(), isolation: "none" } });
    const { result, requests } = await run(g, {
      coder: (_, n) => ({ text: n === 1 ? "8 x 9 = 71\n\nDone." : "8 x 9 = 72" }),
      reviewer: (r) => (r.prompt.includes("> 8 x 9 = 72") ? pass : fail("Count again.")),
    });
    expect(result.status).toBe("passed");
    expect(requests[1]?.request.prompt).toContain("> 8 x 9 = 71\n> \n> Done.");
    expect(requests[2]?.request.prompt).toMatch(/What you replied then\n\n> 8 x 9 = 71[^]*Count again\./);
  });

  it("don't count a review that changed the work, and undo it", async () => {
    const { result } = await run(goal([{ gates: [review] }]), {
      reviewer: (r) => {
        write(r, "a.txt", "fixed it myself");
        return pass;
      },
    });
    expect(result).toMatchObject({ status: "failed", step: "s1", message: expect.stringContaining("changed the work") });
    expect(readFileSync(path.join(result.path ?? "", "a.txt"), "utf8")).toBe("a");
  });

  it("never take a missing verdict as a pass", async () => {
    expect((await run(goal([{ gates: [review] }]), { reviewer: () => ({ answer: {} }) })).result).toMatchObject({
      status: "failed",
      message: 'the reviewer "reviewer" gave no verdict',
    });
  });

  it("wait for a person, who can send it back even in the last round, or change files", async () => {
    const asked: ApprovalRequest[] = [];
    const { result, requests } = await run(
      goal([{ gates: [approval] }], { guardrails: { maxRounds: 1, maxTokens: 1000, maxMinutes: 5 } }),
      { coder: (r, n) => write(r, `${n}.txt`, "x") },
      {
        approve: async (request) => {
          asked.push(request);
          if (asked.length === 1) return { approved: false, feedback: "Shorter." };
          writeFileSync(path.join(request.path, "mine.txt"), "x");
          return { approved: true };
        },
      },
    );
    expect(result.status).toBe("passed");
    expect(asked.map(({ round, summary, changes }) => ({ round, summary, changes }))).toEqual([
      { round: 1, summary: "coder 1", changes: ["A\t1.txt"] },
      { round: 2, summary: "coder 2", changes: ["A\t1.txt", "A\t2.txt"] },
    ]);
    expect(requests[1]?.request.prompt).toContain("## A person's feedback\n\nShorter.");
    expect(log().at(-1)).toBe("g: s1, round 2, changed during approval");
  });
});

describe("questions", () => {
  const ask = (question: string) => ({ answer: { reply: "Half done.", question } });
  const done = { answer: { reply: "Done.", question: "" } };

  it("are answered by a person, and the work goes on in the same round", async () => {
    const asked: unknown[] = [];
    const { result, requests, events } = await run(
      goal([{ gates: [review] }, {}], { guardrails: { maxRounds: 1, maxTokens: 1000, maxMinutes: 5 } }),
      {
        coder: (r, n) => (write(r, `${n}.txt`, "x"), n === 1 ? ask("Dash or underscore?") : done),
        reviewer: () => pass,
      },
      { answer: async ({ signal: _, ...request }) => (asked.push(request), "Underscore.") },
    );
    expect(result.status).toBe("passed");
    expect(asked).toEqual([{ step: "s1", round: 1, agent: "coder", question: "Dash or underscore?", path: result.path }]);
    expect(events.filter((e) => e.type === "round")).toHaveLength(2); // one per step
    expect(log()).toEqual(["g: s1, round 1 (unfinished)", "g: s1, round 1", "g: s2, round 1"]);

    const [first, second, reviewer, nextStep] = requests.map((r) => r.request.prompt);
    expect(first).not.toContain("Decided by a person");
    expect(second).toMatch(/> Dash or underscore\?\n\nThe answer: Underscore\.[^]*stopped partway/);
    expect(reviewer).toContain("The answer: Underscore."); // or it might reject it
    expect(reviewer).toContain("> Done.");
    expect(nextStep).not.toContain("Underscore"); // steps don't share context
  });

  it("stay for the step's later rounds", async () => {
    const { requests } = await run(
      goal([{ gates: [review] }]),
      { coder: (_, n) => (n === 1 ? ask("Which?") : done), reviewer: (_, n) => (n === 1 ? fail("No.") : pass) },
      { answer: async () => "This." },
    );
    expect(requests.map((r) => r.name)).toEqual(["coder", "coder", "reviewer", "coder", "reviewer"]);
    expect(requests[3]?.request.prompt).toContain("The answer: This.");
    expect(requests[3]?.request.prompt).not.toContain("stopped partway");
  });

  it("can come from a reviewer, who then judges without new work", async () => {
    const { result, requests } = await run(
      goal([{ gates: [review] }]),
      { reviewer: (_, n) => (n === 1 ? { answer: { passed: false, findings: "", question: "Is it urgent?" } } : pass) },
      { answer: async () => " " },
    );
    expect(result.status).toBe("passed");
    expect(requests.map((r) => r.name)).toEqual(["coder", "reviewer", "reviewer"]);
    expect(requests[2]?.request.prompt).toContain("The answer: (No answer. Use your own judgment.)");
  });

  it("end the goal as needs_input when there's nobody to ask, and so does an approval", async () => {
    expect((await run(goal([{}]), { coder: () => ask("Which?") })).result).toMatchObject({
      status: "needs_input",
      step: "s1",
      message: '"coder" asks:\nWhich?',
    });
    const workspace = { path: app(), isolation: "none" } as const;
    expect((await run(goal([{ gates: [approval] }], { workspace }), {})).result).toMatchObject({ status: "needs_input", summary: "coder 1" });
  });
});

describe("ending early", () => {
  it("after the last round, with the last findings", async () => {
    const { result, requests } = await run(goal([{ gates: [review] }, {}], { guardrails: { maxRounds: 2, maxTokens: 1000, maxMinutes: 5 } }), { reviewer: () => fail("Still wrong.") });
    expect(result).toMatchObject({ status: "limit", limit: "rounds", step: "s1", summary: "coder 2", message: expect.stringContaining("Still wrong.") });
    expect(requests).toHaveLength(4);
  });

  it("at the token limit between runs, without counting cache reads", async () => {
    const { result } = await run(goal([{}, {}, {}], { guardrails: { maxRounds: 3, maxTokens: 6, maxMinutes: 5 } }), {});
    expect(result).toMatchObject({ status: "limit", limit: "tokens", step: "s3" });
  });

  it("at the token limit during a run, keeping its unfinished work", async () => {
    const tokens = { input: 900, output: 200, cacheRead: 0, cacheWrite: 0, complete: false };
    const { result } = await run(goal([{}]), {
      coder: (r) => {
        write(r, "half.txt", "x");
        r.onEvent?.({ type: "tokens", tokens });
        expect(r.signal?.aborted).toBe(true);
        return { status: "stopped", tokens };
      },
    });
    expect(result).toMatchObject({ status: "limit", limit: "tokens", step: "s1", tokens: { input: 900 } });
    expect(log()).toEqual(["g: s1, round 1 (unfinished)"]);
  });

  it("at a limit during a review, even if it changed the work", async () => {
    const tokens = { input: 2000, output: 0, cacheRead: 0, cacheWrite: 0, complete: false };
    const { result } = await run(goal([{ gates: [review] }]), {
      reviewer: (r) => {
        write(r, "a.txt", "half");
        r.onEvent?.({ type: "tokens", tokens });
        return { status: "stopped", tokens };
      },
    });
    expect(result).toMatchObject({ status: "limit", limit: "tokens" });
    expect(readFileSync(path.join(result.path ?? "", "a.txt"), "utf8")).toBe("a");
  });

  it("when it's stopped just as it starts waiting for a person", async () => {
    const stop = new AbortController();
    const { result } = await run(goal([{ gates: [approval] }]), {}, {
      signal: stop.signal,
      approve: () => new Promise(() => {}),
      onEvent: (e) => e.type === "waiting" && stop.abort(),
    });
    expect(result.status).toBe("stopped");
  });

  it("at the time limit, which doesn't run while waiting for a person", async () => {
    const guardrails = { maxRounds: 3, maxTokens: 1000, maxMinutes: 2 / 60 };
    const approve = async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      return { approved: true } as const;
    };
    const steps = [{ gates: [approval] }, { gates: [check("setInterval(() => {}, 1000)")] }];
    const { result } = await run(goal(steps, { guardrails }), {}, { approve });
    expect(result).toMatchObject({ status: "limit", limit: "minutes", step: "s2" });
    expect(result.minutes).toBeLessThan(4 / 60);
  }, 15_000);

  it("when the caller stops it, also while waiting for a person", async () => {
    const stop = new AbortController();
    const waiting = run(goal([{ gates: [approval] }]), {}, {
      signal: stop.signal,
      approve: () => new Promise(() => {}),
      onEvent: (e) => e.type === "waiting" && setTimeout(() => stop.abort(), 10),
    });
    expect((await waiting).result).toMatchObject({ status: "stopped", step: "s1" });
    expect((await run(goal([{}]), {}, { signal: AbortSignal.abort() })).result).toMatchObject({ status: "stopped" });
  });

  it("when an agent fails, or switches branches", async () => {
    expect((await run(goal([{}]), { coder: () => ({ status: "failed", error: "overloaded" }) })).result).toMatchObject({
      status: "failed",
      message: 'the agent "coder" failed: overloaded',
    });
    const workspace = { path: app(), isolation: "worktree", branch: "goals/h", create: true, startCommit: git("rev-parse", "main") } as const;
    const { result } = await run(goal([{}], { workspace }), {
      coder: (r) => void execFileSync("git", ["switch", "-q", "-c", "elsewhere"], { cwd: r.cwd }),
    });
    expect(result).toMatchObject({ status: "failed", message: expect.stringContaining('switched from branch "goals/h" to refs/heads/elsewhere') });
  });
});

describe("the caller's mistakes", () => {
  it("throw before anything is made", async () => {
    await expect(runGoal(goal([{}]), { runners: {} })).rejects.toThrow("worktreesDir is needed");
    await expect(runGoal(goal([{}]), { worktreesDir: worktrees() })).rejects.toThrow('no runner "fake"');
    expect(existsSync(worktrees())).toBe(false);
    expect((await run(goal([{}]), {}, { worktreesDir: path.join(app(), "trees") })).result.message).toContain("outside the repo");
  });
});
