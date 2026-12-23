import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { compareLink } from "./remote.ts";
import { branchChanges, branchesOf, commitOf, filesAt, hasBranch, inspectFolder, isRepoRoot, mergeBranch, pushBranch, readAt, switchBranch, Worktree } from "./index.ts";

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

test("a worktree commits on its branch, and lists what changed", async () => {
  const { worktree, start } = await worked();
  expect(await worktree.changes(start)).toEqual(["M\ta.txt"]);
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
  expect(await branchesOf(repo)).toEqual({ current: "feature/x", branches: ["feature/x", "main"] });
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
