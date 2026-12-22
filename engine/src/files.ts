// Reading a workspace's files: from a folder, or as they are in a git commit.
import { filesAt, readAt, readBytesAt } from "@telos/git";
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** `~` at the start of a path, written in a file or a command, is the person's home folder. */
export function expandHome(written: string): string {
  return written === "~" || /^~[\\/]/.test(written) ? path.join(homedir(), written.slice(1)) : written;
}

/** Paths use "/" and start at the root. */
export interface Files {
  /** Every file under `dir`, relative to it. None if it isn't there. */
  list(dir: string): Promise<string[]>;
  read(file: string): Promise<string>;
  /** As it is, for files that may not be text. */
  readBytes(file: string): Promise<Buffer>;
  exists(file: string): Promise<boolean>;
}

export function folderFiles(root: string): Files {
  return {
    async list(dir) {
      const full = path.join(root, dir);
      try {
        const entries = await readdir(full, { recursive: true, withFileTypes: true });
        return entries
          .filter((e) => e.isFile())
          .map((e) => path.relative(full, path.join(e.parentPath, e.name)).replaceAll("\\", "/"))
          .sort();
      } catch (err) {
        if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return [];
        throw err;
      }
    },
    read: (file) => readFile(path.join(root, file), "utf8"),
    readBytes: (file) => readFile(path.join(root, file)),
    exists: (file) => isFile(path.join(root, file)),
  };
}

/** `root` must be the repo's root. */
export function commitFiles(root: string, commit: string): Files {
  return {
    list: async (dir) => (await filesAt(root, commit, dir)).map((f) => f.slice(dir.length + 1)),
    read: (file) => readAt(root, commit, file),
    readBytes: (file) => readBytesAt(root, commit, file),
    exists: async (file) => (await filesAt(root, commit, file)).includes(file),
  };
}

export async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => undefined))?.isFile() ?? false;
}

export async function isFolder(dir: string): Promise<boolean> {
  return (await stat(dir).catch(() => undefined))?.isDirectory() ?? false;
}
