import path from "node:path";
import { expandHome, inspectPlugin } from "@telos/engine";

/** One of a project's plugins: its name and skills, or why a goal can't use it. */
export type PluginInfo = { written: string } & ({ ok: true; name: string; skills: string[] } | { ok: false; error: string });

/** What a project's goals would get from these plugins, in order. Relative paths start from `dir`, the project's folder. */
export async function checkPlugins(dir: string, plugins: string[]): Promise<PluginInfo[]> {
  const found = await Promise.all(plugins.map((written) => inspectPlugin(path.resolve(dir, expandHome(written)))));
  const names = new Map<string, string>();
  return found.map((plugin, i) => {
    const written = plugins[i]!;
    if (!plugin.ok) return { written, ...plugin };
    // Skills are found by <plugin>:<skill>, so each needs a name of its own.
    const other = names.get(plugin.name);
    if (other !== undefined) return { written, ok: false, error: `is also named "${plugin.name}", as ${other} is` };
    names.set(plugin.name, written);
    return { written, ...plugin };
  });
}
