import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { configFile, libraryDir, readConfig, setLibrary } from "./index.ts";

let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-config-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("is empty with no file, and the library is beside it", async () => {
  const config = await readConfig(dir);
  expect(config).toEqual({});
  expect(libraryDir(dir, config)).toBe(dir);
});

it("keeps what it saves", async () => {
  const library = path.join(dir, "mine");
  expect(await setLibrary(path.join(dir, "new"), library)).toEqual({ ok: true });
  const config = await readConfig(path.join(dir, "new"));
  expect(config).toEqual({ library });
  expect(libraryDir(dir, config)).toBe(library);
});

it("can have another library, or its own again, and says what can't be one", async () => {
  const library = path.join(dir, "mine");
  await setLibrary(dir, library);
  const file = path.join(dir, "notes.txt");
  writeFileSync(file, "");
  expect(await setLibrary(dir, file)).toEqual({ ok: false, errors: [`that's a file, not a folder: ${file}`] });
  expect(await setLibrary(dir, "mine")).toEqual({ ok: false, errors: ["give the folder's absolute path: mine"] });
  expect(await readConfig(dir)).toEqual({ library });
  // Its own needs no setting, so it follows the folder.
  expect(await setLibrary(dir, dir)).toEqual({ ok: true });
  expect(await readConfig(dir)).toEqual({});
  writeFileSync(configFile(dir), "colour: red\n");
  expect(await setLibrary(dir, library)).toEqual({ ok: false, errors: [expect.stringContaining("colour")] });
});

it("says what's wrong with a file it can't use", async () => {
  const wrong = async (text: string) => {
    writeFileSync(configFile(dir), text);
    return readConfig(dir).then(() => "read", (err: Error) => err.message);
  };
  expect(await wrong("colour: red\n")).toContain("has a setting telos doesn't know: colour");
  expect(await wrong("library: lib\n")).toContain("library must be a folder's absolute path");
  // Earlier versions saved it; it's no longer used.
  expect(await wrong("defaultRunner: claude-code\n")).toBe("read");
  expect(await wrong("- a\n")).toContain("must be settings");
});
