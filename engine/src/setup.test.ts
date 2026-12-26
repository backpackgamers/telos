import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeRunner } from "./claude/runner.ts";
import { copilotRunner } from "./copilot/runner.ts";
import type { GoalEvent } from "./events.ts";
import type { ResolvedAgent, ResolvedGoal } from "./resolve-goal.ts";
import { runGoal } from "./run-goal.ts";
import type { Runner, RunnerStatus } from "./runner.ts";
import { checkSetup, checkStart } from "./setup.ts";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-setup-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Ada");
  git("config", "user.email", "ada@example.com");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of [root, `${root}-trees`]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const fake = (file: string): [string, string] => [process.execPath, path.join(import.meta.dirname, file)];
const missing: [string] = [path.join(tmpdir(), "no-such-program")];

describe("Claude Code's status", () => {
  const status = (says: object | string) => {
    vi.stubEnv("FAKE_STATUS", typeof says === "string" ? says : JSON.stringify(says));
    return claudeRunner({ command: fake("claude/fake-claude.mjs") }).status!();
  };

  it("is installed, then signed in, then the plan", async () => {
    expect(await claudeRunner({ command: missing }).status!()).toMatchObject({ state: "not_installed", problem: expect.any(String) });
    expect(await status({ loggedIn: false, apiProvider: "firstParty" })).toMatchObject({ state: "signed_out", version: "2.1.0", problem: expect.stringContaining("claude auth login") });
    expect(await status({ loggedIn: true, email: "a@b.c", subscriptionType: "free" })).toMatchObject({ state: "no_plan", account: "a@b.c" });
    expect(await status({ loggedIn: true, email: "a@b.c", subscriptionType: "pro" })).toEqual({ state: "ready", version: "2.1.0", account: "a@b.c", plan: "pro", models: ["opus", "claude-opus-8", "claude-opus-9"], moreModels: true });
  });

  it("is unknown when it doesn't say, as an older one or a cloud provider's", async () => {
    expect(await status("error: unknown command")).toMatchObject({ state: "unknown" });
    expect(await status({ loggedIn: false, apiProvider: "bedrock" })).toMatchObject({ state: "unknown" });
  });
});

describe("Copilot's status", () => {
  const status = (answers: object) => {
    vi.stubEnv("FAKE_STATUS", JSON.stringify({ "status.get": { version: "1.0.0" }, ...answers }));
    return copilotRunner({ command: fake("copilot/fake-copilot.mjs"), configDir: root }).status!();
  };
  const signedIn = { "auth.getStatus": { isAuthenticated: true, login: "ada" }, "account.getCurrentAuth": { authInfo: { copilotUser: { copilot_plan: "business", chat_enabled: true } } } };

  it("is installed, then signed in, then the plan, with its models", async () => {
    expect(await copilotRunner({ command: missing, configDir: root }).status!()).toMatchObject({ state: "not_installed" });
    expect(await status({ "auth.getStatus": { isAuthenticated: false } })).toMatchObject({ state: "signed_out", version: "1.0.0", problem: expect.stringContaining("copilot login") });
    expect(await status({ ...signedIn, "account.getCurrentAuth": { authInfo: { copilotUser: { chat_enabled: false } } } })).toMatchObject({ state: "no_plan", account: "ada" });
    const models = [{ id: "big", policy: { state: "enabled" } }, { id: "é" }, { id: "off", policy: { state: "disabled" } }];
    expect(await status({ ...signedIn, "models.list": { models } })).toEqual({ state: "ready", version: "1.0.0", account: "ada", plan: "business", models: ["big", "é"] });
  });

  it("names the plan as people know it", async () => {
    const plan = async (copilotUser: object) => (await status({ ...signedIn, "account.getCurrentAuth": { authInfo: { copilotUser } }, "models.list": { models: [{ id: "m" }] } })).plan;
    expect(await plan({ copilot_plan: "individual", access_type_sku: "monthly_subscriber_quota" })).toBe("pro");
    expect(await plan({ copilot_plan: "individual_pro" })).toBe("pro+");
    expect(await plan({ copilot_plan: "individual", access_type_sku: "free_educational_quota" })).toBe("student");
    expect(await plan({ copilot_plan: "new_one" })).toBe("new_one");
    expect(await status({ ...signedIn, "account.getCurrentAuth": { authInfo: { copilotUser: { copilot_plan: "individual", access_type_sku: "no_access" } } } })).toMatchObject({ state: "no_plan" });
  });

  it("is unknown when it can't say", async () => {
    expect(await status({})).toMatchObject({ state: "unknown", version: "1.0.0" });
    expect(await status(signedIn)).toMatchObject({ state: "unknown", account: "ada" }); // e.g. offline
  });
});

