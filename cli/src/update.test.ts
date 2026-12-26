import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { update, versionOf } from "./update.ts";

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const git = (folder: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: at(folder), stdio: "pipe", encoding: "utf8" });
const commit = (text: string) => {
  writeFileSync(at("published/a.txt"), text);
  git("published", "add", ".");
  git("published", "commit", "-q", "-m", `Say ${text}`);
};
const release = (text: string, version: string) => {
  commit(text);
  git("published", "tag", version);
};

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-update-")));
  for (const folder of ["published", "runs/demo-1"]) mkdirSync(at(folder), { recursive: true });
  git("published", "init", "-q", "-b", "main");
  release("one", "v0.1.0");
  git(".", "clone", "-q", "published", "mine");
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

async function run({ failing, latest }: { failing?: string; latest?: boolean } = {}) {
  const printed: string[] = [];
  const commands: string[] = [];
  const result = await update({
    root: at("mine"),
    runsDir: at("runs"),
    boardFile: at("board.json"),
    ...(latest && { latest }),
    print: (text) => printed.push(text),
    run: async (command) => (commands.push(command), { ok: !failing || !command.includes(failing), output: "why" }),
  });
  return { result, commands, output: printed.join("\n") };
}
const mine = () => readFileSync(at("mine/a.txt"), "utf8");

it("gets the newest release, says what's new, and gets it ready", async () => {
  release("two", "v0.2.0");
  commit("not released");
  const { result, commands, output } = await run();
  expect(result).toEqual({ ok: true });
  expect(mine()).toBe("two");
  expect(output).toContain("Now v0.2.0\nWhat's new:\n  Say two");
  expect(commands).toEqual(["pnpm install --frozen-lockfile", "pnpm --filter @telos/board build"]);
  // Again, it still finishes what an update that broke off may have left.
  const again = await run();
  expect(again.output).toContain("Nothing newer: you have v0.2.0");
  expect(again.commands).toHaveLength(2);
});

it("goes by the numbers, not the order they were made or how they're spelled", async () => {
  release("nine", "v0.9.0");
  release("ten", "v0.10.0");
  release("trying", "v0.11.0-beta");
  git("published", "tag", "vnext");
  expect((await run()).output).toContain("Now v0.10.0");
  expect(mine()).toBe("ten");
});

it("moves a clone of one release", async () => {
  git(".", "clone", "-q", "--branch", "v0.1.0", "--single-branch", "published", "at-release");
  rmSync(at("mine"), { recursive: true });
  git(".", "clone", "-q", "--branch", "v0.1.0", "--single-branch", "at-release", "mine");
  git("mine", "remote", "set-url", "origin", at("published"));
  release("two", "v0.2.0");
  commit("three");
  expect((await run()).output).toContain("Now v0.2.0");
  expect((await run({ latest: true })).output).toContain("Now v0.2.0 and 1 newer commit (");
  expect(mine()).toBe("three");
  // Never back to the release.
  expect((await run()).output).toContain("Nothing newer: you have v0.2.0 and 1 newer commit (");
  expect(mine()).toBe("three");
});

it("knows a telos with no releases", async () => {
  git("published", "tag", "-d", "v0.1.0");
  git("mine", "tag", "-d", "v0.1.0");
  commit("two");
  expect((await run()).result).toMatchObject({ ok: false, message: expect.stringContaining("telos update --latest") });
  expect(mine()).toBe("one");
  expect(await versionOf(at("mine"))).toMatch(/^[0-9a-f]{7,}, from before the first release$/);
  expect((await run({ latest: true })).result).toEqual({ ok: true });
  expect(mine()).toBe("two");
});

it("leaves changes of your own alone, and says what failed", async () => {
  release("two", "v0.2.0");
  writeFileSync(at("mine/a.txt"), "my own");
  const { result, commands } = await run();
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("nothing was changed") });
  expect(mine()).toBe("my own");
  expect(commands).toEqual([]);

  git("mine", "checkout", "-q", ".");
  expect((await run({ failing: "build" })).result).toMatchObject({ ok: false, message: expect.stringMatching(/build failed.*why/s) });
});

it("waits for goals and the board to stop", async () => {
  release("two", "v0.2.0");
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
