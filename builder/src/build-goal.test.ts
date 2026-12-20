import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal } from "@telos/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGoal, isLibraryName, type BuildOptions } from "./build-goal.ts";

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
runner: claude-code
agents:
  coder:
    model: sonnet
    tools: [read, shell: ["\${pm} *"]]
    instructions: You code.
  reviewer:
    model: opus
    tools: [read]
    instructions: You review.
  unused:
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

runner: claude-code

plugins:
  - ../../plugins/backend

agents:
  coder:
    model: sonnet
    tools:
      - read
      - shell:
          - pnpm *
    instructions: You code.
  reviewer:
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
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("workspace:\n  path: .\n  isolation: none\n\nrunner: claude-code\n") });
});

it("needs every agent the loop names in the agents file, since agents aren't looked up", async () => {
  write("shared/agents.yaml", "apiVersion: goals/v1alpha1\nkind: Agents\nrunner: claude-code\nagents: {}\n");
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
  expect(await errors({ objective: { file: at("notes/nope.md") } })).toEqual([expect.stringMatching(/^nope\.md:- : couldn't read it: ENOENT/)]);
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
    expect.stringMatching(/^nope\.yaml:- : couldn't read it: ENOENT/),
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

it("takes the runner from the agents file, or else the default", async () => {
  write("projects/app.yaml", `${PROJECT}runner: claude-code\n`);
  expect(await errors()).toEqual(["app.yaml:13 runner: isn't set here: set it in the agents file"]);

  write("projects/app.yaml", PROJECT);
  // The agents file's comes first.
  const fromFile = await build({ defaultRunner: "other" });
  expect(fromFile.ok && fromFile.text).toContain("\nrunner: claude-code\n");
  write("shared/agents.yaml", AGENTS.replace("runner: claude-code\n", ""));
  expect(await errors()).toEqual([
    "agents.yaml:4 agents.coder: needs a runner: set one here, at the top of the file, or a default runner",
    "agents.yaml:8 agents.reviewer: needs a runner: set one here, at the top of the file, or a default runner",
  ]);
  const fromDefault = await build({ defaultRunner: "other" });
  expect(fromDefault).toMatchObject({ ok: true, text: expect.stringContaining("\nrunner: other\n") });
});

const AGENT = `apiVersion: goals/v1alpha1
kind: Agent
model: sonnet
tools: [read, shell: ["\${pm} *"]]
skills: [house-style]
instructions: You code.
`;

describe("agent files", () => {
  /** An agents file whose coder and reviewer roles come from files. */
  const team = (coder: string, reviewer = "./team/coder.yaml", top = "runner: claude-code\n") =>
    `apiVersion: goals/v1alpha1\nkind: Agents\n${top}agents:\n  coder: ${coder}\n  reviewer: ${reviewer}\n  unused: ./nope.yaml\n`;
  beforeEach(() => {
    write("shared/team/coder.yaml", AGENT);
    write("shared/loop.yaml", LOOP.replace("agent: reviewer", "agent: reviewer"));
  });

  it("are copied in, once however many roles they play", async () => {
    write("shared/agents.yaml", team("./team/coder.yaml", "team/coder.yaml"));
    const result = await build();
    expect(result.ok && result.sources).toEqual([at("projects/app.yaml"), at("shared/agents.yaml"), at("shared/team/coder.yaml"), at("shared/loop.yaml")]);
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.agents).toEqual({
      coder: { runner: "claude-code", model: "sonnet", tools: { read: true, edit: false, shell: ["pnpm *"], search: false, fetch: false, skills: false }, skills: ["house-style"], instructions: ["You code."] },
      reviewer: expect.objectContaining({ model: "sonnet", instructions: ["You code."] }),
    });
    expect(result.ok && result.text).toMatch(/^# Built from app\.yaml, agents\.yaml, coder\.yaml, loop\.yaml\./);
    // The goal's runner, so it isn't written again.
    expect(result.ok && result.text).not.toMatch(/\n {4}runner:/);
  });

  it("pass the workspace's repoInstructions on to the goal", async () => {
    write("projects/app.yaml", PROJECT.replace("  base: main\n", "  base: main\n  repoInstructions: false\n"));
    const result = await build();
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.workspace.repoInstructions).toBe(false);
  });

  it("have their instruction files moved to start from the goal's folder", async () => {
    write("shared/team/My Notes/style.txt", "Style.");
    write("shared/team/coder.yaml", AGENT.replace("instructions: You code.", "instructions:\n  - You code.\n  - ./coding.md\n  - My Notes/style.txt\n  - Keep notes.txt short."));
    write("shared/agents.yaml", team("./team/coder.yaml"));
    const result = await build();
    const goal = result.ok && parseGoal(result.text);
    // Ending in .md, it's meant as a file, even when it isn't there yet.
    expect(goal && goal.ok && goal.goal.agents["coder"]?.instructions).toEqual(["You code.", "../../shared/team/coding.md", "../../shared/team/My Notes/style.txt", "Keep notes.txt short."]);
  });

  it("can name their own runner, and need one from somewhere", async () => {
    write("shared/team/coder.yaml", AGENT.replace("kind: Agent\n", "kind: Agent\nrunner: other\n"));
    write("shared/agents.yaml", team("./team/coder.yaml"));
    const own = await build();
    expect(own.ok && own.text).toContain("  coder:\n    runner: other\n");

    write("shared/team/coder.yaml", AGENT);
    write("shared/agents.yaml", team("./team/coder.yaml", undefined, ""));
    expect(await errors()).toEqual(["coder.yaml:1 : needs a runner: set one here, at the top of the agents file, or a default runner"]);
    expect(await build({ defaultRunner: "other" })).toMatchObject({ ok: true, text: expect.stringContaining("\nrunner: other\n") });
  });

  it("say which file and line a mistake is in", async () => {
    write("shared/agents.yaml", team("./team/coder.yaml", "./team/gone.yaml"));
    expect(await errors()).toEqual([expect.stringMatching(/^gone\.yaml:- : couldn't read it: ENOENT/)]);
    write("shared/team/coder.yaml", AGENT.replace("[read, shell", "[fly, shell"));
    write("shared/agents.yaml", team("./team/coder.yaml", "./loop.yaml"));
    expect(await errors()).toEqual([
      'coder.yaml:4 tools[0]: must be read, edit, shell, search, fetch or skills; shell and fetch can take a list, e.g. shell: ["pnpm *"]',
      "loop.yaml:2 kind: must be Agent",
    ]);
    write("shared/team/coder.yaml", AGENT.replace("${pm}", "${nope}"));
    expect(await errors()).toEqual([expect.stringMatching(/^coder\.yaml:4 tools\[1\]\.shell\[0\]: \$\{nope\} isn't in the project's vars/), "loop.yaml:2 kind: must be Agent"]);
  });
});

describe("parts given as text", () => {
  const text = (name: string, extra: object = {}) => ({ text: readFileSync(at(name), "utf8"), ...extra });

  it("build the same goal as their files, given the same folders", async () => {
    write("shared/team/coder.yaml", AGENT);
    write("shared/agents.yaml", AGENTS.replace("  coder:\n    model: sonnet\n    tools: [read, shell: [\"${pm} *\"]]\n    instructions: You code.\n", "  coder: ./team/coder.yaml\n"));
    const fromFiles = await build();
    const fromText = await build({
      project: text("projects/app.yaml", { dir: at("projects") }),
      agents: text("shared/agents.yaml", { dir: at("shared") }),
      loop: text("shared/loop.yaml"),
    });
    expect(fromText).toEqual({
      ok: true,
      // Only the files: the agent file is still one.
      sources: [at("shared/team/coder.yaml")],
      text: fromFiles.ok && fromFiles.text.replace("app.yaml, agents.yaml, coder.yaml, loop.yaml", "project, agents, coder.yaml, loop"),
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
    const agents = { text: AGENTS.replace("agents:\n", "plugins: [./mine]\nagents:\n").replace(/  coder:\n[^]*?You code\.\n/, "  coder: ./team/coder.yaml\n") };
    const why = "is relative, but %s is text with no dir for it to start from: make it absolute, or give the part a dir";
    expect(await errors({ project, agents })).toEqual([
      `agents:6 agents.coder: ${why.replace("%s", "agents")}`,
      `app:8 plugins[0]: ${why.replace("%s", "app")}`,
      `agents:4 plugins[0]: ${why.replace("%s", "agents")}`,
      `app:7 instructions[0]: ${why.replace("%s", "app")}`,
      `app:4 workspace.path: ${why.replace("%s", "app")}`,
    ]);
    // Absolute paths need none.
    const absolute = PROJECT.replace("../app", JSON.stringify(at("app"))).replace("./rules.md", JSON.stringify(at("rules.md"))).replace("../plugins/backend", JSON.stringify(at("plugins/backend")));
    expect(await build({ project: { text: absolute } })).toMatchObject({ ok: true, sources: [at("shared/agents.yaml"), at("shared/loop.yaml")] });
  });
});

describe("the library", () => {
  const library = () => at("library");
  beforeEach(() => {
    write("library/agents/platform-engineer.yaml", AGENT.replace("skills: [house-style]", "skills: [house-style, testing, repo:other]"));
    write("library/loops/build-and-review.yaml", LOOP);
    write("library/skills/house-style/SKILL.md", "---\nname: house-style\ndescription: x\n---\n");
  });
  const team = (from: string) => AGENTS.replace(/  coder:\n[^]*?You code\.\n/, `  coder: ${from}\n`);

  it("has agents and loops found by plain name", async () => {
    write("shared/agents.yaml", team("platform-engineer"));
    const result = await build({ library: library(), loop: { library: "build-and-review" } });
    expect(result).toMatchObject({
      ok: true,
      sources: [at("projects/app.yaml"), at("shared/agents.yaml"), at("library/agents/platform-engineer.yaml"), at("library/loops/build-and-review.yaml")],
      text: expect.stringMatching(/^# Built from app\.yaml, agents\.yaml, platform-engineer\.yaml, build-and-review\.yaml\./),
    });
    const goal = result.ok && parseGoal(result.text);
    // Only the library's own skills are renamed; the library is a plugin of every goal.
    expect(goal && goal.ok && goal.goal).toMatchObject({
      agents: { coder: { skills: ["library:house-style", "testing", "repo:other"] } },
      plugins: ["../../plugins/backend", library()],
    });
  });

  it("works from text with no dir, since names aren't paths", async () => {
    write("shared/agents.yaml", team("platform-engineer"));
    const result = await build({ library: library(), agents: { text: readFileSync(at("shared/agents.yaml"), "utf8") } });
    expect(result).toMatchObject({ ok: true });
  });

  it("is a plugin only of goals whose agents use its skills", async () => {
    // An agent from a file keeps its plain skill names, for the repo's.
    write("shared/team/coder.yaml", AGENT);
    write("shared/agents.yaml", team("./team/coder.yaml"));
    const unused = await build({ library: library() });
    expect(unused.ok && unused.text).toContain("    skills:\n      - house-style\n");
    expect(unused.ok && unused.text).not.toContain(library());

    // Any agent can name one of its skills.
    write("shared/team/coder.yaml", AGENT.replace("[house-style]", "[library:house-style]"));
    const used = await build({ library: library() });
    expect(used.ok && used.text).toContain(`  - ${library()}\n`);

    // A library that isn't there, or has no skills, is an empty one.
    write("shared/agents.yaml", team("platform-engineer"));
    rmSync(at("library/skills"), { recursive: true });
    const without = await build({ library: library() });
    expect(without.ok && without.text).toContain("      - house-style\n");
    expect(without.ok && without.text).not.toContain(library());
    write("shared/agents.yaml", AGENTS);
    expect(await build({ library: at("nowhere") })).toMatchObject({ ok: true });
  });

  it("says when a name isn't in it, or there's no library", async () => {
    write("shared/agents.yaml", team("nope"));
    expect(await errors({ library: library(), loop: { library: "gone" } })).toEqual([
      `-:- loop: the library has no loop "gone" (no ${path.join(library(), "loops", "gone.yaml")})`,
    ]);
    expect(await errors({ library: library() })).toEqual([`agents.yaml:5 agents.coder: the library has no agent "nope" (no ${path.join(library(), "agents", "nope.yaml")})`]);
    expect(await errors()).toEqual(['agents.yaml:5 agents.coder: "nope" is a name, so it\'s looked up in the library, but there\'s none: give a path, such as ./nope.yaml']);
    expect(await errors({ loop: { library: "gone" } })).toEqual([
      '-:- loop: "gone" is a name, so it\'s looked up in the library, but there\'s none: give a path, such as ./gone.yaml',
    ]);
  });

  it("must be a plugin the engine can use, when a goal uses it", async () => {
    write("library/hooks/hooks.json", "{}");
    expect(await build({ library: library() })).toMatchObject({ ok: true });
    write("shared/agents.yaml", team("platform-engineer"));
    expect(await errors({ library: library() })).toEqual([expect.stringMatching(/^library:- : the library can't be used for its skills: it has hooks; only plugins with just skills/)]);
    await expect(build({ library: "library" })).rejects.toThrow("library must be an absolute path");
  });

  it("names are plain names; paths have a slash or a dot", () => {
    expect(["platform-engineer", "a_b", "x1"].map(isLibraryName)).toEqual([true, true, true]);
    expect(["./coder.yaml", "coder.yaml", "team/coder", "..", ".", "-x", ""].map(isLibraryName)).toEqual([false, false, false, false, false, false, false]);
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
