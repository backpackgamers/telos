import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Goal, InlineAgent } from "./goal.ts";
import { resolveGoal, type ResolveOptions } from "./resolve-goal.ts";
import { VENDORS } from "./vendors.ts";

// Each test gets real folders: goals/ (the goal file's), app/ (a git repo) and plugin/.
let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);

function write(file: string, content: string) {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), content);
}

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd: at("app"),
    encoding: "utf8",
    stdio: "pipe",
  }).trim();

const agentFile = (fields: string) => `---\n${fields}\n---\nYou review.\n`;
const STYLE = "---\ndescription: Our API style.\n---\nStyle.";
const REVIEWER = agentFile("name: reviewer\ndescription: d\nmodel: opus\ntools: Read, Bash(git diff *, git log *)");

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-")));
  mkdirSync(at("goals"));
  write("app/.claude/agents/reviewer.md", REVIEWER);
  write("app/.claude/skills/test-runner/SKILL.md", "---\ndescription: Runs the tests.\n---\nRun the tests.");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

/** A goal whose one step uses the repo's reviewer, in a new worktree. */
function goal(changes: Partial<Goal> = {}): Goal {
  return {
    name: "g",
    objective: "o",
    instructionFiles: [],
    plugins: [],
    workspace: { path: "../app", isolation: "worktree", branch: "goals/g", base: "main" },
    agents: { reviewer: { source: "file", runner: "claude-code", use: "reviewer" } },
    steps: [{ id: "s", agent: "reviewer", prompt: "p", gates: [] }],
    guardrails: { maxRounds: 1, maxTokens: 1, maxMinutes: 1 },
    ...changes,
  };
}
const using = (use: string, extra = {}): Partial<Goal> => ({
  agents: { reviewer: { source: "file", runner: "claude-code", use, ...extra } },
});
const inFolder = { workspace: { path: "../app", isolation: "none" } } as const;
const readOnly = { read: true, edit: false, shell: false, search: false, fetch: false };

async function resolved(changes?: Partial<Goal>, options: ResolveOptions = { goalDir: at("goals") }) {
  const result = await resolveGoal(goal(changes), options);
  if (!result.ok) throw new Error(JSON.stringify(result.errors, null, 2));
  return result.goal;
}
async function errors(changes?: Partial<Goal>, options: ResolveOptions = { goalDir: at("goals") }) {
  const result = await resolveGoal(goal(changes), options);
  return result.ok ? [] : result.errors.map((e) => `${e.path}: ${e.message}`);
}

