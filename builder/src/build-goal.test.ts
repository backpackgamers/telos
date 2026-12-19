import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal } from "@telos/engine";
import { afterEach, beforeEach, expect, it } from "vitest";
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

it("works without agents, worktree or vars", async () => {
  write("projects/app.yaml", PROJECT.replace("  isolation: worktree\n  base: main", "  isolation: none").replace("path: ../app", "path: .").replace(/vars:[^]*/, ""));
  write("shared/loop.yaml", LOOP.replace(/\$\{test\}.*/, "make"));
  const result = await build({ agents: undefined, goalDir: at("projects") });
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("workspace:\n  path: .\n  isolation: none\n\n") });
  expect(result.ok && result.text).not.toContain("\nagents:");
  // Its agents are in the repo or a plugin, whose folders say their vendor.
  expect(result.ok && result.text).not.toContain("\nrunner:");
  expect(result.ok && result.sources).toHaveLength(2);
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

it("takes the runner from the agents file, for the agents written there", async () => {
  write("projects/app.yaml", `${PROJECT}runner: claude-code\n`);
  write("shared/agents.yaml", AGENTS.replace("runner: claude-code\n", "").replace("  coder:\n", "  coder:\n    runner: claude-code\n"));
  expect(await errors()).toEqual([
    "app.yaml:13 runner: isn't set here: set it in the agents file, for the agents written there",
    "agents.yaml:9 agents.unused: needs a runner: set one here, or at the top of the file",
  ]);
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
