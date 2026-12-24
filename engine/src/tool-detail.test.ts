import path from "node:path";
import { expect, it } from "vitest";
import { toolDetail } from "./tool-detail.ts";

const cwd = path.resolve("/work/app");
const detail = (input: unknown) => toolDetail(input, ["command", "file_path", "pattern", "path"], cwd);

it("says what a tool is used on, with files from the folder it works in", () => {
  expect(detail({ file_path: path.join(cwd, "src", "a.ts"), content: "x" })).toBe(path.join("src", "a.ts"));
  expect(detail({ file_path: path.resolve("/work/other/a.ts") })).toBe(path.resolve("/work/other/a.ts"));
  expect(detail({ description: "Tests", command: "pnpm test" })).toBe("pnpm test");
  expect(detail({ path: cwd })).toBe(cwd);
});

it("says where a search outside the folder looked", () => {
  expect(detail({ pattern: "x", path: path.join(cwd, "src") })).toBe("x");
  expect(detail({ pattern: "x", path: path.dirname(cwd) })).toBe(`x in ${path.dirname(cwd)}`);
});

it("says nothing of an input it doesn't know", () => {
  expect(detail({ todos: [] })).toBeUndefined();
  expect(detail(undefined)).toBeUndefined();
  expect(detail("a patch")).toBe("a patch");
});
