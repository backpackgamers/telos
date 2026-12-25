// The folders on this computer, to find a project's in: a page can't get a folder's path from the browser.
import { opendir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface Folders {
  /** "" is the computer itself, which has Windows' drives. */
  path: string;
  /** The one it's in, or missing at the top. */
  parent?: string;
  /** What the path of a new folder in it starts with. */
  within?: string;
  folders: { name: string; path: string; repo: boolean }[];
}

/** What's in `folder`, or in the nearest one above that's there. Default: your home folder. Throws if it can't be read. */
export async function foldersIn(folder = homedir()): Promise<Folders> {
  const windows = process.platform === "win32";
  if (folder === "" && windows) return { path: "", folders: await drives() };
  let at = path.isAbsolute(folder) ? path.resolve(folder) : homedir();
  while (!(await isFolder(at)) && path.dirname(at) !== at) at = path.dirname(at);
  const above = path.dirname(at);
  const parent = above !== at ? above : windows ? "" : undefined;

  const entries = await readdir(at, { withFileTypes: true });
  const folders = await Promise.all(
    entries
      // Hidden ones, and Windows' own such as $Recycle.Bin.
      .filter((entry) => !/^[.$]/.test(entry.name))
      .map(async (entry) => {
        const inside = path.join(at, entry.name);
        // Windows has links in a home folder that nobody can open.
        if (!entry.isDirectory() && !(entry.isSymbolicLink() && (await opens(inside)))) return undefined;
        return { name: entry.name, path: inside, repo: await stat(path.join(inside, ".git")).then(() => true, () => false) };
      }),
  );
  return {
    path: at,
    ...(parent !== undefined && { parent }),
    within: at.endsWith(path.sep) ? at : at + path.sep,
    folders: folders.filter((f) => f !== undefined).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })),
  };
}

async function drives(): Promise<Folders["folders"]> {
  const roots = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}:\\`);
  // A network drive that's gone can take a long time to say so.
  const late = new Promise<false>((resolve) => setTimeout(resolve, 2000, false));
  const there = await Promise.all(roots.map((root) => Promise.race([isFolder(root), late])));
  return roots.filter((_, i) => there[i]).map((root) => ({ name: root, path: root, repo: false }));
}

const isFolder = (at: string) => stat(at).then((info) => info.isDirectory(), () => false);
const opens = (at: string) => opendir(at).then((dir) => dir.close().then(() => true), () => false);
