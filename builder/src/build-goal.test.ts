import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal } from "@telos/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGoal, type BuildOptions } from "./build-goal.ts";

let root: string;
const at = (file: string) => path.join(root, file);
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
instructionFiles: [./rules.md]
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
        agent: backend:reviewer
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
  buildGoal({ project: at("projects/app.yaml"), agents: at("shared/agents.yaml"), loop: at("shared/loop.yaml"), name: "login", objective: "Limit logins.\n", goalDir: at("goals/2026"), ...options });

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

instructionFiles:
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

steps:
  - id: build
    agent: coder
    prompt: Do it. Keep \${HOME} as it is.
    gates:
      - type: check
        command: pnpm test && pnpm lint
      - type: review
        agent: backend:reviewer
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
  write("shared/loop.yaml", LOOP.replace("agent: coder", "agent: backend:coder"));
  expect(await goalPlugins()).toEqual({ plugins: all, sources: expect.arrayContaining([at("shared/agents.yaml")]) });
});

it("works with only a runner from the agents file, and without worktree or vars", async () => {
  write("projects/app.yaml", PROJECT.replace("  isolation: worktree\n  base: main", "  isolation: none").replace("path: ../app", "path: .").replace(/vars:[^]*/, ""));
  write("shared/loop.yaml", LOOP.replace(/\$\{test\}.*/, "make").replace("agent: coder", "agent: builder"));
  write("shared/agents.yaml", "apiVersion: goals/v1alpha1\nkind: Agents\nrunner: claude-code\nagents: {}\n");
  const result = await build({ goalDir: at("projects") });
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("workspace:\n  path: .\n  isolation: none\n\nrunner: claude-code\n") });
  // Its agents are in the repo or a plugin, looked for in claude-code's places.
  expect(result.ok && result.text).not.toContain("\nagents:");
  expect(result.ok && result.sources).toHaveLength(3);

  // Without a runner, they can't be looked for.
  expect(await errors({ agents: undefined, goalDir: at("projects") })).toEqual([
    "loop.yaml:5 steps[0].agent: isn't in the agents file, and there's no runner to look for it with: build with an agents file that sets runner, or a default runner",
    "loop.yaml:11 steps[0].gates[1].agent: isn't in the agents file, and there's no runner to look for it with: build with an agents file that sets runner, or a default runner",
  ]);
  expect((await build({ agents: undefined, goalDir: at("projects") })).ok).toBe(false);
  const fromDefault = await build({ agents: undefined, goalDir: at("projects"), defaultRunner: "claude-code" });
  expect(fromDefault).toMatchObject({ ok: true, text: expect.stringContaining("\nrunner: claude-code\n") });
});

