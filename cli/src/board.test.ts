import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runningBoard, startBoard } from "./board.ts";

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
beforeEach(() => void (root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-cli-board-")))));
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

/** Says it's running and answers, as the board does. Port 0 is any free one, so it says which. */
const FAKE = `
  const server = require("node:http").createServer((_, res) => res.end("[]"));
  server.listen(0, "127.0.0.1", () => require("node:fs").writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, port: server.address().port })));
`;

function start(script = FAKE, open = true) {
  const printed: string[] = [];
  const opened: string[] = [];
  const stop = new AbortController();
  const done = startBoard({
    root,
    boardFile: at("board.json"),
    port: 4999,
    open,
    print: (text) => printed.push(text),
    signal: stop.signal,
    command: [process.execPath, "-e", script, at("board.json")],
    build: async () => (mkdirSync(at("board/dist"), { recursive: true }), writeFileSync(at("board/dist/index.html"), ""), { ok: true, output: "" }),
    openPage: (url) => opened.push(url),
  });
  return { done, printed, opened, stop };
}

it("builds the page if it isn't there, opens it once the board is ready, and only opens it if it's running", async () => {
  const first = start();
  await expect.poll(() => first.opened, { timeout: 10_000 }).toEqual(["http://localhost:4999"]);
  expect(existsSync(at("board/dist/index.html"))).toBe(true);
  expect(first.printed).toEqual([expect.stringContaining("Building the board's page")]);

  const { port } = (await runningBoard(at("board.json")))!;
  const second = start();
  expect(await second.done).toEqual({ ok: true, exitCode: 0 });
  expect(second.printed).toEqual([`The board is running already, on http://localhost:${port}`]);
  expect(second.opened).toEqual([`http://localhost:${port}`]);
  const quiet = start(FAKE, false);
  await quiet.done;
  expect(quiet.opened).toEqual([]);

  first.stop.abort();
  await first.done;
  expect(await runningBoard(at("board.json"))).toBeUndefined();
});

it("builds the page again only when its code is newer", async () => {
  const code = at("builder/src/agent-edit.ts");
  mkdirSync(path.dirname(code), { recursive: true });
  mkdirSync(at("board/dist"), { recursive: true });
  writeFileSync(code, "");
  writeFileSync(at("board/dist/index.html"), "");
  const setTime = (file: string, minutes: number) => utimesSync(file, new Date(), new Date(Date.now() + minutes * 60_000));
  setTime(at("board/dist/index.html"), 1);
  const current = start("process.exit(0)");
  await current.done;
  expect(current.printed).toEqual([]);

  setTime(code, 2);
  const stale = start("process.exit(0)");
  await stale.done;
  expect(stale.printed).toEqual(["Building the board's page, as its code has changed"]);
});

it("ends with the board when it can't start", async () => {
  const failed = start("process.exit(1)");
  expect(await failed.done).toEqual({ ok: true, exitCode: 1 });
  expect(failed.opened).toEqual([]);
});
