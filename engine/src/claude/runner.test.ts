import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { claudeRunner } from "./runner.ts";
import { claudeTools } from "./tools.ts";
import type { ResolvedAgent, ResolvedSkill } from "../resolve-goal.ts";
import { scratchSection } from "../prompt-parts.ts";
import type { RunEvent, RunRequest } from "../runner.ts";

const runner = claudeRunner({ command: [process.execPath, path.join(import.meta.dirname, "fake-claude.mjs")] });
const agent: ResolvedAgent = {
  runner: "claude-code",
  model: "m",
  instructions: "You code.",
  tools: { read: true, write: false, shell: ["git diff *"], search: false, fetch: false, skills: false },
  repoInstructions: [],
  skills: [],
  offeredSkills: [],
};
const scratchDir = path.join(tmpdir(), "telos-scratch-x");
const run = (prompt: string, extra: Partial<RunRequest> = {}) => runner.run({ agent, instructions: [], rules: "", prompt, cwd: import.meta.dirname, scratchDir, ...extra });

describe("claudeRunner", () => {
  it("gives the CLI the agent's tools, and locks down the rest", async () => {
    const { args, cwd } = JSON.parse((await run("echo")).text);
    expect(args).toEqual(expect.arrayContaining(["--restricted", "--strict-mcp-config", "--permission-prompts=none", "--model=m", "--tools=Read,Glob,Grep,Bash"]));
    expect(args.slice(args.indexOf("--allowedTools"))).toEqual(["--allowedTools", "Read", "Glob", "Grep", "Bash(git diff *)"]);
    expect(cwd).toBe(import.meta.dirname);
  });

  it("passes on what it may cost, and says when that's reached", async () => {
    expect(JSON.parse((await run("echo", { maxCostUsd: 0.4 })).text).args).toContain("--max-budget-usd=0.4");
    expect((await run("echo")).text).not.toContain("max-budget");
    const session = { id: "11111111-2222-4333-8444-555555555555", costUsd: 0.1 };
    const result = await run("dear", { maxCostUsd: 0.4, session });
    expect(result).toMatchObject({ status: "stopped", costLimit: true, costUsd: 0.4 });
    expect(result).not.toHaveProperty("sessionLost"); // it can go on in it
  });

  it("turns every tool off for an agent with none", async () => {
    const none: ResolvedAgent = { ...agent, tools: { read: false, write: false, shell: false, search: false, fetch: false, skills: false } };
    const { args } = JSON.parse((await run("echo", { agent: none })).text);
    expect(args).toContain("--tools=");
    expect(args).not.toContain("--allowedTools");
  });

  it("joins the agent's and the goal's instructions with its skills, and lets it read their copies", async () => {
    const offeredSkills: ResolvedSkill[] = [
      { name: "a", description: "Does A.\nUse when A.", files: { "SKILL.md": Buffer.from("Do A.") } },
      { name: "backend:b", description: "Does B.", files: { "SKILL.md": Buffer.from("Do B."), "notes.md": Buffer.from("More.") } },
    ];
    const skills: ResolvedSkill[] = [
      { name: "c", description: "Does C.", files: { "SKILL.md": Buffer.from("---\ndescription: Does C.\n---\nDo C.\n") } },
      { name: "d", description: "Does D.", files: { "SKILL.md": Buffer.from("Do D."), "ref.md": Buffer.from("More.") } },
    ];
    const skillsDir = path.join(tmpdir(), "telos-skills-x");
    const { args, instructions } = JSON.parse((await run("echo", { agent: { ...agent, skills, offeredSkills }, instructions: ["House rules."], rules: "# Its role", skillsDir })).text);
    expect(instructions).toBe(
      [
        "You code.",
        "House rules.",
        // Its own, in full, without the frontmatter.
        "# Your skills",
        "Follow these skills where they apply.",
        "## c",
        "Do C.",
        "## d",
        "Do D.",
        `Its other files are in ${path.join(skillsDir, "d")}.`,
        // The others, to read when one applies.
        "# Skills you can use",
        "These skills may help with this task. When one applies, read its SKILL.md first and follow it. A skill's other files are in the same folder.",
        `- a: Does A. Use when A.\n  ${path.join(skillsDir, "a", "SKILL.md")}\n- backend:b: Does B.\n  ${path.join(skillsDir, "backend", "b", "SKILL.md")}`,
        // Then what telos adds.
        "# Its role",
        scratchSection(scratchDir),
      ].join("\n\n"),
    );
    expect(args).toContain(`--add-dir=${skillsDir}`);
    expect(args).toContain(`--add-dir=${scratchDir}`);

    // Without skills: no list, and only the scratch folder.
    const none = JSON.parse((await run("echo", { instructions: ["House rules."] })).text);
    expect(none.instructions).toBe(`You code.\n\nHouse rules.\n\n${scratchSection(scratchDir)}`);
    expect(none.args.filter((arg: string) => arg.startsWith("--add-dir"))).toEqual([`--add-dir=${scratchDir}`]);
  });

  it("writes its instructions in the folder it's given, and leaves them there", async () => {
    const filesDir = mkdtempSync(path.join(tmpdir(), "telos-files-"));
    try {
      const { args } = JSON.parse((await run("echo", { instructions: ["House rules."], filesDir })).text);
      expect(args).toContain(`--append-system-prompt-file=${path.join(filesDir, "instructions.md")}`);
      expect(readFileSync(path.join(filesDir, "instructions.md"), "utf8")).toMatch(/^You code\.\n\nHouse rules\./);
    } finally {
      rmSync(filesDir, { recursive: true, force: true });
    }
  });

  it("reports what the agent does, then the result", async () => {
    const events: RunEvent[] = [];
    const result = await run("work", { onEvent: (e) => events.push(e) });
    expect(events.filter((e) => e.type !== "tokens")).toEqual([
      { type: "instructions", text: expect.stringMatching(/^You code\./) },
      { type: "text", text: "Looking." },
      { type: "tool", id: "t1", name: "Read", input: { file_path: "a" }, detail: "a" },
      { type: "tool_result", id: "t1", ok: false, text: "no" },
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
      costUsd: 0.25,
      turns: 2,
      denied: ["Write"],
    });
  });

  it("says which tools the agent tried without having them", async () => {
    const none: ResolvedAgent = { ...agent, tools: { read: false, write: false, shell: false, search: false, fetch: false, skills: false } };
    expect((await run("work", { agent: none })).denied).toEqual(["Write", "Read"]);
  });

  it("gives the answer when one was asked for, and the agent gave it", async () => {
    const events: RunEvent[] = [];
    const result = await run("answer", { answerSchema: {}, onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({ status: "done", answer: { passed: false } });
    expect(events.map((e) => e.type)).toEqual(["instructions"]); // how the CLI takes the answer isn't something the agent did
    expect(await run("work", { answerSchema: {} })).not.toHaveProperty("answer");
    expect(await run("answer")).not.toHaveProperty("answer");
  });

  it("keeps a session only when asked to, and reopens it", async () => {
    expect(await run("work")).not.toHaveProperty("session");
    expect(JSON.parse((await run("echo")).text).args).toContain("--no-session-persistence");

    const { session, costUsd } = await run("work", { keepSession: true });
    expect(costUsd).toBe(0.25);
    const { args } = JSON.parse((await run("echo", { keepSession: true, session })).text);
    expect(args).not.toContain("--no-session-persistence");
    expect(args).toContain("--resume=11111111-2222-4333-8444-555555555555");
    expect(args).toEqual(expect.arrayContaining(["--restricted", "--tools=Read,Glob,Grep,Bash"])); // the same limits

    // Claude Code gives the session's cost so far, and a run's is only its own.
    const id = (session as { id: string }).id;
    expect(await run("work", { keepSession: true, session: { id, costUsd: 0.2 } })).toMatchObject({ costUsd: expect.closeTo(0.05), session: { id, costUsd: 0.25 } });
  });

  it("says when a session can't be reopened, but not for other failures", async () => {
    const session = { id: "11111111-2222-4333-8444-555555555555", costUsd: 0 };
    expect(await run("lost", { session })).toMatchObject({ status: "failed", sessionLost: true });
    expect(await run("work", { session: { id: "../x", costUsd: 0 } })).toMatchObject({ status: "failed", sessionLost: true });
    expect(await run("lost")).not.toHaveProperty("sessionLost");
    expect(await run("work", { session })).not.toHaveProperty("sessionLost");
  });

  it("deletes a session, and nothing else", async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "telos-config-"));
    const id = "11111111-2222-4333-8444-555555555555";
    const add = (file: string) => {
      mkdirSync(path.dirname(path.join(configDir, file)), { recursive: true });
      writeFileSync(path.join(configDir, file), "x");
    };
    for (const file of [`projects/a/${id}.jsonl`, `projects/a/${id}/tool-results/1.txt`, `projects/b/${id}.jsonl`, "projects/b/other.jsonl", "keep.jsonl"]) add(file);
    const { forget } = claudeRunner({ configDir });
    await forget?.({ id: "../../keep", costUsd: 0 });
    await forget?.({ id, costUsd: 0 });
    expect(["projects/a", `projects/b/${id}.jsonl`, "projects/b/other.jsonl", "keep.jsonl"].map((f) => existsSync(path.join(configDir, f)))).toEqual([false, false, true, true]);
    await claudeRunner({ configDir: path.join(configDir, "none") }).forget?.({ id, costUsd: 0 });
    rmSync(configDir, { recursive: true });
  });

  it("says why a run failed", async () => {
    expect(await run("api error")).toMatchObject({ status: "failed", error: "overloaded" });
    expect(await run("crash")).toMatchObject({ status: "failed", error: "Claude Code ended without a result (exit code 3): bad flag" });
    const missing = claudeRunner({ command: ["no-such-program"] }).run({ agent, instructions: [], rules: "", prompt: "", cwd: import.meta.dirname, scratchDir });
    expect(await missing).toMatchObject({ status: "failed", error: expect.stringContaining("couldn't start no-such-program") });
  });

  it("stops the CLI and the commands it started", async () => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "telos-stop-")));
    const file = path.join(folder, "pid");
    const stop = new AbortController();
    const result = await run(`hang ${file}`, { signal: stop.signal, onEvent: (e) => e.type !== "instructions" && stop.abort() });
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

