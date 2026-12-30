import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { compareLink } from "./remote.ts";
import { branchChanges, branchStates, changesBetween, branchesOf, commitOf, commitsOnlyOn, deleteBranch, filesAt, hasBranch, inspectFolder, isMerged, isRepoRoot, mergeBranch, moveCommits, pushBranch, pushSquashed, readAt, switchBranch, unmergedInto, Worktree } from "./index.ts";

let dir: string;
let repo: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const write = (folder: string, file: string, text: string) => writeFileSync(path.join(folder, file), text);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "telos-git-"));
  repo = path.join(dir, "repo");
  execFileSync("git", ["init", "--quiet", "--initial-branch", "main", repo]);
  for (const [key, value] of Object.entries({ "user.name": "t", "user.email": "t@example.com", "commit.gpgsign": "false", "core.autocrlf": "false" })) git("config", key, value);
  write(repo, "a.txt", "one\n");
  git("add", "--all");
  git("commit", "--quiet", "-m", "first");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A goal's worktree on goals/g, from main, with one commit that changes a.txt. */
async function worked(): Promise<{ worktree: Worktree; start: string }> {
  const start = git("rev-parse", "main");
  const worktree = await Worktree.open({ path: repo, branch: "goals/g", create: true, startCommit: start }, path.join(dir, "worktrees"), false);
  write(worktree.path, "a.txt", "two\n");
  await worktree.commit("round 1");
  return { worktree, start };
}

test("says what a folder is, and finds branches and commits", async () => {
  expect(await inspectFolder(path.join(dir, "none"))).toEqual({ kind: "missing" });
  expect(await inspectFolder(dir)).toEqual({ kind: "folder" });
  expect(await inspectFolder(repo)).toEqual({ kind: "repo", branch: "main" });
  mkdirSync(path.join(repo, "sub"));
  expect(await inspectFolder(path.join(repo, "sub"))).toMatchObject({ kind: "repo", branch: "main", root: expect.stringMatching(/repo$/) });
  expect(await isRepoRoot(repo)).toBe(true);
  expect(await hasBranch(repo, "main")).toBe(true);
  expect(await hasBranch(repo, "goals/g")).toBe(false);
  expect(await commitOf(repo, "main")).toBe(git("rev-parse", "main"));
  expect(await commitOf(repo, "nope")).toBeUndefined();
});

test("reads files as a commit has them", async () => {
  mkdirSync(path.join(repo, "docs"));
  write(repo, "docs/b.md", "b\n");
  git("add", "--all");
  git("commit", "--quiet", "-m", "docs");
  const commit = git("rev-parse", "HEAD");
  write(repo, "docs/b.md", "changed\n");
  expect(await filesAt(repo, commit, "docs")).toEqual(["docs/b.md"]);
  expect(await readAt(repo, commit, "docs/b.md")).toBe("b\n");
});

test("finds a branch's worktree, and what isn't committed in it", async () => {
  expect(await Worktree.find(repo, "goals/g")).toBeUndefined();
  const { worktree } = await worked();
  const found = await Worktree.find(repo, "goals/g");
  expect(await found!.uncommitted()).toEqual([]);
  write(worktree.path, "a.txt", "three\n");
  mkdirSync(path.join(worktree.path, "new"));
  write(worktree.path, "new/é b.txt", "new\n");
  expect(await found!.uncommitted()).toEqual(["a.txt", "new/é b.txt"]);
  // The repo's own folder isn't a goal's, and a folder that's gone has nothing in it.
  expect(await Worktree.find(repo, "main")).toBeUndefined();
  rmSync(worktree.path, { recursive: true, force: true, maxRetries: 5 });
  expect(await Worktree.find(repo, "goals/g")).toBeUndefined();
});

