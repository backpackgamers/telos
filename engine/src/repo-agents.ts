// The vendor agents in a repo: in each vendor's agents folder, as they are there now,
// committed or not. The builder copies the ones a goal uses into it.
import path from "node:path";
import { folderFiles, isFolder } from "./files.ts";
import { VENDORS, type VendorAgent, type VendorAgentResult } from "./vendors.ts";

/** One of the repo's vendor agents, by the name a team gives it: usable, or why not. */
export type RepoAgentEntry = { name: string; runner: string; /** From the repo's root. */ file: string } & (
  | { ok: true; agent: VendorAgent }
  | { ok: false; errors: string[] }
);

/**
 * Every vendor agent in the repo at `root`, an absolute path, sorted by name. One that
 * can't be used says why.
 */
export async function listRepoAgents(root: string): Promise<{ ok: true; agents: RepoAgentEntry[] } | { ok: false; errors: string[] }> {
  if (!path.isAbsolute(root)) throw new Error(`root must be an absolute path: ${root}`);
  if (!(await isFolder(root))) return { ok: false, errors: [`${root} isn't a folder`] };
  const files = folderFiles(root);
  const byName = new Map<string, { runner: string; file: string; read: (text: string) => VendorAgentResult }[]>();
  for (const [runner, vendor] of VENDORS) {
    if (!vendor.agents) continue;
    const { dir, extensions, read } = vendor.agents;
    // Only the folder's own files.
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
