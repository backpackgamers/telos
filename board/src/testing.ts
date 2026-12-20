// For the tests: a goal, a repo for it to work in, and an agent that isn't real.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Runner, RunRequest, RunResult } from "@telos/engine";

/** Works in ../app, and needs an approval. */
export const GOAL = `apiVersion: goals/v1alpha1
kind: Goal
metadata:
  name: demo
objective: Make it work.
workspace:
  path: ../app
  isolation: worktree
  branch: goals/demo
  base: main
runner: claude-code
agents:
  coder:
    model: haiku
    tools: [read, edit]
    instructions: You code.
steps:
  - id: build
    agent: coder
    prompt: Build it.
    gates:
      - type: approval
guardrails:
  maxRounds: 2
  maxTokens: 100000
  maxMinutes: 5
`;

/** A git repo on main, with one commit. */
export function makeRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "a.txt"), "a");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "first");
}

/** A runner whose agent does `act`: by default, it writes a file and finishes. */
export function fakeRunner(act: (request: RunRequest) => Partial<RunResult> = writeAndFinish): Runner {
  return {
    run: async (request) => ({
      status: "done",
      text: "",
      tokens: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, complete: true },
      denied: [],
      ...act(request),
    }),
  };
}

export function writeAndFinish(request: RunRequest): Partial<RunResult> {
  writeFileSync(path.join(request.cwd, "made.txt"), request.prompt);
  return { answer: { reply: "Built it.", question: "" } };
}
