// `telos changes`, `telos merge` and `telos push`: what a goal's branch changed, and what to do with it.
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Goal } from "@telos/engine";
import { branchChanges, hasBranch, mergeBranch, pushBranch, Worktree, type BranchChanges, type FileChange } from "@telos/git";
import type { Run } from "./runs.ts";
import type { Paint } from "./show.ts";

export interface GoalBranch {
  /** The repo. Absolute. */
  folder: string;
  branch: string;
  base: string;
  /** Where the goal started. Only known until it passes, when its progress is deleted. */
  startCommit?: string;
}

/** The branch a goal's work is on, from its file, and its progress if it's partway. */
export function branchOf({ workspace }: Goal, folder: string, before: Run | undefined): { ok: true; branch: GoalBranch } | { ok: false; error: string } {
  if (workspace.isolation !== "worktree") return { ok: false, error: `This goal works in the folder itself, so it has no branch. See what's there with: git -C "${folder}" status` };
  const { branch, base } = workspace;
  if (base === undefined) return { ok: false, error: `This goal goes on with the branch ${branch}, and doesn't say what that was made from. Compare it yourself with: git -C "${folder}" diff <base>...${branch}` };
  const saved = before?.state.workspace;
  const startCommit = saved?.branch === branch ? saved.startCommit : undefined;
  return { ok: true, branch: { folder, branch, base, ...(startCommit !== undefined && { startCommit }) } };
}

/** `again` is the goal as it was given, for the commands it suggests. */
export async function changesText({ folder, branch, base, startCommit }: GoalBranch, { diff, again, paint }: { diff: boolean; again: string; paint: Paint }): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!(await hasBranch(folder, branch))) return { ok: false, error: `There's no branch ${branch} in ${folder}: the goal hasn't started, or the branch was deleted.` };
  const found = await branchChanges(folder, branch, base, startCommit);
  if (!found.ok) return found;
  const { changes } = found;
  const parts = [heading(changes)];
  if (changes.files.length > 0) parts.push(diff ? changes.files.map((file) => diffText(file, paint)).join("\n\n") : filesText(changes.files, paint));

  const left = await uncommittedText(folder, branch);
  if (left) parts.push(left);
  if (!diff && changes.files.length > 0) parts.push(`See the diffs:  telos changes ${again} --diff`);
  return { ok: true, text: parts.join("\n\n") };
}

/** Merges it into its base, in the repo's folder. Nothing is pushed or deleted. */
export async function merge({ folder, branch, base }: GoalBranch): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const merged = await mergeBranch(folder, branch, base);
  if (!merged.ok) return { ok: false, error: [`Nothing was merged in ${folder}: ${safe(merged.error)}`, ...(merged.files ?? []).map((file) => `  ${safe(file)}`)].join("\n") };
  const parts = [merged.kind === "up-to-date" ? `${base} has all of ${branch} already.` : `Merged ${branch} into ${base}: ${count(merged.commits, "commit")}. Nothing was pushed.`];
  const left = await uncommittedText(folder, branch);
  if (left) parts.push(`${left}\nThat isn't in ${base}.`);
  else {
    const git = `git -C "${folder}"`;
    const worktree = await Worktree.find(folder, branch);
    parts.push(`Clean up:\n${worktree ? `  ${git} worktree remove "${path.normalize(worktree.path)}"\n` : ""}  ${git} branch -d ${branch}`);
  }
  return { ok: true, text: parts.join("\n\n") };
}

/** Pushes it to the repo's remote, for a pull request. Never forces. */
export async function push({ folder, branch, base }: GoalBranch): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const pushed = await pushBranch(folder, branch, base);
  if (!pushed.ok) return { ok: false, error: `Nothing was pushed from ${folder}: ${safe(pushed.error)}` };
  const parts = [`Pushed ${branch} to ${pushed.remote}.${pushed.link ? `\n  Open a pull request:  ${safe(pushed.link)}` : ""}`];
  const left = await uncommittedText(folder, branch);
  if (left) parts.push(`${left}\nThat wasn't pushed.`);
  return { ok: true, text: parts.join("\n\n") };
}

/** The files with changes that aren't committed in the branch's worktree, if any. */
async function uncommittedText(folder: string, branch: string): Promise<string | undefined> {
  const worktree = await Worktree.find(folder, branch);
  const files = (await worktree?.uncommitted()) ?? [];
  return worktree && files.length > 0 ? `Not committed, in ${path.normalize(worktree.path)}:\n${files.map((file) => `  ${safe(file)}`).join("\n")}` : undefined;
}

const count = (n: number, what: string) => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`;

function heading({ branch, base, commits, merged, files }: BranchChanges): string {
  if (merged) return files.length > 0 ? `${branch}: all of it is in ${base}` : `${branch}: ${base} has all of it, so there's nothing to show`;
  return `${branch}: ${count(commits, "commit")} that ${base} doesn't have${files.length === 0 ? ", with no files changed" : ""}`;
}

function filesText(files: FileChange[], paint: Paint): string {
  const names = files.map((file) => safe(file.path));
  const width = Math.max(...names.map((name) => name.length));
  const sum = (which: "added" | "deleted") => files.reduce((total, file) => total + (file[which] ?? 0), 0);
  const lines = files.map((file, i) => `  ${file.status}  ${names[i]!.padEnd(width)}  ${file.added === undefined ? "binary" : counts(file.added, file.deleted ?? 0, paint)}`);
  return [...lines, `${count(files.length, "file")}, ${counts(sum("added"), sum("deleted"), paint)}`].join("\n");
}

const counts = (added: number, deleted: number, paint: Paint) => `${paint("green", `+${added}`)} ${paint("red", `-${deleted}`)}`;

function diffText({ diff, truncated }: FileChange, paint: Paint): string {
  // What's before the first @@ is git's own lines, where --- and +++ aren't changes.
  let inHunk = false;
  const lines = safe(diff.trimEnd()).split("\n").map((line) => {
    if (line.startsWith("@@")) inHunk = true;
    if (!inHunk) return paint("bold", line);
    return line.startsWith("+") ? paint("green", line) : line.startsWith("-") ? paint("red", line) : line.startsWith("@@") ? paint("dim", line) : line;
  });
  if (truncated) lines.push("(the rest of this file's diff is too long to show)");
  return lines.join("\n");
}

/** Files can have codes in them that would control the terminal. */
const safe = (text: string) => stripVTControlCharacters(text).replace(/[^\P{Cc}\n\t]/gu, "");
