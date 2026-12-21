// The little git the board does itself: what a project's folder is, whether a branch
// name is free, what a goal's branch changed, and merging it. Running goals' git is the
// engine's, which never merges.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";

function git(folder: string, ...args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile("git", ["-C", folder, ...args], { windowsHide: true }, (err, stdout) => resolve({ ok: !err, out: stdout.trim() }));
  });
}

/** What's at `folder`: nothing, a folder, or a git repo and the branch it's on. */
export async function inspectFolder(folder: string): Promise<{ kind: "missing" } | { kind: "folder" } | { kind: "repo"; branch?: string }> {
  const info = await stat(folder).catch(() => undefined);
  if (!info?.isDirectory()) return { kind: "missing" };
  const top = await git(folder, "rev-parse", "--show-toplevel");
  if (!top.ok) return { kind: "folder" };
  const branch = await git(folder, "symbolic-ref", "--quiet", "--short", "HEAD");
  return { kind: "repo", ...(branch.ok && branch.out && { branch: branch.out }) };
}

/** Whether the repo has a branch of this name. */
export async function hasBranch(folder: string, branch: string): Promise<boolean> {
  return (await git(folder, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)).ok;
}

/** What git printed, as it printed it, and whether it worked. */
function run(folder: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile("git", ["-C", folder, ...args], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: stdout, err: stderr.trim() }),
    );
  });
}

/** One file a branch changed, with its diff. `added` and `deleted` are missing for a binary file. */
export interface FileChange {
  path: string;
  /** git's letter: A added, M modified, D deleted, T type changed. */
  status: string;
  added?: number;
  deleted?: number;
  diff: string;
  /** Only the start of a long diff is kept. */
  truncated?: boolean;
}

export interface BranchChanges {
  branch: string;
  base: string;
  /** Commits on the branch that `base` doesn't have. */
  commits: number;
  /** Whether `base` has every commit of the branch. */
  merged: boolean;
  /**
   * From where the goal started, or where the branch left `base` if that isn't known,
   * so later work on `base` doesn't show, and a merged branch still shows its work.
   */
  files: FileChange[];
}

/** A diff longer than this is cut, so a goal that made big files still opens. */
const DIFF_LIMIT = 200_000;

/** What `branch` changed since `start`, or since it left `base`, in the repo at `folder`. */
export async function branchChanges(folder: string, branch: string, base: string, start?: string): Promise<{ ok: true; changes: BranchChanges } | { ok: false; error: string }> {
  if (!(await run(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok) return { ok: false, error: `the repo has no branch ${branch} now` };
  if (!(await run(folder, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`])).ok) return { ok: false, error: `the repo has no ${base} now` };
  const known = start !== undefined && (await run(folder, ["merge-base", "--is-ancestor", start, branch])).ok;
  const from = known ? start : (await run(folder, ["merge-base", base, branch])).out.trim();
  if (!from) return { ok: false, error: `${branch} and ${base} have no commit in common` };
  const merged = (await run(folder, ["merge-base", "--is-ancestor", branch, base])).ok;
  const commits = Number((await run(folder, ["rev-list", "--count", `${base}..${branch}`])).out.trim());
  // Without renames, each file is one entry, in the same order in all three.
  const range = ["--no-renames", "--no-color", "--no-ext-diff", from, branch];
  const statuses = (await run(folder, ["diff", "--name-status", "-z", ...range])).out.split("\0").filter(Boolean);
  const counts = (await run(folder, ["diff", "--numstat", "-z", ...range])).out.split("\0").filter(Boolean);
  const patches = (await run(folder, ["diff", ...range])).out.split(/^(?=diff --git )/m).filter((p) => p.startsWith("diff --git "));
  const files: FileChange[] = [];
  for (let i = 0; i + 1 < statuses.length; i += 2) {
    const [added, deleted] = (counts[i / 2] ?? "").split("\t");
    const patch = patches[i / 2] ?? "";
    files.push({
      path: statuses[i + 1]!,
      status: statuses[i]!,
      ...(added !== "-" && added !== undefined && { added: Number(added), deleted: Number(deleted) }),
      diff: patch.length > DIFF_LIMIT ? patch.slice(0, patch.lastIndexOf("\n", DIFF_LIMIT) + 1) : patch,
      ...(patch.length > DIFF_LIMIT && { truncated: true }),
    });
  }
  return { ok: true, changes: { branch, base, commits, merged, files } };
}

export type Merged = { ok: true; kind: "fast-forward" | "merge-commit" | "up-to-date"; commits: number } | { ok: false; error: string; files?: string[] };

/**
 * Merges `branch` into `base`, in the project folder, which must have `base` checked out
 * and no uncommitted changes to tracked files, so the merge doesn't mix with them. On a
 * conflict it aborts, leaving the folder as it was, and says which files conflict.
 */
export async function mergeBranch(folder: string, branch: string, base: string): Promise<Merged> {
  const current = (await run(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim();
  if (current !== base) {
    return { ok: false, error: current ? `the project folder is on ${current}: check out ${base} there to merge into it` : `the project folder isn't on a branch: check out ${base} there to merge into it` };
  }
  const uncommitted = (await run(folder, ["status", "--porcelain", "-z", "--untracked-files=no"])).out.split("\0").filter(Boolean).map((line) => line.slice(3));
  if (uncommitted.length > 0) return { ok: false, error: `the project folder has uncommitted changes on ${base}: commit or stash them first`, files: uncommitted };
  if (!(await run(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok) return { ok: false, error: `the repo has no branch ${branch} now` };
  const commits = Number((await run(folder, ["rev-list", "--count", `HEAD..${branch}`])).out.trim());
  if (commits === 0) return { ok: true, kind: "up-to-date", commits };
  const merging = await run(folder, ["merge", "--no-edit", branch]);
  if (!merging.ok) {
    const conflicts = (await run(folder, ["diff", "--name-only", "-z", "--diff-filter=U"])).out.split("\0").filter(Boolean);
    // Undo what the merge started, so the folder is as it was.
    await run(folder, ["merge", "--abort"]);
    if (conflicts.length > 0) return { ok: false, error: `merging ${branch} into ${base} has conflicts, so nothing was merged: resolve them yourself`, files: conflicts };
    return { ok: false, error: `git couldn't merge: ${merging.err || merging.out.trim()}` };
  }
  const head = (await run(folder, ["rev-parse", "HEAD"])).out.trim();
  const tip = (await run(folder, ["rev-parse", branch])).out.trim();
  return { ok: true, kind: head === tip ? "fast-forward" : "merge-commit", commits };
}
