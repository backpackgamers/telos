import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { claudeRunner } from "./claude-runner.ts";
import { claudeTools } from "./claude-tools.ts";
import type { ResolvedAgent } from "./resolve-goal.ts";
import type { RunEvent, RunRequest } from "./runner.ts";

const runner = claudeRunner({ command: [process.execPath, path.join(import.meta.dirname, "fake-claude.mjs")] });
const agent: ResolvedAgent = {
  runner: "claude-code",
  model: "m",
  instructions: "You code.",
  tools: { terms: "neutral", allow: { read: true, edit: false, shell: ["git diff *"], web: false } },
  skills: [],
};
const run = (prompt: string, extra: Partial<RunRequest> = {}) => runner.run({ agent, instructions: [], prompt, cwd: import.meta.dirname, ...extra });

describe("claudeRunner", () => {
  it("gives the CLI the agent's tools, and locks down the rest", async () => {
    const { args, cwd } = JSON.parse((await run("echo")).text);
    expect(args).toEqual(expect.arrayContaining(["--restricted", "--strict-mcp-config", "--permission-prompts=none", "--model=m", "--tools=Read,Glob,Grep,Bash"]));
    expect(args.slice(args.indexOf("--allowedTools"))).toEqual(["--allowedTools", "Read", "Glob", "Grep", "Bash(git diff *)"]);
    expect(cwd).toBe(import.meta.dirname);
  });

  it("turns every tool off for an agent with none", async () => {
    const none: ResolvedAgent = { ...agent, tools: { terms: "vendor", allow: [] } };
    const { args } = JSON.parse((await run("echo", { agent: none })).text);
    expect(args).toContain("--tools=");
    expect(args).not.toContain("--allowedTools");
  });

  it("joins the agent's, the goal's and the skills' instructions", async () => {
    const skills = [
      { name: "a", instructions: "Do A." },
      { name: "b", instructions: "Do B.", dir: ".claude/skills/b" },
    ];
    const { instructions } = JSON.parse((await run("echo", { agent: { ...agent, skills }, instructions: ["House rules."] })).text);
    expect(instructions).toBe(
      "You code.\n\nHouse rules.\n\n# Skill: a\n\nDo A.\n\n# Skill: b\n\nThis skill's other files are in .claude/skills/b.\n\nDo B.",
    );
  });

  it("reports what the agent does, then the result", async () => {
    const events: RunEvent[] = [];
    const result = await run("work", { onEvent: (e) => events.push(e) });
    expect(events.filter((e) => e.type !== "tokens")).toEqual([
      { type: "text", text: "Looking." },
      { type: "tool", name: "Read", input: { file_path: "a" } },
      { type: "tool_result", ok: false, text: "no" },
    ]);
    // Both lines were one message, so it counts once.
    expect(events.filter((e) => e.type === "tokens").at(-1)).toEqual({
      type: "tokens",
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, complete: false },
    });
    expect(result).toEqual({
      status: "done",
      text: "Done.",
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, complete: true },
      denied: ["Write"],
    });
  });

  it("says which tools the agent tried without having them", async () => {
    const none: ResolvedAgent = { ...agent, tools: { terms: "vendor", allow: [] } };
    expect((await run("work", { agent: none })).denied).toEqual(["Write", "Read"]);
  });

  it("gives the answer when one was asked for, and the agent gave it", async () => {
    expect(await run("answer", { answerSchema: {} })).toMatchObject({ status: "done", answer: { passed: false } });
    expect(await run("work", { answerSchema: {} })).not.toHaveProperty("answer");
    expect(await run("answer")).not.toHaveProperty("answer");
  });

  it("says why a run failed", async () => {
    expect(await run("api error")).toMatchObject({ status: "failed", error: "overloaded" });
    expect(await run("crash")).toMatchObject({ status: "failed", error: "Claude Code ended without a result (exit code 3): bad flag" });
    const missing = claudeRunner({ command: ["no-such-program"] }).run({ agent, instructions: [], prompt: "", cwd: import.meta.dirname });
    expect(await missing).toMatchObject({ status: "failed", error: expect.stringContaining("couldn't start no-such-program") });
  });

  it("stops the CLI and the commands it started", async () => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "goals-stop-")));
    const file = path.join(folder, "pid");
    const stop = new AbortController();
    const result = await run(`hang ${file}`, { signal: stop.signal, onEvent: () => stop.abort() });
    expect(result).toEqual({ status: "stopped", text: "", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, complete: false }, denied: [] });
    const pid = Number(readFileSync(file, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5000); // signal 0 only asks if it's there
    rmSync(folder, { recursive: true });
  });

  it("doesn't start when it's already stopped", async () => {
    expect(await run("work", { signal: AbortSignal.abort() })).toMatchObject({ status: "stopped", tokens: { input: 0 } });
  });
});

describe("web-hook", () => {
  const exitCode = (url: unknown, ...sites: string[]) =>
    spawnSync(process.execPath, [path.join(import.meta.dirname, "web-hook.ts"), ...sites], { input: JSON.stringify({ tool_input: { url } }) }).status;

  it("lets through only the listed sites", () => {
    expect(exitCode("https://hono.dev/docs", "hono.dev")).toBe(0);
    expect(exitCode("hono.dev/docs", "hono.dev")).toBe(0);
    expect(exitCode("https://a.hono.dev", "*.hono.dev")).toBe(0);
    for (const url of ["https://docs.python.org", "https://evilhono.dev", "https://hono.dev.evil.com", "https://hono.dev@evil.com", "not a url", 5]) {
      expect(exitCode(url, "hono.dev"), String(url)).toBe(2);
    }
  });
});

describe("claudeTools", () => {
  const vendor = (...allow: string[]) => () => claudeTools({ terms: "vendor", allow });

  it("translates neutral tools", () => {
    expect(claudeTools({ terms: "neutral", allow: { read: false, edit: true, shell: true, web: ["hono.dev"] } })).toEqual({
      available: ["Edit", "Write", "NotebookEdit", "Bash", "WebFetch"],
      allowed: ["Edit", "Write", "NotebookEdit", "Bash", "WebFetch(domain:hono.dev)"],
      sites: ["hono.dev"],
    });
  });

  it("keeps an agent file's own rules, leaving out helpers", () => {
    expect(vendor("Read", "TodoWrite", "Bash(git diff *)", "Bash(git log *)")()).toEqual({
      available: ["Read", "Bash"],
      allowed: ["Read", "Bash(git diff *)", "Bash(git log *)"],
    });
  });

  it("refuses what it can't enforce", () => {
    expect(vendor("mcp__github__create_issue")).toThrow(/isn't supported/);
    expect(vendor("Agent")).toThrow(/isn't supported/);
    expect(vendor("*")).toThrow(/isn't supported/);
    expect(vendor("Read(src/**)")).toThrow(/can't be limited like that/);
    expect(vendor('WebFetch(domain:x.com" && rm)')).toThrow(/must name a site/);
  });
});
