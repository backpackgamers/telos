import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

// Setup's, which is JavaScript, since it runs before anything is installed.
const file = pathToFileURL(path.join(import.meta.dirname, "../../scripts/npm-folder.mjs")).href;
const { ownFolder, pathProblem } = (await import(file)) as {
  ownFolder: (prefix: string, options?: { platform?: string; home?: string; canWrite?: (folder: string) => boolean }) => string | undefined;
  pathProblem: (own: string, searched?: string, platform?: string) => string | undefined;
};

it("adds commands in ~/.local when npm can't write to its own folders", () => {
  const own = (prefix: string, platform: string, canWrite: (folder: string) => boolean) => ownFolder(prefix, { platform, home: "/home/me", canWrite });
  expect(own("/usr/local", "darwin", () => false)).toBe("/home/me/.local");
  expect(own("/usr", "linux", (folder) => folder !== "/usr/bin")).toBe("/home/me/.local");
  expect(own("/home/me/.nvm/versions/node/v24.0.0", "linux", () => true)).toBeUndefined();
  expect(own("C:\\Users\\me\\AppData\\Roaming\\npm", "win32", () => false)).toBeUndefined();
});

it("says how to have a terminal find them, unless it does", () => {
  expect(pathProblem("/home/me/.local", "/usr/bin:/home/me/.local/bin/", "linux")).toBeUndefined();
  expect(pathProblem("/home/me/.local", "/usr/bin:/home/me/.local", "linux")).toContain(">> ~/.bashrc");
  expect(pathProblem("/Users/me/.local", "", "darwin")).toContain(">> ~/.zshrc");
});

// The system's administrator can write anywhere.
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("looks at the folders, or where they'd be made", () => {
  const root = mkdtempSync(path.join(tmpdir(), "telos-npm-folder-"));
  try {
    expect(ownFolder(path.join(root, "not-yet"))).toBeUndefined();
    mkdirSync(path.join(root, "system"));
    chmodSync(path.join(root, "system"), 0o555);
    expect(ownFolder(path.join(root, "system"), { home: root })).toBe(path.join(root, ".local"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