it("keeps the objective's text, whatever is in it", async () => {
  const objective = 'Say "${test}" # not a comment\n\n  - indented: yes\n\tand a very long line '.padEnd(300, "x");
  const result = await build({ objective });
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
    "agents.yaml:7 agents.coder.tools[0]: must be read, edit, shell, search or fetch; shell and fetch can take a list, e.g. shell: [\"pnpm *\"]",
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
  expect(await errors({ project: at("shared/loop.yaml"), loop: at("shared/agents.yaml"), agents: at("nope.yaml") })).toEqual([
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
    "loop.yaml:11 steps[0].gates[1].agent: isn't in the agents file, and there's no runner to look for it with: set runner in the agents file, or a default runner",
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
  const team = (coder: string, reviewer = "file: ./team/coder.yaml", top = "runner: claude-code\n") =>
    `apiVersion: goals/v1alpha1\nkind: Agents\n${top}agents:\n  coder: { ${coder} }\n  reviewer: { ${reviewer} }\n  unused: { file: ./nope.yaml }\n`;
  beforeEach(() => {
    write("shared/team/coder.yaml", AGENT);
    write("shared/loop.yaml", LOOP.replace("agent: backend:reviewer", "agent: reviewer"));
  });

  it("are copied in, once however many roles they play", async () => {
    write("shared/agents.yaml", team("file: ./team/coder.yaml", "file: team/coder.yaml, model: opus"));
    const result = await build();
    expect(result.ok && result.sources).toEqual([at("projects/app.yaml"), at("shared/agents.yaml"), at("shared/team/coder.yaml"), at("shared/loop.yaml")]);
    const goal = result.ok && parseGoal(result.text);
    expect(goal && goal.ok && goal.goal.agents).toEqual({
      coder: { source: "goal", runner: "claude-code", model: "sonnet", tools: { read: true, edit: false, shell: ["pnpm *"], search: false, fetch: false }, skills: ["house-style"], instructions: "You code." },
      // Only its model can be changed.
      reviewer: expect.objectContaining({ model: "opus", instructions: "You code." }),
    });
    expect(result.ok && result.text).toMatch(/^# Built from app\.yaml, agents\.yaml, coder\.yaml, loop\.yaml\./);
    // The goal's runner, so it isn't written again.
    expect(result.ok && result.text).not.toMatch(/\n {4}runner:/);
  });

  it("can name their own runner, and need one from somewhere", async () => {
    write("shared/team/coder.yaml", AGENT.replace("kind: Agent\n", "kind: Agent\nrunner: other\n"));
    write("shared/agents.yaml", team("file: ./team/coder.yaml"));
    const own = await build();
    expect(own.ok && own.text).toContain("  coder:\n    runner: other\n");

    write("shared/team/coder.yaml", AGENT);
    write("shared/agents.yaml", team("file: ./team/coder.yaml", undefined, ""));
    expect(await errors()).toEqual(["coder.yaml:1 : needs a runner: set one here, at the top of the agents file, or a default runner"]);
    expect(await build({ defaultRunner: "other" })).toMatchObject({ ok: true, text: expect.stringContaining("\nrunner: other\n") });
  });

  it("say which file and line a mistake is in", async () => {
    write("shared/agents.yaml", team("file: ./team/coder.yaml, use: coder"));
    expect(await errors()).toEqual(["agents.yaml:5 agents.coder.use: unknown field"]);
    write("shared/agents.yaml", team("file: ./team/coder.yaml", "file: ./team/gone.yaml"));
    expect(await errors()).toEqual([expect.stringMatching(/^gone\.yaml:- : couldn't read it: ENOENT/)]);
    write("shared/team/coder.yaml", AGENT.replace("[read, shell", "[fly, shell"));
    write("shared/agents.yaml", team("file: ./team/coder.yaml", "file: ./loop.yaml"));
    expect(await errors()).toEqual([
      'coder.yaml:4 tools[0]: must be read, edit, shell, search or fetch; shell and fetch can take a list, e.g. shell: ["pnpm *"]',
      "loop.yaml:2 kind: must be Agent",
    ]);
    write("shared/team/coder.yaml", AGENT.replace("${pm}", "${nope}"));
    expect(await errors()).toEqual([expect.stringMatching(/^coder\.yaml:4 tools\[1\]\.shell\[0\]: \$\{nope\} isn't in the project's vars/), "loop.yaml:2 kind: must be Agent"]);
  });
});

it("checks the name, the objective, and the steps together", async () => {
  expect(await errors({ name: "../Login", objective: " \n" })).toEqual([
    '-:- name: must be lowercase letters, digits and "-"',
    "-:- objective: is empty",
  ]);
  write("shared/loop.yaml", `${LOOP}  - { id: build, agent: coder, prompt: Again. }\n`);
  expect(await errors()).toEqual(['loop.yaml:- steps[1].id: "build" is already used by another step']);
});

it("refuses relative paths, which would depend on where it's started", async () => {
  await expect(build({ project: "app.yaml" })).rejects.toThrow("project must be an absolute path");
});

it("builds from the templates", async () => {
  const docs = path.join(import.meta.dirname, "../../docs/templates");
  const result = await build({ project: path.join(docs, "project.yaml"), agents: path.join(docs, "agents.yaml"), loop: path.join(docs, "loop.yaml"), goalDir: docs });
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("command: pnpm test\n") });
  expect(result.ok && result.text).toContain("path: ../my-app");
});

it.each([
  ["calculator", "node check.mjs"],
  ["greeter", "node --test"],
])("builds from the shared-parts example: %s", async (project, test) => {
  const dir = path.join(import.meta.dirname, "../../docs/examples/shared-parts");
  const shared = path.join(dir, "shared");
  const result = await build({ project: path.join(dir, `${project}.yaml`), agents: path.join(shared, "agents.yaml"), loop: path.join(shared, "build-and-review.yaml"), goalDir: dir });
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
