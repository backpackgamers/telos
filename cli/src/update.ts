// `telos update`: gets the newest release of telos, a tag such as v0.2.0, into the folder
// it's installed from, and gets it ready. What's in ~/.telos isn't its business: each part upgrades its own when it's next used.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { runGit } from "@telos/git";
import { BUILD_PAGE, runningBoard } from "./board.ts";
import { isRunning, type Run } from "./runs.ts";
import { runShell } from "./shell.ts";

export interface UpdateOptions {
  /** The folder telos is installed from: its git clone. */
  root: string;
  runsDir: string;
  /** Where a running board says so: see board/src/main.ts. */
  boardFile: string;
  /** The newest code on main instead, released or not. */
  latest?: boolean;
  print: (text: string) => void;
  /** Runs a command line in `root`. For tests: instead of the real ones. */
  run?: (command: string) => Promise<{ ok: boolean; output: string }>;
}

/** What a new telos needs before it can be used. */
const STEPS: [says: string, command: string][] = [
  ["Installing what it needs", "pnpm install --frozen-lockfile"],
  ["Building the board's page", BUILD_PAGE],
];

export async function update({ root, runsDir, boardFile, latest = false, print, run = (command) => runShell(command, root) }: UpdateOptions): Promise<{ ok: true } | { ok: false; message: string }> {
  // Programs that are running would load some new files among the old.
  const running = await runningGoals(runsDir);
  if (running.length > 0) return { ok: false, message: `Goals are running: ${running.join(", ")}. Wait for them, or stop them first: telos resume goes on with them.` };
  if (await runningBoard(boardFile)) return { ok: false, message: "The board is running. Stop it first, with Ctrl+C where it runs: its goals can be resumed." };

  const before = await commitIn(root);
  if (!before) return { ok: false, message: `${root} isn't a git clone, so it can't be updated from here.` };
  const failed = (why: string) => ({ ok: false as const, message: `Couldn't update ${root}, so nothing was changed:\n${why.trim()}` });
  print(latest ? "Getting the newest code" : "Getting the newest release");
  // Named, since a clone of one release may only follow that.
  const fetched = await runGit(root, ["fetch", "--quiet", "--tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  if (!fetched.ok) return failed(fetched.stderr);
  const release = latest ? undefined : newestRelease((await runGit(root, ["tag", "--list"])).stdout.split(/\r?\n/));
  if (!latest && !release) return failed("telos has no releases yet. For the newest code instead: telos update --latest");
  // Only forward: never a merge with changes of your own, nor back from newer code. It moves
  // a clone that's at a release, on no branch, too.
  const moved = await runGit(root, ["merge", "--ff-only", "--quiet", release ? `refs/tags/${release}` : "refs/remotes/origin/main"]);
  if (!moved.ok) return failed(moved.stderr);
  const after = await commitIn(root);
  const version = await versionOf(root);
  if (after === before) print(`Nothing newer: you have ${version}`);
  else {
    print(`Now ${version}`);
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

/** `v1.2.3`, and nothing after it: `v1.2.3-beta` is for trying out. */
const RELEASE = /^v(\d+)\.(\d+)\.(\d+)$/;

function newestRelease(tags: string[]): string | undefined {
  const numbers = (tag: string) => RELEASE.exec(tag)!.slice(1).map(Number);
  return tags
    .filter((tag) => RELEASE.test(tag))
    .sort((a, b) => {
      const [x, y] = [numbers(a), numbers(b)];
      return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
    })
    .at(-1);
}

/** The release that's installed, and how far past it, for people to read. */
export async function versionOf(root: string): Promise<string> {
  const commit = await runGit(root, ["rev-parse", "--short", "HEAD"]);
  if (!commit.ok) return "an unknown version: it isn't a git clone";
  const id = commit.stdout.trim();
  const release = newestRelease((await runGit(root, ["tag", "--merged", "HEAD"])).stdout.split(/\r?\n/));
  if (!release) return `${id}, from before the first release`;
  const since = Number((await runGit(root, ["rev-list", "--count", `refs/tags/${release}..HEAD`])).stdout);
  return since === 0 ? release : `${release} and ${since} newer commit${since === 1 ? "" : "s"} (${id})`;
}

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
