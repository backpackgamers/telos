import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal } from "@telos/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildErrorText, buildGoal, goalName, isAgentName, repoParts, type BuildOptions } from "./build-goal.ts";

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
const TEAM = `apiVersion: goals/v1alpha1
kind: Team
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
  write("shared/team.yaml", TEAM);
  write("shared/loop.yaml", LOOP);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const build = (options: Partial<BuildOptions> = {}) =>
  buildGoal({ project: file("projects/app.yaml"), team: file("shared/team.yaml"), loop: file("shared/loop.yaml"), name: "login", objective: { text: "Limit logins.\n" }, goalDir: at("goals/2026"), ...options });

async function errors(options?: Partial<BuildOptions>) {
  const result = await build(options);
  if (result.ok) throw new Error(`it was built:\n${result.text}`);
  return result.errors.map((e) => `${e.file ? path.basename(e.file) : "-"}:${e.line ?? "-"} ${e.path}: ${e.message}`);
}

it("builds a goal that needs none of its sources", async () => {
  const result = await build();
  expect(result).toEqual({
    ok: true,
    sources: [at("projects/app.yaml"), at("shared/team.yaml"), at("shared/loop.yaml")],
    text: `# Built from app.yaml, team.yaml, loop.yaml.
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

it("takes plugins from the project only, since they're every agent's", async () => {
  write("shared/team.yaml", TEAM.replace("agents:\n", "plugins: [./mine]\nagents:\n"));
  expect(await errors()).toEqual(["team.yaml:3 plugins: isn't set here: plugins are the project's"]);
});

it("works without worktree or vars", async () => {
  write("projects/app.yaml", PROJECT.replace("  isolation: worktree\n  base: main", "  isolation: none").replace("path: ../app", "path: .").replace(/vars:[^]*/, ""));
  write("shared/loop.yaml", LOOP.replace(/\$\{test\}.*/, "make"));
  write("shared/team.yaml", TEAM.replace(', shell: ["${pm} *"]', "").replace(/  unused:[^]*/, ""));
  const result = await build({ goalDir: at("projects") });
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("workspace:\n  path: .\n  isolation: none\n\nplugins:\n") });
});

