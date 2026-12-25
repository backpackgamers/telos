import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { firstCommit, inspectFolder, startRepo } from "./index.ts";

let dir: string;
const write = (file: string, text = "x\n") => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
const committed = () => git("ls-tree", "-r", "--name-only", "HEAD").split("\n");

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "telos-new-repo-test-"));
  for (const who of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${who}_NAME`, "t");
    vi.stubEnv(`GIT_${who}_EMAIL`, "t@example.com");
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("starts a repo with what's there, without what's made again or secret", async () => {
  for (const file of ["src/a b.ts", "é.md", ".env", ".env.example", "node_modules/x/index.js"]) write(file);
  const first = await firstCommit(dir);
  expect({ ...first, files: first.files.sort() }).toEqual({ files: [".env.example", "src/a b.ts", "é.md"], addsIgnore: true, repos: [] });
  expect(existsSync(path.join(dir, ".git"))).toBe(false);

  const started = await startRepo(dir);
  expect(started).toMatchObject({ ok: true });
  expect(await inspectFolder(dir)).toEqual({ kind: "repo", branch: (started as { branch: string }).branch });
  expect(git("-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "HEAD").split("\n").sort()).toEqual([".env.example", ".gitignore", "src/a b.ts", "é.md"]);
  expect(git("status", "--porcelain")).toBe("");
});

test("keeps a folder's own .gitignore", async () => {
  write(".gitignore", "secret\n");
  write("secret");
  write("a.txt");
  expect(await firstCommit(dir)).toEqual({ files: [".gitignore", "a.txt"], addsIgnore: false, repos: [] });
  expect(await startRepo(dir)).toMatchObject({ ok: true });
  expect(readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("secret\n");
  expect(committed()).toEqual([".gitignore", "a.txt"]);
});

test("gives a repo with no commits its first, on the branch it's on", async () => {
  git("init", "--quiet", "--initial-branch", "trunk");
  write("a.txt");
  expect(await inspectFolder(dir)).toEqual({ kind: "repo", branch: "trunk", empty: true });
  expect((await firstCommit(dir)).files).toEqual(["a.txt"]);
  expect(await startRepo(dir)).toEqual({ ok: true, branch: "trunk" });
  expect(committed()).toEqual([".gitignore", "a.txt"]);
});

test("won't start one around other repos, and leaves the folder as it was", async () => {
  write("inner/a.txt");
  execFileSync("git", ["init", "--quiet", path.join(dir, "inner")]);
  expect(await firstCommit(dir)).toMatchObject({ files: [], repos: ["inner/"] });
  expect(await startRepo(dir)).toEqual({ ok: false, error: "it has git repos inside it: inner/" });
  expect(existsSync(path.join(dir, ".git"))).toBe(false);
  expect(existsSync(path.join(dir, ".gitignore"))).toBe(false);
});
