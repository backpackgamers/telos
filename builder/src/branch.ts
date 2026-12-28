// The branch a project's goals start from: its file's `base`, and the branch its folder is
// on. Switching changes both, since goals branch from one and are merged in the other.
import { parseFile } from "@telos/engine";
import { branchChanges, branchesOf, commitsOnlyOn, defaultBranch, deleteBranch, hasUnpushed, isMainBranch, mainBranchFor, moveCommits, pushBranch, pushSquashed, switchBranch, unpushedCommits, Worktree, type BranchChanges } from "@telos/git";
import { editProject } from "./project-edit.ts";
import { repoOf } from "./repo-of.ts";
import { PROJECT, type ProjectFile } from "./sources.ts";

/** A project's file as text, and the folder its relative paths start from. */
interface ProjectText {
  text: string;
  dir: string;
}

export interface ProjectBranches {
  /** What new goals branch from. */
  base: string;
  /** What the folder is on. Missing if it isn't on a branch. */
  current?: string;
  /** What the project can switch to. */
  branches: string[];
  /** Those checked out in a worktree, as goals' are, so it can't. */
  inWorktrees: string[];
  /** Those that are the repo's main branch, which aren't deleted or compared here. */
  mainBranches: string[];
  /** The remote's default branch, if git knows it: where a new one usually starts. */
  defaultBranch?: string;
  /** Whether `base` can be pushed: the repo has it. One in `mainBranches` goes straight to the remote's, without a pull request. */
  canPush: boolean;
  /** Whether it has changes that weren't pushed, as far as the repo knows. */
  unpushed: boolean;
  /** When `base` is the repo's main branch and the folder is on it: its commits the remote's doesn't have, which can move to a new branch. Newest first. Missing if there are none. */
  toMove?: string[];
}

export async function projectBranches(project: ProjectText): Promise<({ ok: true } & ProjectBranches) | { ok: false; errors: string[] }> {
  const repo = baseOf(project);
  if (!repo.ok) return repo;
  const found = await branchesOf(repo.root);
  const usual = await defaultBranch(repo.root, repo.base);
  const mainBranches = found.branches.filter((b) => ["main", "master", usual].includes(b));
  const canPush = found.branches.includes(repo.base);
  const toMove = (found.current === repo.base && (await isMainBranch(repo.root, `refs/heads/${repo.base}`)) && (await unpushedCommits(repo.root, repo.base))) || [];
  const unpushed = canPush && (await hasUnpushed(repo.root, repo.base));
  return { ok: true, base: repo.base, ...found, mainBranches, ...(usual !== undefined && { defaultBranch: usual }), canPush, unpushed, ...(toMove.length > 0 && { toMove }) };
}

/**
 * Pushes the project's base, with the goals merged into it: for one pull request, or
 * straight to the remote's if it's the main branch. With `squash`, a message, it's pushed as
 * one commit, but not the main branch, which would then differ from the remote's.
 */
export async function pushProject(project: ProjectText, { squash }: { squash?: string } = {}): Promise<{ ok: true; branch: string; remote: string; link?: string } | { ok: false; errors: string[] }> {
  const repo = baseOf(project);
  if (!repo.ok) return repo;
  const main = await isMainBranch(repo.root, `refs/heads/${repo.base}`);
  if (main && squash !== undefined) return { ok: false, errors: [`${repo.base} is the repo's main branch, so it's only pushed as it is, not as one commit`] };
  const pushed = await (squash === undefined ? pushBranch(repo.root, repo.base) : pushSquashed(repo.root, repo.base, squash));
  if (!pushed.ok) return { ok: false, errors: [pushed.error] };
  // There's no pull request to open from the main branch.
  return { ok: true, branch: repo.base, remote: pushed.remote, ...(!main && pushed.link && { link: pushed.link }) };
}

/**
 * Puts the project's folder on `branch`, which with `create` is a new one, from the branch
 * `from` or else from where the folder is. Gives the project's file with it as `base`:
 * saving that is the caller's.
 */
export async function switchProject(project: ProjectText, branch: string, options: { create: boolean; from?: string }): Promise<{ ok: true; text: string } | { ok: false; errors: string[] }> {
  const repo = baseOf(project);
  if (!repo.ok) return repo;
  // First, so the folder isn't switched for a file that can't be.
  const changed = setBase(project.text, branch);
  if (!changed.ok) return changed;
  if (options.create || (await branchesOf(repo.root)).current !== branch) {
    const switched = await switchBranch(repo.root, branch, options);
    if (!switched.ok) return { ok: false, errors: [switched.error] };
  }
  return changed;
}

