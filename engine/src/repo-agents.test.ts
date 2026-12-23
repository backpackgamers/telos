import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readClaudeAgent } from "./claude-agents.ts";
import { readCopilotAgent } from "./copilot-agents.ts";
import { expandHome } from "./files.ts";
import { findRepoAgent, listRepoAgents } from "./repo-agents.ts";

/** A Claude Code agent file, with these fields. */
const claude = (fields: string, body = "You review changes.") => `---\nname: reviewer\ndescription: Reviews.\n${fields}\n---\n${body}\n`;

describe("a Claude Code agent", () => {
  it("is translated into neutral tools, its model, skills and instructions", () => {
    const text = claude("model: sonnet\ntools: Read, Grep, Glob, Bash(git diff*), Bash(pnpm test), WebFetch(domain:hono.dev), Skill\nskills: [house-style]");
    expect(readClaudeAgent(text)).toEqual({
      ok: true,
      agent: {
        model: "sonnet",
        tools: ["read", { shell: ["git diff*", "pnpm test"] }, { fetch: ["hono.dev"] }, "skills"],
        skills: ["house-style"],
        instructions: "You review changes.",
      },
    });
    // As a list too, and Read alone is read.
    expect(readClaudeAgent(claude("model: opus\ntools: [Read, Edit, Write, Bash, WebSearch, WebFetch]"))).toMatchObject({
      ok: true,
      agent: { tools: ["read", "edit", "shell", "search", "fetch"] },
    });
  });

  it.each([
    ["no tools, which is every tool", "model: sonnet", "has no tools, which in Claude Code means every tool: name its tools"],
    ["a model to inherit", "model: inherit\ntools: Read", "needs a model: there's no session for it to inherit one from"],
    ["no model", "tools: Read", "needs a model: there's no session for it to inherit one from"],
    ["a tool telos has no name for", "model: sonnet\ntools: Read, TodoWrite", "has the tool TodoWrite, which telos has no name for"],
    ["an MCP tool", "model: sonnet\ntools: mcp__github__create_issue", "has the tool mcp__github__create_issue, which telos has no name for"],
    ["a rule it can't enforce", "model: sonnet\ntools: WebFetch(https://x.com)", "has the tool WebFetch(https://x.com), whose rule telos can't enforce"],
    ["hooks", "model: sonnet\ntools: Read\nhooks: {}", "sets hooks, which telos can't enforce, so it can't be used"],
    ["MCP servers", "model: sonnet\ntools: Read\nmcpServers: [github]", "sets mcpServers, which telos can't enforce, so it can't be used"],
    ["a field telos doesn't know", "model: sonnet\ntools: Read\neffort: high", "sets effort, which telos doesn't know, so it can't be used"],
  ])("is refused with %s", (_, fields, error) => {
    expect(readClaudeAgent(claude(fields))).toEqual({ ok: false, errors: [error] });
  });

  it("needs frontmatter and instructions", () => {
    expect(readClaudeAgent("You review.")).toEqual({ ok: false, errors: ["has no frontmatter (---), which says its model and tools"] });
    expect(readClaudeAgent(claude("model: sonnet\ntools: Read", ""))).toEqual({ ok: false, errors: ["has no instructions below its frontmatter"] });
  });
});

describe("a Copilot agent", () => {
  const file = (fields: string) => `---\ndescription: Reviews.\n${fields}\n---\nYou review changes.\n`;
  const toolsOf = (tools: string) => {
    const result = readCopilotAgent(file(`model: m\ntools: ${tools}`));
    return result.ok ? result.agent.tools : result.errors;
  };

  it("is translated into neutral tools, its model, skills and instructions", () => {
    expect(readCopilotAgent(file("name: Reviewer\nmodel: gpt-6-luna\ntools: [read, search]\nskills: [house-style]\nuser-invocable: false"))).toEqual({
      ok: true,
      agent: { model: "gpt-6-luna", tools: ["read", "skills"], skills: ["house-style"], instructions: "You review changes." },
    });
  });

  it("has Copilot's names for tools, in any case", () => {
    expect(toolsOf("[search]")).toEqual(["read", "skills"]); // it's files it searches
    expect(toolsOf("Edit, Execute")).toEqual(["edit", "shell"]);
    expect(toolsOf("[web]")).toEqual(["search", "fetch"]);
    expect(toolsOf("[WebFetch]")).toEqual(["fetch"]);
    expect(toolsOf("[]")).toEqual([]);
  });

  it.each([
    ["no tools, which is every tool", "model: m", "has no tools, which in Copilot means every tool: name its tools"],
    ["every tool", 'model: m\ntools: ["*"]', "has the tool *, which is every tool: name its tools"],
    ["a rule, which Copilot skips here", 'model: m\ntools: ["shell(git diff)"]', "has the tool shell(git diff), which telos has no name for"],
    ["an MCP server's tools", 'model: m\ntools: ["github/*"]', "has the tool github/*, which telos has no name for"],
    ["no model", "tools: [read]", "needs a model: there's no session for it to inherit one from"],
    ["models to choose from", "model: [a, b]\ntools: [read]", "has a model that isn't a name"],
    ["MCP servers", "model: m\ntools: [read]\nmcp-servers: {}", "sets mcp-servers, which telos can't enforce, so it can't be used"],
    ["a field telos doesn't know", "model: m\ntools: [read]\nnew: 1", "sets new, which telos doesn't know, so it can't be used"],
  ])("is refused with %s", (_, fields, error) => {
    expect(readCopilotAgent(file(fields))).toEqual({ ok: false, errors: [error] });
  });
});

