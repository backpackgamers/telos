// The board, on http://localhost:4380. Set TELOS_BOARD_PORT for another port.
// `--dev-page <url>` sends its own address to Vite's page, as `pnpm dev` does.
// Projects, goals and their events are kept in ~/.telos/board.db, and the settings and
// library are the CLI's: ~/.telos/config.yaml. The page is Vite's build, in dist/.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Board } from "./board.ts";
import { createBoardServer } from "./server.ts";
import { Store } from "./store.ts";

const home = path.join(homedir(), ".telos");
const port = Number(process.env["TELOS_BOARD_PORT"] ?? 4380);
const { values: args } = parseArgs({ options: { "dev-page": { type: "string" } } });
mkdirSync(home, { recursive: true });

/** While it runs, so `telos update` doesn't change its files under it. */
const runningFile = path.join(home, "board.json");
const store = new Store(path.join(home, "board.db"));
const board = new Board({ store, workDir: path.join(home, "work"), worktreesDir: path.join(home, "worktrees"), configDir: home });
const server = createBoardServer(board, {
  pageDir: path.join(import.meta.dirname, "../dist"),
  brandDir: path.join(import.meta.dirname, "../../brand"),
  ...(args["dev-page"] && { devPage: args["dev-page"] }),
});
server.on("error", (err: NodeJS.ErrnoException) => {
  console.error(err.code === "EADDRINUSE" ? `Port ${port} is in use by another program. To use another: set TELOS_BOARD_PORT` : err.message);
  store.close();
  process.exit(1);
});
// Only this machine: agents run commands with your permissions.
server.listen(port, "127.0.0.1", () => {
  writeFileSync(runningFile, JSON.stringify({ pid: process.pid, port }));
  console.log(`The board is on http://localhost:${port}`);
});

let closing = false;
process.on("SIGINT", () => {
  // Twice quits at once.
  if (closing) process.exit(130);
  closing = true;
  console.log("Stopping the goals that are running. Their progress is kept, to resume.");
  server.close();
  server.closeAllConnections();
  void board.close().finally(() => {
    store.close();
    rmSync(runningFile, { force: true });
    process.exit(0);
  });
});
