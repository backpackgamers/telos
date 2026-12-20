import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { configFile, libraryDir, readConfig, saveConfig } from "./index.ts";

let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-config-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("is empty with no file, and the library is beside it", async () => {
  const config = await readConfig(dir);
  expect(config).toEqual({});
  expect(libraryDir(dir, config)).toBe(path.join(dir, "library"));
});

it("keeps what it saves", async () => {
  const library = path.join(dir, "mine");
  await saveConfig(path.join(dir, "new"), { defaultRunner: "claude-code", library });
  const config = await readConfig(path.join(dir, "new"));
  expect(config).toEqual({ defaultRunner: "claude-code", library });
  expect(libraryDir(dir, config)).toBe(library);
});

it("says what's wrong with a file it can't use", async () => {
  const wrong = async (text: string) => {
    writeFileSync(configFile(dir), text);
    return readConfig(dir).then(() => "read", (err: Error) => err.message);
  };
  expect(await wrong("colour: red\n")).toContain("has a setting telos doesn't know: colour");
  expect(await wrong("library: lib\n")).toContain("library must be a folder's absolute path");
  expect(await wrong("defaultRunner: [a]\n")).toContain("defaultRunner must be a runner's name");
  expect(await wrong("- a\n")).toContain("must be settings");
});