describe("shell-hook", () => {
  const decide = (command: string, ...listed: string[]) => {
    const cwd = import.meta.dirname;
    const { stdout } = spawnSync(process.execPath, [path.join(cwd, "shell-hook.ts"), Buffer.from(JSON.stringify({ root: cwd, scratch: scratchDir, listed })).toString("base64url")], { input: JSON.stringify({ cwd, tool_input: { command } }), encoding: "utf8" });
    return stdout ? JSON.parse(stdout).hookSpecificOutput.permissionDecision : undefined;
  };

  it("allows files in the workspace and the scratch folder to be deleted and renamed, and leaves the rest to Claude Code", () => {
    expect(decide("rm not-there.ts", "git diff*")).toBe("allow");
    expect(decide("rm ../not-there.ts", "git diff*")).toBe("deny");
    mkdirSync(scratchDir, { recursive: true });
    expect(decide(`rm "${path.join(scratchDir, "not-there.ts").replaceAll("\\", "/")}"`, "git diff*")).toBe("allow");
    expect(decide("rm not-there.ts && git push", "git diff*")).toBe("deny");
    expect(decide("git push", "git diff*")).toBeUndefined();
    expect(decide("cat runner.ts")).toBe("deny"); // it has no other use for a shell
  });
});

describe("claudeTools", () => {
  it("gives an agent that may write a shell for deleting and renaming files", () => {
    const none = { read: false, write: false, shell: false, search: false, fetch: false, skills: false };
    expect(claudeTools({ ...none, write: true })).toEqual({ available: ["Edit", "Write", "NotebookEdit", "Bash"], allowed: ["Edit", "Write", "NotebookEdit"], files: [] });
    expect(claudeTools({ ...none, write: true, shell: ["git diff*"] })).toMatchObject({ files: ["git diff*"] });
    for (const tools of [{ shell: ["git diff*"] }, { write: true, shell: true }]) expect(claudeTools({ ...none, ...tools })).not.toHaveProperty("files");
  });

  it("translates neutral tools", () => {
    expect(claudeTools({ read: false, write: true, shell: true, search: false, fetch: ["hono.dev"], skills: false })).toEqual({
      available: ["Edit", "Write", "NotebookEdit", "Bash", "WebFetch"],
      allowed: ["Edit", "Write", "NotebookEdit", "Bash", "WebFetch(domain:hono.dev)"],
      sites: ["hono.dev"],
    });
  });

  it("can search anywhere while fetching only some sites", () => {
    expect(claudeTools({ read: true, write: false, shell: false, search: true, fetch: ["hono.dev"], skills: false })).toEqual({
      available: ["Read", "Glob", "Grep", "WebSearch", "WebFetch"],
      allowed: ["Read", "Glob", "Grep", "WebSearch", "WebFetch(domain:hono.dev)"],
      sites: ["hono.dev"],
    });
    expect(claudeTools({ read: false, write: false, shell: false, search: true, fetch: false, skills: false })).toEqual({
      available: ["WebSearch"],
      allowed: ["WebSearch"],
    });
    expect(claudeTools({ read: false, write: false, shell: false, search: false, fetch: true, skills: false })).toEqual({
      available: ["WebFetch"],
      allowed: ["WebFetch"],
    });
  });

  it("refuses a site it couldn't put in a command safely", () => {
    expect(() => claudeTools({ read: false, write: false, shell: false, search: false, fetch: ['x.com" && rm'], skills: false })).toThrow(/must be a site/);
  });
});
