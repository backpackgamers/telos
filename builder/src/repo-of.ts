import path from "node:path";
import { expandHome } from "@telos/engine";
import type { ProjectFile } from "./sources.ts";

/**
 * The repo a project's goals work on, and use the vendor agents of: as `ref`, its base, is
 * now, or the folder as it is without a worktree. `root` is missing when the
 * workspace's path is relative and the project has no folder to start it from.
 */
export function repoOf(project: { data: ProjectFile; dir?: string }): { root?: string; ref?: string } {
  const { workspace } = project.data;
  const written = expandHome(workspace.path);
  const root = path.isAbsolute(written) ? path.normalize(written) : project.dir !== undefined ? path.resolve(project.dir, written) : undefined;
  return { ...(root !== undefined && { root }), ...(workspace.isolation === "worktree" && { ref: workspace.base }) };
}
