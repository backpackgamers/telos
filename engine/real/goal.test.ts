// Runs a whole goal file with the real Claude Code CLI: text → parseGoal →
// resolveGoal → runGoal. Part of `pnpm test:real`.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseGoal, resolveGoal, runGoal, type GoalEvent } from "../src/index.ts";

let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

const GOAL = `apiVersion: goals/v1alpha1
kind: Goal
metadata:
  name: add
objective: add(a, b) in add.mjs returns the sum of two numbers.
workspace:
  path: ../app
  isolation: worktree
  branch: goals/add
  base: main
runner: claude-code
agents:
  coder:
    model: haiku
    tools: [read, edit]
    skills: [notes]
    instructions: You fix small bugs, changing as little as you can.
steps:
  - id: fix
    agent: coder
    prompt: Fix add.mjs.
    gates:
      - type: check
        command: node check.mjs
      - type: review
        agent: reviewer
        prompt: Pass it if add is correct.
  - id: note
    agent: coder
    prompt: Describe the fix in NOTES.md, in one line.
guardrails:
  maxRounds: 2
  maxTokens: 200000
  maxMinutes: 5
`;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "goals-e2e-")));
  write("goals/add.yaml", GOAL);
  write("app/add.mjs", "export const add = (a, b) => a - b;\n");
  write("app/check.mjs", 'import { add } from "./add.mjs";\nif (add(2, 3) !== 5) throw new Error("add(2, 3) should be 5");\n');
  write("app/.claude/agents/reviewer.md", "---\nname: reviewer\nmodel: haiku\ntools: Read, Grep, Bash(git diff *)\n---\nYou review small changes.\n");
  write("app/.claude/skills/notes/SKILL.md", "---\nname: notes\ndescription: d\n---\nStart every line in NOTES.md with the word PELICAN.\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path.join(root, "app") });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

it("takes a goal from its file to a finished branch", async () => {
  const parsed = parseGoal(GOAL);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const resolved = await resolveGoal(parsed.goal, { goalDir: path.join(root, "goals") });
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.errors));

  const events: GoalEvent[] = [];
  const result = await runGoal(resolved.goal, { worktreesDir: path.join(root, "worktrees"), onEvent: (e) => events.push(e) });
  const log = JSON.stringify({ result, events }, null, 1);

  expect(result.status, log).toBe("passed");
  const inWorktree = (file: string) => readFileSync(path.join(result.path ?? "", file), "utf8");
  expect(inWorktree("add.mjs"), log).toContain("a + b");
  expect(inWorktree("NOTES.md"), log).toContain("PELICAN"); // the skill reached the agent
  expect(readFileSync(path.join(root, "app/add.mjs"), "utf8")).toContain("a - b"); // the repo's folder is untouched
  const commits = execFileSync("git", ["log", "--format=%s", "main..goals/add"], { cwd: path.join(root, "app"), encoding: "utf8" });
  expect(commits.trim().split("\n").at(-1), log).toBe("add: fix, round 1");
  console.log(`tokens: ${JSON.stringify(result.tokens)}, minutes: ${result.minutes.toFixed(2)}`);
});
