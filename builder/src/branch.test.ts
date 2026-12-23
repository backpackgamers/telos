import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { projectBranches, switchProject } from "./index.ts";

let dir: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: path.join(dir, "app"), encoding: "utf8", stdio: "pipe" }).trim();
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-branch-")));
  mkdirSync(path.join(dir, "app"));
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "app/a.txt"), "a");
  git("add", ".");
  git("commit", "-q", "-m", "first");
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const project = (workspace: string) => `# Ours
apiVersion: goals/v1alpha1
kind: Project
workspace: ${workspace}
guardrails: { maxRounds: 3, maxTokens: 1000, maxMinutes: 5 } # small
`;
const TEXT = project("{ path: app, isolation: worktree, base: main } # not a release");

it("switches the folder and the file together, and keeps the rest of the file", async () => {
  expect(await switchProject({ text: TEXT, dir }, "feature/x", { create: true })).toEqual({ ok: true, text: TEXT.replace("base: main", "base: feature/x") });
  expect(git("branch", "--show-current")).toBe("feature/x");
  // The folder is on it already, so only the file changes.
  expect(await switchProject({ text: TEXT, dir }, "feature/x", { create: false })).toMatchObject({ ok: true });
  expect(await projectBranches({ text: TEXT, dir })).toEqual({ ok: true, base: "main", current: "feature/x", branches: ["feature/x", "main"] });
});

it("writes any branch's name so it's read back the same", async () => {
  let text = TEXT;
  for (const name of ["123", "true", "a,b}", "it's#1", "null"]) {
    const switched = await switchProject({ text, dir }, name, { create: true });
    if (!switched.ok) throw new Error(switched.errors.join());
    text = switched.text;
    expect(await projectBranches({ text, dir })).toMatchObject({ base: name, current: name });
  }
});

it("switches neither when one can't be", async () => {
  expect(await switchProject({ text: TEXT, dir }, "-bad name", { create: true })).toMatchObject({ ok: false, errors: ["workspace.base: isn't a valid git branch name"] });
  expect(await switchProject({ text: "kind: Project", dir }, "x", { create: true })).toMatchObject({ ok: false });
  expect(await switchProject({ text: project("{ path: app, isolation: none }"), dir }, "x", { create: true })).toMatchObject({ ok: false, errors: [expect.stringContaining("no base")] });
  expect(git("branch", "--list")).toBe("* main");
});
