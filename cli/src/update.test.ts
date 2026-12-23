import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { update } from "./update.ts";

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const git = (folder: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: at(folder), stdio: "pipe", encoding: "utf8" });
const release = (text: string) => {
  writeFileSync(at("published/a.txt"), text);
  git("published", "add", ".");
  git("published", "commit", "-q", "-m", `Say ${text}`);
};

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-update-")));
  for (const folder of ["published", "runs/demo-1"]) mkdirSync(at(folder), { recursive: true });
  git("published", "init", "-q", "-b", "main");
  release("one");
  git(".", "clone", "-q", "published", "mine");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

async function run(failing?: string) {
  const printed: string[] = [];
  const commands: string[] = [];
  const result = await update({
    root: at("mine"),
    runsDir: at("runs"),
    boardFile: at("board.json"),
    print: (text) => printed.push(text),
    run: async (command) => (commands.push(command), { ok: !failing || !command.includes(failing), output: "why" }),
  });
  return { result, commands, output: printed.join("\n") };
}
const mine = () => readFileSync(at("mine/a.txt"), "utf8");

it("gets the newest, says what's new, and gets it ready", async () => {
  release("two");
  const { result, commands, output } = await run();
  expect(result).toEqual({ ok: true });
  expect(mine()).toBe("two");
  expect(output).toContain("What's new:\n  Say two");
  expect(commands).toEqual(["pnpm install --frozen-lockfile", "pnpm --filter @telos/board build"]);
  // Again, it still finishes what an update that broke off may have left.
  const again = await run();
  expect(again.output).toContain("It's the newest already");
  expect(again.commands).toHaveLength(2);
});

it("leaves changes of your own alone, and says what failed", async () => {
  release("two");
  writeFileSync(at("mine/a.txt"), "my own");
  const { result, commands } = await run();
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("nothing was changed") });
  expect(mine()).toBe("my own");
  expect(commands).toEqual([]);

  git("mine", "checkout", "-q", ".");
  expect((await run("build")).result).toMatchObject({ ok: false, message: expect.stringMatching(/build failed.*why/s) });
});

it("waits for goals and the board to stop", async () => {
  release("two");
  const saved = (pid: number) => writeFileSync(at("runs/demo-1/run.json"), JSON.stringify({ goalFile: "/x/demo.yaml", pid }));
  saved(process.pid);
  expect((await run()).result).toMatchObject({ ok: false, message: expect.stringContaining("Goals are running: demo.yaml") });
  rmSync(at("runs/demo-1/run.json"));

  const board = createServer((_, res) => res.end("[]"));
  await new Promise<void>((resolve) => board.listen(0, "127.0.0.1", resolve));
  writeFileSync(at("board.json"), JSON.stringify({ pid: process.pid, port: (board.address() as AddressInfo).port }));
  expect((await run()).result).toMatchObject({ ok: false, message: expect.stringContaining("The board is running") });
  expect(mine()).toBe("one");
  board.closeAllConnections();
  await new Promise((resolve) => board.close(resolve));
  // It didn't get to say it stopped.
  expect((await run()).result).toEqual({ ok: true });
});
