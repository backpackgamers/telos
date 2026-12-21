import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal } from "@telos/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildErrorText, buildGoal, goalName, isAgentName, type BuildOptions } from "./build-goal.ts";

let root: string;
const at = (file: string) => path.join(root, file);
const file = (name: string) => ({ file: at(name) });
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};

const PROJECT = `apiVersion: goals/v1alpha1
kind: Project
workspace:
  path: ../app
  isolation: worktree
  base: main
instructions: [./rules.md]
plugins: [../plugins/backend]
guardrails: { maxRounds: 3, maxTokens: 1000, maxMinutes: 5 }
vars:
  test: pnpm test
  pm: pnpm
`;
const AGENTS = `apiVersion: goals/v1alpha1
kind: Agents
agents:
  coder:
    runner: claude-code
    model: sonnet
    tools: [read, shell: ["\${pm} *"]]
    instructions: You code.
  reviewer:
    runner: claude-code
    model: opus
    tools: [read]
    instructions: You review.
  unused:
    runner: claude-code
    model: \${missing}
    tools: [read]
    instructions: x
`;
const LOOP = `apiVersion: goals/v1alpha1
kind: Loop
steps:
  - id: build
    agent: coder
    prompt: Do it. Keep $\${HOME} as it is.
    gates:
      - type: check
        command: \${test} && \${pm} lint
      - type: review
        agent: reviewer
        prompt: Review it.
`;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-build-")));
  write("projects/app.yaml", PROJECT);
  write("shared/agents.yaml", AGENTS);
  write("shared/loop.yaml", LOOP);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const build = (options: Partial<BuildOptions> = {}) =>
  buildGoal({ project: file("projects/app.yaml"), agents: file("shared/agents.yaml"), loop: file("shared/loop.yaml"), name: "login", objective: { text: "Limit logins.\n" }, goalDir: at("goals/2026"), ...options });

async function errors(options?: Partial<BuildOptions>) {
  const result = await build(options);
  if (result.ok) throw new Error(`it was built:\n${result.text}`);
  return result.errors.map((e) => `${e.file ? path.basename(e.file) : "-"}:${e.line ?? "-"} ${e.path}: ${e.message}`);
}

it("builds a goal that needs none of its sources", async () => {
  const result = await build();
  expect(result).toEqual({
    ok: true,
    sources: [at("projects/app.yaml"), at("shared/agents.yaml"), at("shared/loop.yaml")],
    text: `# Built from app.yaml, agents.yaml, loop.yaml.
# Edit it as you like: later changes to those files don't reach it.

apiVersion: goals/v1alpha1
kind: Goal
metadata:
  name: login

objective: Limit logins.

instructions:
  - ../../projects/rules.md

workspace:
  path: ../../app
  isolation: worktree
  branch: goals/login
  base: main

plugins:
  - ../../plugins/backend

agents:
  coder:
    runner: claude-code
    model: sonnet
    tools:
      - read
      - shell:
          - pnpm *
    instructions: You code.
  reviewer:
    runner: claude-code
    model: opus
    tools:
      - read
    instructions: You review.

steps:
  - id: build
    agent: coder
    prompt: Do it. Keep \${HOME} as it is.
    gates:
      - type: check
        command: pnpm test && pnpm lint
      - type: review
        agent: reviewer
        prompt: Review it.

guardrails:
  maxRounds: 3
  maxTokens: 1000
  maxMinutes: 5
`,
  });
});

it("combines the plugins of the project and the agents file", async () => {
  const plugins = `plugins: [../plugins/backend, ./mine, ${JSON.stringify(at("plugins/far"))}]\n`;
  write("shared/agents.yaml", AGENTS.replace("agents:\n", `${plugins}agents:\n`));
  const goalPlugins = async () => {
    const result = await build();
    const parsed = result.ok && parseGoal(result.text);
    return { plugins: parsed && parsed.ok && parsed.goal.plugins, sources: result.ok && result.sources };
  };
  // The first is the project's too, from another folder.
  const all = ["../../plugins/backend", "../../shared/mine", at("plugins/far")];
  expect((await goalPlugins()).plugins).toEqual(all);

  write("projects/app.yaml", PROJECT.replace("plugins: [../plugins/backend]\n", ""));
  expect(await goalPlugins()).toEqual({ plugins: all, sources: expect.arrayContaining([at("shared/agents.yaml")]) });
});

