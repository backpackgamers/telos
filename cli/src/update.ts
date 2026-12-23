// `telos update`: gets the newest telos into the folder it's installed from, and gets it
// ready. What's in ~/.telos isn't its business: each part upgrades its own when it's next used.
import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { runGit } from "@telos/git";
import { isRunning, type Run } from "./runs.ts";

export interface UpdateOptions {
  /** The folder telos is installed from: its git clone. */
  root: string;
  runsDir: string;
  /** Where a running board says so: see board/src/main.ts. */
  boardFile: string;
  print: (text: string) => void;
  /** Runs a command line in `root`. For tests: instead of the real ones. */
  run?: (command: string) => Promise<{ ok: boolean; output: string }>;
}

/** What a new telos needs before it can be used. */
const STEPS: [says: string, command: string][] = [
  ["Installing what it needs", "pnpm install --frozen-lockfile"],
  ["Building the board's page", "pnpm --filter @telos/board build"],
];

export async function update({ root, runsDir, boardFile, print, run = (command) => runShell(command, root) }: UpdateOptions): Promise<{ ok: true } | { ok: false; message: string }> {
  // Programs that are running would load some new files among the old.
  const running = await runningGoals(runsDir);
  if (running.length > 0) return { ok: false, message: `Goals are running: ${running.join(", ")}. Wait for them, or stop them first: telos resume goes on with them.` };
  if (await boardRunning(boardFile)) return { ok: false, message: "The board is running. Stop it first, with Ctrl+C where it runs: its goals can be resumed." };

  const before = await commitIn(root);
  if (!before) return { ok: false, message: `${root} isn't a git clone, so it can't be updated from here.` };
  print("Getting the newest telos");
  // Only forward: never a merge with changes of your own.
  const pulled = await runGit(root, ["pull", "--ff-only", "--quiet"]);
  if (!pulled.ok) return { ok: false, message: `Couldn't update ${root}, so nothing was changed:\n${pulled.stderr.trim()}` };
  const after = await commitIn(root);
  if (after === before) print("It's the newest already");
  else {
    const { stdout } = await runGit(root, ["log", "--format=%s", "--first-parent", `${before}..${after}`]);
    const subjects = stdout.trim().split("\n").filter(Boolean);
    print(["What's new:", ...subjects.slice(0, MOST).map((s) => `  ${s}`), ...(subjects.length > MOST ? [`  and ${subjects.length - MOST} more`] : [])].join("\n"));
  }

  // Even with nothing new, since the last update may not have got this far.
  for (const [says, command] of STEPS) {
    print(says);
    const { ok, output } = await run(command);
    if (!ok) return { ok: false, message: `${command} failed, so telos may not work until it's done. Fix it, then run telos update again:\n${stripVTControlCharacters(output).trim().slice(-2000)}` };
  }
  return { ok: true };
}

const MOST = 10;

async function commitIn(root: string): Promise<string | undefined> {
  const { ok, stdout } = await runGit(root, ["rev-parse", "HEAD"]);
  return ok ? stdout.trim() : undefined;
}

/** The files of goals that `telos run` is running now. */
async function runningGoals(runsDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const folder of await readdir(runsDir).catch(() => [])) {
    try {
      const saved = JSON.parse(await readFile(path.join(runsDir, folder, "run.json"), "utf8")) as Run;
      if (isRunning(saved)) found.push(path.basename(saved.goalFile));
    } catch {
      // not a run, or one with nothing saved yet
    }
  }
  return found;
}

/** Its process may be gone, and another have its number: so it has to answer too. */
async function boardRunning(boardFile: string): Promise<boolean> {
  try {
    const { pid, port } = JSON.parse(await readFile(boardFile, "utf8")) as { pid: number; port: number };
    if (!isRunning({ pid } as Run)) return false;
    const { ok } = await fetch(`http://127.0.0.1:${port}/api/projects`, { signal: AbortSignal.timeout(3000) });
    return ok;
  } catch {
    return false;
  }
}

function runShell(command: string, cwd: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (output += text));
    child.on("error", (err) => resolve({ ok: false, output: err.message }));
    child.on("close", (code) => resolve({ ok: code === 0, output }));
  });
}