it("needs every role the loop names in the team, since agents aren't looked up", async () => {
  write("shared/team.yaml", "apiVersion: goals/v1alpha1\nkind: Team\nagents: {}\n");
  expect(await errors()).toEqual([
    'loop.yaml:5 steps[0].agent: "coder" isn\'t in the team (team.yaml)',
    'loop.yaml:11 steps[0].gates[1].agent: "reviewer" isn\'t in the team (team.yaml)',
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
  write("shared/team.yaml", TEAM.replace("[read, shell", "[fly, shell"));
  write("shared/loop.yaml", LOOP.replace("type: check", "type: chek"));
  expect(await errors()).toEqual([
    "team.yaml:7 agents.coder.tools[0]: must be read, edit, shell, search, fetch or skills; shell and fetch can take a list, e.g. shell: [\"pnpm *\"]",
    "loop.yaml:8 steps[0].gates[0].type: must be check, review or approval",
  ]);
  write("projects/app.yaml", PROJECT.replace("base: main", "branch: mine").replace("maxRounds: 3, ", ""));
  expect(await errors()).toEqual([
    "app.yaml:3 workspace.base: is required",
    "app.yaml:6 workspace.branch: isn't set here: each goal gets its own, goals/<name>",
    "app.yaml:9 guardrails.maxRounds: is required",
    // Every file's mistakes at once.
    expect.stringContaining("team.yaml:7"),
    expect.stringContaining("loop.yaml:8"),
  ]);
});

it("says what's wrong with a variable, an unused agent's aside", async () => {
  write("projects/app.yaml", PROJECT.replace("  pm: pnpm\n", ""));
  const missing = "${pm} isn't in the project's vars; for a plain ${pm}, write $${pm}";
  expect(await errors()).toEqual([`loop.yaml:9 steps[0].gates[0].command: ${missing}`, `team.yaml:7 agents.coder.tools[1].shell[0]: ${missing}`]);
  write("shared/loop.yaml", LOOP.replace("${test}", "${constructor}"));
  expect((await errors())[0]).toContain("${constructor} isn't in");
});

it("says when a file is missing, or the wrong kind", async () => {
  expect(await errors({ project: file("shared/loop.yaml"), loop: file("shared/team.yaml"), team: file("nope.yaml") })).toEqual([
    "loop.yaml:2 kind: must be Project",
    "nope.yaml:- : isn't there",
    "team.yaml:2 kind: must be Loop",
  ]);
});

it("refuses a project that names its team or loop, which each build chooses", async () => {
  write("projects/app.yaml", `${PROJECT}team: ../shared/team.yaml\nloop: ../shared/loop.yaml\n`);
  expect(await errors()).toEqual([
    "app.yaml:13 team: isn't set here: choose a team for each goal when building",
    "app.yaml:14 loop: isn't set here: choose a loop for each goal when building",
  ]);
});

it("needs a runner on every agent, and nowhere else", async () => {
  write("projects/app.yaml", `${PROJECT}runner: claude-code\n`);
  expect(await errors()).toEqual(["app.yaml:13 runner: isn't set here: each agent names its own"]);
  write("projects/app.yaml", PROJECT);
  write("shared/team.yaml", TEAM.replace("kind: Team\n", "kind: Team\nrunner: claude-code\n").replace("  coder:\n    runner: claude-code\n", "  coder:\n"));
  expect(await errors()).toEqual(["team.yaml:3 runner: unknown field", "team.yaml:5 agents.coder.runner: is required"]);
});

describe("agents", () => {
  it("can share instructions files, from the goal's folder", async () => {
    write("shared/team/My Notes/style.txt", "Style.");
    write("shared/team.yaml", TEAM.replace("    instructions: You code.\n", "    instructions:\n      - You code.\n      - ./coding.md\n      - team/My Notes/style.txt\n      - Keep notes.txt short.\n"));
    const result = await build();
    const goal = result.ok && parseGoal(result.text);
    // Ending in .md, it's meant as a file, even when it isn't there yet.
    expect(goal && goal.ok && goal.goal.agents["coder"]?.instructions).toEqual(["You code.", "../../shared/coding.md", "../../shared/team/My Notes/style.txt", "Keep notes.txt short."]);
  });

  it("are fields, an agent file or a vendor agent's name", async () => {
    write("shared/team.yaml", TEAM.replace(/  coder:\n[^]*?You code\.\n/, "  coder: ./team/coder.yaml\n"));
    expect(await errors()).toEqual([
      'team.yaml:4 agents.coder: "./team/coder.yaml" isn\'t an agent: define it here, give an agent file\'s path (it ends in .md), or name one of the repo\'s agents, such as code-reviewer',
    ]);
  });
});

describe("agent files", () => {
  const AGENT = (name: string) => `---
apiVersion: goals/v1alpha1
kind: Agent
runner: claude-code
model: \${pm}-model
tools: [read]
---

# ${name}

Use \${pm}, as in ./style.md
`;
  beforeEach(() => {
    write("library/agents/backend.md", AGENT("backend"));
    write("library/agents/quality.md", AGENT("quality"));
  });
  const team = (coder: string, reviewer: string) => TEAM.replace(/  coder:\n[^]*?You review\.\n/, `  coder: ${coder}\n  reviewer: ${reviewer}\n`);

  it("are named for their file, unless they name themselves", async () => {
    write("library/agents/quality.md", AGENT("quality").replace("kind: Agent\n", "kind: Agent\nname: Quality bar\n"));
    write("shared/team.yaml", team("../library/agents/backend.md", "../library/agents/quality.md"));
    const result = await build();
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && [goal.goal.agents.coder?.name, goal.goal.agents.reviewer?.name]).toEqual(["backend", "Quality bar"]);
  });

  it("are read from the team's folder, with what's below their frontmatter as instructions", async () => {
    write("shared/team.yaml", team("../library/agents/backend.md", JSON.stringify(at("library/agents/quality.md"))));
    const result = await build();
    expect(result).toMatchObject({
      ok: true,
      sources: [at("projects/app.yaml"), at("shared/team.yaml"), at("library/agents/backend.md"), at("library/agents/quality.md"), at("shared/loop.yaml")],
      text: expect.stringMatching(/^# Built from app\.yaml, team\.yaml, backend\.md, quality\.md, loop\.yaml\.\n/),
    });
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.agents).toEqual({
      coder: { name: "backend", runner: "claude-code", model: "pnpm-model", tools: expect.objectContaining({ read: true }), skills: [], instructions: ["# backend\n\nUse pnpm, as in ./style.md"] },
      reviewer: expect.objectContaining({ instructions: ["# quality\n\nUse pnpm, as in ./style.md"] }),
    });
  });

  it("can play more than one role", async () => {
    write("shared/team.yaml", team("../library/agents/backend.md", "../library/agents/backend.md"));
    const result = await build();
    expect(result.ok && result.sources).toEqual([at("projects/app.yaml"), at("shared/team.yaml"), at("library/agents/backend.md"), at("shared/loop.yaml")]);
  });

  it("say what's wrong, in the team or in the agent file", async () => {
    write("shared/team.yaml", team("../library/agents/nope.md", "../library/agents/quality.md"));
    write("library/agents/quality.md", AGENT("quality").replace("tools: [read]", "tools: [fly]\nplugins: [./mine]"));
    expect(await errors()).toEqual([
      "team.yaml:4 agents.coder: ../library/agents/nope.md isn't there",
      'quality.md:6 tools[0]: must be read, edit, shell, search, fetch or skills; shell and fetch can take a list, e.g. shell: ["pnpm *"]',
      "quality.md:7 plugins: isn't set here: plugins are the project's",
    ]);
    write("library/agents/quality.md", AGENT("quality").replace("kind: Agent", "kind: Team"));
    write("shared/team.yaml", team("../library/agents/backend.md", "../library/agents/quality.md"));
    expect(await errors()).toEqual(["quality.md:3 kind: must be Agent"]);
    write("library/agents/quality.md", AGENT("quality").replace("Use ${pm}", "Use ${nope}"));
    expect(await errors()).toEqual(["quality.md:9 instructions: ${nope} isn't in the project's vars; for a plain ${nope}, write $${nope}"]);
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
    write("shared/team.yaml", TEAM.replace(/  reviewer:\n[^]*?You review\.\n/, "  reviewer: code-reviewer\n"));
  });

  it("are found by plain name, as they are in the repo's folder, committed or not, and run on their vendor", async () => {
    write("app/.claude/agents/code-reviewer.md", REVIEWER.replace("opus", "haiku"));
    const result = await build();
    expect(result.ok && result.sources).toContain(at("app/.claude/agents/code-reviewer.md"));
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.agents["reviewer"]).toEqual({
      name: "code-reviewer",
      runner: "claude-code",
      model: "haiku",
      tools: { read: true, edit: false, shell: ["git diff*"], search: false, fetch: false, skills: false },
      skills: [],
      instructions: ["You review."],
    });
  });

  it("say why one can't be used", async () => {
    write("shared/team.yaml", TEAM.replace(/  reviewer:\n[^]*?You review\.\n/, "  reviewer: security\n"));
    expect(await errors()).toEqual([
      `team.yaml:9 agents.reviewer: there's no agent "security" in the repo: not in .telos/agents, or a vendor's folder, such as .claude/agents`,
    ]);
    write("app/.claude/agents/security.md", REVIEWER.replace("tools: Read, Grep, Bash(git diff*)\n", ""));
    expect(await errors()).toEqual(["team.yaml:9 agents.reviewer: .claude/agents/security.md has no tools, which in Claude Code means every tool: name its tools"]);
  });

  it("are listed for a project, as building would find them", async () => {
    write("app/.claude/agents/new.md", REVIEWER);
    expect(await repoParts(file("projects/app.yaml"))).toEqual({
      ok: true,
      loops: [],
      agents: [
        expect.objectContaining({ name: "code-reviewer", runner: "claude-code", ok: true, agent: expect.objectContaining({ model: "opus" }) }),
        expect.objectContaining({ name: "new", ok: true }),
      ],
    });
    expect(await repoParts({ text: PROJECT, name: "app" })).toEqual({ ok: false, errors: [{ file: "app", line: 4, path: "workspace.path", message: "is relative, but app is text with no dir for it to start from" }] });
    expect(await repoParts({ text: PROJECT, dir: at("projects/x") })).toEqual({ ok: false, errors: [{ file: "project", path: "workspace", message: `${at("projects/app")} isn't a folder` }] });
    expect(await repoParts({ text: "kind: Project\n" })).toMatchObject({ ok: false, errors: [{ file: "project", path: "apiVersion" }] });
  });

  it("can be telos's own, for any vendor, in .telos/agents", async () => {
    const own = "---\napiVersion: goals/v1alpha1\nkind: Agent\nrunner: copilot\nmodel: m\ntools: [read, shell: [\"${pm} test\"]]\n---\nYou look for holes.\n";
    write("shared/team.yaml", TEAM.replace(/  reviewer:\n[^]*?You review\.\n/, "  reviewer: security\n"));
    write("app/.telos/agents/security.md", own);
    const result = await build();
    expect(result.ok && result.sources).toContain(at("app/.telos/agents/security.md"));
    // As any agent file, with its vars filled in.
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.agents["reviewer"]).toMatchObject({ name: "security", runner: "copilot", model: "m", tools: { shell: ["pnpm test"] }, instructions: ["You look for holes."] });

    write("app/.telos/agents/code-reviewer.md", own);
    write("app/.telos/agents/wrong.md", own.replace("model: m\n", ""));
    const twice = '"code-reviewer" is more than one agent (.telos/agents/code-reviewer.md and .claude/agents/code-reviewer.md); keep one';
    expect(await repoParts(file("projects/app.yaml"))).toEqual({
      ok: true,
      loops: [],
      agents: [
        { name: "code-reviewer", file: ".telos/agents/code-reviewer.md", ok: false, errors: [twice] },
        expect.objectContaining({ name: "security", runner: "copilot", file: ".telos/agents/security.md", ok: true, agent: expect.objectContaining({ model: "m" }) }),
        { name: "wrong", file: ".telos/agents/wrong.md", ok: false, errors: [expect.stringMatching(/^\.telos\/agents\/wrong\.md.*model/)] },
      ],
    });
    write("shared/team.yaml", TEAM.replace(/  reviewer:\n[^]*?You review\.\n/, "  reviewer: code-reviewer\n"));
    expect(await errors()).toEqual([`team.yaml:9 agents.reviewer: ${twice}`]);
  });

  it("are listed with the repo's loops, in .telos/loops", async () => {
    write("app/.telos/loops/ours.yaml", LOOP);
    write("app/.telos/loops/wrong.yaml", "kind: Loop\n");
    expect(await repoParts(file("projects/app.yaml"))).toMatchObject({
      ok: true,
      loops: [
        { name: "ours", file: at("app/.telos/loops/ours.yaml"), roles: ["coder", "reviewer"], problems: [] },
        { name: "wrong", problems: [{ path: "apiVersion" }] },
      ],
    });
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
    write("shared/team.yaml", TEAM.replace("    instructions: You code.\n", "    instructions: ./team/coder.md\n"));
    const fromFiles = await build();
    const fromText = await build({
      project: text("projects/app.yaml", { dir: at("projects") }),
      team: text("shared/team.yaml", { dir: at("shared") }),
      loop: text("shared/loop.yaml"),
    });
    expect(fromText).toEqual({
      ok: true,
      // Only the files.
      sources: [],
      text: fromFiles.ok && fromFiles.text.replace("app.yaml, team.yaml, loop.yaml", "project, team, loop"),
    });
  });

  it("are called by their name in errors and the header", async () => {
    const loop = { text: LOOP.replace("type: check", "type: chek"), name: "build-and-review" };
    expect(await errors({ loop })).toEqual(["build-and-review:8 steps[0].gates[0].type: must be check, review or approval"]);
    const named = await build({ loop: { text: LOOP, name: "build-and-review" }, objective: { text: "Limit logins.", name: "login.md" } });
    expect(named).toMatchObject({ ok: true, text: expect.stringMatching(/^# Built from app\.yaml, team\.yaml, build-and-review, login\.md\.\n/) });
    // An objective with no name isn't in the header, as before.
    expect(await errors({ objective: { text: "", name: "login.md" } })).toEqual(["login.md:- objective: is empty"]);
  });

  it("need a dir for relative paths", async () => {
    const project = text("projects/app.yaml", { name: "app" });
    const team = { text: TEAM.replace("    instructions: You code.\n", "    instructions: ./team/coder.md\n") };
    const why = "is relative, but %s is text with no dir for it to start from: make it absolute, or give the part a dir";
    expect(await errors({ project, team })).toEqual([
      `team:8 agents.coder.instructions: ${why.replace("%s", "team")}`,
      `app:8 plugins[0]: ${why.replace("%s", "app")}`,
      `app:7 instructions[0]: ${why.replace("%s", "app")}`,
      `app:4 workspace.path: ${why.replace("%s", "app")}`,
    ]);
    // Absolute paths need none.
    const absolute = PROJECT.replace("../app", JSON.stringify(at("app"))).replace("./rules.md", JSON.stringify(at("rules.md"))).replace("../plugins/backend", JSON.stringify(at("plugins/backend")));
    expect(await build({ project: { text: absolute } })).toMatchObject({ ok: true, sources: [at("shared/team.yaml"), at("shared/loop.yaml")] });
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
  const result = await build({ project: { file: path.join(docs, "project.yaml") }, team: { file: path.join(docs, "team.yaml") }, loop: { file: path.join(docs, "loop.yaml") }, goalDir: docs });
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("command: pnpm test\n") });
  expect(result.ok && result.text).toContain("path: ../my-app");
});

it.each([
  ["calculator", "node check.mjs"],
  ["greeter", "node --test"],
])("builds from the shared-parts example: %s", async (project, test) => {
  const dir = path.join(import.meta.dirname, "../../docs/examples/shared-parts");
  const shared = path.join(dir, "shared");
  const result = await build({ project: { file: path.join(dir, `${project}.yaml`) }, team: { file: path.join(shared, "team.yaml") }, loop: { file: path.join(shared, "build-and-review.yaml") }, goalDir: dir });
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
    const project = { text: PROJECT, dir: at("projects") }; // for ../app, which isn't there
    expect(await goalName("Limit logins!", project)).toBe("limit-logins");
    expect(await goalName("?!", project)).toBe("goal");
    expect(await goalName("A".repeat(39) + " b", project)).toBe("a".repeat(39));
    expect(await goalName("Limit logins", project, new Set(["limit-logins", "limit-logins-2"]))).toBe("limit-logins-3");
  });

  it("doesn't name a goal so that its branch is one the repo has", async () => {
    mkdirSync(at("app"));
    const app = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: at("app") });
    app("init", "-q", "-b", "main");
    app("commit", "-q", "--allow-empty", "-m", "start");
    const result = await build({ name: "limit-logins" });
    const goal = result.ok && parseGoal(result.text);
    if (!goal || !goal.ok || goal.goal.workspace.isolation !== "worktree") throw new Error("not built");
    app("branch", goal.goal.workspace.branch); // the one a goal of that name gets
    const dir = at("projects");
    expect(await goalName("Limit logins", { text: PROJECT, dir })).toBe("limit-logins-2");
    // Without worktrees, goals have no branches.
    expect(await goalName("Limit logins", { text: PROJECT.replace("isolation: worktree\n  base: main", "isolation: none"), dir })).toBe("limit-logins");
  });

  it("says an error on one line, from where it is", () => {
    expect(buildErrorText({ file: "/a/loop.yaml", line: 5, path: "steps[0].agent", message: "is wrong" })).toBe("/a/loop.yaml:5  steps[0].agent: is wrong");
    expect(buildErrorText({ file: "/a/nope.md", path: "", message: "isn't there" }, path.basename)).toBe("nope.md  isn't there");
    expect(buildErrorText({ path: "name", message: "is bad" })).toBe("name: is bad");
  });
});
