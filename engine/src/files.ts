// Reading a workspace's files: from a folder, or as they are in a git commit.
import { execFile } from "node:child_process";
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
  const list = async (dir: string) => {
    const out = await git(root, ["ls-tree", "-r", "-z", "--name-only", commit, "--", dir]);
    if (out === undefined) throw new Error(`git couldn't list ${dir} in ${commit}`);
    return out.split("\0").filter(Boolean);
  };
  return {
    list: async (dir) => (await list(dir)).map((f) => f.slice(dir.length + 1)),
    async read(file) {
      const out = await git(root, ["show", `${commit}:${file}`]);
      if (out === undefined) throw new Error(`git couldn't read ${file} in ${commit}`);
      return out;
    },
    readBytes: (file) =>
      new Promise((resolve, reject) => {
        execFile("git", ["show", `${commit}:${file}`], { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
          if (err) reject(new Error(`git couldn't read ${file} in ${commit}`));
          else resolve(stdout);
        });
      }),
    exists: async (file) => (await list(file)).includes(file),
  };
}

/** What git prints, or undefined if it fails. Throws only if git can't be run. */
export async function git(cwd: string, args: string[]): Promise<string | undefined> {
  const { ok, stdout } = await runGit(cwd, args);
  return ok ? stdout : undefined;
}

/** What git prints. Throws an Error with git's own message if it fails. */
export async function gitOrThrow(cwd: string, args: string[]): Promise<string> {
  const { ok, stdout, stderr } = await runGit(cwd, args);
  if (!ok) throw new Error(`git failed: ${stderr.trim() || args.join(" ")}`);
  return stdout;
}

function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") reject(new Error(`couldn't run git: ${err.message}`));
      else resolve({ ok: !err, stdout, stderr });
    });
  });
}

export async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => undefined))?.isFile() ?? false;
}

export async function isFolder(dir: string): Promise<boolean> {
  return (await stat(dir).catch(() => undefined))?.isDirectory() ?? false;
}