describe("the workspace", () => {
  it("is found from the goal file's folder, with the commit the work starts from", async () => {
    expect((await resolved()).workspace).toEqual({
      path: at("app"),
      isolation: "worktree",
      branch: "goals/g",
      create: true,
      startCommit: git("rev-parse", "main"),
    });
  });

  it("can be absolute, or given by the caller instead", async () => {
    expect((await resolved({ workspace: { isolation: "none", path: at("app") } }, {})).workspace.path).toBe(at("app"));
    const elsewhere = { workspace: { isolation: "none", path: "../nowhere" } } as const;
    expect((await resolved(elsewhere, { workspacePath: at("app") })).workspace.path).toBe(at("app"));
    expect(await errors({ workspace: { isolation: "none" } })).toEqual(["workspace.path: is required, unless the caller gives a workspace"]);
  });

  it("never depends on where the program was started", async () => {
    expect(await errors({}, {})).toEqual([expect.stringMatching(/^workspace.path: "..\/app" is relative to the goal file's folder/)]);
    await expect(resolveGoal(goal(), { goalDir: "goals" })).rejects.toThrow("goalDir must be an absolute path");
  });

  it("continues an existing branch without base, and creates one with it", async () => {
    const workspace = { path: "../app", isolation: "worktree", branch: "goals/g" } as const;
    expect(await errors({ workspace })).toEqual(['workspace.branch: branch "goals/g" doesn\'t exist; set base to create it']);
    git("branch", "goals/g");
    expect((await resolved({ workspace })).workspace).toMatchObject({ create: false, startCommit: git("rev-parse", "goals/g") });
    expect(await errors()).toEqual(['workspace.branch: branch "goals/g" already exists; leave out base to continue it']);
  });

  it("must be there, and be a repo's root for a worktree", async () => {
    const workspace = { isolation: "worktree", branch: "b", base: "main" } as const;
    expect(await errors({ workspace: { ...workspace, path: "../nope" } })).toEqual([`workspace.path: ${at("nope")} isn't a folder`]);
    expect(await errors({ workspace: { ...workspace, path: "../app/.claude" } })).toEqual([expect.stringContaining("isn't the root of a git repo")]);
    expect(await errors({ workspace: { ...workspace, path: "../app", base: "nope" } })).toEqual([
      expect.stringMatching(/^workspace.base: "nope" isn't a branch/),
    ]);
  });
});

describe("agents from the repo", () => {
  it("are read with their tools in the vendor's terms", async () => {
    expect((await resolved()).agents).toEqual({
      reviewer: {
        runner: "claude-code",
        model: "opus",
        instructions: "You review.",
        tools: { terms: "vendor", allow: ["Read", "Bash(git diff *, git log *)"] },
        skills: [],
      },
    });
  });

  it("come from the start commit, not from uncommitted changes", async () => {
    write("app/.claude/agents/reviewer.md", REVIEWER.replace("opus", "haiku"));
    expect((await resolved()).agents.reviewer?.model).toBe("opus");
    expect((await resolved(inFolder)).agents.reviewer?.model).toBe("haiku");
  });

  it("say so when they're there but not committed", async () => {
    write("app/.claude/agents/new.md", REVIEWER.replace("name: reviewer", "name: new"));
    expect(await errors(using("new"))).toEqual([
      "agents.reviewer: agent \"new\" isn't in the repo's .claude/agents; it's in the folder, but not in the commit the work starts from",
    ]);
  });

  it("point at the step when nothing defines them", async () => {
    const steps: Goal["steps"] = [
      { id: "s", agent: "reviewer", prompt: "p", gates: [{ type: "review", agent: "ghost", prompt: "p" }] },
    ];
    const agents: Goal["agents"] = { ...goal().agents, ghost: { source: "file", runner: "claude-code", use: "ghost" } };
    expect(await errors({ steps, agents })).toEqual(["steps[0].gates[0].agent: agent \"ghost\" isn't in the repo's .claude/agents"]);
  });

  it("need a model and tools, which the goal can fill in but not override", async () => {
    write("app/.claude/agents/reviewer.md", agentFile("name: reviewer\nmodel: inherit"));
    expect(await errors(inFolder)).toEqual([
      expect.stringContaining("steps[0].agent: .claude/agents/reviewer.md doesn't set model"),
      expect.stringContaining("steps[0].agent: .claude/agents/reviewer.md doesn't set tools"),
    ]);
    expect((await resolved({ ...inFolder, ...using("reviewer", { model: "m", tools: readOnly }) })).agents.reviewer).toMatchObject({
      model: "m",
      tools: { terms: "neutral", allow: readOnly },
    });
    expect(await errors(using("reviewer", { model: "m" }))).toEqual([
      "agents.reviewer.model: .claude/agents/reviewer.md already sets model; remove one of them",
    ]);
  });

  it.each([
    ["no frontmatter", "You review.", "has no frontmatter"],
    ["a limit the engine doesn't apply", agentFile("name: reviewer\nmodel: opus\ntools: Read\ndisallowedTools: Bash"), "sets disallowedTools"],
    ["no instructions", "---\nname: reviewer\n---\n", "has no instructions"],
  ])("are refused with %s", async (_, content, message) => {
    write("app/.claude/agents/reviewer.md", content);
    expect(await errors(inFolder)).toEqual([expect.stringContaining(message)]);
  });

  it("are refused when two files have the same name", async () => {
    write("app/.claude/agents/team/other.md", REVIEWER);
    expect(await errors(inFolder)).toEqual([
      expect.stringContaining("is in both .claude/agents/reviewer.md and .claude/agents/team/other.md"),
    ]);
  });

  it("are refused with a tool the runner can't enforce", async () => {
    write("app/.claude/agents/reviewer.md", REVIEWER.replace("tools: Read", "tools: mcp__github__merge"));
    expect(await errors(inFolder)).toEqual([expect.stringContaining('the tool "mcp__github__merge" isn\'t supported')]);
  });

  describe("with a second vendor", () => {
    // Claude Code's, in another folder: enough to show which folder is looked in.
    beforeEach(() => void VENDORS.set("other", { ...VENDORS.get("claude-code")!, agentsDir: ".other/agents", skillsDir: ".other/skills" }));
    afterEach(() => void VENDORS.delete("other"));

    it("are looked for only in their runner's folder", async () => {
      write("app/.other/agents/checker.md", REVIEWER.replace("name: reviewer", "name: checker"));
      expect((await resolved({ ...inFolder, ...using("checker", { runner: "other" }) })).agents.reviewer?.runner).toBe("other");
      expect(await errors({ ...inFolder, ...using("checker") })).toEqual(['agents.reviewer: agent "checker" isn\'t in the repo\'s .claude/agents']);
      // In both, the runner chooses.
      write("app/.other/agents/reviewer.md", REVIEWER.replace("opus", "haiku"));
      expect((await resolved(inFolder)).agents.reviewer).toMatchObject({ runner: "claude-code", model: "opus" });
      expect((await resolved({ ...inFolder, ...using("reviewer", { runner: "other" }) })).agents.reviewer).toMatchObject({ runner: "other", model: "haiku" });
    });
  });

  it("can't run on a vendor that isn't built", async () => {
    expect(await errors(using("reviewer", { runner: "codex" }))).toEqual([
      'steps[0].agent: runner "codex" isn\'t supported yet; use claude-code',
    ]);
  });
});

describe("plugins and instruction files", () => {
  const plugins = ["../plugin"];
  beforeEach(() => {
    write("plugin/.claude-plugin/plugin.json", '{ "name": "backend", "version": "1.0.0" }');
    write("plugin/agents/reviewer.md", REVIEWER.replace("model: opus", "model: sonnet\nskills: api-style, test-runner"));
    write("plugin/skills/api-style/SKILL.md", STYLE);
  });

  it("give agents and skills named <plugin>:<name>, beside the repo's", async () => {
    const result = await resolved({ plugins, ...using("backend:reviewer") });
    expect(result.agents.reviewer).toMatchObject({ model: "sonnet",
      skills: [
        { name: "backend:api-style", description: "Our API style.", files: { "SKILL.md": Buffer.from(STYLE) } },
        { name: "test-runner", description: "Runs the tests.", files: { "SKILL.md": Buffer.from("---\ndescription: Runs the tests.\n---\nRun the tests.") } },
      ],
    });
  });

  it("read a skill's description, and all its files, from the start commit", async () => {
    write("app/.claude/skills/test-runner/SKILL.md", "---\nname: test-runner\ndescription: >\n  Runs them.\nallowed-tools: Bash\n---\nRun them.");
    write("app/.claude/skills/test-runner/more.md", "More.");
    writeFileSync(at("app/.claude/skills/test-runner/logo.png"), Buffer.from([0x89, 0x50, 0x00, 0xff]));
    git("add", ".");
    git("commit", "-q", "-m", "skill");
    write("app/.claude/skills/test-runner/more.md", "Changed, not committed.");
    const agents: Goal["agents"] = {
      reviewer: { source: "goal", runner: "claude-code", model: "m", tools: readOnly, skills: ["test-runner"], instructions: "i" },
    };
    expect((await resolved({ agents })).agents.reviewer?.skills).toEqual([
      {
        name: "test-runner",
        description: "Runs them.",
        files: {
          "SKILL.md": Buffer.from("---\nname: test-runner\ndescription: >\n  Runs them.\nallowed-tools: Bash\n---\nRun them."),
          "logo.png": Buffer.from([0x89, 0x50, 0x00, 0xff]),
          "more.md": Buffer.from("More."),
        },
      },
    ]);
  });

  it("need a description, and an agent that can read them", async () => {
    const agents = (extra: Partial<InlineAgent> = {}): Goal["agents"] => ({
      reviewer: { source: "goal", runner: "claude-code", model: "m", tools: readOnly, skills: ["test-runner"], instructions: "i", ...extra },
    });
    write("app/.claude/skills/test-runner/SKILL.md", "Run the tests.");
    expect(await errors({ ...inFolder, agents: agents() })).toEqual([
      'agents.reviewer.skills[0]: skill "test-runner" has no description in its frontmatter (.claude/skills/test-runner/SKILL.md); agents see it to decide when to read the skill',
    ]);
    write("app/.claude/skills/test-runner/SKILL.md", "---\ndescription: [unclosed\n---\nRun the tests.");
    expect(await errors({ ...inFolder, agents: agents() })).toEqual(["agents.reviewer.skills[0]: .claude/skills/test-runner/SKILL.md has frontmatter that isn't valid YAML"]);

    write("app/.claude/skills/test-runner/SKILL.md", "---\ndescription: Runs the tests.\n---\nRun the tests.");
    const noRead = { read: false, edit: true, shell: ["pnpm test"], search: false, fetch: false };
    expect(await errors({ ...inFolder, agents: agents({ tools: noRead }) })).toEqual(["agents.reviewer: has skills, but can't read files to open them: give it read"]);
    expect(await errors({ ...inFolder, agents: agents({ tools: noRead, skills: [] }) })).toEqual([]);
  });

  it("can be in the repo's shared .agents/skills too, but not differently in both", async () => {
    const agents: Goal["agents"] = {
      reviewer: { source: "goal", runner: "claude-code", model: "m", tools: readOnly, skills: ["shared"], instructions: "i" },
    };
    const SHARED = "---\ndescription: Shared.\n---\nFor any vendor.";
    write("app/.agents/skills/shared/SKILL.md", SHARED);
    expect((await resolved({ ...inFolder, agents })).agents.reviewer?.skills).toEqual([
      { name: "shared", description: "Shared.", files: { "SKILL.md": Buffer.from(SHARED) } },
    ]);
    // The same files in both, as with a copy or a link, are one skill.
    write("app/.claude/skills/shared/SKILL.md", SHARED);
    expect((await resolved({ ...inFolder, agents })).agents.reviewer?.skills).toHaveLength(1);
    write("app/.claude/skills/shared/more.md", "More.");

    // Committed, a link from one folder to the other is a link, not a second skill.
    rmSync(at("app/.claude/skills/shared"), { recursive: true });
    git("add", ".");
    const link = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: at("app"), input: "../../.agents/skills/shared", encoding: "utf8" }).trim();
    git("update-index", "--add", "--cacheinfo", `120000,${link},.claude/skills/shared`);
    git("commit", "-q", "-m", "link");
    git("branch", "-f", "linked");
    const fromCommit = { workspace: { path: "../app", isolation: "worktree", branch: "goals/l", base: "linked" } } as const;
    expect((await resolved({ ...fromCommit, agents })).agents.reviewer?.skills).toEqual([
      { name: "shared", description: "Shared.", files: { "SKILL.md": Buffer.from(SHARED) } },
    ]);

    write("app/.claude/skills/shared/SKILL.md", SHARED);
    write("app/.claude/skills/shared/more.md", "More.");
    expect(await errors({ ...inFolder, agents })).toEqual([
      'agents.reviewer.skills[0]: skill "shared" is in both .agents/skills/shared and .claude/skills/shared, with different files; keep one',
    ]);
  });

  it("give a plugin's skill all its files, up to a limit", async () => {
    write("plugin/skills/api-style/more.md", "More.");
    const skills = async () => (await resolved({ plugins, ...using("backend:reviewer") })).agents.reviewer?.skills;
    expect((await skills())?.find((s) => s.name === "backend:api-style")?.files).toEqual({ "SKILL.md": Buffer.from(STYLE), "more.md": Buffer.from("More.") });
    writeFileSync(at("plugin/skills/api-style/big.bin"), Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(await errors({ plugins, ...using("backend:reviewer") })).toEqual([expect.stringContaining('skill "backend:api-style" has more than 10 MB of files')]);
  });

  it("hold only Claude Code's agents", async () => {
    expect(await errors({ plugins, ...using("backend:reviewer", { runner: "codex" }) })).toEqual([
      'agents.reviewer: "backend:reviewer" is a plugin\'s agent, and plugins hold claude-code agents: set runner: claude-code for it',
    ]);
  });

  it("go by the folder's name without a manifest", async () => {
    rmSync(at("plugin/.claude-plugin"), { recursive: true });
    expect((await resolved({ plugins, ...using("plugin:reviewer") })).agents.reviewer?.model).toBe("sonnet");
  });

  it("check the skills of an agent the goal defines", async () => {
    const skills = ["test-runner", "backend:api-style", "nope", "backend:nope", "other:x"];
    const agents: Goal["agents"] = {
      reviewer: { source: "goal", runner: "claude-code", model: "m", tools: readOnly, skills, instructions: "i" },
    };
    expect(await errors({ plugins, agents })).toEqual([
      'agents.reviewer.skills[2]: skill "nope" isn\'t in the repo (.agents/skills/nope/SKILL.md or .claude/skills/nope/SKILL.md)',
      'agents.reviewer.skills[3]: skill "backend:nope" isn\'t in the plugin (skills/nope/SKILL.md)',
      'agents.reviewer.skills[4]: no plugin is named "other"',
    ]);
  });

  it.each([
    ["hooks", "plugin/hooks/hooks.json", "{}", "has hooks; only plugins with just agents and skills are supported"],
    ["MCP servers", "plugin/.mcp.json", "{}", "has .mcp.json"],
    ["hooks in the manifest", "plugin/.claude-plugin/plugin.json", '{ "name": "backend", "hooks": {} }', "sets hooks in .claude-plugin/plugin.json"],
    ["a broken manifest", "plugin/.claude-plugin/plugin.json", "{", "has invalid JSON"],
  ])("are refused with %s, reported once", async (_, file, content, message) => {
    write(file, content);
    expect(await errors({ plugins, ...using("backend:reviewer") })).toEqual([expect.stringContaining(message)]);
  });

  it("are refused when two have the same name, or one isn't there", async () => {
    write("plugin2/.claude-plugin/plugin.json", '{ "name": "backend" }');
    expect(await errors({ plugins: ["../plugin", "../plugin2", "../nope"] })).toEqual([
      'plugins[1]: another plugin is also named "backend"',
      `plugins[2]: ${at("nope")} isn't a folder`,
    ]);
  });

  it("read instruction files from the goal file's folder", async () => {
    write("goals/rules.md", "Be brief.\n");
    expect((await resolved({ instructionFiles: ["./rules.md"] })).instructions).toEqual(["Be brief."]);
    expect(await errors({ instructionFiles: ["./nope.md"] })).toEqual([expect.stringMatching(/^instructionFiles\[0\]: couldn't read/)]);
  });
});
