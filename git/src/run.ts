// Every git command telos runs goes through here.
import { execFile } from "node:child_process";

export interface GitOutput {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** What git printed, as it printed it, and whether it worked. `env` is added to this process's, and `timeout` is in ms. Throws only if git can't be run, or takes longer. */
export function runGit(cwd: string, args: string[], env?: Record<string, string>, timeout = 0): Promise<GitOutput> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout, ...(env && { env: { ...process.env, ...env } }) }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") reject(new Error(`couldn't run git: ${err.message}`));
      else resolve({ ok: !err, stdout, stderr });
    });
  });
}

/** What git prints, or undefined if it fails. */
export async function git(cwd: string, args: string[]): Promise<string | undefined> {
  const { ok, stdout } = await runGit(cwd, args);
  return ok ? stdout : undefined;
}

/** What git prints. Throws an Error with git's own message if it fails. */
export async function gitOrThrow(cwd: string, args: string[]): Promise<string> {
  const { ok, stdout, stderr } = await runGit(cwd, args);
  if (!ok) throw new Error(`git failed: ${stderr.trim() || args.join(" ")}`);
  return stdout;
}
