import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { branchChanges, commitOf, filesAt, hasBranch, inspectFolder, isRepoRoot, mergeBranch, readAt, Worktree } from "./index.ts";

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
