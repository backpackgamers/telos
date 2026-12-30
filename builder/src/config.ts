// The user's settings, in ~/.telos/config.yaml, shared by the telos command and the board.
// Only where the agents and loops are, the library: the goals built say everything, so they run the same anywhere.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";

export interface Config {
  /** Where the library is, absolute. */
  library?: string;
}

const SETTINGS = ["library"];
/** Saved by earlier versions, and no longer used: every agent names its runner. Saving settings drops them. */
const GONE = ["defaultRunner"];

export function configFile(dir: string): string {
  return path.join(dir, "config.yaml");
}

/** The library's folder, with `agents/` and `loops/` in it: the setting, or else config.yaml's own. */
export function libraryDir(dir: string, config: Config): string {
  return config.library ?? dir;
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
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error(`${file} must be settings, e.g. library: /home/me/telos-library`);
  const unknown = Object.keys(data).find((key) => !SETTINGS.includes(key) && !GONE.includes(key));
  if (unknown) throw new Error(`${file} has a setting telos doesn't know: ${unknown}`);
  const { library } = data as Record<string, unknown>;
  if (library !== undefined && (typeof library !== "string" || !path.isAbsolute(library))) throw new Error(`${file}: library must be a folder's absolute path`);
  return library !== undefined ? { library } : {};
}

/**
 * Makes `library` the library's folder, or gives what's wrong. Nothing is moved: its agents and
 * loops are the ones there. `dir`'s own is what it is with no setting, so that isn't saved.
 */
export async function setLibrary(dir: string, library: string): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const wrong = await folderProblem(library);
  if (wrong) return { ok: false, errors: [wrong] };
  try {
    const { library: _, ...config } = await readConfig(dir);
    const folder = path.resolve(library);
    await saveConfig(dir, { ...config, ...(path.relative(dir, folder) !== "" && { library: folder }) });
    return { ok: true };
  } catch (err) {
    return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
  }
}

/** Why a path can't be a folder to use. One that isn't there yet can: it's made when it's needed. */
export async function folderProblem(folder: string): Promise<string | undefined> {
  if (!path.isAbsolute(folder)) return `give the folder's absolute path: ${folder}`;
  const there = await stat(folder).catch(() => undefined);
  return there && !there.isDirectory() ? `that's a file, not a folder: ${folder}` : undefined;
}

async function saveConfig(dir: string, config: Config): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(configFile(dir), stringify(config));
}
