import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { foldersIn } from "./folders.ts";

let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-folders-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("lists the folders in one, and says which are repos", async () => {
  for (const folder of ["b10", "B2", "app/.git", ".hidden", "$Recycle.Bin"]) mkdirSync(path.join(dir, folder), { recursive: true });
  writeFileSync(path.join(dir, "a.txt"), "a");
  symlinkSync(path.join(dir, "app"), path.join(dir, "linked"), "junction");
  symlinkSync(path.join(dir, "gone"), path.join(dir, "broken"), "junction");
  const found = await foldersIn(dir);
  expect(found).toMatchObject({ path: dir, parent: path.dirname(dir), within: dir + path.sep });
  expect(found.folders.map((f) => [f.name, f.repo])).toEqual([["app", true], ["B2", false], ["b10", false], ["linked", true]]);
  expect(found.folders[0]!.path).toBe(path.join(dir, "app"));
});

it("starts from the nearest folder that's there, or home", async () => {
  expect((await foldersIn(path.join(dir, "x", "y"))).path).toBe(dir);
  expect((await foldersIn()).path).toBe(homedir());
  expect((await foldersIn("not/whole")).path).toBe(homedir());
});

it("goes up to the top", async () => {
  const { root } = path.parse(dir);
  const top = await foldersIn(root);
  expect(top.within).toBe(root);
  if (process.platform !== "win32") return expect(top).not.toHaveProperty("parent");
  expect(top.parent).toBe("");
  const computer = await foldersIn("");
  expect(computer).not.toHaveProperty("parent");
  expect(computer.folders.map((f) => f.path.toLowerCase())).toContain(root.toLowerCase());
});
