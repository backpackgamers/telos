import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { deleteProjectBranch, projectBranches, projectChanges, pushProject, switchProject } from "./index.ts";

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
  // From another branch, not where the folder is.
  git("commit", "-q", "--allow-empty", "-m", "on x");
  expect(await switchProject({ text: TEXT, dir }, "y", { create: true, from: "main" })).toMatchObject({ ok: true });
  expect(git("log", "-1", "--format=%s")).toBe("first");
  expect(await switchProject({ text: TEXT, dir }, "y", { create: true })).toEqual({ ok: false, errors: ["the repo has a branch y already"] });
  expect(await switchProject({ text: TEXT, dir }, "z", { create: true, from: "nope" })).toEqual({ ok: false, errors: ["the repo has no branch nope"] });
  git("switch", "-q", "feature/x");
  git("branch", "-D", "y");
  // The folder is on it already, so only the file changes.
  expect(await switchProject({ text: TEXT, dir }, "feature/x", { create: false })).toMatchObject({ ok: true });
  expect(await projectBranches({ text: TEXT, dir })).toEqual({ ok: true, base: "main", current: "feature/x", branches: ["feature/x", "main"], inWorktrees: [], mainBranches: ["main"], canPush: true, unpushed: false, blocked: false });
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

it("pushes its base for a pull request, but not the remote's default branch", async () => {
  execFileSync("git", ["clone", "-q", "--bare", path.join(dir, "app"), path.join(dir, "remote.git")], { stdio: "pipe" });
  git("remote", "add", "origin", path.join(dir, "remote.git"));
  git("fetch", "-q");
  git("remote", "set-head", "origin", "main");
  expect(await projectBranches({ text: TEXT, dir })).toMatchObject({ base: "main", defaultBranch: "main", canPush: false });
  expect(await pushProject({ text: TEXT, dir })).toMatchObject({ ok: false, errors: [expect.stringContaining("default branch")] });

  const switched = await switchProject({ text: TEXT, dir }, "feature/x", { create: true });
  const feature = { text: switched.ok ? switched.text : "", dir };
  expect(await projectBranches(feature)).toMatchObject({ canPush: true, unpushed: false }); // the same as main
  expect(await pushProject(feature)).toEqual({ ok: true, branch: "feature/x", remote: "origin" });
  expect(git("ls-remote", "--heads", "origin")).toContain("refs/heads/feature/x");
  git("commit", "-q", "--allow-empty", "-m", "one");
  writeFileSync(path.join(dir, "app/b.txt"), "b");
  git("add", ".");
  git("commit", "-q", "-m", "two");
  expect(await projectBranches(feature)).toMatchObject({ unpushed: true });
  expect(await pushProject(feature, { squash: "Both" })).toMatchObject({ ok: true, branch: "feature/x" });
  expect(await projectBranches(feature)).toMatchObject({ unpushed: false });
  expect(git("log", "--format=%s", "origin/feature/x")).toBe("Both\nfirst");
});

it("says when the project's guardrails keep goals from starting from its base", async () => {
  const strict = TEXT.replace("maxRounds: 3", "requireFeatureBranch: true, maxRounds: 3");
  expect(await projectBranches({ text: strict, dir })).toMatchObject({ blocked: true });
  expect(await projectBranches({ text: TEXT, dir })).toMatchObject({ blocked: false });
  const switched = await switchProject({ text: strict, dir }, "feature/x", { create: true });
  expect(await projectBranches({ text: switched.ok ? switched.text : "", dir })).toMatchObject({ blocked: false });
});

it("shows what a branch has that main doesn't, and deletes it, asking when that loses work", async () => {
  const project = { text: TEXT, dir };
  git("switch", "-q", "-c", "side");
  writeFileSync(path.join(dir, "app/b.txt"), "b\n");
  git("add", ".");
  git("commit", "-q", "-m", "b");
  expect(await projectChanges(project, "side")).toMatchObject({ ok: true, changes: { base: "main", commits: 1, files: [{ path: "b.txt", added: 1 }] } });
  expect(await projectChanges(project, "main")).toMatchObject({ ok: false });

  const remove = (branch: string, force = false) => deleteProjectBranch(project, branch, { force });
  expect(await remove("side", true)).toMatchObject({ ok: false, errors: ["the project folder is on side: switch to another first"] });
  expect(await remove("main", true)).toMatchObject({ ok: false, errors: ["main is the repo's main branch"] });
  git("switch", "-q", "main");
  expect(await remove("side")).toEqual({ ok: false, errors: ["1 commit is on no other branch, here or pushed"], asks: true });
  expect(git("branch", "--list", "side")).toContain("side");
  expect(await remove("side", true)).toMatchObject({ ok: true });
  expect(git("branch", "--list", "side")).toBe("");
  expect(await remove("side", true)).toMatchObject({ ok: false, errors: [expect.stringContaining("no branch side")] });
  git("branch", "empty");
  expect(await remove("empty")).toMatchObject({ ok: true });

  // A goal's, which goes with its worktree. Not another one's.
  git("worktree", "add", "-q", "-b", "goals/g", path.join(dir, "trees/app-goals-g"));
  writeFileSync(path.join(dir, "trees/app-goals-g/new.txt"), "new");
  expect(await remove("goals/g", true)).toEqual({ ok: false, errors: ["goals/g is checked out in a worktree"] });
  const goals = (force: boolean, trees = "trees") => deleteProjectBranch(project, "goals/g", { force, worktreesDir: path.join(dir, trees) });
  expect(await goals(true, "elsewhere")).toMatchObject({ ok: false, errors: [expect.stringContaining("switch that to another branch first")] });
  expect(await goals(false)).toEqual({ ok: false, errors: ["its worktree has changes that aren't committed: new.txt"], asks: true });
  expect(await goals(true)).toMatchObject({ ok: true });
  expect(existsSync(path.join(dir, "trees/app-goals-g"))).toBe(false);
  expect(git("branch", "--list", "goals/g")).toBe("");
});
