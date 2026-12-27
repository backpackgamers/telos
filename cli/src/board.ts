// `telos board`: starts the board, in a process of its own, and opens it in the browser.
import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isRunning, type Run } from "./runs.ts";
import { runShell } from "./shell.ts";

export interface BoardOptions {
  /** The folder telos is installed from. */
  root: string;
  /** Where a running board says so: see board/src/main.ts. */
  boardFile: string;
  port: number;
  /** Whether to open the browser. */
  open: boolean;
  print: (text: string) => void;
  /** Stops it. Ctrl+C in a terminal reaches the board by itself. */
  signal?: AbortSignal;
  /** For tests: instead of the real ones. */
  command?: string[];
  build?: () => Promise<{ ok: boolean; output: string }>;
  openPage?: (url: string) => void;
}

export const BUILD_PAGE = "pnpm --filter @telos/board build";

/** Settles when the board stops, with its exit code, or at once if one is running already. */
export async function startBoard(options: BoardOptions): Promise<{ ok: true; exitCode: number } | { ok: false; message: string }> {
  const { root, boardFile, port, print, signal } = options;
  const { command = [process.execPath, path.join(root, "board/src/main.ts")], build = () => runShell(BUILD_PAGE, root), openPage = openInBrowser } = options;
  const show = (at: number) => options.open && openPage(`http://localhost:${at}`);

  // There's one database, so one board, whatever its port.
  const running = await runningBoard(boardFile);
  if (running) {
    print(`The board is running already, on http://localhost:${running.port}`);
    show(running.port);
    return { ok: true, exitCode: 0 };
  }
  const why = await whyBuild(root);
  if (why) {
    print(`Building the board's page, as ${why}`);
    const { ok, output } = await build();
    if (!ok) return { ok: false, message: `${BUILD_PAGE} failed:\n${output.trim().slice(-2000)}` };
  }

  const [program = "", ...args] = command;
  const child = spawn(program, args, { stdio: "inherit", env: { ...process.env, TELOS_BOARD_PORT: String(port) } });
  const stop = () => child.kill();
  signal?.addEventListener("abort", stop);
  let ended = false;
  const exited = new Promise<number>((resolve) => {
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 0));
  }).finally(() => {
    ended = true;
    signal?.removeEventListener("abort", stop);
  });
  // It says so itself once it's ready, or why it couldn't start.
  while (!ended) {
    const started = await runningBoard(boardFile);
    if (started?.pid === child.pid) {
      show(port);
      break;
    }
    await Promise.race([wait(200), exited]);
  }
  return { ok: true, exitCode: await exited };
}

/** What the page is made from: its own files, and the packages it imports from. */
const PAGE_CODE = ["board/web", "board/package.json", "board/vite.config.ts", "builder/src", "engine/src", "git/src"];

/** Undefined if the page is built, and since its code last changed. */
async function whyBuild(root: string): Promise<string | undefined> {
  const built = await changedAt(path.join(root, "board/dist/index.html"));
  if (built === undefined) return "it hasn't been yet";
  for (const item of PAGE_CODE) {
    const at = path.join(root, item);
    // A folder's own time changes when a file in it is added or deleted.
    const inside = await readdir(at, { recursive: true }).catch(() => []);
    const times = await Promise.all([at, ...inside.map((file) => path.join(at, file))].map(changedAt));
    if (times.some((time) => time !== undefined && time > built)) return "its code has changed";
  }
  return undefined;
}

async function changedAt(file: string): Promise<number | undefined> {
  return (await stat(file).catch(() => undefined))?.mtimeMs;
}

/** Its process may be gone, and another have its number: so it has to answer too. */
export async function runningBoard(boardFile: string): Promise<{ pid: number; port: number } | undefined> {
  try {
    const { pid, port } = JSON.parse(await readFile(boardFile, "utf8")) as { pid: number; port: number };
    if (!isRunning({ pid } as Run)) return undefined;
    const { ok } = await fetch(`http://127.0.0.1:${port}/api/projects`, { signal: AbortSignal.timeout(3000) });
    return ok ? { pid, port } : undefined;
  } catch {
    return undefined;
  }
}

function openInBrowser(url: string): void {
  const [program, ...args] = process.platform === "win32" ? ["cmd", "/c", "start", "", url] : process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
  // The address is printed too, for a computer with no browser.
  spawn(program!, args, { stdio: "ignore", windowsHide: true, detached: process.platform !== "win32" }).on("error", () => {}).unref();
}
