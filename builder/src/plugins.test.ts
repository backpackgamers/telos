import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkPlugins } from "./index.ts";

let dir: string;
const write = (file: string, text = "") => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "telos-plugins-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("says what each plugin gives, or why it can't be used", async () => {
  write("plugins/backend/skills/style/SKILL.md");
  write("plugins/backend/skills/api/SKILL.md");
  write("plugins/backend/skills/api/more/SKILL.md"); // a skill's own file
  write("plugins/copy/.claude-plugin/plugin.json", '{ "name": "backend" }');
  write("plugins/hooked/hooks/hooks.json");
  write("app/a.txt");
  const absolute = path.join(dir, "plugins/copy");
  expect(await checkPlugins(path.join(dir, "app"), ["../plugins/backend", absolute, "../plugins/hooked", "../nope"])).toEqual([
    { written: "../plugins/backend", ok: true, name: "backend", skills: ["api", "style"] },
    { written: absolute, ok: false, error: 'is also named "backend", as ../plugins/backend is' },
    { written: "../plugins/hooked", ok: false, error: expect.stringContaining("has hooks") },
    { written: "../nope", ok: false, error: "isn't a folder" },
  ]);
});