const runner = (status?: RunnerStatus | Error) => {
  const run = vi.fn<Runner["run"]>();
  return { run, ...(status && { status: async () => (status instanceof Error ? Promise.reject(status) : status) }) };
};

describe("checkSetup", () => {
  it("needs git and any one vendor", async () => {
    const out = runner({ state: "signed_out", problem: "sign in" });
    const { runners, ok } = await checkSetup({ a: out, b: runner({ state: "ready" }), c: runner(), d: runner(new Error("boom")) });
    expect(ok).toBe(true);
    expect(runners).toMatchObject({ a: { state: "signed_out" }, b: { state: "ready" }, c: { state: "unknown" }, d: { state: "unknown", problem: expect.stringContaining("boom") } });
    expect((await checkSetup({ a: out })).ok).toBe(false);
  });
});

describe("a goal that can't run here", () => {
  const agent = (name: string): ResolvedAgent => ({ runner: name, model: "m", instructions: name, tools: { read: true, write: false, shell: false, search: false, fetch: false, skills: false }, repoInstructions: [], skills: [], offeredSkills: [] });
  const goal = (): ResolvedGoal => ({
    name: "g",
    objective: "o",
    instructions: [],
    workspace: { path: root, isolation: "worktree", branch: "goals/g", create: true, startCommit: "0" },
    agents: { coder: agent("good"), reviewer: agent("bad") },
    steps: [{ id: "s", agent: "coder", prompt: "p", gates: [{ type: "review", agent: "reviewer", prompt: "r" }] }],
    guardrails: { maxRounds: 1, maxTokens: 1, maxMinutes: 1 },
  });
  const good = () => runner({ state: "ready", account: "ada", models: ["m"] });

  it("fails before anything is run or made", async () => {
    const coder = good();
    const result = await runGoal(goal(), { worktreesDir: path.join(root, "trees"), agentRunsDir: path.join(root, "runs"), runners: { good: coder, bad: runner({ state: "signed_out", problem: "Bad isn't signed in" }) } });
    expect(result).toMatchObject({ status: "failed", message: "It can't start here:\n- Bad isn't signed in", agentRuns: 0 });
    expect(result.path).toBeUndefined();
    expect(coder.run).not.toHaveBeenCalled();
  });

  it("names a model the account doesn't have, and lets what isn't known pass", async () => {
    const small = runner({ state: "ready", account: "ada", models: ["x", "y"] });
    expect(await checkStart(goal(), { good: good(), bad: small, unused: runner({ state: "signed_out", problem: "no" }) })).toEqual({ problems: ['agents.reviewer: bad doesn\'t have the model "m" for ada. It has x, y'], warnings: [] });
    expect(await checkStart(goal(), { good: good(), bad: runner({ state: "unknown", problem: "?" }) })).toEqual({ problems: [], warnings: [] });
  });

  it("can't limit cost with a vendor that doesn't", async () => {
    const dear = { ...goal(), guardrails: { maxCostUsd: 5 } };
    const { problems } = await checkStart(dear, { good: { ...good(), limitsCost: true }, bad: good() });
    expect(problems).toEqual(["bad can't limit cost, so leave out maxCostUsd: maxTokens works with every vendor"]);
  });

  it("only warns about a model when the vendor doesn't list them all", async () => {
    const some = runner({ state: "ready", models: ["x"], moreModels: true });
    some.run.mockResolvedValue({ status: "failed", text: "", error: "no such model", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, complete: true }, denied: [] });
    git("commit", "-q", "--allow-empty", "-m", "first");
    const events: GoalEvent[] = [];
    const only = goal();
    await runGoal(
      { ...only, workspace: { ...only.workspace, startCommit: "main" } as ResolvedGoal["workspace"], agents: { coder: { ...agent("some"), model: "typo" } }, steps: [{ id: "s", agent: "coder", prompt: "p", gates: [] }] },
      { worktreesDir: path.join(path.dirname(root), `${path.basename(root)}-trees`), agentRunsDir: path.join(root, "runs"), runners: { some }, onEvent: (e) => void events.push(e) },
    );
    expect(events.filter((e) => e.type === "warning")).toEqual([expect.objectContaining({ message: expect.stringContaining('agents.coder: "typo" isn\'t one of the models some lists') })]);
    expect(some.run).toHaveBeenCalled(); // it went on
  });

  it("needs a name and email for commits, if it commits", async () => {
    vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(root, "none"));
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    git("config", "user.useConfigOnly", "true"); // no guessing from the computer's name
    git("config", "--unset", "user.email");
    const runners = { good: good(), bad: good() };
    expect(await checkStart(goal(), runners)).toMatchObject({ problems: [expect.stringContaining("git has no name and email")] });
    expect(await checkStart({ ...goal(), workspace: { path: root, isolation: "none" } as ResolvedGoal["workspace"] }, runners)).toMatchObject({ problems: [] });
  });
});