it("works without worktree or vars", async () => {
  write("projects/app.yaml", PROJECT.replace("  isolation: worktree\n  base: main", "  isolation: none").replace("path: ../app", "path: .").replace(/vars:[^]*/, ""));
  write("shared/loop.yaml", LOOP.replace(/\$\{test\}.*/, "make"));
  write("shared/agents.yaml", AGENTS.replace(', shell: ["${pm} *"]', "").replace(/  unused:[^]*/, ""));
  const result = await build({ goalDir: at("projects") });
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("workspace:\n  path: .\n  isolation: none\n\nplugins:\n") });
});

it("needs every agent the loop names in the agents file, since agents aren't looked up", async () => {
  write("shared/agents.yaml", "apiVersion: goals/v1alpha1\nkind: Agents\nagents: {}\n");
  expect(await errors()).toEqual([
    'loop.yaml:5 steps[0].agent: "coder" isn\'t in the agents file (agents.yaml): add it there',
    'loop.yaml:11 steps[0].gates[1].agent: "reviewer" isn\'t in the agents file (agents.yaml): add it there',
  ]);
});

it("keeps the objective's text, whatever is in it", async () => {
  const objective = 'Say "${test}" # not a comment\n\n  - indented: yes\n\tand a very long line '.padEnd(300, "x");
  const result = await build({ objective: { text: objective } });
  const parsed = result.ok && parseGoal(result.text);
  expect(parsed).toMatchObject({ ok: true, goal: { objective } });
});

