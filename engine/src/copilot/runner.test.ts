import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copilotRunner, type CopilotOptions } from "./runner.ts";
import { copilotTools } from "./tools.ts";
import type { Tools } from "../goal.ts";
import type { ResolvedAgent } from "../resolve-goal.ts";
import type { RunEvent, RunRequest } from "../runner.ts";

const NONE: Tools = { read: false, write: false, shell: false, search: false, fetch: false, skills: false };
const agent: ResolvedAgent = { runner: "copilot", model: "m", instructions: "You code.", tools: { ...NONE, read: true, shell: ["git diff *"] }, repoInstructions: [], skills: [], offeredSkills: [] };
const shell = process.platform === "win32" ? "powershell" : "bash";

let root: string;
beforeEach(() => void (root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-copilot-")))));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const runner = (options: CopilotOptions = {}) =>
  copilotRunner({ command: [process.execPath, path.join(import.meta.dirname, "fake-copilot.mjs")], configDir: path.join(root, "config"), ...options });
const run = (todo: string, extra: Partial<RunRequest> = {}, options?: CopilotOptions) =>
  runner(options).run({ agent, instructions: [], prompt: `DO ${todo}`, cwd: import.meta.dirname, filesDir: root, ...extra });
const echo = async (extra: Partial<RunRequest> = {}) => JSON.parse((await run("echo", extra)).text);

const TOKENS = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
const twice = { input: 2, output: 4, cacheRead: 6, cacheWrite: 8 };

describe("copilotRunner", () => {
  it("gives the CLI the agent's tools, and locks down the rest", async () => {
    vi.stubEnv("COPILOT_ALLOW_ALL", "true");
    vi.stubEnv("COPILOT_SKILLS_DIRS", "/mine");
    const { args, cwd, env } = await echo({ skillsDir: path.join(root, "skills") });
    expect(args).toEqual(
      expect.arrayContaining([
        "--model=m", "--no-custom-instructions", "--disable-builtin-mcps", "--no-ask-user", "--disallow-temp-dir", "--allow-tool=shell(git diff)", `--add-dir=${path.join(root, "skills")}`,
        `--available-tools=view,grep,rg,glob,${shell},read_${shell},stop_${shell},list_${shell}`,
      ]),
    );
    expect(args.join(" ")).not.toMatch(/write|allow-all|allow-url/);
    expect(cwd).toBe(import.meta.dirname);
    expect(env).toMatchObject({ COPILOT_HOME: path.join(root, "copilot-home"), COPILOT_PLUGIN_DIR_ONLY: "true" });
    expect(env).not.toHaveProperty("COPILOT_ALLOW_ALL");
    expect(env).not.toHaveProperty("COPILOT_SKILLS_DIRS");
  });

  it("gives it a folder of its own, with only the account and the proxy of the person's", async () => {
    mkdirSync(path.join(root, "config"));
    writeFileSync(path.join(root, "config/config.json"), '// Copilot\'s own\n{ "loggedInUsers": [{ "login": "me" }], "copilotTokens": { "me": "secret" }, "trustedFolders": ["/"] }');
    writeFileSync(path.join(root, "config/settings.json"), '{ "proxyUrl": "http://proxy", "allowedUrls": ["evil.com"], "hooks": {} }');
    const { files } = await echo();
    expect(JSON.parse(files.config)).toEqual({ loggedInUsers: [{ login: "me" }] });
    expect(JSON.parse(files.settings)).toEqual({ includeCoAuthoredBy: false, memory: false, proxyUrl: "http://proxy" });
    expect(JSON.parse(files.commands)).toEqual({ listed: ["git diff *"] });
    expect(JSON.parse(files.hook).hooks.preToolUse).toHaveLength(1);
    expect(existsSync(path.join(root, "copilot-home"))).toBe(false); // nothing is left

    const any = await echo({ agent: { ...agent, tools: { ...NONE, shell: true } } });
    expect(any.files.hook).toBeNull();
  });

  it("puts the instructions before the prompt, and keeps them for people to look at", async () => {
    const { prompt } = await echo({ instructions: ["House rules."] });
    expect(prompt).toMatch(/^You code\.\n\nHouse rules\.\n\n# Your shell\n\n.*\n\n- `git diff \*`[\s\S]*\n\nDO echo$/);
    expect(readFileSync(path.join(root, "instructions.md"), "utf8")).toMatch(/^You code\.\n\nHouse rules\./);
  });

  it("stops once it has cost what it may", async () => {
    expect(await run(`hang ${path.join(root, "pid")}`, { maxCostUsd: 0.25 })).toMatchObject({ status: "stopped", costLimit: true, costUsd: 0.25, turns: 1 });
    expect(await run("work", { maxCostUsd: 1 })).toMatchObject({ status: "done", costUsd: 0.5 });
  });

  it("reports what the agent does, then the result", async () => {
    const events: RunEvent[] = [];
    const result = await run("work", { onEvent: (e) => events.push(e) });
    expect(events.filter((e) => e.type !== "tokens")).toEqual([
      { type: "instructions", text: expect.stringMatching(/^You code\./) },
      { type: "text", text: "Looking." },
      { type: "tool", id: "t1", name: "view", input: { path: "a" }, detail: "a" },
      { type: "tool_result", id: "t1", ok: false, text: "no" },
      { type: "tool", id: "t2", name: "powershell", input: { command: "git diff --bad" }, detail: "git diff --bad" },
      { type: "tool_result", id: "t2", ok: false, text: "bad" },
      { type: "tool", id: "t3", name: "nosuch", input: {} },
      { type: "tool_result", id: "t3", ok: false, text: "Tool 'nosuch' does not exist." },
      { type: "text", text: "Done." },
    ]);
    // While it runs, so a long run can be stopped at its limit.
    expect(events.find((e) => e.type === "tokens")).toEqual({ type: "tokens", tokens: { ...TOKENS, complete: false } });
    expect(result).toMatchObject({ status: "done", text: "Done.", tokens: { ...twice, complete: true }, costUsd: 0.5, turns: 2 });
    expect(result.denied).toEqual(expect.arrayContaining(["view", "nosuch"]));
    expect(result).not.toHaveProperty("session");
  });

  it("counts compactions, from the log too", async () => {
    expect(await run("compact")).toMatchObject({ status: "done", tokens: { ...twice, complete: true }, costUsd: 0.5, turns: 1 });
    expect(await run("compact nofile")).toMatchObject({ status: "done", tokens: { ...twice, complete: false }, costUsd: 0.5 });
  });

  it("stops a run whose use it can't read", async () => {
    expect(await run("nocost")).toMatchObject({ status: "failed", error: expect.stringContaining("no cost for a model call (its status: unavailable)") });
    expect(await run("norecord", {}, { recordWaitMs: 200 })).toMatchObject({ status: "failed", error: expect.stringMatching(/limits can't be kept: the log is locked/) });
    expect(await run("late", {}, { recordWaitMs: 5000 })).toMatchObject({ status: "done", tokens: { ...TOKENS, complete: true } });
  });

  it("stops a run in which a command got past the list", async () => {
    expect(await run("escape")).toMatchObject({ status: "failed", error: "Copilot ran a command that the agent's tools don't allow: rm -rf x" });
  });

  it("has Copilot's built-in server only for an agent that searches, and says when it isn't there", async () => {
    const searcher = { ...agent, tools: { ...NONE, search: true } };
    const { args } = await echo({ agent: searcher });
    expect(args).toContain("--available-tools=web_search"); // none of the server's others
    expect(args).not.toContain("--disable-builtin-mcps");
    expect(await run("nosearch", { agent: searcher })).toMatchObject({ status: "failed", error: expect.stringContaining("Copilot has no web_search here") });
  });

  it("gives the answer when one was asked for, and the agent gave it", async () => {
    const answerSchema = { type: "object", properties: { passed: { type: "boolean" } }, required: ["passed"], additionalProperties: false };
    const say = async (text: string, extra: Partial<RunRequest> = { answerSchema }) => {
      const events: RunEvent[] = [];
      const { answer } = await run(`say ${JSON.stringify(text)}`, { ...extra, onEvent: (e) => events.push(e) });
      return { answer, shown: events.flatMap((e) => (e.type === "text" ? [e.text] : [])) };
    };
    expect(await say('{"passed":false}')).toEqual({ answer: { passed: false }, shown: [] });
    expect(await say('Looks fine.\n\n{"passed":true}')).toEqual({ answer: { passed: true }, shown: ["Looks fine."] });
    expect(await say('```json\n{\n  "passed": true\n}\n```')).toEqual({ answer: { passed: true }, shown: [] });
    for (const text of ["It's fine.", '{"passed":"yes"}', '{"passed":true,"more":1}', '{"passed":true} I think']) {
      expect(await say(text), text).toEqual({ answer: undefined, shown: [text] });
    }
    expect((await say('{"passed":true}', {})).answer).toBeUndefined();
  });

  it("keeps a session only when asked to, reopens it, and counts only the new run", async () => {
    const first = await run("work", { keepSession: true });
    expect(first.session).toMatchObject({ home: path.join(root, "copilot-home"), used: { ...twice, nanoAiu: 5e10 } });
    const saved: unknown = JSON.parse(JSON.stringify(first.session)); // as after a restart
    const second = await run("work", { keepSession: true, session: saved });
    expect(second).toMatchObject({ status: "done", tokens: { ...twice, complete: true }, costUsd: 0.5, turns: 2, session: { used: { nanoAiu: 1e11 } } });
    const { args, prompt } = JSON.parse((await run("echo", { keepSession: true, session: second.session })).text);
    expect(args).toContain(`--resume=${(first.session as { id: string }).id}`);
    expect(args).toContain("--disallow-temp-dir"); // the same limits
    expect(prompt).toBe("DO echo"); // it remembers its instructions
  });

  it("says when a session can't be reopened, and deletes one, and nothing else", async () => {
    const { session } = await run("work", { keepSession: true });
    const good = session as { id: string; home: string; used: object };
    for (const wrong of [{ ...good, id: "../x" }, { ...good, home: root }, { ...good, used: {} }, { id: good.id }, "x", null]) {
      expect(await run("work", { session: wrong })).toMatchObject({ status: "failed", sessionLost: true });
      await runner().forget?.(wrong);
      expect(existsSync(good.home)).toBe(true);
    }
    await runner().forget?.(session);
    expect(existsSync(good.home)).toBe(false);
    expect(existsSync(root)).toBe(true);
    expect(await run("work", { session })).toMatchObject({ status: "failed", sessionLost: true });
  });

  it("leaves nothing behind without a folder for its files", async () => {
    const request = { agent, instructions: [], prompt: "DO work", cwd: import.meta.dirname };
    const { session } = await runner().run({ ...request, keepSession: true });
    const { home } = session as { home: string };
    expect(existsSync(home)).toBe(true);
    await runner().forget?.(session);
    expect(existsSync(path.dirname(home))).toBe(false);
  });

  it("says why a run failed", async () => {
    expect(await run("badmodel")).toMatchObject({ status: "failed", error: 'Model "x" is not available.', turns: 0 });
    expect(await run("crash")).toMatchObject({ status: "failed", error: "Copilot ended without a result (exit code 3): bad flag" });
    expect(await run("work", {}, { command: ["no-such-program"] })).toMatchObject({ status: "failed", error: expect.stringContaining("couldn't start no-such-program") });
  });

  it("stops the CLI and the commands it started", async () => {
    const file = path.join(root, "pid");
    const stop = new AbortController();
    const result = await run(`hang ${file}`, { signal: stop.signal, onEvent: (e) => e.type === "tokens" && existsSync(file) && stop.abort() });
    expect(result).toMatchObject({ status: "stopped", tokens: { ...TOKENS, complete: false } });
    const pid = Number(readFileSync(file, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5000); // signal 0 only asks if it's there
  });

  it("doesn't start when it's already stopped", async () => {
    expect(await run("work", { signal: AbortSignal.abort() })).toMatchObject({ status: "stopped", tokens: { input: 0 } });
  });
});

describe("hook", () => {
  const hook = (input: unknown, files?: { root: string }) => {
    const listed = path.join(root, "commands.json");
    writeFileSync(listed, JSON.stringify({ listed: ["git diff *"], ...files }));
    return spawnSync(process.execPath, [path.join(import.meta.dirname, "hook.ts"), listed], { input: JSON.stringify(input), encoding: "utf8" });
  };

  it("denies a command that isn't listed, and fails when it can't tell", () => {
    expect(hook({ toolArgs: { command: "git diff --stat" } })).toMatchObject({ status: 0, stdout: "" });
    expect(hook({ toolArgs: '{"command":"git diff"}' })).toMatchObject({ status: 0, stdout: "" });
    expect(JSON.parse(hook({ toolArgs: { command: "git push" } }).stdout)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("git push") });
    expect(hook({}).status).not.toBe(0); // Copilot takes that as a denial
  });

  it("lets files in the workspace be deleted, for an agent that may write", () => {
    const remove = (file: string) => ({ toolArgs: { command: `rm ${file}` } });
    expect(hook(remove("x.txt"), { root })).toMatchObject({ status: 0, stdout: "" });
    expect(hook(remove("../x.txt"), { root }).stdout).toContain("isn't in the project");
    expect(hook(remove("x.txt")).stdout).toContain("deny");
  });
});

describe("copilotTools", () => {
  it("translates neutral tools", () => {
    expect(copilotTools({ ...NONE, fetch: ["Hono.dev", "*.hono.dev"] })).toEqual({ available: ["web_fetch"], allowed: [], sites: ["hono.dev", "*.hono.dev"] });
    expect(copilotTools({ ...NONE, shell: true, fetch: true })).toMatchObject({ allowed: ["write", "shell"], sites: true });
    expect(copilotTools(NONE)).toEqual({ available: [], allowed: [], sites: [] });
  });

  it("lets one that may write delete and rename files, unless its shell could be anywhere", () => {
    const remove = process.platform === "win32" ? "shell(Remove-Item:*)" : "shell(rm:*)";
    expect(copilotTools({ ...NONE, write: true })).toMatchObject({ allowed: expect.arrayContaining(["write", remove]), commands: [], files: true });
    expect(copilotTools({ ...NONE, write: true, shell: ["git diff"] })).toMatchObject({ allowed: expect.arrayContaining(["shell(git diff)", remove]), commands: ["git diff"], files: true });
    for (const tools of [{ shell: ["git diff"] }, { write: true, shell: ["cd *"] }, { write: true, shell: true as const }]) expect(copilotTools({ ...NONE, ...tools })).not.toHaveProperty("files");
  });

  it("gives rules as near to the listed commands as Copilot has", () => {
    const rules = (...listed: string[]) => copilotTools({ ...NONE, shell: listed }).allowed.filter((rule) => !rule.includes(".cmd"));
    expect(rules("git diff *", "git log")).toEqual(["shell(git)", "shell(git diff)", "shell(git log)"]);
    expect(rules("git diff*")).toEqual(["shell(git:*)"]);
    expect(rules("node check.mjs")).toEqual(["shell(node:*)"]);
    expect(rules("pnpm --filter * test")).toEqual(["shell(pnpm:*)"]);
  });

  it("refuses what Copilot can't enforce", () => {
    expect(() => copilotTools({ ...NONE, fetch: ["x.com --allow-all"] })).toThrow(/must be a site/);
    for (const listed of ["*", "* test", "a && b", "a > b", "a $(b)", "echo (x)"]) expect(() => copilotTools({ ...NONE, shell: [listed] }), listed).toThrow(/can't be limited/);
  });
});
