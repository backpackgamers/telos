import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchCode } from "./watch-code.ts";

let root: string;
let stop: () => void;
const changed = vi.fn();
const at = (file: string) => path.join(root, file);
const settle = () => new Promise((resolve) => setTimeout(resolve, 700));

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "telos-watch-"));
  mkdirSync(at("sub"));
  for (const file of ["a.ts", "sub/b.ts", "a.test.ts"]) writeFileSync(at(file), "one");
  changed.mockReset();
  stop = watchCode([root], changed);
  await settle();
  changed.mockReset(); // macOS may report what came just before
});
afterEach(() => {
  stop();
  rmSync(root, { recursive: true, force: true });
});

it("says when code changes, once for a change of many files", async () => {
  for (const file of ["a.ts", "sub/b.ts", "sub/new.ts"]) writeFileSync(at(file), "two");
  await vi.waitFor(() => expect(changed).toHaveBeenCalled(), 3000);
  await settle();
  expect(changed).toHaveBeenCalledTimes(1);
  rmSync(at("sub/b.ts"));
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2), 3000);
});

it("doesn't for a file that was only read, saved as it was, or is a test", async () => {
  // Windows then reports the next read as a change.
  utimesSync(at("a.ts"), new Date(Date.now() - 864e5), statSync(at("a.ts")).mtime);
  readFileSync(at("a.ts"));
  writeFileSync(at("sub/b.ts"), "one");
  writeFileSync(at("a.test.ts"), "two");
  await settle();
  expect(changed).not.toHaveBeenCalled();
});
