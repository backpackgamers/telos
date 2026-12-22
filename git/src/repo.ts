// What's in a repo: its branches and commits, and files as a commit has them.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { git, runGit } from "./run.ts";

/** What's at `folder`: nothing, a folder, or a git repo and the branch it's on. */
export async function inspectFolder(folder: string): Promise<{ kind: "missing" } | { kind: "folder" } | { kind: "repo"; branch?: string }> {
  const info = await stat(folder).catch(() => undefined);
  if (!info?.isDirectory()) return { kind: "missing" };
  if ((await git(folder, ["rev-parse", "--show-toplevel"])) === undefined) return { kind: "folder" };
  const branch = (await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim();
  return { kind: "repo", ...(branch && { branch }) };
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
