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
agents:
  coder:
    runner: claude-code
    model: claude-sonnet-5-5
    tools: [read, write]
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

it("takes edit, the first name of write", () => {
  expect(goalFrom(edit(["[read, write]", "[read, edit]"]))).toEqual(goalFrom(BASE));
});

describe("a valid goal", () => {
  it("reads the template in docs/", () => {
    const file = path.join(import.meta.dirname, "../../docs/templates/goal.yaml");
    expect(goalFrom(readFileSync(file, "utf8"))).toEqual({
      name: "login-rate-limit",
      objective: "Limit failed logins to 5 per minute per IP. Return 429 with Retry-After.",
      instructions: ["./house-rules.md", "Run pnpm lint before you finish."],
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
          tools: { read: true, write: true, shell: ["pnpm *", "git diff*"], search: false, fetch: false, skills: true },
          skills: ["test-runner", "backend:api-style"],
          instructions: ["You are a careful backend engineer."],
        },
        reviewer: {
          runner: "claude-code",
          model: "claude-opus-5-5",
          tools: { read: true, write: false, shell: ["git diff*"], search: false, fetch: false, skills: false },
          skills: [],
          instructions: ["You review changes for bugs and missing tests."],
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
          prompt: "Implement docs/plan.md, with tests.\n\nAsk a person only for a decision or information that only they have, when a wrong guess\nwould waste the work. First find out yourself what you can. Don't ask for permission, or\nwhether the work is good: others check that.",
          gates: [
            { type: "check", command: "pnpm test" },
            { type: "review", agent: "reviewer", prompt: "Review the changes for bugs and missing tests. Where the worker says it did something,\ncheck that it did.\n\nIf you can't judge it without something only a person has, ask them instead of failing\nthe work for it." },
          ],
        },
      ],
      guardrails: { maxRounds: 3, maxTokens: 250000, maxMinutes: 30 },
    });
  });

  it("needs no gates or workspace path", () => {
    const goal = goalFrom(edit(["    gates:\n      - type: check\n        command: pnpm test\n", ""], ["  path: ../my-app\n", ""]));
    expect(goal.steps[0]?.gates).toEqual([]);
    expect(goal.workspace).toEqual({ isolation: "none" });
  });

  it("keeps an agent's name, which steps don't use", () => {
    const goal = goalFrom(edit(["  coder:\n", "  coder:\n    name: software-engineer\n"]));
    expect(goal.agents.coder?.name).toBe("software-engineer");
    expect(goalFrom(BASE).agents.coder?.name).toBeUndefined();
  });

  it("reads Windows line endings and a byte order mark", () => {
    expect(goalFrom("﻿" + BASE.replaceAll("\n", "\r\n"))).toEqual(goalFrom(BASE));
  });
});

describe("instructions", () => {
  it("are a list of texts, or one, as written: resolveGoal finds the files", () => {
    const yaml = edit(["instructions: You write code.", "instructions:\n      - ./AGENTS.md\n      - Keep the plan in docs/plan.md"]);
    expect(goalFrom(yaml).agents["coder"]?.instructions).toEqual(["./AGENTS.md", "Keep the plan in docs/plan.md"]);
    expect(goalFrom(BASE).agents["coder"]?.instructions).toEqual(["You write code."]);
  });
});

it("takes a goal without some limits, or any", () => {
  expect(goalFrom(edit(["  maxRounds: 3\n", ""])).guardrails).not.toHaveProperty("maxRounds");
  const none = BASE.slice(0, BASE.indexOf("guardrails:"));
  expect(goalFrom(none).guardrails).toEqual({});
  expect(goalFrom(`${none}guardrails:\n  # maxRounds: 3\n`).guardrails).toEqual({});
});

