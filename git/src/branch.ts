// A goal's branch once its work is done: what it changed, and merging it into its base.
import { branchesOf, commitOf, hasBranch, inspectFolder } from "./repo.ts";
import { gitOrThrow, runGit } from "./run.ts";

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
  /** Whether `base` has all of the branch's work: its commits, or the same changes, as after a squash. */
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
  if (!(await hasBranch(folder, branch))) return { ok: false, error: `the repo has no branch ${branch} now` };
  if (!(await commitOf(folder, base))) return { ok: false, error: `the repo has no ${base} now` };
  const known = start !== undefined && (await runGit(folder, ["merge-base", "--is-ancestor", start, branch])).ok;
  const from = known ? start : (await runGit(folder, ["merge-base", base, branch])).stdout.trim();
  if (!from) return { ok: false, error: `${branch} and ${base} have no commit in common` };
  const merged = await addsNothing(folder, branch, base);
  return { ok: true, changes: { branch, base, commits: await commitsAhead(folder, branch, base), merged, files: await changesBetween(folder, from, branch) } };
}

/** Without renames, each file is one entry, in the same order in every kind of diff. */
const rangeOf = (from: string, to: string) => ["--no-renames", "--no-color", "--no-ext-diff", from, to, "--"];

/** The files that changed from one commit to another, without their diffs. */
export async function filesBetween(folder: string, from: string, to: string): Promise<Pick<FileChange, "path" | "status">[]> {
  const found = (await gitOrThrow(folder, ["diff", "--name-status", "-z", ...rangeOf(from, to)])).split("\0").filter(Boolean);
  return Array.from({ length: found.length / 2 }, (_, i) => ({ status: found[i * 2]!, path: found[i * 2 + 1]! }));
}

/** What changed from one commit to another, a file at a time. Throws if the repo doesn't have them. */
export async function changesBetween(folder: string, from: string, to: string): Promise<FileChange[]> {
  const range = rangeOf(from, to);
  const changed = await filesBetween(folder, from, to);
  const counts = (await gitOrThrow(folder, ["diff", "--numstat", "-z", ...range])).split("\0").filter(Boolean);
  const patches = (await gitOrThrow(folder, ["diff", ...range])).split(/^(?=diff --git )/m).filter((p) => p.startsWith("diff --git "));
  return changed.map((file, i) => {
    const [added, deleted] = (counts[i] ?? "").split("\t");
    const patch = patches[i] ?? "";
    return {
      ...file,
      ...(added !== "-" && added !== undefined && { added: Number(added), deleted: Number(deleted) }),
      diff: patch.length > DIFF_LIMIT ? patch.slice(0, patch.lastIndexOf("\n", DIFF_LIMIT) + 1) : patch,
      ...(patch.length > DIFF_LIMIT && { truncated: true }),
    };
  });
}

/** How many commits `branch` has that `base` doesn't. */
export async function commitsAhead(folder: string, branch: string, base: string): Promise<number> {
  return Number((await gitOrThrow(folder, ["rev-list", "--count", `${base}..${branch}`])).trim());
}

/** Whether `into` has all of `branch`'s work, as `addsNothing` says. True if there's no such branch, so nothing to merge. */
export async function isMerged(folder: string, branch: string, into: string): Promise<boolean> {
  return !(await hasBranch(folder, branch)) || (await addsNothing(folder, `refs/heads/${branch}`, into));
}

/** Those of `branches` with work that the branch `into` doesn't have. None if there's no such branch. */
export async function unmergedInto(folder: string, into: string, branches: string[]): Promise<string[]> {
  const found = await runGit(folder, ["for-each-ref", "--format=%(refname:lstrip=2)", `--no-merged=refs/heads/${into}`, "refs/heads"]);
  const ahead = found.ok ? found.stdout.split("\n").map((line) => line.trim()).filter((branch) => branches.includes(branch)) : [];
  // Together, since a repo can have many and each takes git a while.
  const nothing = await Promise.all(ahead.map((branch) => addsNothing(folder, `refs/heads/${branch}`, `refs/heads/${into}`)));
  return ahead.filter((_, i) => !nothing[i]);
}

/** A branch, and the one it's to be merged into, in the repo at `folder`. */
export interface BranchToMerge {
  folder: string;
  branch: string;
  base: string;
}

/**
 * For each, in the same order, whether it has work that its `base` doesn't, and in how many
 * commits, which are missing if the repo has no such base. Undefined if the repo doesn't have
 * the branch, or isn't there.
 */
