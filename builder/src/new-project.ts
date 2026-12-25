// From a folder to a project: what's there, what it needs before goals can work in it, and
// doing that.
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { gitSetup, inspectFolder, startRepo } from "@telos/git";
import { newProject } from "./library.ts";

/** Commands a folder's files say it uses, to start from. */
export interface FolderCommands {
  test?: string;
  /** What gets a fresh copy of the repo ready, such as `npm ci`. */
  setup?: string;
}

export type ProjectFolder =
  | { kind: "relative" }
  | { kind: "file" }
  /** `in` is the nearest folder that's there, and `repo` the root of the repo that's in, if it is. */
  | { kind: "missing"; in: string; repo?: string }
  | ({ kind: "folder" } & FolderCommands)
  /** `branch` is missing when it isn't on one. `root` is there when the folder is inside the repo, and `empty` when it has no commits. */
  | ({ kind: "repo"; branch?: string; root?: string; empty?: true } & FolderCommands);

export async function inspectProjectFolder(folder: string): Promise<ProjectFolder> {
  if (!path.isAbsolute(folder)) return { kind: "relative" };
  const info = await stat(folder).catch(() => undefined);
  if (info && !info.isDirectory()) return { kind: "file" };
  if (info) {
    const [found, commands] = await Promise.all([inspectFolder(folder), commandsOf(folder)]);
    return found.kind === "missing" ? { kind: "missing", in: path.dirname(folder) } : { ...found, ...commands };
  }
  let above = path.dirname(path.resolve(folder));
  while (path.dirname(above) !== above && !(await stat(above).catch(() => undefined))?.isDirectory()) above = path.dirname(above);
  const around = await inspectFolder(above);
  return { kind: "missing", in: above, ...(around.kind === "repo" && { repo: around.root ?? above }) };
}

/**
 * A new project's YAML, once its folder is ready. With `git`, each goal gets a worktree, so
 * a folder that isn't a repo becomes one, and one with no commits gets its first. Without,
 * goals work in the folder as it is. Default: whether it's a repo. `create` makes a folder
 * that isn't there.
 */
export async function prepareProject(options: { folder: string; git?: boolean; create?: boolean } & FolderCommands): Promise<{ ok: true; yaml: string } | { ok: false; errors: string[] }> {
  const { folder, create = false, test, setup } = options;
  const no = (error: string) => ({ ok: false as const, errors: [error] });
  const found = await inspectProjectFolder(folder);
  const git = options.git ?? found.kind === "repo";
  if (found.kind === "relative") return no(`give the folder's absolute path: ${folder}`);
  if (found.kind === "file") return no(`${folder} is a file, not a folder`);
  if (found.kind === "missing" && !create) return no(`there's no folder ${folder}`);

  let base: string | undefined;
  if (git) {
    if (found.kind === "missing" && found.repo) return no(`it would be inside the repo ${found.repo}: make it somewhere else, or don't use git for it`);
    if (found.kind === "repo" && found.root) return no(`it's inside the repo ${found.root}: use that, or don't use git for it`);
    if (found.kind === "repo" && !found.branch) return no("the repo isn't on a branch: check one out, so goals can branch from it");
    // Before the folder is made, so there's nothing left behind.
    if (found.kind === "missing") {
      const ready = await gitSetup(found.in);
      if (ready.state !== "ready") return no(ready.problem);
    }
    if (found.kind === "repo" && !found.empty) base = found.branch;
  }
  try {
    if (found.kind === "missing") await mkdir(folder, { recursive: true });
  } catch (err) {
    return no(`couldn't make the folder: ${(err as Error).message}`);
  }
  if (git && base === undefined) {
    const started = await startRepo(folder);
    if (!started.ok) return no(started.error);
    base = started.branch;
  }
  return { ok: true, yaml: newProject({ folder, ...(base !== undefined && { base }), ...(test !== undefined && { test }), ...(base !== undefined && setup !== undefined && { setup }) }) };
}

/** By the lock file: how to install what it has exactly, and to run the test script. */
const JS: [lock: string, setup: string, test: string][] = [
  ["pnpm-lock.yaml", "pnpm install --frozen-lockfile", "pnpm test"],
  ["yarn.lock", "yarn install --frozen-lockfile", "yarn test"],
  ["bun.lock", "bun install --frozen-lockfile", "bun run test"],
  ["package-lock.json", "npm ci", "npm test"],
];

/** Only what the files are sure about: nothing is better than a wrong one. */
async function commandsOf(folder: string): Promise<FolderCommands> {
  const has = (file: string) => stat(path.join(folder, file)).then(() => true, () => false);
  const packageFile = await readFile(path.join(folder, "package.json"), "utf8").catch(() => undefined);
  if (packageFile !== undefined) {
    const locks = await Promise.all(JS.map(([lock]) => has(lock)));
    const [, setup, test = "npm test"] = JS[locks.indexOf(true)] ?? [];
    let script: unknown;
    try {
      script = (JSON.parse(packageFile) as { scripts?: Record<string, unknown> } | null)?.scripts?.["test"];
    } catch {
      // not JSON now, so it says nothing
    }
    // npm init writes a test script that only fails.
    return { ...(setup && { setup }), ...(typeof script === "string" && !script.includes("no test specified") && { test }) };
  }
  if (await has("Cargo.toml")) return { test: "cargo test" };
  if (await has("go.mod")) return { test: "go test ./..." };
  return {};
}
