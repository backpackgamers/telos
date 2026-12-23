// A vendor's agent in a repo, found by name as a skill is: in each vendor's agents
// folder, as it is in a commit. The builder copies it into a goal.
import path from "node:path";
import { commitOf } from "@telos/git";
import { commitFiles, folderFiles, isFolder, type Files } from "./files.ts";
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
  if (!AGENT_NAME.test(name)) return { ok: false, errors: [`"${name}" isn't an agent's name: letters, digits, "-" and "_"`] };
  const opened = await repoFiles(root, ref);
  if (!opened.ok) return opened;
  const { files } = opened;

  const found: { runner: string; file: string; read: (text: string) => VendorAgentResult }[] = [];
  const places: string[] = [];
  for (const [runner, vendor] of VENDORS) {
    if (!vendor.agents) continue;
    for (const extension of vendor.agents.extensions) {
      const file = `${vendor.agents.dir}/${name}${extension}`;
      places.push(file);
      if (await files.exists(file)) found.push({ runner, file, read: vendor.agents.read });
    }
  }
  if (found.length === 0) {
    const uncommitted = ref !== undefined && (await Promise.all(places.map((file) => folderFiles(root).exists(file)))).some(Boolean);
    const where = places.join(" or ");
    return { ok: false, errors: [`there's no agent "${name}" in the repo (${where})${uncommitted ? `; it's in the folder, but not in ${ref}` : ""}`] };
  }
  if (found.length > 1) return { ok: false, errors: [`"${name}" is more than one agent (${found.map((f) => f.file).join(" and ")}); keep one`] };

  const { runner, file, read } = found[0]!;
  const result = read(await files.read(file));
  if (!result.ok) return { ok: false, errors: result.errors.map((error) => `${file} ${error}`) };
  return { ok: true, runner, file, agent: result.agent };
}

/** One of the repo's vendor agents, by the name a team gives it: usable, or why not. */
export type RepoAgentEntry = { name: string; runner: string; /** From the repo's root. */ file: string } & (
  | { ok: true; agent: VendorAgent }
  | { ok: false; errors: string[] }
);

/**
 * Every vendor agent in the repo at `root`, as `findRepoAgent` would find each, sorted by
 * name: at `ref`, or in the folder when there's none. One that can't be used says why.
 */
export async function listRepoAgents(root: string, ref?: string): Promise<{ ok: true; agents: RepoAgentEntry[] } | { ok: false; errors: string[] }> {
  if (!path.isAbsolute(root)) throw new Error(`root must be an absolute path: ${root}`);
  const opened = await repoFiles(root, ref);
  if (!opened.ok) return opened;
  const { files } = opened;
  const byName = new Map<string, { runner: string; file: string; read: (text: string) => VendorAgentResult }[]>();
  for (const [runner, vendor] of VENDORS) {
    if (!vendor.agents) continue;
    const { dir, extensions, read } = vendor.agents;
    // Only the folder's own files, as findRepoAgent looks.
    for (const listed of await files.list(dir)) {
      const extension = extensions.find((end) => listed.endsWith(end));
      if (listed.includes("/") || extension === undefined) continue;
      const name = listed.slice(0, -extension.length);
      byName.set(name, [...(byName.get(name) ?? []), { runner, file: `${dir}/${listed}`, read }]);
    }
  }
  const agents: RepoAgentEntry[] = [];
  for (const [name, found] of [...byName].sort(([a], [b]) => a.localeCompare(b))) {
    const { runner, file, read } = found[0]!;
    const entry = { name, runner, file };
    if (!AGENT_NAME.test(name)) agents.push({ ...entry, ok: false, errors: [`"${name}" isn't an agent's name: letters, digits, "-" and "_"`] });
    else if (found.length > 1) agents.push({ ...entry, ok: false, errors: [`"${name}" is more than one agent (${found.map((f) => f.file).join(" and ")}); keep one`] });
    else {
      const result = read(await files.read(file));
      agents.push(result.ok ? { ...entry, ok: true, agent: result.agent } : { ...entry, ok: false, errors: result.errors.map((error) => `${file} ${error}`) });
    }
  }
  return { ok: true, agents };
}

const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** The repo's files as they are at `ref`, or in the folder when there's none. */
async function repoFiles(root: string, ref: string | undefined): Promise<{ ok: true; files: Files } | { ok: false; errors: string[] }> {
  if (!(await isFolder(root))) return { ok: false, errors: [`${root} isn't a folder`] };
  if (ref === undefined) return { ok: true, files: folderFiles(root) };
  const commit = await commitOf(root, ref);
  if (!commit) return { ok: false, errors: [`"${ref}" isn't a branch, tag or commit in ${root}`] };
  return { ok: true, files: commitFiles(root, commit) };
}