it("reads the objective from a file, as one of the sources", async () => {
  write("notes/login.md", "\ufeff# Logins\r\n\r\n- Limit `them`\r\n");
  const objective = { file: at("notes/login.md") };
  const result = await build({ objective });
  expect(result).toMatchObject({ ok: true, text: expect.stringMatching(/^# Built from .*, login\.md\.\n/) });
  expect(result.ok && result.sources).toContain(objective.file);
  expect(result.ok && result.text).toContain("\nobjective: |-\n  # Logins\n\n  - Limit `them`\n");
  expect(result.ok && parseGoal(result.text)).toMatchObject({ ok: true, goal: { objective: "# Logins\n\n- Limit `them`" } });

  write("notes/login.md", "\n");
  expect(await errors({ objective })).toEqual(["login.md:- objective: is empty"]);
  expect(await errors({ objective: { file: at("notes/nope.md") } })).toEqual(["nope.md:- : isn't there"]);
  await expect(build({ objective: { file: "login.md" } })).rejects.toThrow("objective must be an absolute path");
});

it("says which file and line a mistake is in", async () => {
  write("shared/agents.yaml", AGENTS.replace("[read, shell", "[fly, shell"));
  write("shared/loop.yaml", LOOP.replace("type: check", "type: chek"));
  expect(await errors()).toEqual([
    "agents.yaml:7 agents.coder.tools[0]: must be read, edit, shell, search, fetch or skills; shell and fetch can take a list, e.g. shell: [\"pnpm *\"]",
    "loop.yaml:8 steps[0].gates[0].type: must be check, review or approval",
  ]);
  write("projects/app.yaml", PROJECT.replace("base: main", "branch: mine").replace("maxRounds: 3, ", ""));
  expect(await errors()).toEqual([
    "app.yaml:3 workspace.base: is required",
    "app.yaml:6 workspace.branch: isn't set here: each goal gets its own, goals/<name>",
    "app.yaml:9 guardrails.maxRounds: is required",
    // Every file's mistakes at once.
    expect.stringContaining("agents.yaml:7"),
    expect.stringContaining("loop.yaml:8"),
  ]);
});

it("says what's wrong with a variable, an unused agent's aside", async () => {
  write("projects/app.yaml", PROJECT.replace("  pm: pnpm\n", ""));
  const missing = "${pm} isn't in the project's vars; for a plain ${pm}, write $${pm}";
  expect(await errors()).toEqual([`loop.yaml:9 steps[0].gates[0].command: ${missing}`, `agents.yaml:7 agents.coder.tools[1].shell[0]: ${missing}`]);
  write("shared/loop.yaml", LOOP.replace("${test}", "${constructor}"));
  expect((await errors())[0]).toContain("${constructor} isn't in");
});

it("says when a file is missing, or the wrong kind", async () => {
  expect(await errors({ project: file("shared/loop.yaml"), loop: file("shared/agents.yaml"), agents: file("nope.yaml") })).toEqual([
    "loop.yaml:2 kind: must be Project",
    "nope.yaml:- : isn't there",
    "agents.yaml:2 kind: must be Loop",
  ]);
});

it("refuses a project that names its agents or loop, which each build chooses", async () => {
  write("projects/app.yaml", `${PROJECT}agents: ../shared/agents.yaml\nloop: ../shared/loop.yaml\n`);
  expect(await errors()).toEqual([
    "app.yaml:13 agents: isn't set here: choose agents for each goal when building",
    "app.yaml:14 loop: isn't set here: choose a loop for each goal when building",
  ]);
});

it("needs a runner on every agent, and nowhere else", async () => {
  write("projects/app.yaml", `${PROJECT}runner: claude-code\n`);
  expect(await errors()).toEqual(["app.yaml:13 runner: isn't set here: each agent names its own"]);
  write("projects/app.yaml", PROJECT);
  write("shared/agents.yaml", AGENTS.replace("kind: Agents\n", "kind: Agents\nrunner: claude-code\n").replace("  coder:\n    runner: claude-code\n", "  coder:\n"));
  expect(await errors()).toEqual(["agents.yaml:3 runner: unknown field", "agents.yaml:5 agents.coder.runner: is required"]);
});

describe("agents", () => {
  it("can share instructions files, from the goal's folder", async () => {
    write("shared/team/My Notes/style.txt", "Style.");
    write("shared/agents.yaml", AGENTS.replace("    instructions: You code.\n", "    instructions:\n      - You code.\n      - ./coding.md\n      - team/My Notes/style.txt\n      - Keep notes.txt short.\n"));
    const result = await build();
    const goal = result.ok && parseGoal(result.text);
    // Ending in .md, it's meant as a file, even when it isn't there yet.
    expect(goal && goal.ok && goal.goal.agents["coder"]?.instructions).toEqual(["You code.", "../../shared/coding.md", "../../shared/team/My Notes/style.txt", "Keep notes.txt short."]);
  });

  it("pass the workspace's repoInstructions on to the goal", async () => {
    write("projects/app.yaml", PROJECT.replace("  base: main\n", "  base: main\n  repoInstructions: false\n"));
    const result = await build();
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.workspace.repoInstructions).toBe(false);
  });

  it("are fields or a name, never a path", async () => {
    write("shared/agents.yaml", AGENTS.replace(/  coder:\n[^]*?You code\.\n/, "  coder: ./team/coder.md\n"));
    expect(await errors()).toEqual([
      'agents.yaml:4 agents.coder: "./team/coder.md" isn\'t an agent\'s name: define the agent here, or name one of the repo\'s vendor agents, such as code-reviewer',
    ]);
  });
});

describe("agents chosen from several agents files", () => {
  const TEAM = (name: string) => `apiVersion: goals/v1alpha1
kind: Agents
plugins: [./${name}-plugin]
agents:
  coder:
    runner: claude-code
    model: \${pm}-model
    tools: [read]
    instructions: ./${name}.md
  reviewer:
    runner: claude-code
    model: opus
    tools: [read]
    instructions: You review.
`;
  beforeEach(() => {
    write("library/agents/backend.yaml", TEAM("backend"));
    write("library/agents/quality.yaml", TEAM("quality"));
  });
  const roles = (coder: [string, string], reviewer: [string, string]) => ({
    roles: { coder: { file: at(`library/agents/${coder[0]}.yaml`), agent: coder[1] }, reviewer: { file: at(`library/agents/${reviewer[0]}.yaml`), agent: reviewer[1] } },
  });

  it("takes each role's agent from its file, by its name there", async () => {
    const result = await build({ agents: roles(["backend", "coder"], ["quality", "coder"]) });
    expect(result).toMatchObject({
      ok: true,
      sources: [at("projects/app.yaml"), at("library/agents/backend.yaml"), at("library/agents/quality.yaml"), at("shared/loop.yaml")],
    });
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal).toMatchObject({
      agents: { coder: { model: "pnpm-model", instructions: ["../../library/agents/backend.md"] }, reviewer: { instructions: ["../../library/agents/quality.md"] } },
      plugins: ["../../plugins/backend", "../../library/agents/backend-plugin", "../../library/agents/quality-plugin"],
    });
  });

  it("says when one isn't there, or isn't chosen", async () => {
    expect(await errors({ agents: roles(["backend", "coder"], ["quality", "tester"]) })).toEqual([
      'quality.yaml:- agents: has no agent "tester", which was chosen for reviewer',
    ]);
    expect(await errors({ agents: { roles: { coder: { file: at("library/agents/backend.yaml"), agent: "coder" } } } })).toEqual([
      'loop.yaml:11 steps[0].gates[1].agent: "reviewer" has no agent chosen for it',
    ]);
    expect(await errors({ agents: roles(["backend", "coder"], ["nobody", "reviewer"]) })).toEqual([
      'nobody.yaml:- : isn\'t there, so it has no agent "reviewer" for reviewer',
    ]);
    await expect(build({ agents: { roles: { coder: { file: "backend.yaml", agent: "coder" } } } })).rejects.toThrow("agents.roles.coder.file must be an absolute path");
  });
});

describe("the repo's vendor agents", () => {
  const app = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: at("app") });
  const REVIEWER = "---\nname: code-reviewer\ndescription: Reviews.\nmodel: opus\ntools: Read, Grep, Bash(git diff*)\n---\nYou review.\n";
  beforeEach(() => {
    write("app/.claude/agents/code-reviewer.md", REVIEWER);
    app("init", "-q", "-b", "main");
    app("add", ".");
    app("commit", "-q", "-m", "first");
    write("shared/agents.yaml", AGENTS.replace(/  reviewer:\n[^]*?You review\.\n/, "  reviewer: code-reviewer\n"));
  });

  it("are found by plain name, as they are in the base commit, and run on their vendor", async () => {
    write("app/.claude/agents/code-reviewer.md", REVIEWER.replace("opus", "haiku"));
    const result = await build();
    expect(result.ok && result.sources).toContain(at("app/.claude/agents/code-reviewer.md"));
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.agents["reviewer"]).toEqual({
      runner: "claude-code",
      model: "opus",
      tools: { read: true, edit: false, shell: ["git diff*"], search: false, fetch: false, skills: false },
      skills: [],
      instructions: ["You review."],
    });
  });

  it("without a worktree, are as they are in the folder", async () => {
    write("projects/app.yaml", PROJECT.replace("  isolation: worktree\n  base: main", "  isolation: none"));
    write("app/.claude/agents/code-reviewer.md", REVIEWER.replace("opus", "haiku"));
    const result = await build();
    expect(result.ok && result.text).toContain("    model: haiku\n");
  });

  it("say why one can't be used", async () => {
    write("shared/agents.yaml", AGENTS.replace(/  reviewer:\n[^]*?You review\.\n/, "  reviewer: security\n"));
    write("app/.claude/agents/security.md", REVIEWER.replace("tools: Read, Grep, Bash(git diff*)\n", ""));
    expect(await errors()).toEqual([
      `agents.yaml:9 agents.reviewer: there's no agent "security" in the repo (.claude/agents/security.md); it's in the folder, but not in main`,
    ]);
    app("add", ".");
    app("commit", "-q", "-m", "security");
    expect(await errors()).toEqual(["agents.yaml:9 agents.reviewer: .claude/agents/security.md has no tools, which in Claude Code means every tool: name its tools"]);
  });

  it("names are plain names; paths have a slash or a dot", () => {
    expect(["code-reviewer", "a_b", "x1"].map(isAgentName)).toEqual([true, true, true]);
    expect(["./coder.md", "coder.md", "team/coder", "..", ".", "-x", "", "~/a.md"].map(isAgentName)).toEqual([false, false, false, false, false, false, false, false]);
  });
});

