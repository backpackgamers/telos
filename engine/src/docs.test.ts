// The API pages list the engine's exports by hand, so check the lists against index.ts.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

/** Every name index.ts exports, types too. */
function exported(): string[] {
  const index = read("index.ts");
  const named = [...index.matchAll(/^export (?:type )?\{([^}]*)\}/gm)].flatMap((m) => m[1]!.split(","));
  const all = [...index.matchAll(/^export type \* from "(.*)"/gm)].flatMap((m) =>
    [...read(m[1]!).matchAll(/^export (?:type|interface) (\w+)/gm)].map((found) => found[1]!),
  );
  return [...new Set([...named, ...all].map((name) => name.trim().replace(/^type /, "")).filter(Boolean))].sort();
}

/** The names in the first column of a page's table of exports, up to those it says aren't exported. */
function listed(page: string): string[] {
  const table = read(`../docs/${page}`).split('<table class="idx">')[1]!.split("</table>")[0]!.split("Not exported")[0]!;
  const cells = [...table.split("<tbody>")[1]!.matchAll(/<th>(.*?)<\/th>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
  return cells.flatMap((cell) => cell.replace(/\(.*?\)/g, "").split(/[,·]/)).map((name) => name.trim()).sort();
}

test("engine-api.html lists every export, and nothing else", () => {
  expect(listed("engine-api.html")).toEqual(exported());
});

test("vendor-api.html lists only what's exported", () => {
  const names = listed("vendor-api.html");
  expect(names).toContain("Runner");
  expect(names.filter((name) => !exported().includes(name))).toEqual([]);
});
