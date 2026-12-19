// Where the `telos` command keeps how far each goal is, so it can be resumed: a folder
// for each, with run.json and a folder for each agent run, of what it was told and the
// copies of its skills.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { GoalState } from "@telos/engine";

export interface Run {
  goalFile: string;
  worktreesDir: string;
  /** The process running it now. Missing once it ended. */
  pid?: number;
  state: GoalState;
}

/** The same goal file can be run in several repos, so each has its own. */
export function runFolder(runsDir: string, goalFile: string, workspace: string): string {
  const key = [goalFile, workspace].map((p) => (process.platform === "win32" ? p.toLowerCase() : p)).join("\0");
  const id = createHash("sha256").update(key).digest("hex").slice(0, 12);
  return path.join(runsDir, `${path.parse(goalFile).name}-${id}`);
}

const runFile = (folder: string) => path.join(folder, "run.json");
/** Where it was before goals had folders. */
const oldRunFile = (folder: string) => `${folder}.json`;

/** Undefined if there isn't one. */
export async function loadRun(folder: string): Promise<Run | undefined> {
  for (const file of [runFile(folder), oldRunFile(folder)]) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    return JSON.parse(text) as Run; // the engine checks `state`
  }
  return undefined;
}

export async function saveRun(folder: string, run: Run): Promise<void> {
  const file = runFile(folder);
  await mkdir(folder, { recursive: true });
  // Renaming replaces it in one go: a crash never leaves half a file.
  const next = `${file}.new`;
  await writeFile(next, JSON.stringify(run, null, 2));
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(next, file);
      return await rm(oldRunFile(folder), { force: true });
    } catch (err) {
      // On Windows, another program reading it (a virus scanner, say) blocks this for a moment.
      if (attempt === 10) throw err;
      await wait(50);
    }
  }
}

/** Its agent runs' folders too. */
export async function deleteRun(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  await rm(oldRunFile(folder), { force: true });
}

export function isRunning({ pid }: Run): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0); // only asks whether it's there
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
