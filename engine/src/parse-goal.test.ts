import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseGoal } from "./parse-goal.ts";

/** A small valid goal. Tests change it with `edit`, so line numbers are easy to follow. */
const BASE = `apiVersion: goals/v1alpha1
kind: Goal
metadata:
  name: fix-login
objective: Fix the login bug.
workspace:
  path: ../my-app
  isolation: none
runner: claude-code
agents:
  coder:
    model: claude-sonnet-5-5
    tools: [read, edit]
    instructions: You write code.
steps:
  - id: build
    agent: coder
    prompt: Fix it.
    gates:
      - type: check
        command: pnpm test
guardrails:
  maxRounds: 3
  maxTokens: 1000
  maxMinutes: 10
`;

function edit(...changes: [from: string, to: string][]): string {
  return changes.reduce((yaml, [from, to]) => {
    if (yaml.split(from).length !== 2) throw new Error(`"${from}" must be in the goal exactly once`);
    return yaml.replace(from, () => to);
  }, BASE);
}

function goalFrom(yaml: string) {
  const result = parseGoal(yaml);
  if (!result.ok) throw new Error(JSON.stringify(result.errors, null, 2));
  return result.goal;
}

/** Errors as "line path: message". */
function errorsFrom(yaml: string): string[] {
  const result = parseGoal(yaml);
  return result.ok ? [] : result.errors.map((e) => `${e.line} ${e.path}: ${e.message}`);
}

describe("a valid goal", () => {
  it("reads the template in docs/", () => {
    const file = path.join(import.meta.dirname, "../../docs/templates/goal.yaml");
    expect(goalFrom(readFileSync(file, "utf8"))).toEqual({
      name: "login-rate-limit",
      objective: "Limit failed logins to 5 per minute per IP. Return 429 with Retry-After.",
      instructions: [{ file: "./house-rules.md" }, { text: "Run pnpm lint before you finish." }],
      plugins: ["../plugins/backend"],
      workspace: {
        path: "../my-app",
        isolation: "worktree",
        branch: "goals/login-rate-limit",
        base: "main",
        setup: "pnpm install",
      },
      agents: {
        coder: {
          runner: "claude-code",
          model: "claude-sonnet-5-5",
          tools: { read: true, edit: true, shell: ["pnpm *", "git diff*"], search: false, fetch: false },
          skills: ["test-runner", "backend:api-style"],
          instructions: [{ text: "You are a careful backend engineer." }],
        },
        reviewer: {
          runner: "claude-code",
          model: "claude-opus-5-5",
          tools: { read: true, edit: false, shell: ["git diff*"], search: false, fetch: false },
          skills: [],
          instructions: [{ text: "You review changes for bugs and missing tests." }],
        },
      },
      steps: [
        {
          id: "plan",
          agent: "coder",
          prompt: "Write a short implementation plan to docs/plan.md. Change nothing else.",
          gates: [{ type: "approval" }],
        },
        {
          id: "build",
          agent: "coder",
          prompt: "Implement docs/plan.md, with tests.",
          gates: [
            { type: "check", command: "pnpm test" },
            { type: "review", agent: "reviewer", prompt: "Review the changes for bugs and missing tests." },
          ],
        },
      ],
      guardrails: { maxRounds: 3, maxTokens: 250000, maxMinutes: 30 },
    });
  });

  it("needs a runner at the top only for agents that don't name their own", () => {
    const own = edit(["runner: claude-code\n", ""], ["  coder:\n", "  coder:\n    runner: claude-code\n"]);
    expect(goalFrom(own).agents.coder).toMatchObject({ runner: "claude-code" });
  });

  it("needs no gates or workspace path", () => {
    const goal = goalFrom(edit(["    gates:\n      - type: check\n        command: pnpm test\n", ""], ["  path: ../my-app\n", ""]));
    expect(goal.steps[0]?.gates).toEqual([]);
    expect(goal.workspace).toEqual({ isolation: "none" });
  });

  it("reads Windows line endings and a byte order mark", () => {
    expect(goalFrom("﻿" + BASE.replaceAll("\n", "\r\n"))).toEqual(goalFrom(BASE));
  });
});

