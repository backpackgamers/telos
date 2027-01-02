import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GoalEvent } from "./events.ts";
import type { Gate, Step } from "./goal.ts";
import type { ResolvedAgent, ResolvedGoal, ResolvedSkill } from "./resolve-goal.ts";
import { summarize } from "./summarize.ts";
import type { ApprovalRequest } from "./gates/approval.ts";
import { forgetGoal, runGoal, type PersonReply, type ReplyRequest, type RunGoalOptions } from "./run-goal.ts";

/** Every test gives its own options, except where its agent runs go. */
type Options = Partial<RunGoalOptions>;
import type { Runner, RunRequest, RunResult } from "./runner.ts";
import { goalState, type GoalState } from "./state.ts";

let root: string;
const app = () => path.join(root, "app");
const worktrees = () => path.join(root, "worktrees");
const agentRunsFolder = () => path.join(root, "agent-runs");
const git = (...args: string[]) => execFileSync("git", args, { cwd: app(), encoding: "utf8", stdio: "pipe" }).trim();
const log = () => git("log", "--format=%s", "main..goals/g").split("\n").filter(Boolean).reverse();

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-run-")));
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
    limitsCost: true,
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
const pass = { answer: { reply: "", outcome: "passed" } };
const fail = (findings: string) => ({ answer: { reply: findings, outcome: "failed" } });
const review: Gate = { type: "review", agent: "reviewer", prompt: "Review it." };
const approval: Gate = { type: "approval" };
const check = (script: string): Gate => ({ type: "check", command: `node -e "${script}"` });

