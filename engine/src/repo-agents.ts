// A vendor's agent in a repo, found by name as a skill is: in each vendor's agents
// folder, as it is in a commit. The builder copies it into a goal.
import path from "node:path";
import { commitFiles, folderFiles, git, isFolder } from "./files.ts";
import { VENDORS, type VendorAgent, type VendorAgentResult } from "./vendors.ts";

export type RepoAgentResult =
  | { ok: true; runner: string; /** From the repo's root. */ file: string; agent: VendorAgent }
  | { ok: false; errors: string[] };

/**
 * The agent called `name` in the repo at `root`: as it is at `ref`, a branch, tag or
 * commit, or in the folder as it is when there's none. Absolute `root`.
 */
export async function findRepoAgent(root: string, name: string, ref?: string): Promise<RepoAgentResult> {
  if (!path.isAbsolute(root)) throw new Error(`root must be an absolute path: ${root}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) return { ok: false, errors: [`"${name}" isn't an agent's name: letters, digits, "-" and "_"`] };
  if (!(await isFolder(root))) return { ok: false, errors: [`${root} isn't a folder`] };
  let files = folderFiles(root);
  if (ref !== undefined) {
    const commit = (await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))?.trim();
    if (!commit) return { ok: false, errors: [`"${ref}" isn't a branch, tag or commit in ${root}`] };
    files = commitFiles(root, commit);
  }

  const found: { runner: string; file: string; read: (text: string) => VendorAgentResult }[] = [];
  const places: string[] = [];
  for (const [runner, vendor] of VENDORS) {
    if (!vendor.agents) continue;
    const file = `${vendor.agents.dir}/${name}${vendor.agents.extension}`;
    places.push(file);
    if (await files.exists(file)) found.push({ runner, file, read: vendor.agents.read });
  }
  if (found.length === 0) {
    const uncommitted = ref !== undefined && (await Promise.all(places.map((file) => folderFiles(root).exists(file)))).some(Boolean);
    const where = places.join(" or ");
    return { ok: false, errors: [`there's no agent "${name}" in the repo (${where})${uncommitted ? `; it's in the folder, but not in ${ref}` : ""}`] };
  }
  if (found.length > 1) return { ok: false, errors: [`"${name}" is an agent of more than one vendor (${found.map((f) => f.file).join(" and ")}); keep one`] };

  const { runner, file, read } = found[0]!;
  const result = read(await files.read(file));
  if (!result.ok) return { ok: false, errors: result.errors.map((error) => `${file} ${error}`) };
  return { ok: true, runner, file, agent: result.agent };
}