test("removes a branch's worktree, and nothing outside it", async () => {
  const worktrees = path.join(dir, "worktrees");
  const { worktree } = await worked();
  // As pnpm's node_modules have, which git leaves behind.
  mkdirSync(path.join(dir, "store"));
  write(dir, "store/kept.txt", "kept\n");
  symlinkSync(path.join(dir, "store"), path.join(worktree.path, "linked"), "junction");
  write(worktree.path, "a.txt", "not committed\n");

  await expect(Worktree.remove(repo, "goals/g", path.join(dir, "others"))).rejects.toThrow("switch that to another branch first");
  await expect(Worktree.remove(repo, "main", worktrees)).rejects.toThrow("switch that to another branch first"); // the repo's own folder
  git("worktree", "lock", worktree.path);
  await expect(Worktree.remove(repo, "goals/g", worktrees)).rejects.toThrow("locked");
  expect(readFileSync(path.join(worktree.path, "a.txt"), "utf8")).toBe("not committed\n");
  git("worktree", "unlock", worktree.path);

  await Worktree.remove(repo, "goals/g", worktrees);
  expect(readdirSync(worktrees)).toEqual([]);
  expect(existsSync(path.join(dir, "store/kept.txt"))).toBe(true);
  expect(await deleteBranch(repo, "goals/g")).toMatchObject({ ok: true });
  await Worktree.remove(repo, "goals/g", worktrees); // nothing to do

  // Its folder deleted by hand, which git doesn't know yet.
  const again = await worked();
  rmSync(again.worktree.path, { recursive: true, force: true, maxRetries: 5 });
  await Worktree.remove(repo, "goals/g", worktrees);
  expect(await deleteBranch(repo, "goals/g")).toMatchObject({ ok: true });
});

test.runIf(process.platform === "win32")("leaves a worktree that a program has open as it was", async () => {
  const { worktree } = await worked();
  const program = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { cwd: worktree.path });
  await new Promise((resolve) => program.stdout.once("data", resolve));
  try {
    await expect(Worktree.remove(repo, "goals/g", path.join(dir, "worktrees"))).rejects.toThrow("close what has it open");
    expect(await worktree.uncommitted()).toEqual([]);
  } finally {
    await new Promise((resolve) => (program.once("exit", resolve), program.kill()));
  }
});

test("a worktree commits on its branch, and lists what changed", async () => {
  const { worktree, start } = await worked();
  expect(await worktree.changes(start)).toEqual(["M\ta.txt"]);
  // As it's named, not as git quotes it.
  write(worktree.path, "é b.txt", "new\n");
  await worktree.commit("another");
  expect(await worktree.changes(start)).toEqual(["M\ta.txt", "A\té b.txt"]);
  expect(await worktree.commit("nothing")).toBeUndefined();
  expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("one\n"); // the repo's own folder is untouched
});

test("a branch's changes, before and after it's merged", async () => {
  const { start } = await worked();
  const before = await branchChanges(repo, "goals/g", "main", start);
  expect(before).toMatchObject({ ok: true, changes: { commits: 1, merged: false, files: [{ path: "a.txt", status: "M", added: 1, deleted: 1 }] } });

  expect(await mergeBranch(repo, "goals/g", "main")).toEqual({ ok: true, kind: "fast-forward", commits: 1 });
  const after = await branchChanges(repo, "goals/g", "main", start);
  expect(after).toMatchObject({ ok: true, changes: { commits: 0, merged: true, files: [{ path: "a.txt" }] } });
  expect(await mergeBranch(repo, "goals/g", "main")).toEqual({ ok: true, kind: "up-to-date", commits: 0 });
});

test("says what changed between two commits", async () => {
  const { worktree, start } = await worked();
  const first = await worktree.head();
  write(worktree.path, "b.txt", "new\n");
  const second = await worktree.commit("round 2");
  expect(await changesBetween(repo, start, second!)).toMatchObject([{ path: "a.txt", status: "M" }, { path: "b.txt", status: "A" }]);
  expect(await changesBetween(repo, first, second!)).toEqual([{ path: "b.txt", status: "A", added: 1, deleted: 0, diff: expect.stringContaining("+new") }]);
  expect(await changesBetween(repo, first, first)).toEqual([]);
  await expect(changesBetween(repo, "0".repeat(40), first)).rejects.toThrow("git failed");
});