function goal(steps: Partial<Step>[], changes: Partial<ResolvedGoal> = {}): ResolvedGoal {
  const agent = (name: string): ResolvedAgent => ({ runner: "fake", model: "m", instructions: name, tools: { read: false, write: false, shell: false, search: false, fetch: false, skills: false }, repoInstructions: [], skills: [], offeredSkills: [] });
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

async function run(g: ResolvedGoal, acts: Record<string, Act>, options: Options = {}) {
  const { runner, requests } = fakeRunner(acts);
  const events: GoalEvent[] = [];
  const result = await runGoal(g, { worktreesDir: worktrees(), agentRunsDir: agentRunsFolder(), runners: { fake: runner }, onEvent: (e) => void events.push(e), ...options });
  return { result, requests, events };
}

/** With a vendor that can reopen sessions: it keeps them by number. */
async function runKept(g: ResolvedGoal, acts: Record<string, Act>, options: Options = {}) {
  const { runner, requests } = fakeRunner(acts);
  const kept = new Set<number>();
  let made = 0;
  const fake: Runner = {
    async run(request) {
      const result = await runner.run(request);
      if (result.sessionLost) return result;
      const session = (request.session as number | undefined) ?? ++made;
      kept.add(session);
      return { ...result, session };
    },
    forget: async (session) => void kept.delete(session as number),
  };
  const events: GoalEvent[] = [];
  const result = await runGoal(g, { worktreesDir: worktrees(), agentRunsDir: agentRunsFolder(), runners: { fake }, onEvent: (e) => void events.push(e), ...options });
  /** What each agent run went through, e.g. `4: started paused resumed finished`. */
  const agentRuns = new Map<number, string[]>();
  for (const e of events) {
    if (e.type !== "agent_started" && e.type !== "agent_paused" && e.type !== "agent_resumed" && e.type !== "agent_finished") continue;
    agentRuns.set(e.agentRun, [...(agentRuns.get(e.agentRun) ?? []), e.type.slice("agent_".length)]);
  }
  const lives = [...agentRuns.values()].map((l) => l.join(" "));
  return { result, sessions: requests.map((r) => r.request.session), prompts: requests.map((r) => r.request.prompt), kept: [...kept], lives, events };
}

it("gives each role its own rules, and only a worker with a worktree the one about commits", async () => {
  const { requests } = await run(goal([{ gates: [review] }]), { reviewer: () => pass });
  expect(requests.map((r) => r.request.rules.split("\n")[0])).toEqual(["# Working on this goal", "# Reviewing for this goal"]);
  expect(requests[0]?.request.rules).toContain("don't commit");
  const plain = await run(goal([{}], { workspace: { path: app(), isolation: "none" } }), {});
  expect(plain.requests[0]?.request.rules).not.toContain("commit");
});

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

  it("says who an agent is, when the goal names it", async () => {
    const g = goal([{}]);
    g.agents.coder = { ...g.agents.coder!, name: "software-engineer" };
    const { events } = await run(g, {});
    expect(events.find((e) => e.type === "agent_started")).toMatchObject({ agent: "coder", name: "software-engineer" });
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

describe("skills", () => {
  it("are copied fresh for each run that has them, outside the worktree, and kept", async () => {
    const skills: ResolvedSkill[] = [
      { name: "style", description: "Be neat.", files: { "SKILL.md": Buffer.from("Be neat."), "notes/more.md": Buffer.from("More.") } },
      { name: "backend:api", description: "Use REST.", files: { "SKILL.md": Buffer.from("Use REST.") } },
    ];
    const g = goal([{ gates: [review] }]);
    g.agents.coder = { ...g.agents.coder!, skills };
    const seen: { dir: string; more: string; api: boolean }[] = [];
    const { result, requests } = await run(g, {
      coder: (request) => {
        const dir = request.skillsDir!;
        seen.push({ dir, more: readFileSync(path.join(dir, "style", "notes", "more.md"), "utf8"), api: existsSync(path.join(dir, "backend", "api", "SKILL.md")) });
        // An agent that can edit can change its copy: the next run mustn't see that.
        writeFileSync(path.join(dir, "style", "notes", "more.md"), "Changed.");
        return {};
      },
      reviewer: (_, n) => (n === 1 ? fail("Again.") : pass),
    });
    expect(result.status).toBe("passed");
    expect(seen.map(({ more, api }) => ({ more, api }))).toEqual([
      { more: "More.", api: true },
      { more: "More.", api: true },
    ]);
    expect(seen[0]!.dir).not.toBe(seen[1]!.dir);
    expect(path.relative(app(), seen[0]!.dir).startsWith("..")).toBe(true);
    expect(seen.every(({ dir }) => existsSync(dir))).toBe(true); // the caller deletes them
    // The reviewer has none, so it gets no folder.
    expect(requests.filter((r) => r.name === "reviewer").map((r) => r.request.skillsDir)).toEqual([undefined, undefined]);
  });
});

describe("agent runs' folders", () => {
  it("have a scratch folder beside them, which all the goal's agents share", async () => {
    const g = goal([{ gates: [review] }]);
    const agentRunsDir = path.join(worktrees(), "runs");
    const { result, requests } = await run(
      g,
      {
        coder: (r, n) => {
          if (n === 1) writeFileSync(path.join(r.scratchDir, "mine.txt"), "x");
          return { session: "s", answer: n === 1 ? { reply: "Which?", outcome: "question" } : { reply: "Done.", outcome: "done" } };
        },
        reviewer: (r) => (expect(existsSync(path.join(r.scratchDir, "mine.txt"))).toBe(true), pass),
      },
      { agentRunsDir, answer: async () => "That one." },
    );
    expect(result.status).toBe("passed");
    const scratch = path.join(agentRunsDir, "scratch");
    expect(requests.map((r) => r.request.scratchDir)).toEqual([scratch, scratch, scratch]);
  });

  it("are kept where the caller says, numbered, with the skills' copies, and a new one after an answer in a new session", async () => {
    const skills: ResolvedSkill[] = [{ name: "style", description: "Be neat.", files: { "SKILL.md": Buffer.from("Be neat.") } }];
    const g = goal([{ gates: [review] }]);
    g.agents.coder = { ...g.agents.coder!, skills };
    const agentRunsDir = path.join(worktrees(), "runs");
    const { result, requests } = await run(
      g,
      {
        coder: (r, n) => {
          // The engine leaves the rest of the folder to the runner.
          writeFileSync(path.join(r.filesDir!, "instructions.md"), "Told.");
          return n === 1 ? { answer: { reply: "Which?", outcome: "question" } } : { answer: { reply: "Done.", outcome: "done" } };
        },
        reviewer: () => pass,
      },
      { agentRunsDir, answer: async () => "That one." },
    );
    expect(result.status).toBe("passed");
    expect(requests.map((r) => r.request.filesDir && path.relative(agentRunsDir, r.request.filesDir))).toEqual([
      "001-s1-1-work",
      "002-s1-1-work",
      "003-s1-1-review",
    ]);
    expect(requests.map((r) => r.request.skillsDir && path.relative(agentRunsDir, r.request.skillsDir))).toEqual([
      path.join("001-s1-1-work", "skills"),
      path.join("002-s1-1-work", "skills"),
      undefined,
    ]);
    // Kept, every one, for the caller to delete.
    expect(readFileSync(path.join(agentRunsDir, "001-s1-1-work", "skills", "style", "SKILL.md"), "utf8")).toBe("Be neat.");
    expect(readFileSync(path.join(agentRunsDir, "002-s1-1-work", "instructions.md"), "utf8")).toBe("Told.");
    expect(readFileSync(path.join(agentRunsDir, "003-s1-1-review", "prompt.md"), "utf8")).toBe(requests[2]!.request.prompt);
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
    expect(requests[1]?.request.prompt).toMatch(/The objective\.[^]*Do it\.[^]*What to do now\n\nA check failed\. Fix this:[^]*a is wrong\n\(exit code 1\)/);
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
    expect(requests[2]?.request.prompt).toMatch(/You finished, and said:\n\n> 8 x 9 = 71[^]*Count again\./);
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
    for (const answer of [{}, { reply: "Looks fine.", outcome: "done" }]) {
      expect((await run(goal([{ gates: [review] }]), { reviewer: () => ({ answer }) })).result).toMatchObject({
        status: "failed",
        message: 'the reviewer "reviewer" gave no verdict',
      });
    }
  });

  it("send work back as often as it takes, without limits", async () => {
    const { result, requests } = await run(goal([{ gates: [review] }], { guardrails: {} }), { reviewer: (_, n) => (n < 6 ? fail("Wrong.") : pass) });
    expect(result.status).toBe("passed");
    expect(requests.filter((r) => r.name === "coder")).toHaveLength(6);
  }, 20_000);

  it("wait for a person, who can send it back, or change files", async () => {
    const asked: ApprovalRequest[] = [];
    const { result, requests } = await run(
      goal([{ gates: [approval] }]),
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
    expect(requests[1]?.request.prompt).toMatch(/> coder 1\n\nA person replied: Shorter\.\n\n# What to do now\n\nGo on from the last thing/);
    expect(log().at(-1)).toBe("g: s1, round 2, changed during approval");
  });
});

it("tells reviewers and later rounds what a person said at an approval, but only the next round what a reviewer found", async () => {
  const { result, requests } = await run(
    goal([{ gates: [approval, review] }], { guardrails: { maxRounds: 5, maxTokens: 1000, maxMinutes: 5 } }),
    { reviewer: (_, n) => (n < 3 ? fail(`Finding ${n}.`) : pass) },
    { approve: async ({ round }) => (round === 1 ? { approved: false, feedback: "Shorter." } : { approved: true }) },
  );
  expect(result.status).toBe("passed");
  const prompts = requests.map((r) => r.request.prompt);
  expect(requests.map((r) => r.name)).toEqual(["coder", "coder", "reviewer", "coder", "reviewer", "coder", "reviewer"]);
  for (const prompt of prompts.slice(1)) expect(prompt).toMatch(/> coder 1\n\nA person replied: Shorter\./);
  expect(prompts[5]).toContain("Finding 2.");
  expect(prompts[5]).not.toContain("Finding 1.");
  expect(prompts[5]).not.toContain("> coder 2"); // only its last reply, besides the one sent back by a person
});

describe("questions", () => {
  const ask = (question: string) => ({ answer: { reply: question, outcome: "question" } });
  const done = { answer: { reply: "Done.", outcome: "done" } };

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
    expect(events.filter((e) => e.type === "round_started")).toHaveLength(2); // one per step
    expect(log()).toEqual(["g: s1, round 1 (unfinished)", "g: s1, round 1", "g: s2, round 1"]);

    const [first, second, reviewer, nextStep] = requests.map((r) => r.request.prompt);
    expect(first).not.toContain("so far");
    expect(second).toMatch(/> Dash or underscore\?\n\nA person answered: Underscore\.[^]*stopped partway/);
    expect(reviewer).toContain("A person answered: Underscore."); // or it might reject it
    expect(reviewer).toContain("> Done.");
    expect(nextStep).not.toContain("Underscore"); // steps don't share context
  });

  it("aren't taken for the agent's reply, and reach a person even when they don't say what", async () => {
    const asked: string[] = [];
    const { events } = await run(goal([{}]), { coder: (_, n) => (n < 3 ? ask(["Which?", ""][n - 1]!) : done) }, { answer: async ({ question }) => (asked.push(question), "This.") });
    expect(asked).toEqual(["Which?", "It has a question, but didn't say what."]);
    expect(events.flatMap((e) => (e.type === "agent_finished" ? [e.reply] : []))).toEqual(["", "", "Done."]);
  });

  it("stay for the step's later rounds", async () => {
    const { requests } = await run(
      goal([{ gates: [review] }]),
      { coder: (_, n) => (n === 1 ? ask("Which?") : done), reviewer: (_, n) => (n === 1 ? fail("No.") : pass) },
      { answer: async () => "This." },
    );
    expect(requests.map((r) => r.name)).toEqual(["coder", "coder", "reviewer", "coder", "reviewer"]);
    expect(requests[3]?.request.prompt).toContain("A person answered: This.");
    expect(requests[3]?.request.prompt).not.toContain("stopped partway");
  });

  it("can come from a reviewer, who then judges without new work", async () => {
    const { result, requests } = await run(
      goal([{ gates: [review] }]),
      { reviewer: (_, n) => (n === 1 ? { answer: { reply: "Is it urgent?", outcome: "question" } } : pass) },
      { answer: async () => " " },
    );
    expect(result.status).toBe("passed");
    expect(requests.map((r) => r.name)).toEqual(["coder", "reviewer", "reviewer"]);
    expect(requests[2]?.request.prompt).toContain("A person answered: (No answer. Use your own judgment.)");
  });

  describe("with a vendor that can reopen sessions", () => {
    it("go on where they were asked, for work and for reviews, and leave no session behind", async () => {
      const { result, sessions, prompts, kept, lives, events } = await runKept(
        goal([{ gates: [review] }]),
        {
          coder: async (_, n) => {
            await new Promise((resolve) => setTimeout(resolve, 60));
            return n === 1 || n === 2 ? ask(`Question ${n}?`) : done;
          },
          reviewer: (_, n) => (n === 1 ? { answer: { reply: "Urgent?", outcome: "question" } } : n === 2 ? fail("No.") : pass),
        },
        { answer: async ({ question }) => (await new Promise((resolve) => setTimeout(resolve, 2000)), `Re: ${question}`) },
      );
      expect(result.status).toBe("passed");
      //                     work, its two answers, review, its answer, then round 2 is all new
      expect(sessions).toEqual([undefined, 1, 1, undefined, 2, undefined, undefined]);
      expect(kept).toEqual([]);
      expect(prompts[1]).toContain("> Question 1?\n\nThe answer: Re: Question 1?");
      expect(prompts[1]).not.toContain("# The goal");
      expect(prompts[2]).not.toContain("Question 1"); // it remembers that one
      expect(prompts[5]).toContain("Re: Question 1?"); // a new session needs them all
      expect(lives).toEqual(["started paused resumed paused resumed finished", "started paused resumed finished", "started finished", "started finished"]);

      // An agent run's end has all its numbers, and they add up to the goal's.
      const first = events.find((e) => e.type === "agent_finished");
      expect(first).toMatchObject({ model: "m", tokens: { input: 3, output: 3, cacheRead: 300, cacheWrite: 3 } });
      expect(first?.ms).toBeGreaterThan(150); // three times 60, nearly: timers can be a bit early
      expect(first?.ms).toBeLessThan(2000); // without the waits
      const stats = summarize(events);
      expect(stats).toMatchObject({ agentRuns: 4, questions: 3, tokens: result.tokens });
      expect(result.agentRuns).toBe(4);
      expect(stats?.agentMs).toBe(events.reduce((ms, e) => ms + (e.type === "agent_finished" ? e.ms : 0), 0));
    }, 20_000);

    it("leave no session behind when the goal won't be resumed", async () => {
      let saved: GoalState | undefined;
      const { result, kept } = await runKept(goal([{}]), { coder: () => ask("Which?") }, { save: (state) => void (saved = state) });
      expect(result.status).toBe("needs_input");
      expect(kept).toEqual([1]); // to go on in
      const forgotten: unknown[] = [];
      const forgets = (forget: Runner["forget"]) => ({ fake: { run: () => Promise.reject(new Error("not run")), ...(forget && { forget }) } });
      await forgetGoal(saved!, forgets(async (session) => void forgotten.push(session)));
      expect(forgotten).toEqual([1]);
      await forgetGoal(saved!, forgets(() => Promise.reject(new Error("locked")))); // only tidying up
      await forgetGoal(saved!, forgets(undefined));
      await forgetGoal(saved!, {});
    });

    it("start a new session if theirs is gone", async () => {
      const { result, sessions, prompts, kept, lives, events } = await runKept(
        goal([{}]),
        { coder: (r, n) => (r.session !== undefined ? { status: "failed", error: "gone", sessionLost: true } : n === 1 ? ask("Which?") : done) },
        { answer: async () => "This." },
      );
      expect(result.status).toBe("passed");
      expect(sessions).toEqual([undefined, 1, undefined]);
      expect(prompts[2]).toMatch(/# The goal[^]*A person answered: This\.[^]*stopped partway/);
      expect(kept).toEqual([]);
      expect(events.flatMap((e) => (e.type === "agent_finished" ? [e.sessionLost] : []))).toEqual([true, undefined]);
      expect(lives).toEqual(["started paused resumed finished", "started finished"]);
      expect(JSON.stringify(events)).not.toContain('"session"');
    });

    it("say if files were changed meanwhile, and keep those changes, even in a review", async () => {
      const { result, prompts } = await runKept(
        goal([{ gates: [review] }]),
        { coder: (r) => write(r, "b.txt", "x"), reviewer: (_, n) => (n === 1 ? { answer: { reply: "Urgent?", outcome: "question" } } : pass) },
        { answer: async ({ path: folder }) => (writeFileSync(path.join(folder, "a.txt"), "mine"), "Yes.") },
      );
      expect(result.status).toBe("passed");
      expect(prompts[2]).toContain("were changed while you waited");
      expect(readFileSync(path.join(result.path ?? "", "a.txt"), "utf8")).toBe("mine");
      expect(log()).toEqual(["g: s1, round 1", "g: s1, round 1, changed while waiting for an answer"]);
    });

    it("keep their folder, so what they were told stays the same, even in a new program", async () => {
      const skills: ResolvedSkill[] = [{ name: "style", description: "Be neat.", files: { "SKILL.md": Buffer.from("Be neat.") } }];
      const g = goal([{ gates: [review] }]);
      g.agents.coder = { ...g.agents.coder!, skills };
      const agentRunsDir = path.join(worktrees(), "runs");
      const saved: GoalState[] = [];
      const save = (state: GoalState) => void saved.push(JSON.parse(JSON.stringify(state)));
      const coderDirs: string[] = [];
      const coder: Act = (r, n) => {
        coderDirs.push(r.skillsDir!);
        // What it changes in its copy, its session remembers: going on, it still has it.
        if (n === 1) writeFileSync(path.join(r.skillsDir!, "style", "SKILL.md"), "Mine.");
        else expect(readFileSync(path.join(r.skillsDir!, "style", "SKILL.md"), "utf8")).toBe("Mine.");
        return n === 1 ? ask("Which?") : done;
      };
      const paused = await runKept(g, { coder, reviewer: () => pass }, { agentRunsDir, save });
      expect(paused.result.status).toBe("needs_input");

      const workspace = { ...g.workspace, create: false } as ResolvedGoal["workspace"];
      const resume = saved.at(-1) as GoalState;
      const same = await runKept({ ...g, workspace, resume }, { coder: (r) => coder(r, 2), reviewer: () => pass }, { agentRunsDir, answer: async () => "This." });
      expect(same.result.status).toBe("passed");
      expect(same.lives).toEqual(["resumed finished", "started finished"]);
      expect(coderDirs[1]).toBe(coderDirs[0]);
      const first = path.join(agentRunsDir, "001-s1-1-work");
      expect(readdirSync(agentRunsDir)).toEqual(["001-s1-1-work", "002-s1-1-review", "scratch"]);
      expect(readdirSync(first).sort()).toEqual(["prompt-2.md", "prompt.md", "skills"]);
      expect(readFileSync(path.join(first, "prompt.md"), "utf8")).toBe(paused.prompts[0]);
      expect(readFileSync(path.join(first, "prompt-2.md"), "utf8")).toContain("The answer: This.");
    });

    it("start a new session if their folder is gone, since their instructions point to it", async () => {
      const saved: GoalState[] = [];
      const save = (state: GoalState) => void saved.push(JSON.parse(JSON.stringify(state)));
      const g = goal([{}]);
      const paused = await runKept(g, { coder: () => ask("Which?") }, { save });
      expect(paused.result.status).toBe("needs_input");
      // Another, left from before, so the numbering goes on after the highest.
      mkdirSync(path.join(agentRunsFolder(), "002-old-1-work"));
      rmSync(path.join(agentRunsFolder(), "001-s1-1-work"), { recursive: true });

      const workspace = { ...g.workspace, create: false } as ResolvedGoal["workspace"];
      const again = await runKept({ ...g, workspace, resume: saved.at(-1) as GoalState }, { coder: () => done }, { answer: async () => "This." });
      expect(again.result.status).toBe("passed");
      expect(again.sessions).toEqual([undefined]);
      expect(again.prompts[0]).toContain("Which?"); // a new session is told the answers
      expect(again.kept).toEqual([]);
      expect(readdirSync(agentRunsFolder())).toEqual(["002-old-1-work", "003-s1-1-work", "scratch"]);
    });

    it("keep the session while the goal waits, unless what the agent was told has changed", async () => {
      const saved: GoalState[] = [];
      const save = (state: GoalState) => void saved.push(JSON.parse(JSON.stringify(state)));
      const g = goal([{}]);
      const paused = await runKept(g, { coder: () => ask("Which?") }, { save });
      expect(paused.result.status).toBe("needs_input");
      expect(paused.kept).toEqual([1]);

      const workspace = { ...g.workspace, create: false } as ResolvedGoal["workspace"];
      const resume = saved.at(-1) as GoalState;
      const answer = async () => "This.";
      const same = await runKept({ ...g, workspace, resume }, { coder: () => done }, { answer });
      expect(same.sessions).toEqual([1]);
      expect(same.lives).toEqual(["resumed finished"]);
      expect(summarize([...paused.events, ...same.events])).toMatchObject({ agentRuns: 1, questions: 1, tokens: same.result.tokens });

      const changed = { ...g, objective: "Another.", workspace, resume };
      expect((await runKept(changed, { coder: () => done }, { answer })).sessions).toEqual([undefined]);
    });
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

describe("an interactive step", () => {
  const says = (reply: string) => ({ answer: { reply, outcome: "done" } });
  const ask = (question: string) => ({ answer: { reply: question, outcome: "question" } });
  /** A person who says these in turn, and then that it's done. Keeps what they were shown. */
  function person(...replies: string[]) {
    const seen: Omit<ReplyRequest, "signal">[] = [];
    const respond = async ({ signal: _, ...request }: ReplyRequest): Promise<PersonReply> => {
      seen.push(request);
      const reply = replies[seen.length - 1];
      return reply === undefined ? { done: true } : { done: false, reply };
    };
    return { respond, seen };
  }

  it("goes on in one session and one round until the person says it's done, and then judges without the agent", async () => {
    const { respond, seen } = person("Shorter.", "Why b?");
    const { result, sessions, prompts, lives, kept, events } = await runKept(
      goal([{ interactive: true, gates: [review] }], { guardrails: { maxRounds: 1 } }),
      { coder: (r, n) => (n < 3 && write(r, `${n}.txt`, "x"), says(`Reply ${n}.`)), reviewer: () => pass },
      { respond },
    );
    expect(result).toMatchObject({ status: "passed", summary: "Reply 3.", agentRuns: 2 });
    expect(seen).toEqual([
      { step: "s1", round: 1, agent: "coder", summary: "Reply 1.", changes: ["A\t1.txt"], path: result.path },
      { step: "s1", round: 1, agent: "coder", summary: "Reply 2.", changes: ["A\t1.txt", "A\t2.txt"], path: result.path },
      { step: "s1", round: 1, agent: "coder", summary: "Reply 3.", changes: ["A\t1.txt", "A\t2.txt"], path: result.path },
    ]);
    expect(sessions).toEqual([undefined, 1, 1, undefined]);
    expect(prompts[1]).toMatch(/^A person replied:\n\n> Shorter\.\n\nDo what they ask for/);
    expect(kept).toEqual([]);
    // The reviewer is told all of it.
    expect(prompts[3]).toMatch(/> Reply 1\.[^]*Shorter\.[^]*> Reply 2\.[^]*Why b\?[^]*> Reply 3\./);
    // Done finishes the paused agent, with all its numbers.
    expect(lives).toEqual(["started paused resumed paused resumed paused finished", "started finished"]);
    expect(events.find((e) => e.type === "agent_finished")).toMatchObject({ agent: "coder", role: "work", model: "m", status: "done", reply: "Reply 3.", tokens: { input: 3, output: 3, cacheRead: 300, cacheWrite: 3 } });
    expect(events.filter((e) => e.type === "round_started")).toHaveLength(1);
    expect(events.flatMap((e) => (e.type === "reply_given" ? [[e.done, e.reply]] : []))).toEqual([[false, "Shorter."], [false, "Why b?"], [true, ""]]);
    expect(summarize(events)).toMatchObject({ agentRuns: 2, questions: 0, tokens: { ...result.tokens, complete: true } });
  });

  it("comes back to the person when a gate sent the work back, with what it said", async () => {
    const replies: PersonReply[] = [{ done: true }, { done: false, reply: "Use a list." }, { done: true }];
    const seen: ReplyRequest[] = [];
    const { result, sessions, prompts, events } = await runKept(
      goal([{ interactive: true, gates: [review] }]),
      { coder: (_, n) => says(`Reply ${n}.`), reviewer: (_, n) => (n === 1 ? fail("No tests.") : pass) },
      { respond: async (request) => (seen.push(request), replies[seen.length - 1]!) },
    );
    expect(result.status).toBe("passed");
    expect(seen.map((r) => [r.round, r.summary, r.sentBack])).toEqual([
      [1, "Reply 1.", undefined],
      [2, "Reply 2.", { gate: "review", findings: "No tests." }],
      [2, "Reply 3.", undefined], // that was about what the person said
    ]);
    //                        work, review, the fix in a new one, the reply to it, review
    expect(sessions).toEqual([undefined, undefined, undefined, 3, undefined]);
    expect(prompts[2]).toContain("A reviewer didn't accept the work. Fix this:\n\nNo tests.");
    expect(events.filter((e) => e.type === "round_started")).toHaveLength(2);
  });

  it("keeps what the person accepted for later rounds, also when it's resumed", async () => {
    const saved: GoalState[] = [];
    const save = (state: GoalState) => void saved.push(JSON.parse(JSON.stringify(state)));
    const g = goal([{ interactive: true, gates: [review] }]);
    const acts: Record<string, Act> = { coder: (_, n) => says(n === 1 ? "The answer is 1764." : "Added a test."), reviewer: () => fail("No tests.") };
    let asked = 0;
    // Stopped once the fix is there, and waits for the person.
    const first = await runKept(g, acts, {
      save,
      respond: async () => (++asked === 1 ? { done: true } : Promise.reject(new Error("closed"))),
    });
    // The worker that fixes it is told, and then what to fix.
    expect(first.prompts[2]).toMatch(/You finished, and said:\n\n> The answer is 1764\.\n\nA person had nothing more to ask\.[^]*Fix this:\n\nNo tests\./);

    const resumed = { ...g, workspace: { ...g.workspace, create: false } as ResolvedGoal["workspace"], resume: goalState.parse(saved.at(-1)) };
    const { result, prompts } = await runKept(resumed, { reviewer: () => pass }, { respond: person().respond });
    expect(result).toMatchObject({ status: "passed", summary: "Added a test." });
    expect(prompts).toHaveLength(1); // only the reviewer
    expect(prompts[0]).toMatch(/> The answer is 1764\.\n\nA person had nothing more to ask\.\n\nThe worker finished, and said:\n\n> Added a test\.\n\nA person had nothing more to ask\./);
  });

  it("still lets the agent ask something partway", async () => {
    const { respond, seen } = person();
    const { result, lives } = await runKept(goal([{ interactive: true }]), { coder: (_, n) => (n === 1 ? ask("Which?") : says("Done.")) }, { respond, answer: async () => "This." });
    expect(result.status).toBe("passed");
    expect(seen.map((r) => r.summary)).toEqual(["Done."]);
    expect(lives).toEqual(["started paused resumed paused finished"]);
  });

  it("goes on in a new session if the vendor can't reopen them, told only once what to do", async () => {
    const { respond } = person("Shorter.", " ");
    const { result, requests, events } = await run(goal([{ interactive: true, gates: [check("process.exit(0)")] }]), { coder: (_, n) => says(`Reply ${n}.`) }, { respond });
    expect(result).toMatchObject({ status: "passed", agentRuns: 3 });
    const [, second, third] = requests.map((r) => r.request.prompt);
    expect(second).toMatch(/> Reply 1\.\n\nA person replied: Shorter\.\n\n# What to do now\n\nGo on from the last thing the person said\.$/);
    expect(third).toContain("A person replied: (Nothing. Use your own judgment.)");
    expect(events.filter((e) => e.type === "agent_finished")).toHaveLength(3); // none of them twice
  });

  it("keeps what the person changed while it waited, and tells the agent", async () => {
    let replied = false;
    const respond = async ({ path: folder }: ReplyRequest): Promise<PersonReply> => {
      if (replied) return { done: true };
      replied = true;
      writeFileSync(path.join(folder, "a.txt"), "mine");
      return { done: false, reply: "See a.txt." };
    };
    const { prompts } = await runKept(goal([{ interactive: true }]), { coder: () => says("Done.") }, { respond });
    expect(prompts[1]).toContain("were changed while you waited");
    expect(log()).toEqual(["g: s1, round 1, changed while waiting for a reply"]);
  });

  it("waits for the person again when it's resumed, who can go on in the session or be done", async () => {
    const saved: GoalState[] = [];
    const save = (state: GoalState) => void saved.push(JSON.parse(JSON.stringify(state)));
    const g = goal([{ interactive: true, gates: [review] }]);
    const acts: Record<string, Act> = { coder: (_, n) => says(`Reply ${n}.`), reviewer: () => pass };
    const paused = await runKept(g, acts, { save });
    expect(paused.result).toMatchObject({ status: "needs_input", summary: "Reply 1.", message: '"coder" finished, and needs your reply, or for you to say it\'s done' });
    expect(paused.kept).toEqual([1]);

    const resumed = { ...g, workspace: { ...g.workspace, create: false } as ResolvedGoal["workspace"], resume: goalState.parse(saved.at(-1)) };
    const on = await runKept(resumed, acts, { respond: person("More.").respond });
    expect(on.result.status).toBe("passed");
    expect(on.sessions).toEqual([1, undefined]);
    expect(on.lives).toEqual(["resumed paused finished", "started finished"]);

    // Done without the agent: only the reviewer runs.
    const done = await runKept(resumed, acts, { respond: person().respond });
    expect(done.result).toMatchObject({ status: "passed", summary: "Reply 1." });
    expect(done.lives).toEqual(["finished", "started finished"]);
    expect(done.events.filter((e) => e.type === "agent_finished")[0]).toMatchObject({ agent: "coder", reply: "Reply 1." });
    expect(summarize([...paused.events, ...done.events])).toMatchObject({ agentRuns: 2, tokens: { ...done.result.tokens, complete: true } });
  });

  it("doesn't count the wait as work", async () => {
    const respond = async (): Promise<PersonReply> => (await new Promise((resolve) => setTimeout(resolve, 1000)), { done: true });
    const { result, events } = await runKept(goal([{ interactive: true }]), { coder: () => says("Done.") }, { respond });
    const { waitingMs } = summarize(events)!;
    expect(waitingMs).toBeGreaterThan(900);
    expect(summarize(events)!.agentMs).toBeLessThan(900);
    expect(result.status).toBe("passed");
  });
});

describe("events", () => {
  const tokens = { input: 5, output: 1, cacheRead: 0, cacheWrite: 0, complete: true };

  it("tell everything that happened, in order", async () => {
    const { result, events } = await run(
      goal([{ gates: [check("console.log('testing')"), review, approval] }]),
      {
        coder: (r, n) => {
          write(r, "b.txt", String(n));
          r.onEvent?.({ type: "text", text: "Working." });
          return n === 1 ? { answer: { reply: "Which?", outcome: "question" }, tokens, costUsd: 0.1, turns: 3 } : { answer: { reply: "Done.", outcome: "done" }, tokens };
        },
        reviewer: () => pass,
      },
      { answer: async () => "This.", approve: async () => ({ approved: true }) },
    );
    expect(events.map((e) => e.type)).toEqual([
      "goal_started", "workspace_ready", "round_started",
      "agent_started", "agent", "agent_finished", "commit", "question_asked", "question_answered",
      "agent_started", "agent", "agent_finished", "commit",
      "gate_started", "command_started", "command_output", "command_finished", "gate_finished",
      "gate_started", "agent_started", "agent_finished", "gate_finished",
      "gate_started", "approval_asked", "approval_given", "gate_finished",
      "step_passed", "goal_finished",
    ]);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(new Set(events.map((e) => e.runId)).size).toBe(1);
    expect(events.every((e) => new Date(e.at).toISOString() === e.at)).toBe(true);
    expect(JSON.parse(JSON.stringify(events))).toEqual(events);

    expect(events[3]).toMatchObject({ agentRun: 4, agent: "coder", role: "work", model: "m", prompt: expect.stringContaining("Do it.") });
    expect(events[4]).toMatchObject({ agentRun: 4, event: { type: "text", text: "Working." } });
    expect(events[5]).toMatchObject({ agentRun: 4, status: "done", tokens, costUsd: 0.1, turns: 3 });
    expect(events[10]).toMatchObject({ agentRun: 10 }); // the same agent and round, but another run
    expect(events[15]).toMatchObject({ step: "s1", round: 1, text: expect.stringContaining("testing") });
    expect(events[16]).toMatchObject({ exitCode: 0 });
    expect(events[23]).toMatchObject({ summary: "Done.", changes: [expect.stringContaining("b.txt")] });
    const gates = ["check", "review", "approval"].map((gate, index) => ({ step: "s1", round: 1, gate, index }));
    expect(events.filter((e) => e.type === "gate_started")).toMatchObject(gates);
    expect(events.filter((e) => e.type === "gate_finished")).toMatchObject(gates.map((gate) => ({ ...gate, passed: true })));
    expect(events.at(-1)).toMatchObject({ status: "passed", tokens: result.tokens });
    const { agentRuns, costUsd, turns } = summarize(events)!;
    expect(result).toMatchObject({ agentRuns, costUsd, turns });

    const { input, output, cacheRead, cacheWrite } = summarize(events)!.tokens;
    expect({ input, output, cacheRead, cacheWrite }).toEqual(result.tokens);
  });

  it("show a setup command, and a goal that couldn't start", async () => {
    const workspace = { path: app(), isolation: "none", setup: 'node -e "process.exit(3)"' } as const;
    const { events } = await run(goal([{}], { workspace }), {});
    expect(events.slice(2)).toMatchObject([
      { type: "command_started", for: "setup" },
      { type: "command_finished", exitCode: 3 },
      { type: "goal_finished", status: "failed" },
    ]);
    const missing = { path: app(), isolation: "worktree", branch: "nope", create: false } as unknown as ResolvedGoal["workspace"];
    expect((await run(goal([{}], { workspace: missing }), {})).events.map((e) => e.type)).toEqual(["goal_started", "goal_finished"]);
  });

  it("don't stop the goal when the listener fails", async () => {
    const broken = [
      () => {
        throw new Error("no room");
      },
      async () => {
        throw new Error("no room");
      },
    ];
    for (const [i, onEvent] of broken.entries()) {
      const workspace = { path: app(), isolation: "none" } as const;
      const { result } = await run(goal([{ gates: [review] }], { workspace }), { reviewer: () => pass }, { onEvent });
      expect(result, String(i)).toMatchObject({ status: "passed", eventError: "no room" });
    }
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

  it("at the cost limit, giving each run what's left", async () => {
    const guardrails = { maxCostUsd: 1 };
    const between = await run(goal([{}, {}, {}], { guardrails }), { coder: () => ({ costUsd: 0.5 }) });
    expect(between.requests.map((r) => r.request.maxCostUsd)).toEqual([1, 0.5]);
    expect(between.result).toMatchObject({ status: "limit", limit: "cost", step: "s3", costUsd: 1, message: "reached the limit of $1" });
  });

  it("at the cost limit during a run, keeping its unfinished work", async () => {
    const { result } = await run(goal([{}], { guardrails: { maxCostUsd: 1 } }), {
      coder: (r) => {
        write(r, "half.txt", "x");
        return { status: "stopped", costLimit: true, costUsd: 1.1 };
      },
    });
    expect(result).toMatchObject({ status: "limit", limit: "cost", step: "s1", costUsd: 1.1 });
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
      onEvent: (e) => void (e.type === "approval_asked" && stop.abort()),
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
      onEvent: (e) => void (e.type === "approval_asked" && setTimeout(() => stop.abort(), 10)),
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
    await expect(runGoal(goal([{}]), { agentRunsDir: agentRunsFolder(), runners: {} })).rejects.toThrow("worktreesDir is needed");
    await expect(runGoal(goal([{}]), { agentRunsDir: "runs", worktreesDir: worktrees() })).rejects.toThrow("agentRunsDir is needed");
    await expect(runGoal(goal([{}]), { agentRunsDir: agentRunsFolder(), worktreesDir: worktrees() })).rejects.toThrow('no runner "fake"');
    expect(existsSync(worktrees())).toBe(false);
    expect((await run(goal([{}]), {}, { worktreesDir: path.join(app(), "trees") })).result.message).toContain("outside the repo");
  });
});