describe("parts given as text", () => {
  const text = (name: string, extra: object = {}) => ({ text: readFileSync(at(name), "utf8"), ...extra });

  it("build the same goal as their files, given the same folders", async () => {
    write("shared/team/coder.md", "You code.");
    write("shared/agents.yaml", AGENTS.replace("    instructions: You code.\n", "    instructions: ./team/coder.md\n"));
    const fromFiles = await build();
    const fromText = await build({
      project: text("projects/app.yaml", { dir: at("projects") }),
      agents: text("shared/agents.yaml", { dir: at("shared") }),
      loop: text("shared/loop.yaml"),
    });
    expect(fromText).toEqual({
      ok: true,
      // Only the files.
      sources: [],
      text: fromFiles.ok && fromFiles.text.replace("app.yaml, agents.yaml, loop.yaml", "project, agents, loop"),
    });
  });

  it("are called by their name in errors and the header", async () => {
    const loop = { text: LOOP.replace("type: check", "type: chek"), name: "build-and-review" };
    expect(await errors({ loop })).toEqual(["build-and-review:8 steps[0].gates[0].type: must be check, review or approval"]);
    const named = await build({ loop: { text: LOOP, name: "build-and-review" }, objective: { text: "Limit logins.", name: "login.md" } });
    expect(named).toMatchObject({ ok: true, text: expect.stringMatching(/^# Built from app\.yaml, agents\.yaml, build-and-review, login\.md\.\n/) });
    // An objective with no name isn't in the header, as before.
    expect(await errors({ objective: { text: "", name: "login.md" } })).toEqual(["login.md:- objective: is empty"]);
  });

  it("need a dir for relative paths", async () => {
    const project = text("projects/app.yaml", { name: "app" });
    const agents = { text: AGENTS.replace("agents:\n", "plugins: [./mine]\nagents:\n").replace("    instructions: You code.\n", "    instructions: ./team/coder.md\n") };
    const why = "is relative, but %s is text with no dir for it to start from: make it absolute, or give the part a dir";
    expect(await errors({ project, agents })).toEqual([
      `agents:9 agents.coder.instructions: ${why.replace("%s", "agents")}`,
      `app:8 plugins[0]: ${why.replace("%s", "app")}`,
      `agents:3 plugins[0]: ${why.replace("%s", "agents")}`,
      `app:7 instructions[0]: ${why.replace("%s", "app")}`,
      `app:4 workspace.path: ${why.replace("%s", "app")}`,
    ]);
    // Absolute paths need none.
    const absolute = PROJECT.replace("../app", JSON.stringify(at("app"))).replace("./rules.md", JSON.stringify(at("rules.md"))).replace("../plugins/backend", JSON.stringify(at("plugins/backend")));
    expect(await build({ project: { text: absolute } })).toMatchObject({ ok: true, sources: [at("shared/agents.yaml"), at("shared/loop.yaml")] });
  });
});

it("checks the name, the objective, and the steps together", async () => {
  expect(await errors({ name: "../Login", objective: { text: " \n" } })).toEqual([
    '-:- name: must be lowercase letters, digits and "-"',
    "-:- objective: is empty",
  ]);
  write("shared/loop.yaml", `${LOOP}  - { id: build, agent: coder, prompt: Again. }\n`);
  expect(await errors()).toEqual(['loop.yaml:- steps[1].id: "build" is already used by another step']);
});

it("refuses relative paths, which would depend on where it's started", async () => {
  await expect(build({ project: { file: "app.yaml" } })).rejects.toThrow("project must be an absolute path");
  await expect(build({ loop: { text: LOOP, dir: "shared" } })).rejects.toThrow("loop.dir must be an absolute path");
  await expect(build({ goalDir: "goals" })).rejects.toThrow("goalDir must be an absolute path");
});

it("builds from the templates", async () => {
  const docs = path.join(import.meta.dirname, "../../docs/templates");
  const result = await build({ project: { file: path.join(docs, "project.yaml") }, agents: { file: path.join(docs, "agents.yaml") }, loop: { file: path.join(docs, "loop.yaml") }, goalDir: docs });
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("command: pnpm test\n") });
  expect(result.ok && result.text).toContain("path: ../my-app");
});

it.each([
  ["calculator", "node check.mjs"],
  ["greeter", "node --test"],
])("builds from the shared-parts example: %s", async (project, test) => {
  const dir = path.join(import.meta.dirname, "../../docs/examples/shared-parts");
  const shared = path.join(dir, "shared");
  const result = await build({ project: { file: path.join(dir, `${project}.yaml`) }, agents: { file: path.join(shared, "agents.yaml") }, loop: { file: path.join(shared, "build-and-review.yaml") }, goalDir: dir });
  const parsed = result.ok && parseGoal(result.text);
  expect(parsed).toMatchObject({
    ok: true,
    goal: {
      workspace: { path: `./apps/${project}` },
      agents: { coder: { tools: { shell: [test] } }, reviewer: {} },
      steps: [{ gates: [{ command: test }, { agent: "reviewer" }] }],
    },
  });
});

describe("names and errors", () => {
  it("names a goal from its title, with a number when the name is taken", async () => {
    expect(await goalName("Limit logins!", () => false)).toBe("limit-logins");
    expect(await goalName("?!", () => false)).toBe("goal");
    expect(await goalName("A".repeat(39) + " b", () => false)).toBe("a".repeat(39));
    const taken = new Set(["limit-logins", "limit-logins-2"]);
    expect(await goalName("Limit logins", async (name) => taken.has(name))).toBe("limit-logins-3");
  });

  it("says an error on one line, from where it is", () => {
    expect(buildErrorText({ file: "/a/loop.yaml", line: 5, path: "steps[0].agent", message: "is wrong" })).toBe("/a/loop.yaml:5  steps[0].agent: is wrong");
    expect(buildErrorText({ file: "/a/nope.md", path: "", message: "isn't there" }, path.basename)).toBe("nope.md  isn't there");
    expect(buildErrorText({ path: "name", message: "is bad" })).toBe("name: is bad");
  });
});