describe("instructions", () => {
  it("are files when they're a path ending in .md, and text otherwise", () => {
    const yaml = edit(["instructions: You write code.", "instructions:\n      - ./my-instructions/AGENTS.md\n      - Keep the plan in docs/plan.md\n      - ROLE.MD\n      - ../My Docs/rules.md\n      - D:\\My Docs\\rules.md\n      - Read my notes.md"]);
    expect(goalFrom(yaml).agents["coder"]?.instructions).toEqual([{ file: "./my-instructions/AGENTS.md" }, { text: "Keep the plan in docs/plan.md" }, { file: "ROLE.MD" }, { file: "../My Docs/rules.md" }, { file: "D:\\My Docs\\rules.md" }, { text: "Read my notes.md" }]);
    expect(goalFrom(edit(["instructions: You write code.", "instructions: coder.md"])).agents["coder"]?.instructions).toEqual([{ file: "coder.md" }]);
  });
});

describe("errors", () => {
  it.each<[string, string, string[]]>([
    ["an empty file", "", ["1 : the file is empty"]],
    ["a file that isn't fields", "just text", ["1 : must be a list of fields, starting with apiVersion"]],
    ["no version", edit(["apiVersion: goals/v1alpha1\n", ""]), ["1 apiVersion: is required (goals/v1alpha1)"]],
    ["only the version when it's unknown", edit(["v1alpha1", "v9"], ["kind: Goal", "kind: Nope"]), ["1 apiVersion: isn't supported; use goals/v1alpha1"]],
    ["another kind", edit(["kind: Goal", "kind: Agent"]), ["2 kind: must be Goal"]],
    ["a misspelled field", edit(["maxTokens", "maxToken"]), ["22 guardrails.maxTokens: is required", "24 guardrails.maxToken: unknown field"]],
    ["a field with nothing in it", edit(["prompt: Fix it.", "prompt:"]), ["18 steps[0].prompt: is empty"]],
    ["a blank prompt", edit(["prompt: Fix it.", 'prompt: " "']), ["18 steps[0].prompt: is empty"]],
    ["the wrong type", edit(["prompt: Fix it.", "prompt: 5"]), ["18 steps[0].prompt: expected string, received number"]],
    ["no steps", edit([BASE.slice(BASE.indexOf("steps:"), BASE.indexOf("guardrails:")), "steps: []\n"]), ["15 steps: needs at least one step"]],
    ["a limit of 0", edit(["maxRounds: 3", "maxRounds: 0"]), ["23 guardrails.maxRounds: must be at least 1"]],
    ["part of a round", edit(["maxRounds: 3", "maxRounds: 1.5"]), ["23 guardrails.maxRounds: must be a whole number"]],
    ["rounds on a step", edit(["prompt: Fix it.", "prompt: Fix it.\n    maxRounds: 5"]), ["19 steps[0].maxRounds: goes in guardrails, for all steps"]],
    ["an unknown gate", edit(["type: check", "type: test"]), ["20 steps[0].gates[0].type: must be check, review or approval"]],
    ["a gate with another gate's field", edit(["type: check", "type: approval"]), ["21 steps[0].gates[0].command: unknown field"]],
    ["a worktree without a branch", edit(["isolation: none", "isolation: worktree"]), ["6 workspace.branch: is required"]],
    ["a branch without a worktree", edit(["isolation: none", "isolation: none\n  branch: x"]), ["9 workspace.branch: unknown field"]],
    ["a vendor's own tool name", edit(["[read, edit]", "[read, Bash]"]), ['13 agents.coder.tools[1]: must be read, edit, shell, search or fetch; shell and fetch can take a list, e.g. shell: ["pnpm *"]']],
    ["the old web tool", edit(["[read, edit]", "[read, web]"]), ['13 agents.coder.tools[1]: is now two tools: search, to search the web, and fetch, to read pages; fetch can take a list of sites, e.g. fetch: ["nodejs.org"]']],
    ["the old web tool with sites", edit(["[read, edit]", "[read, web: [x.com]]"]), ['13 agents.coder.tools[1]: is now two tools: search, to search the web, and fetch, to read pages; fetch can take a list of sites, e.g. fetch: ["nodejs.org"]']],
    ["a tool listed twice", edit(["[read, edit]", "[shell, shell: [ls]]"]), ["13 agents.coder.tools[1]: shell is listed twice"]],
    ["an agent without tools", edit(["    tools: [read, edit]\n", ""]), ["11 agents.coder.tools: is required"]],
    ["an instruction that isn't text", edit(["instructions: You write code.", "instructions: [from: x.md]"]), ["14 agents.coder.instructions[0]: must be text, or a path ending in .md"]],
    ["an agent looked up with use", edit(["model: claude-sonnet-5-5", "use: coder"]), ["11 agents.coder: use: is gone: define the agent here, with model, tools and instructions"]],
    ["an agent of its own with no runner", edit(["runner: claude-code\n", ""]), ["10 agents.coder: needs a runner: set one here, or at the top of the file"]],
    [
      "an agent the goal doesn't define",
      edit(["agents:\n  coder:\n    model: claude-sonnet-5-5\n    tools: [read, edit]\n    instructions: You write code.\n", ""]),
      ['12 steps[0].agent: "coder" isn\'t in the goal\'s agents: define it there'],
    ],
    [
      "one named like an object's built-ins",
      edit(["- type: check\n        command: pnpm test", "- type: review\n        agent: constructor\n        prompt: Review it."]),
      ['21 steps[0].gates[0].agent: "constructor" isn\'t in the goal\'s agents: define it there'],
    ],
    ["an agent nothing uses", edit(["agent: coder", "agent: codr"]), ["11 agents.coder: isn't used by any step or review", '17 steps[0].agent: "codr" isn\'t in the goal\'s agents: define it there']],
    ["a name that could leave its folder", edit(["agent: coder", "agent: ../x"]), ['17 steps[0].agent: must be letters, digits, "-" and "_"']],
    ["an agent's bad name", edit(["  coder:", "  my coder:"]), ['11 agents.my coder: must be letters, digits, "-" and "_"']],
    ["a step id used twice", edit(["guardrails:", "  - { id: build, agent: coder, prompt: Again. }\nguardrails:"]), ['22 steps[1].id: "build" is already used by another step']],
    ["a field written twice", edit(["kind: Goal", "kind: Goal\nkind: Goal"]), ["3 : invalid YAML: Map keys must be unique"]],
    ["an unknown YAML tag", edit(["prompt: Fix it.", "prompt: !secret x"]), ["18 : invalid YAML: Unresolved tag: !secret"]],
  ])("reports %s", (_, yaml, errors) => {
    expect(errorsFrom(yaml)).toEqual(errors);
  });

  it("reports every error at once, in the file's order", () => {
    expect(errorsFrom(edit(["name: fix-login", "name: Fix Login"], ["type: check", "type: test"], ["tools: [read, edit]", "tool: [read]"]))).toEqual([
      '4 metadata.name: must be lowercase letters, digits and "-"',
      "11 agents.coder.tools: is required",
      "13 agents.coder.tool: unknown field",
      "20 steps[0].gates[0].type: must be check, review or approval",
    ]);
  });

  it.each(["-f", "a b", "a..b", "a/", "/a", "a:b", "HEAD~1", "a\\b"])("refuses the branch %j", (branch) => {
    const yaml = edit(["isolation: none", `isolation: worktree\n  branch: '${branch}'`]);
    expect(errorsFrom(yaml)).toEqual(["9 workspace.branch: isn't a valid git branch name"]);
  });
});