test("a merge refuses uncommitted changes, and leaves a conflict as it was", async () => {
  await worked();
  write(repo, "a.txt", "mine\n");
  expect(await mergeBranch(repo, "goals/g", "main")).toMatchObject({ ok: false, files: ["a.txt"] });

  git("commit", "--quiet", "-am", "theirs");
  expect(await mergeBranch(repo, "goals/g", "main")).toMatchObject({ ok: false, files: ["a.txt"] });
  expect(git("status", "--porcelain")).toBe("");
  expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("mine\n");
});

test("switches a folder's branch, and lists those it can be on", async () => {
  await worked();
  write(repo, "a.txt", "mine\n");
  expect(await switchBranch(repo, "feature/x", { create: true })).toEqual({ ok: true });
  expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("mine\n"); // came along
  // Not goals/g: it's in a worktree.
  expect(await branchesOf(repo)).toEqual({ current: "feature/x", branches: ["feature/x", "main"], inWorktrees: ["goals/g"] });
  expect(await switchBranch(repo, "main", { create: true })).toEqual({ ok: false, error: "the repo has a branch main already" });
  expect(await switchBranch(repo, "nope", { create: false })).toEqual({ ok: false, error: "the repo has no branch nope" });

  git("commit", "--quiet", "-am", "mine");
  write(repo, "a.txt", "more\n");
  expect(await switchBranch(repo, "main", { create: false })).toMatchObject({ ok: false, error: expect.stringContaining("a.txt") });
  expect((await branchesOf(repo)).current).toBe("feature/x");
});

