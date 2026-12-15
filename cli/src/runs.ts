// Where the `goals` command keeps how far each goal is, so it can be resumed.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { GoalState } from "@goals/engine";

export interface Run {
  goalFile: string;
  worktreesDir: string;
  /** The process running it now. Missing once it ended. */
  pid?: number;
  state: GoalState;
}

/** The same goal file can be run in several repos, so each has its own. */
export function runFile(runsDir: string, goalFile: string, workspace: string): string {
  const key = [goalFile, workspace].map((p) => (process.platform === "win32" ? p.toLowerCase() : p)).join("\0");
  const id = createHash("sha256").update(key).digest("hex").slice(0, 12);
  return path.join(runsDir, `${path.parse(goalFile).name}-${id}.json`);
}

/** Undefined if there isn't one. */
export async function loadRun(file: string): Promise<Run | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  return JSON.parse(text) as Run; // the engine checks `state`
}

export async function saveRun(file: string, run: Run): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  // Renaming replaces it in one go: a crash never leaves half a file.
  const next = `${file}.new`;
  await writeFile(next, JSON.stringify(run, null, 2));
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(next, file);
    } catch (err) {
      // On Windows, another program reading it (a virus scanner, say) blocks this for a moment.
      if (attempt === 10) throw err;
      await wait(50);
    }
  }
}

export const deleteRun = (file: string) => rm(file, { force: true });

export function isRunning({ pid }: Run): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0); // only asks whether it's there
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
