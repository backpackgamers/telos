// Runs a whole goal file with each vendor's real CLI: text → parseGoal →
// resolveGoal → runGoal. Part of `pnpm test:real`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseGoal, resolveGoal, runGoal, summarize, type GoalEvent, type GoalState } from "../src/index.ts";

let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

/** Each runner, a small model of it, and where its sessions would still be, by a session's data. */
const RUNNERS = [
  {
    runner: "claude-code",
    model: "haiku",
    left: ({ id }: { id: string }) => {
      const projects = path.join(process.env["CLAUDE_CONFIG_DIR"] ?? path.join(homedir(), ".claude"), "projects");
      return readdirSync(projects).filter((folder) => existsSync(path.join(projects, folder, `${id}.jsonl`)));
    },
  },
  { runner: "copilot", model: "gpt-6-luna", left: ({ home }: { home: string }) => [home].filter(existsSync) },
];
type Data = { id: string; home: string };

const goalFor = ({ runner, model }: { runner: string; model: string }) => `apiVersion: goals/v1alpha1
kind: Goal
metadata:
  name: add
objective: add(a, b) in add.mjs returns the sum of two numbers.
workspace:
  path: ../app
  isolation: worktree
  branch: goals/add
  base: main
agents:
  coder:
    runner: ${runner}
    model: ${model}
    tools: [read, write]
    skills: [notes]
    instructions: You fix small bugs, changing as little as you can.
  reviewer:
    runner: ${runner}
    model: ${model}
    tools: [read, shell: ["git diff *"]]
    instructions: You review small changes.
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
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-e2e-")));
  write("app/add.mjs", "export const add = (a, b) => a - b;\n");
  write("app/check.mjs", 'import { add } from "./add.mjs";\nif (add(2, 3) !== 5) throw new Error("add(2, 3) should be 5");\n');
  // The agent sees only the description, so it must open SKILL.md, then word.txt beside it.
  write("app/.agents/skills/notes/SKILL.md", "---\nname: notes\ndescription: How to write NOTES.md. Use whenever you write or change NOTES.md.\n---\nStart every line in NOTES.md with the word in word.txt, in this skill's folder.\n");
  write("app/.agents/skills/notes/word.txt", "PELICAN\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path.join(root, "app") });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

it.each(RUNNERS)("asks for what only a person knows, and goes on with the answer: $runner", async ({ left, ...vendor }) => {
  const yaml = goalFor(vendor).replace("prompt: Fix add.mjs.", "prompt: Write our support phone number, and nothing else, to phone.txt.")
    .replace("command: node check.mjs", `command: node -e "require('fs').accessSync('phone.txt')"`)
    .replace("prompt: Pass it if add is correct.", "prompt: Pass it if phone.txt has just our support phone number.")
    .replace("objective: add(a, b) in add.mjs returns the sum of two numbers.", "objective: Our support phone number is in phone.txt.")
    .replace(/  - id: note[^]*?(?=guardrails:)/, "");
  const parsed = parseGoal(yaml);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const start = { goalDir: path.join(root, "goals") };
  const resolved = await resolveGoal(parsed.goal, start);
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.errors));

  // Nobody's there, so it pauses. Then someone resumes it.
  let state: GoalState | undefined;
  const events: GoalEvent[] = [];
  const options = { worktreesDir: path.join(root, "worktrees"), agentRunsDir: path.join(root, "agent-runs"), save: (s: GoalState) => void (state = s), onEvent: (e: GoalEvent) => void events.push(e) };
  const paused = await runGoal(resolved.goal, options);
  expect(paused, JSON.stringify(paused)).toMatchObject({ status: "needs_input" });

  const asking = state as GoalState | undefined;
  const again = await resolveGoal(parsed.goal, { ...start, ...(state && { resume: state }) });
  if (!again.ok) throw new Error(JSON.stringify(again.errors));
  const asked: string[] = [];
  const result = await runGoal(again.goal, { ...options, answer: async ({ question }) => (asked.push(question), "555-0142") });
  expect(result.status, JSON.stringify({ result, asked })).toBe("passed");
  expect(asked).toHaveLength(1); // the reviewer saw the answer, so it didn't ask again
  expect(readFileSync(path.join(result.path ?? "", "phone.txt"), "utf8")).toContain("555-0142");

  // In the session it asked in, which is gone afterwards.
  expect(events.filter((e) => e.type === "agent_resumed"), JSON.stringify(events)).toHaveLength(1);
  expect(summarize(events), JSON.stringify(events)).toMatchObject({ agentRuns: 2, questions: 1, tokens: { ...result.tokens, complete: true } });
  expect(events.filter((e) => e.type === "agent_finished" && e.sessionLost)).toEqual([]);
  const session = asking?.current?.question?.session;
  expect(left(session?.data as Data)).toEqual([]);
});

it.each(RUNNERS)("takes a goal from its file to a finished branch: $runner", async (vendor) => {
  const parsed = parseGoal(goalFor(vendor));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const resolved = await resolveGoal(parsed.goal, { goalDir: path.join(root, "goals") });
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.errors));

  const events: GoalEvent[] = [];
  const result = await runGoal(resolved.goal, { worktreesDir: path.join(root, "worktrees"), agentRunsDir: path.join(root, "agent-runs"), onEvent: (e) => void events.push(e) });
  const log = JSON.stringify({ result, events }, null, 1);

  expect(result.status, log).toBe("passed");
  const inWorktree = (file: string) => readFileSync(path.join(result.path ?? "", file), "utf8");
  expect(inWorktree("add.mjs"), log).toContain("a + b");
  expect(inWorktree("NOTES.md"), log).toContain("PELICAN"); // the skill, and its other file, reached the agent
  expect(readFileSync(path.join(root, "app/add.mjs"), "utf8")).toContain("a - b"); // the repo's folder is untouched
  const commits = execFileSync("git", ["log", "--format=%s", "main..goals/add"], { cwd: path.join(root, "app"), encoding: "utf8" });
  expect(commits.trim().split("\n").at(-1), log).toBe("add: fix, round 1");
  // What the vendor reports for a run, and what it did: if the CLI changes these, stats go missing.
  const stats = summarize(events);
  expect(stats, log).toMatchObject({ status: "passed", tokens: { ...result.tokens, complete: true }, costUsd: expect.any(Number), turns: expect.any(Number) });
  const tools = events.flatMap((e) => (e.type === "agent" && e.event.type === "tool" ? [e.event.id] : []));
  const results = events.flatMap((e) => (e.type === "agent" && e.event.type === "tool_result" ? [e.event.id] : []));
  expect(tools.length, log).toBeGreaterThan(0);
  expect(results.toSorted(), log).toEqual(tools.toSorted());
  console.log(`tokens: ${JSON.stringify(result.tokens)}, minutes: ${result.minutes.toFixed(2)}`);
});