test("pushes a branch, and never over what's there", async () => {
  const { worktree } = await worked();
  expect(await pushBranch(repo, "goals/g", "main")).toMatchObject({ ok: false, error: expect.stringContaining("no remote") });
  const remote = path.join(dir, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  git("remote", "add", "company", remote);
  // Hosts such as GitLab reply with a link.
  writeFileSync(path.join(remote, "hooks/post-receive"), "#!/bin/sh\necho 'To open one, visit:'\necho '  https://git.example.com/new?b=g'\n", { mode: 0o755 });
  expect(await pushBranch(repo, "goals/g", "main")).toEqual({ ok: true, remote: "company", link: "https://git.example.com/new?b=g" });
  const there = () => execFileSync("git", ["rev-parse", "goals/g"], { cwd: remote, encoding: "utf8" }).trim();
  const pushed = there();
  expect(pushed).toBe(git("rev-parse", "goals/g"));

  execFileSync("git", ["reset", "--quiet", "--hard", "HEAD~1"], { cwd: worktree.path });
  write(worktree.path, "a.txt", "three\n");
  await worktree.commit("other");
  expect(await pushBranch(repo, "goals/g", "main")).toMatchObject({ ok: false, error: expect.stringContaining("rejected") });
  expect(there()).toBe(pushed);
});

test("links to a pull request on GitHub, without what's secret in the remote's URL", () => {
  const link = "https://github.com/o/r/compare/main...goals/g?expand=1";
  for (const url of ["https://github.com/o/r.git", "https://me:secret@github.com/o/r", "git@github.com:o/r.git", "ssh://git@github.com:22/o/r.git"]) expect(compareLink(url, "goals/g", "main")).toBe(link);
  expect(compareLink("git@github.example.com:o/r.git", "a#b")).toBe("https://github.example.com/o/r/compare/a%23b?expand=1");
  for (const url of ["https://gitlab.com/o/r.git", "C:/repos/github.com/r", "/srv/o/r.git", ""]) expect(compareLink(url, "b", "main")).toBeUndefined();
});

test("doesn't say to push the main branch as one commit, after a pull request with its work was squashed", async () => {
  const remote = path.join(dir, "remote.git");
  execFileSync("git", ["clone", "--quiet", "--bare", repo, remote], { stdio: "pipe" });
  git("remote", "add", "origin", remote);
  write(repo, "b.txt", "b\n");
  git("add", "--all");
  git("commit", "--quiet", "-m", "b");
  const squashed = git("commit-tree", "main^{tree}", "-p", "main~1", "-m", "squashed");
  git("push", "--quiet", "origin", `${squashed}:refs/heads/main`);
  git("fetch", "--quiet");
  expect(await pushBranch(repo, "main")).toMatchObject({ ok: false, error: expect.stringContaining("rejected") });
});

test("pushes a branch as one commit, then what's new as one more, and never over others' work", async () => {
  const remote = path.join(dir, "remote.git");
  execFileSync("git", ["clone", "--quiet", "--bare", repo, remote], { stdio: "pipe" });
  git("remote", "add", "origin", remote);
  git("fetch", "--quiet");
  const commit = (file: string, text: string) => (write(repo, file, text), git("add", "--all"), git("commit", "--quiet", "-m", `add ${text.trim()}`));
  const pushed = () => git("log", "--first-parent", "--format=%s", "origin/feature").split("\n");
  git("switch", "--quiet", "--create", "feature");
  expect(await pushSquashed(repo, "feature", "Nothing")).toEqual({ ok: false, error: "feature has no changes to push" });
  commit("b.txt", "b1\n");
  commit("b.txt", "b2\n");
  const here = git("rev-parse", "feature");

  expect(await pushSquashed(repo, "feature", " ")).toEqual({ ok: false, error: "give the commit a message" });
  expect(await pushSquashed(repo, "feature", "Add b")).toEqual({ ok: true, remote: "origin" });
  expect(pushed()).toEqual(["Add b", "first"]);
  expect(git("rev-parse", "feature")).toBe(here);
  expect(await pushBranch(repo, "feature")).toMatchObject({ ok: false, error: expect.stringContaining("as one commit before") });
  expect(await pushSquashed(repo, "feature", "Again")).toMatchObject({ ok: true }); // nothing new
  expect(pushed()).toEqual(["Add b", "first"]);

  // main moved on, and was merged in: that stays main's, so the pull request shows only the feature.
  git("switch", "--quiet", "main");
  commit("m.txt", "m\n");
  git("push", "--quiet", "origin", "main");
  git("switch", "--quiet", "feature");
  git("merge", "--quiet", "--no-edit", "main");
  commit("c.txt", "c\n");
  expect(await pushSquashed(repo, "feature", "Add c")).toMatchObject({ ok: true });
  expect(pushed()).toEqual(["Add c", "Add b", "first"]);
  expect(git("diff", "--name-only", "origin/main...origin/feature").split("\n")).toEqual(["b.txt", "c.txt"]);
  expect(git("diff", "feature", "origin/feature")).toBe("");

  // Someone else adds to it there, first without this repo knowing.
  const other = path.join(dir, "other");
  execFileSync("git", ["clone", "--quiet", "--branch", "feature", remote, other], { stdio: "pipe" });
  write(other, "theirs.txt", "theirs\n");
  const theirs = (...args: string[]) => execFileSync("git", ["-c", "user.name=o", "-c", "user.email=o@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: other, stdio: "pipe" });
  theirs("add", "--all");
  theirs("commit", "--quiet", "-m", "theirs");
  theirs("push", "--quiet");
  commit("d.txt", "d\n");
  expect(await pushSquashed(repo, "feature", "Add d")).toMatchObject({ ok: false, error: expect.stringContaining("rejected") });
  git("fetch", "--quiet");
  expect(await pushSquashed(repo, "feature", "Add d")).toMatchObject({ ok: false, error: expect.stringContaining("has commits that it doesn't have here") });
  expect(pushed()[0]).toBe("theirs");
  // As it says to.
  git("pull", "--quiet", "--no-rebase", "--no-edit", "origin", "feature");
  expect(await pushSquashed(repo, "feature", "Add d")).toMatchObject({ ok: true });
  expect(pushed().slice(0, 2)).toEqual(["Add d", "theirs"]);
  expect(git("diff", "feature", "origin/feature")).toBe("");
});

test("deletes a branch, and says what only it has", async () => {
  const { start } = await worked();
  git("branch", "same");
  git("switch", "--quiet", "--create", "side");
  write(repo, "s.txt", "s\n");
  git("add", "--all");
  git("commit", "--quiet", "-m", "side");
  git("switch", "--quiet", "main");
  expect(await commitsOnlyOn(repo, "same")).toBe(0);
  expect(await commitsOnlyOn(repo, "side")).toBe(1);
  expect(await isMerged(repo, "same", "main")).toBe(true);
  expect(await isMerged(repo, "side", "main")).toBe(false);
  expect(await deleteBranch(repo, "same")).toEqual({ ok: true, commit: start });
  const tip = git("rev-parse", "side");
  expect(await deleteBranch(repo, "side")).toEqual({ ok: true, commit: tip });
  git("branch", "side", tip); // it can be brought back
  // In a worktree, or checked out here.
  for (const branch of ["goals/g", "main"]) expect(await deleteBranch(repo, branch)).toMatchObject({ ok: false, error: expect.stringContaining("couldn't delete") });
  expect(await deleteBranch(repo, "nope")).toEqual({ ok: false, error: "the repo has no branch nope" });
});

test("moves unpushed commits to a new branch, with what isn't committed", async () => {
  const pushed = git("rev-parse", "main");
  git("remote", "add", "origin", "nowhere");
  git("update-ref", "refs/remotes/origin/main", pushed);
  expect(await moveCommits(repo, "main", "feature")).toEqual({ ok: false, error: "main has no commits that weren't pushed" });
  git("commit", "--quiet", "--allow-empty", "-m", "second");
  const second = git("rev-parse", "main");
  write(repo, "a.txt", "changed\n");
  expect(await moveCommits(repo, "other", "feature")).toMatchObject({ ok: false, error: expect.stringContaining("is on main") });
  expect(await moveCommits(repo, "main", "bad name")).toMatchObject({ ok: false });
  expect(git("rev-parse", "main")).toBe(second); // as it was
  expect(await moveCommits(repo, "main", "feature")).toEqual({ ok: true });
  expect([git("branch", "--show-current"), git("rev-parse", "feature"), git("rev-parse", "main")]).toEqual(["feature", second, pushed]);
  expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("changed\n");
});

test("a branch that was squashed into its base is merged, though the base doesn't have its commits", async () => {
  git("switch", "--quiet", "-c", "squashed");
  for (const text of ["two\n", "three\n"]) (write(repo, "a.txt", text), git("commit", "--quiet", "--all", "-m", text.trim()));
  git("switch", "--quiet", "main");
  expect(await isMerged(repo, "squashed", "main")).toBe(false);
  git("merge", "--quiet", "--squash", "squashed");
  git("commit", "--quiet", "-m", "both");
  expect(await unmergedInto(repo, "main", ["squashed"])).toEqual([]);
  expect(await isMerged(repo, "squashed", "main")).toBe(true);
  expect(await branchChanges(repo, "squashed", "main")).toMatchObject({ ok: true, changes: { merged: true, files: [{ path: "a.txt" }] } });
});

test("says of many branches which are there, and which have work their base doesn't", async () => {
  await worked();
  git("branch", "same");
  const ask = (branch: string, base = "main", folder = repo) => ({ folder, branch, base });
  expect(await branchStates([ask("goals/g"), ask("nope"), ask("same"), ask("same", "gone"), ask("goals/g", "same"), ask("main", "main", dir), ask("main", "main", path.join(dir, "none"))])).toEqual([
    { unmerged: true, commits: 1 },
    undefined,
    { unmerged: false, commits: 0 },
    { unmerged: false },
    { unmerged: true, commits: 1 },
    undefined,
    undefined,
  ]);
  expect(await branchStates([])).toEqual([]);
});