describe("a vendor's agent in the repo", () => {
  let root: string;
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-agents-")));
    git("init", "-q", "-b", "main");
    write(".claude/agents/reviewer.md", claude("model: sonnet\ntools: Read"));
    git("add", ".");
    git("commit", "-q", "-m", "first");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

  it("is found by name, as it is at a ref, and runs on its vendor", async () => {
    write(".claude/agents/reviewer.md", claude("model: opus\ntools: Read", "Changed, not committed."));
    expect(await findRepoAgent(root, "reviewer", "main")).toEqual({
      ok: true,
      runner: "claude-code",
      file: ".claude/agents/reviewer.md",
      agent: { model: "sonnet", tools: ["read"], instructions: "You review changes." },
    });
    // With no ref, the folder as it is.
    expect(await findRepoAgent(root, "reviewer")).toMatchObject({ ok: true, agent: { model: "opus" } });
  });

  it("runs on the vendor whose folder it's in, and can't be in two", async () => {
    const text = "---\ndescription: d\nmodel: m\ntools: [read]\n---\nYou write docs.";
    write(".github/agents/docs.agent.md", text);
    write(".github/agents/plain.md", text);
    write(".github/agents/reviewer.agent.md", text);
    expect(await findRepoAgent(root, "docs")).toMatchObject({ ok: true, runner: "copilot", file: ".github/agents/docs.agent.md" });
    const twice = '"reviewer" is more than one agent (.claude/agents/reviewer.md and .github/agents/reviewer.agent.md); keep one';
    expect(await findRepoAgent(root, "reviewer")).toEqual({ ok: false, errors: [twice] });
    const listed = await listRepoAgents(root);
    expect(listed.ok && listed.agents.map((a) => [a.name, a.runner, a.ok])).toEqual([
      ["docs", "copilot", true],
      ["plain", "copilot", true],
      ["reviewer", "claude-code", false],
    ]);
  });

  it("says why it can't be used", async () => {
    write(".claude/agents/new.md", claude("model: sonnet\ntools: Read"));
    write(".claude/agents/wide.md", claude("model: sonnet"));
    git("add", ".claude/agents/wide.md");
    git("commit", "-q", "-m", "wide");
    expect(await findRepoAgent(root, "new", "main")).toEqual({
      ok: false,
      errors: ["there's no agent \"new\" in the repo (.claude/agents/new.md or .github/agents/new.agent.md or .github/agents/new.md); it's in the folder, but not in main"],
    });
    expect(await findRepoAgent(root, "nope", "main")).toEqual({ ok: false, errors: ["there's no agent \"nope\" in the repo (.claude/agents/nope.md or .github/agents/nope.agent.md or .github/agents/nope.md)"] });
    expect(await findRepoAgent(root, "wide", "main")).toEqual({
      ok: false,
      errors: [".claude/agents/wide.md has no tools, which in Claude Code means every tool: name its tools"],
    });
    expect(await findRepoAgent(root, "reviewer", "nope")).toEqual({ ok: false, errors: [`"nope" isn't a branch, tag or commit in ${root}`] });
    expect(await findRepoAgent(root, "../x", "main")).toEqual({ ok: false, errors: ['"../x" isn\'t an agent\'s name: letters, digits, "-" and "_"'] });
  });

  it("are listed as they'd be found, with why one can't be used", async () => {
    write(".claude/agents/wide.md", claude("model: sonnet"));
    write(".claude/agents/notes.txt", "not an agent");
    write(".claude/agents/team/inner.md", claude("model: sonnet\ntools: Read"));
    write(".claude/agents/new.md", claude("model: sonnet\ntools: Read"));
    git("add", ".claude/agents/wide.md", ".claude/agents/notes.txt", ".claude/agents/team/inner.md");
    git("commit", "-q", "-m", "more");
    expect(await listRepoAgents(root, "main")).toEqual({
      ok: true,
      agents: [
        { name: "reviewer", runner: "claude-code", file: ".claude/agents/reviewer.md", ok: true, agent: { model: "sonnet", tools: ["read"], instructions: "You review changes." } },
        { name: "wide", runner: "claude-code", file: ".claude/agents/wide.md", ok: false, errors: [".claude/agents/wide.md has no tools, which in Claude Code means every tool: name its tools"] },
      ],
    });
    // With no ref, the folder as it is: uncommitted ones too.
    const folder = await listRepoAgents(root);
    expect(folder.ok && folder.agents.map((a) => a.name)).toEqual(["new", "reviewer", "wide"]);
    expect(await listRepoAgents(root, "nope")).toEqual({ ok: false, errors: [`"nope" isn't a branch, tag or commit in ${root}`] });
    rmSync(path.join(root, ".claude"), { recursive: true });
    expect(await listRepoAgents(root)).toEqual({ ok: true, agents: [] });
  });
});

describe("~ in a path", () => {
  it("is the home folder, only at the start", () => {
    expect(expandHome("~/library/agents/a.md")).toBe(path.join(homedir(), "library/agents/a.md"));
    expect(expandHome("~")).toBe(homedir());
    expect(expandHome("./~/a.md")).toBe("./~/a.md");
    expect(expandHome("~other/a.md")).toBe("~other/a.md");
  });
});