describe("errors", () => {
  it.each<[string, string, string[]]>([
    ["an empty file", "", ["1 : the file is empty"]],
    ["a file that isn't fields", "just text", ["1 : must be a list of fields, starting with apiVersion"]],
    ["no version", edit(["apiVersion: goals/v1alpha1\n", ""]), ["1 apiVersion: is required (goals/v1alpha1)"]],
    ["only the version when it's unknown", edit(["v1alpha1", "v9"], ["kind: Goal", "kind: Nope"]), ["1 apiVersion: isn't supported; use goals/v1alpha1"]],
    ["another kind", edit(["kind: Goal", "kind: Agent"]), ["2 kind: must be Goal"]],
    ["a cost of nothing", edit(["maxTokens: 1000", "maxCostUsd: 0"]), ["24 guardrails.maxCostUsd: must be more than 0"]],
    ["a misspelled field", edit(["maxTokens", "maxToken"]), ["24 guardrails.maxToken: unknown field"]],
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
    ["a vendor's own tool name", edit(["[read, write]", "[read, Bash]"]), ['13 agents.coder.tools[1]: must be read, write, shell, search, fetch or skills; shell and fetch can take a list, e.g. shell: ["pnpm *"]']],
    ["the old web tool", edit(["[read, write]", "[read, web]"]), ['13 agents.coder.tools[1]: is now two tools: search, to search the web, and fetch, to read pages; fetch can take a list of sites, e.g. fetch: ["nodejs.org"]']],
    ["the old web tool with sites", edit(["[read, write]", "[read, web: [x.com]]"]), ['13 agents.coder.tools[1]: is now two tools: search, to search the web, and fetch, to read pages; fetch can take a list of sites, e.g. fetch: ["nodejs.org"]']],
    ["write under both its names", edit(["[read, write]", "[write, edit]"]), ["13 agents.coder.tools[1]: write is listed twice"]],
    ["a tool listed twice", edit(["[read, write]", "[shell, shell: [ls]]"]), ["13 agents.coder.tools[1]: shell is listed twice"]],
    ["an agent without tools", edit(["    tools: [read, write]\n", ""]), ["10 agents.coder.tools: is required"]],
    ["an instruction that isn't text", edit(["instructions: You write code.", "instructions: [from: x.md]"]), ["14 agents.coder.instructions[0]: must be text, or a file's path"]],
    ["an agent looked up with use", edit(["model: claude-sonnet-5-5", "use: coder"]), ["10 agents.coder: use: is gone: define the agent here, with model, tools and instructions"]],
    ["an agent with no runner", edit(["    runner: claude-code\n", ""]), ["10 agents.coder.runner: is required"]],
    ["a runner for the whole goal", edit(["agents:", "runner: claude-code\nagents:"]), ["9 runner: unknown field"]],
    [
      "an agent the goal doesn't define",
      edit(["agents:\n  coder:\n    runner: claude-code\n    model: claude-sonnet-5-5\n    tools: [read, write]\n    instructions: You write code.\n", ""]),
      ['11 steps[0].agent: "coder" isn\'t in the goal\'s agents: define it there'],
    ],
    [
      "one named like an object's built-ins",
      edit(["- type: check\n        command: pnpm test", "- type: review\n        agent: constructor\n        prompt: Review it."]),
      ['21 steps[0].gates[0].agent: "constructor" isn\'t in the goal\'s agents: define it there'],
    ],
    ["an agent nothing uses", edit(["agent: coder", "agent: codr"]), ["10 agents.coder: isn't used by any step or review", '17 steps[0].agent: "codr" isn\'t in the goal\'s agents: define it there']],
    ["a name that could leave its folder", edit(["agent: coder", "agent: ../x"]), ['17 steps[0].agent: must be letters, digits, "-" and "_"']],
    ["an agent's bad name", edit(["  coder:", "  my coder:"]), ['10 agents.my coder: must be letters, digits, "-" and "_"']],
    ["a step id used twice", edit(["guardrails:", "  - { id: build, agent: coder, prompt: Again. }\nguardrails:"]), ['22 steps[1].id: "build" is already used by another step']],
    ["a field written twice", edit(["kind: Goal", "kind: Goal\nkind: Goal"]), ["3 : invalid YAML: Map keys must be unique"]],
    ["an unknown YAML tag", edit(["prompt: Fix it.", "prompt: !secret x"]), ["18 : invalid YAML: Unresolved tag: !secret"]],
  ])("reports %s", (_, yaml, errors) => {
    expect(errorsFrom(yaml)).toEqual(errors);
  });

  it("reports every error at once, in the file's order", () => {
    expect(errorsFrom(edit(["name: fix-login", "name: Fix Login"], ["type: check", "type: test"], ["tools: [read, write]", "tool: [read]"]))).toEqual([
      '4 metadata.name: must be lowercase letters, digits and "-"',
      "10 agents.coder.tools: is required",
      "13 agents.coder.tool: unknown field",
      "20 steps[0].gates[0].type: must be check, review or approval",
    ]);
  });

  it.each(["-f", "a b", "a..b", "a/", "/a", "a:b", "HEAD~1", "a\\b"])("refuses the branch %j", (branch) => {
    const yaml = edit(["isolation: none", `isolation: worktree\n  branch: '${branch}'`]);
    expect(errorsFrom(yaml)).toEqual(["9 workspace.branch: isn't a valid git branch name"]);
  });
});

it("reads whether a step is interactive, which is optional", () => {
  expect(goalFrom(BASE).steps[0]).not.toHaveProperty("interactive");
  expect(goalFrom(edit(["    prompt: Fix it.\n", "    prompt: Fix it.\n    interactive: true\n"])).steps[0]).toMatchObject({ interactive: true });
  expect(errorsFrom(edit(["    prompt: Fix it.\n", "    prompt: Fix it.\n    interactive: sometimes\n"]))).toHaveLength(1);
});
