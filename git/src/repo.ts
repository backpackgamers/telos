// What's in a repo: its branches and commits, and files as a commit has them.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { git, runGit } from "./run.ts";

/**
 * What's at `folder`: nothing, a folder, or a git repo and the branch it's on. `root` is the
 * repo's when `folder` is one inside it, and `empty` a repo with no commits yet.
 */
export async function inspectFolder(folder: string): Promise<{ kind: "missing" } | { kind: "folder" } | { kind: "repo"; branch?: string; root?: string; empty?: true }> {
  const info = await stat(folder).catch(() => undefined);
  if (!info?.isDirectory()) return { kind: "missing" };
  const root = (await git(folder, ["rev-parse", "--show-toplevel"]))?.trim();
  if (root === undefined) return { kind: "folder" };
  const [branch, atRoot, head] = await Promise.all([git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]), isRepoRoot(folder), commitOf(folder, "HEAD")]);
  return { kind: "repo", ...(branch && { branch: branch.trim() }), ...(!atRoot && { root: path.normalize(root) }), ...(!head && { empty: true }) };
}

/** Whether `folder` is a repo's root, not a folder inside one. */
export async function isRepoRoot(folder: string): Promise<boolean> {
  // Prints "true", then the path from the repo's root: nothing when this is the root.
  return (await git(folder, ["rev-parse", "--is-inside-work-tree", "--show-prefix"]))?.trim() === "true";
}

/** The commit a branch, tag or commit names, or undefined if there's none. */
export async function commitOf(folder: string, ref: string): Promise<string | undefined> {
  return (await git(folder, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))?.trim() || undefined;
}

/** Whether the repo has a branch of this name. */
export async function hasBranch(folder: string, branch: string): Promise<boolean> {
  return (await runGit(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok;
}

/** The branch `folder` is on, those it could be on, and those it can't, since they're checked out in another worktree, as goals' are. */
export async function branchesOf(folder: string): Promise<{ current?: string; branches: string[]; inWorktrees: string[] }> {
  const out = (await git(folder, ["for-each-ref", "--format=%(HEAD)%09%(refname:lstrip=2)%09%(worktreepath)", "refs/heads"])) ?? "";
  const all = out.split(/\r?\n/).filter(Boolean).map((line) => line.split("\t") as [head: string, name: string, worktree: string]);
  const current = all.find(([head]) => head === "*")?.[1];
  const free = ([head, , worktree]: (typeof all)[number]) => head === "*" || !worktree;
  return { ...(current !== undefined && { current }), branches: all.filter(free).map(([, name]) => name), inWorktrees: all.filter((b) => !free(b)).map(([, name]) => name) };
}

/**
 * Puts `folder` on `branch`, which with `create` is a new one, from the branch `from` or
 * else from where the folder is.
 * Uncommitted changes come along, and git refuses if they'd be overwritten.
 */
export async function switchBranch(folder: string, branch: string, { create, from }: { create: boolean; from?: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const there = await hasBranch(folder, branch);
  if (create && there) return { ok: false, error: `the repo has a branch ${branch} already` };
  if (!create && !there) return { ok: false, error: `the repo has no branch ${branch}` };
  if (create && from !== undefined && !(await hasBranch(folder, from))) return { ok: false, error: `the repo has no branch ${from}` };
  const switched = await runGit(folder, ["switch", "--quiet", ...(create ? ["--no-track", "--create", branch, ...(from !== undefined ? [`refs/heads/${from}`] : [])] : ["--no-guess", branch])]);
  return switched.ok ? { ok: true } : { ok: false, error: `git couldn't switch to ${branch}: ${switched.stderr.trim()}` };
}

/** Every file under `dir` in `commit`, from the repo's root, with "/". `root` must be the root. */
export async function filesAt(root: string, commit: string, dir: string): Promise<string[]> {
  const out = await git(root, ["ls-tree", "-r", "-z", "--name-only", commit, "--", dir]);
  if (out === undefined) throw new Error(`git couldn't list ${dir} in ${commit}`);
  return out.split("\0").filter(Boolean);
}

/** A file as `commit` has it, as text. */
export async function readAt(root: string, commit: string, file: string): Promise<string> {
  const out = await git(root, ["show", `${commit}:${file}`]);
  if (out === undefined) throw new Error(`git couldn't read ${file} in ${commit}`);
  return out;
}

/** A file as `commit` has it, as it is, for files that may not be text. */
export function readBytesAt(root: string, commit: string, file: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", ["show", `${commit}:${file}`], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) reject(new Error(`git couldn't read ${file} in ${commit}`));
      else resolve(stdout);
    });
  });
}
