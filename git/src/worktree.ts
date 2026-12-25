// The one folder a goal's work happens in. Every step, round and gate uses it.
import { mkdir, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { filesBetween } from "./branch.ts";
import { gitOrThrow } from "./run.ts";

/** Where a goal's worktree comes from. */
export interface WorktreeSource {
  /** The repo's root. */
  path: string;
  branch: string;
  /** Whether to make the branch, from `startCommit`, or check out the one there is. */
  create: boolean;
  startCommit: string;
}

/**
 * Hooks are off: the engine commits what agents wrote, and agents may be able to
 * change a repo's hooks. A goal's checks are its gates.
 */
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];

/** Links in it are deleted, not what they point to. */
const REMOVE = { recursive: true, force: true, maxRetries: 5 };

export class Worktree {
  readonly path: string;
  readonly branch: string;

  private constructor(folder: string, branch: string) {
    this.path = folder;
    this.branch = branch;
  }

  /**
   * Makes the goal's worktree, or goes on in the one that's there from before.
   * Only a resumed goal can find uncommitted changes there: they're its own, or
   * made by a person in the meantime.
   */
  static async open(workspace: WorktreeSource, worktreesDir: string, resumed: boolean): Promise<Worktree> {
    const { path: repo, branch, create, startCommit } = workspace;
    const inRepo = path.relative(repo, worktreesDir);
    if (!inRepo.startsWith("..") && !path.isAbsolute(inRepo)) throw new Error(`worktreesDir must be outside the repo: ${worktreesDir}`);

    const folder = path.join(worktreesDir, `${path.basename(repo)}-${branch.replaceAll("/", "-")}`);
    const worktree = new Worktree(folder, branch);

    const existing = await worktreeOf(repo, branch);
    if (existing !== undefined) {
      if (!(await sameFolder(existing, folder))) {
        throw new Error(`branch "${branch}" is checked out in ${existing}; switch that to another branch, or run "git worktree prune" if it's gone`);
      }
      if (!resumed && (await worktree.git("status", "--porcelain"))) {
        throw new Error(`${folder} has uncommitted changes from before; commit or discard them first`);
      }
      return worktree;
    }

    await mkdir(worktreesDir, { recursive: true });
    const what = create ? ["-b", branch, folder, startCommit] : [folder, branch];
    await gitOrThrow(repo, [...NO_HOOKS, "-c", "core.longpaths=true", "worktree", "add", "--quiet", ...what]);
    return worktree;
  }

  /**
   * The worktree a goal's branch has, if it's there. Not the repo's own folder, which can
   * have the branch checked out too: what's in that is the person's.
   */
  static async find(repo: string, branch: string): Promise<Worktree | undefined> {
    const folder = await worktreeOf(repo, branch);
    if (folder === undefined || !(await sameFolder(folder, folder)) || (await sameFolder(folder, repo))) return undefined;
    return new Worktree(folder, branch);
  }

  /**
   * Deletes the worktree a goal's branch has in `worktreesDir`, if any, with what isn't
   * committed there. One anywhere else is a person's own, so it throws.
   */
  static async remove(repo: string, branch: string, worktreesDir: string): Promise<void> {
    const folder = await worktreeOf(repo, branch);
    if (folder === undefined) return;
    const inDir = path.relative(worktreesDir, path.dirname(folder)) === "" || (await sameFolder(worktreesDir, path.dirname(folder)));
    if (!inDir) throw new Error(`branch "${branch}" is checked out in ${folder}; switch that to another branch first`);

    // Moved away first: Windows refuses that while a program has it open, so it's never half deleted.
    const leaving = `${folder}.deleting`;
    await rm(leaving, REMOVE);
    const moved = await rename(folder, leaving).then(
      () => true,
      (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return false; // deleted by hand, so only git still knows it
        throw new Error(`couldn't delete ${folder} (${err.code}): close what has it open, such as an editor or a terminal`);
      },
    );
    try {
      await gitOrThrow(repo, ["worktree", "remove", "--force", folder]);
    } catch (err) {
      if (moved) await rename(leaving, folder);
      throw err;
    }
    // Not by git, which leaves a folder that has junctions in it, as pnpm's node_modules do.
    await rm(leaving, REMOVE);
  }

  /** The files with changes that aren't committed, new ones too. */
  async uncommitted(): Promise<string[]> {
    const status = await gitOrThrow(this.path, [...NO_HOOKS, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"]);
    // Each is two letters, a space and the path.
    return status.split("\0").filter(Boolean).map((entry) => entry.slice(3));
  }

  async git(...args: string[]): Promise<string> {
    return (await gitOrThrow(this.path, [...NO_HOOKS, ...args])).trim();
  }

  head(): Promise<string> {
    return this.git("rev-parse", "HEAD");
  }

  /** An agent with a shell could switch branches. Committing or resetting then would hit the wrong one. */
  async checkBranch(): Promise<void> {
    const now = await this.git("rev-parse", "--symbolic-full-name", "HEAD");
    if (now !== `refs/heads/${this.branch}`) throw new Error(`the worktree was switched from branch "${this.branch}" to ${now}`);
  }

  /** The new commit, or undefined if nothing changed. */
  async commit(message: string): Promise<string | undefined> {
    await this.checkBranch();
    if (!(await this.git("status", "--porcelain"))) return undefined;
    await this.git("add", "--all");
    // Unsigned: signing can ask for a password, and nobody is there to type it.
    await this.git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", message);
    return this.head();
  }

  /** Whether committed work was changed since `commit`. Files it left beside it don't count. */
  async changedSince(commit: string): Promise<boolean> {
    return (await this.head()) !== commit || (await this.git("status", "--porcelain", "--untracked-files=no")) !== "";
  }

  /** Back to `commit`, without files left since. Ignored ones stay, such as node_modules. */
  async resetTo(commit: string): Promise<void> {
    await this.checkBranch();
    await this.git("reset", "--quiet", "--hard", commit);
    await this.git("clean", "-fdq");
  }

  /** One line per file changed since `commit`, e.g. `M src/app.ts`. */
  async changes(commit: string): Promise<string[]> {
    return (await filesBetween(this.path, commit, "HEAD")).map(({ status, path }) => `${status}\t${path}`);
  }
}

/** The folder a branch is checked out in, if any. */
async function worktreeOf(repo: string, branch: string): Promise<string | undefined> {
  const list = await gitOrThrow(repo, ["worktree", "list", "--porcelain", "-z"]);
  for (const entry of list.split("\0\0")) {
    const fields = entry.split("\0");
    if (fields.includes(`branch refs/heads/${branch}`)) return fields.find((f) => f.startsWith("worktree "))?.slice("worktree ".length);
  }
  return undefined;
}

async function sameFolder(a: string, b: string): Promise<boolean> {
  const [realA, realB] = await Promise.all([a, b].map((f) => realpath(f).catch(() => undefined)));
  return realA !== undefined && realA === realB;
}
