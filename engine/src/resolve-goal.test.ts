import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Goal } from "./goal.ts";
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

const STYLE = "---\ndescription: Our API style.\n---\nStyle.";
const TESTS = "---\ndescription: Runs the tests.\n---\nRun the tests.";
const readOnly = { read: true, edit: false, shell: false, search: false, fetch: false, skills: false };

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-")));
  mkdirSync(at("goals"));
  write("app/.claude/skills/test-runner/SKILL.md", TESTS);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

/** A goal whose one step uses its reviewer, in a new worktree. */
function goal(changes: Partial<Goal> = {}): Goal {
  return {
    name: "g",
    objective: "o",
    instructions: [],
    plugins: [],
    workspace: { path: "../app", isolation: "worktree", branch: "goals/g", base: "main" },
    agents: { reviewer: { runner: "claude-code", model: "m", tools: readOnly, skills: [], instructions: ["You review."] } },
    steps: [{ id: "s", agent: "reviewer", prompt: "p", gates: [] }],
    guardrails: { maxRounds: 1, maxTokens: 1, maxMinutes: 1 },
    ...changes,
  };
}
/** The reviewer, with these skills. */
const withSkills = (skills: string[], extra: Partial<Goal["agents"][string]> = {}): Partial<Goal> => ({
  agents: { reviewer: { ...goal().agents["reviewer"]!, skills, ...extra } },
});
const inFolder = { workspace: { path: "../app", isolation: "none" } } as const;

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
      base: "main",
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

  it("refuses to start on or from the main branch when a feature branch is required", async () => {
    const guardrails = { maxRounds: 3, maxTokens: 1000, maxMinutes: 5, requireFeatureBranch: true };
    const from = (base: string, branch = "goals/g") => errors({ guardrails, workspace: { path: "../app", isolation: "worktree", branch, base } });
    const refused = (which: string) => [`guardrails.requireFeatureBranch: ${which} is the repo's main branch, not a feature branch: use another`];
    const inFolder = { guardrails, workspace: { path: "../app", isolation: "none" } } as const;
    git("branch", "-M", "main");
    for (const base of ["main", "refs/heads/main"]) expect(await from(base)).toEqual(refused(`"${base}"`));
    expect(await from("HEAD")).toEqual(refused("the branch the folder is on"));
    expect(await errors(inFolder)).toEqual(refused("the branch the folder is on"));
    // Going on with a branch there is, rather than making one from it.
    expect(await errors({ guardrails, workspace: { path: "../app", isolation: "worktree", branch: "main" } })).toEqual(refused('"main"'));

    // One by another name, as the remote has it.
    git("switch", "-q", "-c", "develop");
    await resolved(inFolder);
    git("remote", "add", "origin", "nowhere");
    git("update-ref", "refs/remotes/origin/develop", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    for (const base of ["develop", "origin/develop"]) expect(await from(base)).toEqual(refused(`"${base}"`));

    git("switch", "-q", "-c", "feature/x");
    await resolved(inFolder);
    expect((await resolved({ guardrails, workspace: { path: "../app", isolation: "worktree", branch: "goals/g", base: "feature/x" } })).workspace).toMatchObject({ create: true });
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

describe("agents", () => {
  it("are the goal's, with neutral tools", async () => {
    expect((await resolved()).agents.reviewer).toEqual({
      runner: "claude-code",
      model: "m",
      instructions: "You review.",
      repoInstructions: [],
      tools: readOnly,
      skills: [],
      offeredSkills: [],
    });
  });

  it("can't run on a vendor that isn't built", async () => {
    expect(await errors(withSkills([], { runner: "codex" }))).toEqual(['agents.reviewer: runner "codex" isn\'t supported yet; use claude-code, copilot']);
  });

  it("get their own vendor's files from the repo, and only tools it can enforce", async () => {
    write("app/AGENTS.md", "For all.");
    write("app/CLAUDE.md", "For Claude.");
    write("app/.github/copilot-instructions.md", "For Copilot.\n@more.md");
    write("app/.github/more.md", "More.");
    write("app/.github/skills/checks/SKILL.md", "---\ndescription: Checks.\n---\nCheck.");
    const copilot = (await resolved({ ...inFolder, ...withSkills(["checks"], { runner: "copilot" }) })).agents.reviewer;
    expect(copilot?.repoInstructions).toEqual(["For all.", "More.", "For Copilot.\n@more.md"]);
    expect(copilot?.skills.map((s) => s.name)).toEqual(["checks"]);
    expect(await errors(withSkills([], { runner: "copilot", tools: { ...readOnly, shell: ["a && b"] } }))).toEqual([expect.stringContaining("shell can't be limited to")]);
  });
});

describe("skills", () => {
  it("say so when they're there but not committed", async () => {
    write("app/.claude/skills/new/SKILL.md", "---\ndescription: New.\n---\nNew.");
    expect(await errors(withSkills(["new"]))).toEqual([expect.stringContaining("it's in the folder, but not in the commit the work starts from")]);
  });

  describe("with a second vendor", () => {
    // Claude Code's, in another folder: enough to show which folder is looked in.
    beforeEach(() => void VENDORS.set("other", { ...VENDORS.get("claude-code")!, skillsDir: ".other/skills" }));
    afterEach(() => void VENDORS.delete("other"));

    it("are looked for in their runner's folder, not another vendor's", async () => {
      write("app/.other/skills/checks/SKILL.md", "---\ndescription: Checks.\n---\nCheck.");
      expect((await resolved({ ...inFolder, ...withSkills(["checks"], { runner: "other" }) })).agents.reviewer?.skills.map((s) => s.name)).toEqual(["checks"]);
      expect(await errors({ ...inFolder, ...withSkills(["checks"]) })).toEqual([expect.stringContaining('skill "checks" isn\'t in the repo')]);
    });
  });
});

describe("plugins and instruction files", () => {
  const plugins = ["../plugin"];
  beforeEach(() => {
    write("plugin/.claude-plugin/plugin.json", '{ "name": "backend", "version": "1.0.0" }');
    // Agents are defined in goals, so a plugin's are ignored.
    write("plugin/agents/reviewer.md", "---\nname: reviewer\n---\nYou review.");
    write("plugin/skills/api-style/SKILL.md", STYLE);
  });

  it("have every skill offered, like the repo's, with the skills tool", async () => {
    write("plugin/skills/naming/SKILL.md", "---\ndescription: Names.\n---\nName things well.");
    const names = async (skills: string[], tools: object = { skills: true }) =>
      (await resolved({ plugins, ...withSkills(skills, { tools: { ...readOnly, ...tools } }) })).agents.reviewer?.offeredSkills.map((s) => s.name);
    expect(await names([])).toEqual(["test-runner", "backend:api-style", "backend:naming"]);
    // One it lists is given in full instead.
    expect(await names(["backend:naming"])).toEqual(["test-runner", "backend:api-style"]);
    expect(await names([], {})).toEqual([]);
  });

  it("give skills named <plugin>:<name>, beside the repo's", async () => {
    const result = await resolved({ plugins, ...withSkills(["backend:api-style", "test-runner"]) });
    expect(result.agents.reviewer?.skills).toEqual([
      { name: "backend:api-style", description: "Our API style.", files: { "SKILL.md": Buffer.from(STYLE) } },
      { name: "test-runner", description: "Runs the tests.", files: { "SKILL.md": Buffer.from(TESTS) } },
    ]);
  });

  it("read a skill's description, and all its files, from the start commit", async () => {
    write("app/.claude/skills/test-runner/SKILL.md", "---\nname: test-runner\ndescription: >\n  Runs them.\nallowed-tools: Bash\n---\nRun them.");
    write("app/.claude/skills/test-runner/more.md", "More.");
    writeFileSync(at("app/.claude/skills/test-runner/logo.png"), Buffer.from([0x89, 0x50, 0x00, 0xff]));
    git("add", ".");
    git("commit", "-q", "-m", "skill");
    write("app/.claude/skills/test-runner/more.md", "Changed, not committed.");
    const agents: Goal["agents"] = {
      reviewer: { runner: "claude-code", model: "m", tools: readOnly, skills: ["test-runner"], instructions: ["i"] },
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
    const agents = (extra: Partial<Goal["agents"][string]> = {}): Goal["agents"] => ({
      reviewer: { runner: "claude-code", model: "m", tools: readOnly, skills: ["test-runner"], instructions: ["i"], ...extra },
    });
    write("app/.claude/skills/test-runner/SKILL.md", "Run the tests.");
    expect(await errors({ ...inFolder, agents: agents() })).toEqual([
      'agents.reviewer.skills[0]: skill "test-runner" has no description in its frontmatter (.claude/skills/test-runner/SKILL.md); agents see it to decide when to read the skill',
    ]);
    write("app/.claude/skills/test-runner/SKILL.md", "---\ndescription: [unclosed\n---\nRun the tests.");
    expect(await errors({ ...inFolder, agents: agents() })).toEqual(["agents.reviewer.skills[0]: .claude/skills/test-runner/SKILL.md has frontmatter that isn't valid YAML"]);

    write("app/.claude/skills/test-runner/SKILL.md", "---\ndescription: Runs the tests.\n---\nRun the tests.");
    // Given in full, it needs read only for its other files.
    const noRead = { read: false, edit: true, shell: ["pnpm test"], search: false, fetch: false, skills: false };
    expect(await errors({ ...inFolder, agents: agents({ tools: noRead }) })).toEqual([]);
    write("app/.claude/skills/test-runner/flags.md", "--run");
    expect(await errors({ ...inFolder, agents: agents({ tools: noRead }) })).toEqual(['agents.reviewer: skill "test-runner" has other files beside its SKILL.md, for it to read: give it read']);
    expect(await errors({ ...inFolder, agents: agents({ tools: { ...noRead, skills: true }, skills: [] }) })).toEqual([
      "agents.reviewer: has the skills tool, but can't read files to open them: give it read",
    ]);
  });

  it("can be in the repo's shared .agents/skills too, but not differently in both", async () => {
    const agents: Goal["agents"] = {
      reviewer: { runner: "claude-code", model: "m", tools: readOnly, skills: ["shared"], instructions: ["i"] },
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
    const skills = async () => (await resolved({ plugins, ...withSkills(["backend:api-style"]) })).agents.reviewer?.skills;
    expect((await skills())?.find((s) => s.name === "backend:api-style")?.files).toEqual({ "SKILL.md": Buffer.from(STYLE), "more.md": Buffer.from("More.") });
    writeFileSync(at("plugin/skills/api-style/big.bin"), Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(await errors({ plugins, ...withSkills(["backend:api-style"]) })).toEqual([expect.stringContaining('skill "backend:api-style" has more than 10 MB of files')]);
  });

  it("go by the folder's name without a manifest", async () => {
    rmSync(at("plugin/.claude-plugin"), { recursive: true });
    expect((await resolved({ plugins, ...withSkills(["plugin:api-style"]) })).agents.reviewer?.skills.map((s) => s.name)).toEqual(["plugin:api-style"]);
  });

  it("check the skills of an agent the goal defines", async () => {
    const skills = ["test-runner", "backend:api-style", "nope", "backend:nope", "other:x"];
    const agents: Goal["agents"] = {
      reviewer: { runner: "claude-code", model: "m", tools: readOnly, skills, instructions: ["i"] },
    };
    expect(await errors({ plugins, agents })).toEqual([
      'agents.reviewer.skills[2]: skill "nope" isn\'t in the repo (.agents/skills/nope/SKILL.md or .claude/skills/nope/SKILL.md)',
      'agents.reviewer.skills[3]: skill "backend:nope" isn\'t in the plugin (skills/nope/SKILL.md)',
      'agents.reviewer.skills[4]: no plugin is named "other"',
    ]);
  });

  it.each([
    ["hooks", "plugin/hooks/hooks.json", "{}", "has hooks; only plugins with just skills are supported"],
    ["MCP servers", "plugin/.mcp.json", "{}", "has .mcp.json"],
    ["hooks in the manifest", "plugin/.claude-plugin/plugin.json", '{ "name": "backend", "hooks": {} }', "sets hooks in .claude-plugin/plugin.json"],
    ["a broken manifest", "plugin/.claude-plugin/plugin.json", "{", "has invalid JSON"],
  ])("are refused with %s, reported once", async (_, file, content, message) => {
    write(file, content);
    expect(await errors({ plugins, ...withSkills(["backend:api-style"]) })).toEqual([expect.stringContaining(message)]);
  });

  it("are refused when two have the same name, or one isn't there", async () => {
    write("plugin2/.claude-plugin/plugin.json", '{ "name": "backend" }');
    expect(await errors({ plugins: ["../plugin", "../plugin2", "../nope"] })).toEqual([
      'plugins[1]: another plugin is also named "backend"',
      `plugins[2]: ${at("nope")} isn't a folder`,
    ]);
  });

});

describe("instructions", () => {
  it("are text, or files from the goal file's folder, in order", async () => {
    write("goals/rules.md", "Be brief.\n");
    const instructions = ["First.", "./rules.md", "Last."];
    expect((await resolved({ instructions })).instructions).toEqual(["First.", "Be brief.", "Last."]);
    expect(await errors({ instructions: ["./nope.md"] })).toEqual([`instructions[0]: ${at("goals/nope.md")} isn't there (text ending in .md is read as a file)`]);
    write("goals/empty.md", " \n");
    expect(await errors({ instructions: ["./empty.md"] })).toEqual([`instructions[0]: ${at("goals/empty.md")} is empty`]);
  });

  it("are files whenever they name one, and text otherwise", async () => {
    write("goals/My Docs/rules.txt", "From a file with spaces.");
    const instructions = ["./My Docs/rules.txt", "My Docs/rules.txt", at("goals/My Docs/rules.txt"), "Keep notes in notes.txt", "Two\nlines.md"];
    expect((await resolved({ instructions })).instructions).toEqual(["From a file with spaces.", "From a file with spaces.", "From a file with spaces.", "Keep notes in notes.txt", "Two\nlines.md"]);
    // Ending in .md, it's meant as a file, so it's a mistake if there's none.
    expect(await errors({ instructions: ["Keep the plan in docs/plan.md"] })).toEqual([
      `instructions[0]: ${at("goals/Keep the plan in docs/plan.md")} isn't there (text ending in .md is read as a file)`,
    ]);
    // With no folder to start from, only an absolute path is a file.
    expect((await resolved({ instructions: ["rules.txt", at("goals/My Docs/rules.txt")], workspace: { path: at("app"), isolation: "none" } }, {})).instructions).toEqual([
      "rules.txt",
      "From a file with spaces.",
    ]);
  });

  it("in the repo are read from the start commit, not the folder", async () => {
    write("app/AGENTS.md", "Committed.");
    git("add", ".");
    git("commit", "-q", "-m", "rules");
    write("app/AGENTS.md", "Changed, not committed.");
    write("app/NEW.md", "Not committed.");
    expect((await resolved({ instructions: ["../app/AGENTS.md"] })).instructions).toEqual(["Committed."]);
    expect(await errors({ instructions: ["../app/NEW.md", "../app/NOPE.md"] })).toEqual([
      `instructions[0]: ${at("app/NEW.md")} isn't there; it's in the folder, but not in the commit the work starts from`,
      `instructions[1]: ${at("app/NOPE.md")} isn't there (text ending in .md is read as a file)`,
    ]);
    // Working in the folder itself, it's as it is now.
    expect((await resolved({ ...inFolder, instructions: ["../app/AGENTS.md"] })).instructions).toEqual(["Changed, not committed."]);
  });

  it("can be an agent's own, joined into one text", async () => {
    write("goals/reviewing.md", "Check the tests.");
    const agents = withSkills([], { instructions: ["You review.", "./reviewing.md"] }).agents!;
    expect((await resolved({ agents })).agents.reviewer?.instructions).toBe("You review.\n\nCheck the tests.");
    const missing = withSkills([], { instructions: ["./nope.md"] }).agents!;
    expect(await errors({ agents: missing })).toEqual([`agents.reviewer.instructions[0]: ${at("goals/nope.md")} isn't there (text ending in .md is read as a file)`]);
  });
});

describe("the repo's", () => {
  const commit = () => {
    git("add", ".");
    git("commit", "-q", "-m", "x");
  };
  const repoInstructions = async (changes: Partial<Goal> = {}) => (await resolved(changes)).agents.reviewer?.repoInstructions;

  it("instructions are AGENTS.md, then the vendor's, from the start commit", async () => {
    expect(await repoInstructions()).toEqual([]);
    write("app/AGENTS.md", "For any agent.\n");
    write("app/CLAUDE.md", "For Claude.");
    commit();
    write("app/AGENTS.md", "Changed, not committed.");
    expect(await repoInstructions()).toEqual(["For any agent.", "For Claude."]);
    // Given by the goal anyway, it isn't given twice.
    write("goals/same.md", "For any agent.");
    expect(await repoInstructions({ instructions: ["./same.md"] })).toEqual(["For Claude."]);
  });

  it("instructions follow the vendor's imports, each file once", async () => {
    write("app/AGENTS.md", "For any agent.");
    write("app/docs/style.md", "Style. @../AGENTS.md @nested.md");
    write("app/docs/nested.md", "Nested.");
    write("app/CLAUDE.md", "@docs/style.md\nNot `@code.md`, nor @~/mine.md or @../../outside.md.\n```\n@fenced.md\n```\n");
    commit();
    expect(await repoInstructions()).toEqual([
      "For any agent.",
      "Nested.",
      "Style. @../AGENTS.md @nested.md",
      "@docs/style.md\nNot `@code.md`, nor @~/mine.md or @../../outside.md.\n```\n@fenced.md\n```",
    ]);
    // One that only imports isn't given itself.
    write("app/CLAUDE.md", "@AGENTS.md\n");
    commit();
    expect(await repoInstructions()).toEqual(["For any agent."]);
    write("app/CLAUDE.md", "@AGENTS.md\n\n@docs/nested.md @docs/nested.md\n");
    commit();
    expect(await repoInstructions()).toEqual(["For any agent.", "Nested."]);
  });

  it("instructions can be imported in a vendor's own way", async () => {
    const claude = VENDORS.get("claude-code")!;
    VENDORS.set("claude-code", {
      ...claude,
      imports: (text) => [...text.matchAll(/^include (.+)$/gm)].map((m) => m[1]!),
      onlyImports: (text) => /^(include .+\s*)+$/.test(text),
    });
    try {
      write("app/docs/style.md", "Style. @nested.md");
      write("app/CLAUDE.md", "include docs/style.md\n");
      commit();
      expect(await repoInstructions()).toEqual(["Style. @nested.md"]);
    } finally {
      VENDORS.set("claude-code", claude);
    }
  });

  it("skills are offered with the skills tool, but not the ones it's given", async () => {
    write("app/.agents/skills/shared/SKILL.md", "---\ndescription: Shared.\n---\nFor any vendor.");
    commit();
    const names = async (tools: object, skills: string[] = []) =>
      (await resolved(withSkills(skills, { tools: { ...readOnly, ...tools } }))).agents.reviewer?.offeredSkills.map((s) => s.name);
    expect(await names({})).toEqual([]);
    expect(await names({ skills: true })).toEqual(["shared", "test-runner"]);
    expect(await names({ skills: true }, ["test-runner"])).toEqual(["shared"]);
  });

  it("skills with a problem are reported once, however many agents are offered them", async () => {
    write("app/.claude/skills/broken/SKILL.md", "No description.");
    commit();
    const offered = { runner: "claude-code", model: "m", tools: { ...readOnly, skills: true }, skills: [], instructions: ["i"] };
    expect(await errors({ agents: { reviewer: offered, coder: offered } })).toEqual([
      'agents.reviewer.tools: skill "broken" has no description in its frontmatter (.claude/skills/broken/SKILL.md); agents see it to decide when to read the skill',
    ]);
  });
});
