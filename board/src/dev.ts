// `pnpm dev` runs the board with this, and starts it again when its code changes. It isn't
// `node --watch` because Windows reports a file that was only read as changed, once an hour
// or so. The engine's hooks read its files while agents work, so that interrupted their goals.
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { watchCode } from "./watch-code.ts";

const root = path.join(import.meta.dirname, "../..");
let board: ChildProcess | undefined;
let stopping = false;

function start() {
  const started = spawn(process.execPath, [path.join(import.meta.dirname, "main.ts"), ...process.argv.slice(2)], { stdio: "inherit" });
  board = started;
  started.on("exit", (code) => {
    board = undefined;
    if (stopping) process.exit(code ?? 0);
    console.log("The board stopped. It starts again when its code changes.");
  });
}

watchCode(["board", "builder", "engine", "git"].map((name) => path.join(root, name, "src")), () => {
  if (stopping) return;
  console.log("The code changed: starting the board again.");
  if (!board) return start();
  board.removeAllListeners("exit").on("exit", start);
  board.kill();
});
// The board gets Ctrl+C too, and stops by itself: this only waits for it.
process.on("SIGINT", () => {
  stopping = true;
  if (!board) process.exit(0);
});
start();
