// Claude Code plugins: a folder with agents/ and skills/, and optionally a
// manifest. The engine takes only agents and skills from one.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { folderFiles, isFile, type Files } from "./files.ts";

export interface Plugin {
  name: string;
  /** Absolute. */
  dir: string;
  files: Files;
}

/** The vendor a plugin's agents are written for, unless the goal says otherwise. */
export const PLUGIN_RUNNER = "claude-code";

const MANIFEST = ".claude-plugin/plugin.json";
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * Parts that run code, or change how a session works. They'd act outside an
 * agent's `tools`, so a plugin with one is refused rather than partly loaded.
 */
const REFUSED = ["hooks", "hooks.json", ".mcp.json", ".lsp.json", "bin", "monitors", "workflows", "settings.json"];

/** Only what describes the plugin. Any other key could add one of the parts above, or move a folder. */
const DESCRIPTIVE = [
  "$schema",
  "name",
  "displayName",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "category",
  "tags",
];

/** Throws an Error with a readable message if the plugin can't be used. */
export async function loadPlugin(dir: string): Promise<Plugin> {
  const present = new Set((await readdir(dir)).map((f) => f.toLowerCase()));
  const refused = REFUSED.filter((f) => present.has(f));
  if (refused.length > 0) throw new Error(`has ${refused.join(", ")}; only plugins with just agents and skills are supported`);

  let name = path.basename(dir); // what Claude Code uses when there's no manifest
  const file = path.join(dir, MANIFEST);
  if (await isFile(file)) {
    let data: unknown;
    try {
      data = JSON.parse(await readFile(file, "utf8"));
    } catch (err) {
      throw new Error(`has invalid JSON in ${MANIFEST}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const manifest = z.looseObject({ name: z.string() }).safeParse(data);
    if (!manifest.success) throw new Error(`has no name in ${MANIFEST}`);
    const extra = Object.keys(manifest.data).filter((key) => !DESCRIPTIVE.includes(key));
    if (extra.length > 0) {
      throw new Error(`sets ${extra.join(", ")} in ${MANIFEST}, which isn't supported; use the agents/ and skills/ folders`);
    }
    name = manifest.data.name;
  }
  if (!NAME.test(name)) throw new Error(`is named "${name}", which must be letters, digits, "-" and "_"`);
  return { name, dir, files: folderFiles(dir) };
}
