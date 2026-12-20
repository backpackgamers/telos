// The little git the board does itself: what a project's folder is, and whether a
// branch name is free. Running goals' git is the engine's.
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
