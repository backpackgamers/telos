// Starting a repo in a folder, for goals to branch from: that takes a commit. A repo that
// has none yet gets one too.
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspectFolder } from "./repo.ts";
import { git, gitOrThrow, runGit } from "./run.ts";
import { gitSetup } from "./setup.ts";

/** For a folder with no .gitignore: what's made again, and what's secret. */
const IGNORE = ["node_modules/", ".venv/", "__pycache__/", ".DS_Store", "Thumbs.db", ".env", ".env.*", "!.env.example"];
/** A folder that takes longer to look through isn't a project's: a whole drive, say. */
const LOOKING = 15_000;

/** What a folder's first commit would have. */
export interface FirstCommit {
  files: string[];
  /** Whether it gets a .gitignore, which leaves out things like node_modules and .env. */
  addsIgnore: boolean;
  /** Folders in it that are repos of their own, so it can't be one. */
  repos: string[];
}

/** Changes nothing. Throws an Error with a readable message if it can't tell. */
export async function firstCommit(folder: string): Promise<FirstCommit> {
  const found = await inspectFolder(folder);
  const addsIgnore = !(await stat(path.join(folder, ".gitignore")).catch(() => undefined));
  // A folder that isn't a repo is looked at from one that's elsewhere.
  const elsewhere = found.kind === "repo" ? undefined : await mkdtemp(path.join(tmpdir(), "telos-new-repo-"));
  try {
    if (elsewhere) await gitOrThrow(elsewhere, ["init", "--quiet"]);
    const where = elsewhere ? [`--git-dir=${path.join(elsewhere, ".git")}`, `--work-tree=${folder}`] : [];
    const ignored = addsIgnore ? IGNORE.map((pattern) => `--exclude=${pattern}`) : [];
    const listed = await runGit(folder, [...where, "ls-files", "-z", "--cached", "--others", "--exclude-standard", ...ignored], undefined, LOOKING).catch(() => undefined);
    if (!listed) throw new Error("there's too much in the folder to look through: is it the right one?");
    if (!listed.ok) throw new Error(`git failed: ${listed.stderr.trim()}`);
    const all = listed.stdout.split("\0").filter(Boolean);
    return { files: all.filter((f) => !f.endsWith("/")), addsIgnore, repos: all.filter((f) => f.endsWith("/")) };
  } finally {
    if (elsewhere) await rm(elsewhere, { recursive: true, force: true });
  }
}

/** Makes the folder a repo if it isn't one, with a commit of what's in it. Gives the branch it's on. */
export async function startRepo(folder: string): Promise<{ ok: true; branch: string } | { ok: false; error: string }> {
  const setup = await gitSetup(folder);
  if (setup.state !== "ready") return { ok: false, error: setup.problem };
  try {
    // First, since git would add a repo inside it as a link to nowhere.
    const { repos, addsIgnore } = await firstCommit(folder);
    if (repos.length > 0) return { ok: false, error: `it has git repos inside it: ${repos.join(", ")}` };
    if ((await inspectFolder(folder)).kind !== "repo") {
      const branch = (await git(folder, ["config", "init.defaultBranch"]))?.trim() || "main";
      await gitOrThrow(folder, ["init", "--quiet", "--initial-branch", branch]);
    }
    if (addsIgnore) await writeFile(path.join(folder, ".gitignore"), `${IGNORE.join("\n")}\n`, { flag: "wx" });
    await gitOrThrow(folder, ["-c", "core.longpaths=true", "add", "--all"]);
    await gitOrThrow(folder, ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "First commit"]);
    const now = await inspectFolder(folder);
    return now.kind === "repo" && now.branch ? { ok: true, branch: now.branch } : { ok: false, error: "the new repo isn't on a branch" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
