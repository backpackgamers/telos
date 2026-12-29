// Where the `telos` command keeps how far each goal is, so it can be resumed: a folder
// for each, with run.json, events.jsonl, and a folder for each agent run, of what it was
// told and the copies of its skills, and their scratch folder. With --archive, a goal's folder is moved to the
// history folder when it passes.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { GoalEvent, GoalResult, GoalState } from "@telos/engine";

export interface Run {
  goalFile: string;
  worktreesDir: string;
  /** The process running it now. Missing once it ended. */
  pid?: number;
  /** Moved to the history folder when it passes, rather than deleted. */
  archive?: true;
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
  await renameRetrying(next, file);
  await rm(oldRunFile(folder), { force: true });
}

/** Synchronous, so they stay in order. */
export function saveEvent(folder: string, event: GoalEvent): void {
  mkdirSync(folder, { recursive: true });
  appendFileSync(path.join(folder, "events.jsonl"), `${JSON.stringify(event)}\n`);
}

/**
 * Moves a goal's folder to `<historyDir>/<goal>-<id>/<when>`, with result.json in
 * place of run.json, since it's no longer progress to resume. Gives where.
 */
export async function archiveRun(folder: string, historyDir: string, goalFile: string, result: GoalResult): Promise<string> {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const when = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const parent = path.join(historyDir, path.basename(folder));
  await mkdir(parent, { recursive: true });
  // Two in the same second get -2, and so on.
  let to = path.join(parent, when);
  for (let n = 2; existsSync(to); n++) to = path.join(parent, `${when}-${n}`);
  await renameRetrying(folder, to);
  await writeFile(path.join(to, "result.json"), JSON.stringify({ goalFile, ...result }, null, 2));
  await rm(runFile(to), { force: true });
  await rm(oldRunFile(folder), { force: true });
  return to;
}

async function renameRetrying(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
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