/**
 * Moves what's on the project's base and wasn't pushed to a new branch, for a pull request,
 * and puts the base back to where its remote's is. Gives the project's file with the new
 * one as `base`: saving that is the caller's.
 */
export async function moveToBranch(project: ProjectText, branch: string): Promise<{ ok: true; text: string; from: string } | { ok: false; errors: string[] }> {
  const repo = baseOf(project);
  if (!repo.ok) return repo;
  const changed = setBase(project.text, branch);
  if (!changed.ok) return changed;
  const moved = await moveCommits(repo.root, repo.base, branch);
  return moved.ok ? { ...changed, from: repo.base } : { ok: false, errors: [moved.error] };
}

/** What a branch has that the repo's main branch doesn't: what a pull request would show. */
export async function projectChanges(project: ProjectText, branch: string): Promise<{ ok: true; changes: BranchChanges } | { ok: false; errors: string[] }> {
  const repo = baseOf(project);
  if (!repo.ok) return repo;
  const main = await mainBranchFor(repo.root, branch);
  if (!main) return { ok: false, errors: ["git doesn't know the repo's main branch, to compare it with"] };
  const found = await branchChanges(repo.root, branch, main);
  return found.ok ? found : { ok: false, errors: [found.error] };
}

/**
 * Deletes a branch of the project's repo, here only. One with commits that are nowhere else
 * needs `force`, as does one with `reasons` of the caller's: `asks` says so. Not the main branch, nor one the project is on.
 * A goal's branch goes with its worktree, which is in `worktreesDir`: changes that aren't
 * committed there need `force` too. Without `worktreesDir`, one in a worktree is refused.
 */
export async function deleteProjectBranch(
  project: ProjectText,
  branch: string,
  { force, reasons = [], worktreesDir }: { force: boolean; reasons?: string[]; worktreesDir?: string },
): Promise<{ ok: true; commit: string } | { ok: false; errors: string[]; asks?: true }> {
  const repo = baseOf(project);
  if (!repo.ok) return repo;
  const { root, base } = repo;
  const { branches, current, inWorktrees } = await branchesOf(root);
  if (await isMainBranch(root, `refs/heads/${branch}`)) return { ok: false, errors: [`${branch} is the repo's main branch`] };
  if (branch === base) return { ok: false, errors: [`goals start from ${branch}: switch the project to another first`] };
  if (branch === current) return { ok: false, errors: [`the project folder is on ${branch}: switch to another first`] };
  if (worktreesDir === undefined && inWorktrees.includes(branch)) return { ok: false, errors: [`${branch} is checked out in a worktree`] };
  if (![...branches, ...inWorktrees].includes(branch)) return { ok: false, errors: [`the repo has no branch ${branch}`] };
  const only = await commitsOnlyOn(root, branch);
  const files = (await (await Worktree.find(root, branch))?.uncommitted()) ?? [];
  const why = [
    ...(only > 0 ? [`${only} commit${only === 1 ? " is" : "s are"} on no other branch, here or pushed`] : []),
    ...(files.length > 0 ? [`its worktree has changes that aren't committed: ${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""}`] : []),
    ...reasons,
  ];
  if (why.length > 0 && !force) return { ok: false, errors: why, asks: true };
  if (worktreesDir !== undefined) {
    try {
      await Worktree.remove(root, branch, worktreesDir);
    } catch (err) {
      return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
    }
  }
  const deleted = await deleteBranch(root, branch);
  return deleted.ok ? deleted : { ok: false, errors: [deleted.error] };
}

function baseOf({ text, dir }: ProjectText): { ok: true; data: ProjectFile; root: string; base: string } | { ok: false; errors: string[] } {
  const parsed = parseFile(text, PROJECT);
  if (!parsed.ok) return { ok: false, errors: ["the project file has mistakes: fix them first"] };
  const data = parsed.data as ProjectFile;
  const { root, ref } = repoOf({ data, dir });
  if (root === undefined || ref === undefined) return { ok: false, errors: ["its goals work in the folder as it is, so they have no base"] };
  return { ok: true, data, root, base: ref };
}

/** The project's file with this `base`. The rest of it, comments included, stays as it was. */
function setBase(text: string, base: string): { ok: true; text: string } | { ok: false; errors: string[] } {
  const changed = editProject(text, "workspace", "base", base);
  const parsed = parseFile(changed, PROJECT);
  return parsed.ok ? { ok: true, text: changed } : { ok: false, errors: parsed.errors.map((e) => `${e.path}: ${e.message}`) };
}
