// The user's settings, in ~/.telos/config.yaml, shared by the telos command and the board.
// Only building uses them, for what the parts leave out: the goals built say everything,
// so they run the same anywhere.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";

export interface Config {
  /** The runner when no file names one. */
  defaultRunner?: string;
  /** Where the library is, absolute. */
  library?: string;
}

const SETTINGS = ["defaultRunner", "library"];

export function configFile(dir: string): string {
  return path.join(dir, "config.yaml");
}

/** The library's folder: the setting, or else `library` beside config.yaml. */
export function libraryDir(dir: string, config: Config): string {
  return config.library ?? path.join(dir, "library");
}

/** No file is no settings. Throws an Error with a readable message if it can't be used. */
export async function readConfig(dir: string): Promise<Config> {
  const file = configFile(dir);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`couldn't read ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let data: unknown;
  try {
    data = parse(text) ?? {};
  } catch (err) {
    throw new Error(`${file} isn't valid YAML: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error(`${file} must be settings, e.g. defaultRunner: claude-code`);
  const unknown = Object.keys(data).find((key) => !SETTINGS.includes(key));
  if (unknown) throw new Error(`${file} has a setting telos doesn't know: ${unknown}`);
  const { defaultRunner, library } = data as Record<string, unknown>;
  if (defaultRunner !== undefined && typeof defaultRunner !== "string") throw new Error(`${file}: defaultRunner must be a runner's name`);
  if (library !== undefined && (typeof library !== "string" || !path.isAbsolute(library))) throw new Error(`${file}: library must be a folder's absolute path`);
  return { ...(defaultRunner !== undefined && { defaultRunner }), ...(library !== undefined && { library }) };
}

export async function saveConfig(dir: string, config: Config): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(configFile(dir), stringify(config));
}
