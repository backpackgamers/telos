import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkProject, inspectProjectFolder, prepareProject } from "./index.ts";

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const write = (file: string, text = "x\n") => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};
const init = (folder: string) => execFileSync("git", ["init", "--quiet", "--initial-branch", "main", at(folder)]);
const yaml = async (options: Parameters<typeof prepareProject>[0]) => {
  const made = await prepareProject(options);
  if (!made.ok) throw new Error(made.errors.join());
  expect(checkProject(made.yaml)).toEqual([]);
  return made.yaml;
};

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-new-project-")));
  for (const who of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${who}_NAME`, "t");
    vi.stubEnv(`GIT_${who}_EMAIL`, "t@example.com");
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("says what's at a folder", async () => {
  write("app/a.txt");
  write("repo/sub/a.txt");
  init("repo");
  expect(await inspectProjectFolder("app")).toEqual({ kind: "relative" });
  expect(await inspectProjectFolder(at("app", "a.txt"))).toEqual({ kind: "file" });
  expect(await inspectProjectFolder(at("app"))).toEqual({ kind: "folder" });
  expect(await inspectProjectFolder(at("x", "y"))).toEqual({ kind: "missing", in: dir });
  expect(await inspectProjectFolder(at("repo"))).toEqual({ kind: "repo", branch: "main", empty: true });
  expect(await inspectProjectFolder(at("repo", "sub"))).toEqual({ kind: "repo", branch: "main", empty: true, root: at("repo") });
  expect(await inspectProjectFolder(at("repo", "sub", "new"))).toEqual({ kind: "missing", in: at("repo", "sub"), repo: at("repo") });
});

it("finds the commands a folder's files are sure about", async () => {
  const commands = async (files: Record<string, string>) => {
    rmSync(at("app"), { recursive: true, force: true });
    for (const [file, text] of Object.entries(files)) write(`app/${file}`, text);
    const { kind, ...rest } = await inspectProjectFolder(at("app"));
    return rest;
  };
  const tested = JSON.stringify({ scripts: { test: "vitest run" } });
  expect(await commands({ "package.json": tested, "pnpm-lock.yaml": "" })).toEqual({ test: "pnpm test", setup: "pnpm install --frozen-lockfile" });
  expect(await commands({ "package.json": tested, "package-lock.json": "{}" })).toEqual({ test: "npm test", setup: "npm ci" });
  expect(await commands({ "package.json": tested })).toEqual({ test: "npm test" });
  expect(await commands({ "package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' })).toEqual({});
  expect(await commands({ "package.json": "{" })).toEqual({});
  expect(await commands({ "Cargo.toml": "" })).toEqual({ test: "cargo test" });
  expect(await commands({ "a.txt": "" })).toEqual({});
});

it("makes a new folder a repo, or leaves git out of it", async () => {
  expect(await prepareProject({ folder: at("a"), git: true })).toEqual({ ok: false, errors: [`there's no folder ${at("a")}`] });
  expect(await yaml({ folder: at("a"), git: true, create: true, setup: "npm ci" })).toMatch(/isolation: worktree\n  base: \S+\n  setup: npm ci\n/);
  expect(await inspectProjectFolder(at("a"))).toMatchObject({ kind: "repo", branch: expect.any(String) });
  expect(await inspectProjectFolder(at("a"))).not.toHaveProperty("empty");

  const plain = await yaml({ folder: at("b", "c"), git: false, create: true, setup: "npm ci" });
  expect(plain).toContain("isolation: none");
  expect(plain).not.toContain("setup");
  expect(readdirSync(at("b", "c"))).toEqual([]);
});

it("uses git in a folder that's there only when it's asked to, or it's a repo", async () => {
  write("app/a.txt");
  expect(await yaml({ folder: at("app") })).toContain("isolation: none");
  expect(readdirSync(at("app"))).toEqual(["a.txt"]);
  expect(await yaml({ folder: at("app"), git: true })).toContain("isolation: worktree");
  expect(await yaml({ folder: at("app") })).toContain("isolation: worktree");
  expect(await yaml({ folder: at("app"), git: false })).toContain("isolation: none");

  write("empty/a.txt");
  init("empty");
  expect(await yaml({ folder: at("empty"), git: false })).toContain("isolation: none");
  expect(await inspectProjectFolder(at("empty"))).toMatchObject({ empty: true });
  expect(await yaml({ folder: at("empty") })).toContain("base: main");
});

it("says why goals couldn't branch from it, and makes nothing", async () => {
  write("repo/sub/a.txt");
  init("repo");
  expect(await prepareProject({ folder: at("repo", "sub") })).toMatchObject({ ok: false, errors: [expect.stringContaining(`inside the repo ${at("repo")}`)] });
  expect(await prepareProject({ folder: at("repo", "new"), git: true, create: true })).toMatchObject({ ok: false, errors: [expect.stringContaining("inside the repo")] });
  expect(existsSync(at("repo", "new"))).toBe(false);
  expect(await yaml({ folder: at("repo", "sub"), git: false })).toContain("isolation: none");
});
