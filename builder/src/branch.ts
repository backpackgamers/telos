// The branch a project's goals start from: its file's `base`, and the branch its folder is
// on. Switching changes both, since goals branch from one and are merged in the other.
import { parseFile } from "@telos/engine";
import { branchesOf, switchBranch } from "@telos/git";
import { isScalar, parseDocument, stringify } from "yaml";
import { repoOf } from "./repo-of.ts";
import { PROJECT, type ProjectFile } from "./sources.ts";

/** A project's file as text, and the folder its relative paths start from. */
interface ProjectText {
  text: string;
  dir: string;
}

export interface ProjectBranches {
  /** What new goals branch from. */
  base: string;
  /** What the folder is on. Missing if it isn't on a branch. */
  current?: string;
  /** What the project can switch to. */
  branches: string[];
}

export async function projectBranches(project: ProjectText): Promise<({ ok: true } & ProjectBranches) | { ok: false; errors: string[] }> {
  const repo = baseOf(project);
  return repo.ok ? { ok: true, base: repo.base, ...(await branchesOf(repo.root)) } : repo;
}

/**
 * Puts the project's folder on `branch`, which with `create` is a new one from where the
 * folder is, and gives the project's file with it as `base`. Saving that is the caller's.
 */
export async function switchProject(project: ProjectText, branch: string, { create }: { create: boolean }): Promise<{ ok: true; text: string } | { ok: false; errors: string[] }> {
  const repo = baseOf(project);
  if (!repo.ok) return repo;
  // First, so the folder isn't switched for a file that can't be.
  const changed = setBase(project.text, branch);
  if (!changed.ok) return changed;
  if ((await branchesOf(repo.root)).current !== branch) {
    const switched = await switchBranch(repo.root, branch, { create });
    if (!switched.ok) return { ok: false, errors: [switched.error] };
  }
  return changed;
}

function baseOf({ text, dir }: ProjectText): { ok: true; root: string; base: string } | { ok: false; errors: string[] } {
  const parsed = parseFile(text, PROJECT);
  if (!parsed.ok) return { ok: false, errors: ["the project file has mistakes: fix them first"] };
  const { root, ref } = repoOf({ data: parsed.data as ProjectFile, dir });
  if (root === undefined || ref === undefined) return { ok: false, errors: ["its goals work in the folder as it is, so they have no base"] };
  return { ok: true, root, base: ref };
}

/** The project's file with this `base`. The rest of it, comments included, stays as it was. */
function setBase(text: string, base: string): { ok: true; text: string } | { ok: false; errors: string[] } {
  const node = parseDocument(text).getIn(["workspace", "base"], true);
  if (!isScalar(node) || !node.range) return { ok: false, errors: ["the project file's base isn't written as plain text: change it there"] };
  // Quoted when YAML would read it as something else, such as a branch named 123.
  const written = /^[\w./-]+$/.test(base) ? stringify(base, { lineWidth: 0 }).trim() : JSON.stringify(base);
  const changed = text.slice(0, node.range[0]) + written + text.slice(node.range[1]);
  const parsed = parseFile(changed, PROJECT);
  return parsed.ok ? { ok: true, text: changed } : { ok: false, errors: parsed.errors.map((e) => `${e.path}: ${e.message}`) };
}