export async function branchStates(asked: BranchToMerge[]): Promise<({ unmerged: boolean; commits?: number } | undefined)[]> {
  const repos = new Map<string, Set<string>>();
  for (const folder of new Set(asked.map((a) => a.folder))) {
    if ((await inspectFolder(folder)).kind !== "repo") continue;
    const { branches, inWorktrees } = await branchesOf(folder);
    repos.set(folder, new Set([...branches, ...inWorktrees]));
  }
  // Those with the same base are one question.
  const groups = new Map<string, BranchToMerge[]>();
  for (const a of asked) {
    if (!repos.get(a.folder)?.has(a.branch)) continue;
    const key = JSON.stringify([a.folder, a.base]);
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const unmerged = new Set<BranchToMerge>();
  await Promise.all(
    [...groups.values()].map(async (its) => {
      const ahead = await unmergedInto(its[0]!.folder, its[0]!.base, its.map((a) => a.branch));
      for (const a of its) if (ahead.includes(a.branch)) unmerged.add(a);
    }),
  );
  return Promise.all(
    asked.map(async (a) => {
      const has = repos.get(a.folder);
      if (!has?.has(a.branch)) return undefined;
      if (!has.has(a.base)) return { unmerged: false };
      return { unmerged: unmerged.has(a), commits: unmerged.has(a) ? await commitsAhead(a.folder, a.branch, a.base) : 0 };
    }),
  );
}

/** Whether merging `commit` would change nothing in `into`: it has its commits, or the same changes, as after a squash. */
export async function addsNothing(folder: string, commit: string, into: string): Promise<boolean> {
  if ((await runGit(folder, ["merge-base", "--is-ancestor", commit, into])).ok) return true;
  const merged = await runGit(folder, ["merge-tree", "--write-tree", into, commit]);
  return merged.ok && merged.stdout.trim() === (await gitOrThrow(folder, ["rev-parse", `${into}^{tree}`])).trim();
}

/** Commits only `branch` has: no other branch here, and none a remote was last seen with. */
export async function commitsOnlyOn(folder: string, branch: string): Promise<number> {
  return Number((await gitOrThrow(folder, ["rev-list", "--count", `refs/heads/${branch}`, "--not", `--exclude=${branch}`, "--branches", "--remotes"])).trim());
}

/**
 * Deletes `branch` here, whatever it has, and not on a remote. git refuses if it's checked
 * out. `commit` is what it was on: a branch made there brings it back, until git clears it out.
 */
export async function deleteBranch(folder: string, branch: string): Promise<{ ok: true; commit: string } | { ok: false; error: string }> {
  const commit = (await hasBranch(folder, branch)) && (await commitOf(folder, `refs/heads/${branch}`));
  if (!commit) return { ok: false, error: `the repo has no branch ${branch}` };
  const deleted = await runGit(folder, ["branch", "--quiet", "-D", "--", branch]);
  return deleted.ok ? { ok: true, commit } : { ok: false, error: `git couldn't delete ${branch}: ${deleted.stderr.trim()}` };
}

export type Merged = { ok: true; kind: "fast-forward" | "merge-commit" | "up-to-date"; commits: number } | { ok: false; error: string; files?: string[] };

/**
 * Merges `branch` into `base`, in the project folder, which must have `base` checked out
 * and no uncommitted changes to tracked files, so the merge doesn't mix with them. On a
 * conflict it aborts, leaving the folder as it was, and says which files conflict.
 */
export async function mergeBranch(folder: string, branch: string, base: string): Promise<Merged> {
  const current = (await runGit(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
  if (current !== base) {
    return { ok: false, error: current ? `the project folder is on ${current}: check out ${base} there to merge into it` : `the project folder isn't on a branch: check out ${base} there to merge into it` };
  }
  const uncommitted = (await runGit(folder, ["status", "--porcelain", "-z", "--untracked-files=no"])).stdout.split("\0").filter(Boolean).map((line) => line.slice(3));
  if (uncommitted.length > 0) return { ok: false, error: `the project folder has uncommitted changes on ${base}: commit or stash them first`, files: uncommitted };
  if (!(await hasBranch(folder, branch))) return { ok: false, error: `the repo has no branch ${branch} now` };
  const commits = Number((await runGit(folder, ["rev-list", "--count", `HEAD..${branch}`])).stdout.trim());
  if (commits === 0) return { ok: true, kind: "up-to-date", commits };
  const merging = await runGit(folder, ["merge", "--no-edit", branch]);
  if (!merging.ok) {
    const conflicts = (await runGit(folder, ["diff", "--name-only", "-z", "--diff-filter=U"])).stdout.split("\0").filter(Boolean);
    // Undo what the merge started, so the folder is as it was.
    await runGit(folder, ["merge", "--abort"]);
    if (conflicts.length > 0) return { ok: false, error: `merging ${branch} into ${base} has conflicts, so nothing was merged: resolve them yourself`, files: conflicts };
    return { ok: false, error: `git couldn't merge: ${merging.stderr.trim() || merging.stdout.trim()}` };
  }
  const head = (await runGit(folder, ["rev-parse", "HEAD"])).stdout.trim();
  const tip = (await runGit(folder, ["rev-parse", branch])).stdout.trim();
  return { ok: true, kind: head === tip ? "fast-forward" : "merge-commit", commits };
}
