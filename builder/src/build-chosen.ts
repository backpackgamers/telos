// Building a goal from what a person chose: a loop, and an agent for each of its roles, each
// from the library or the project's repo. This finds them; `buildGoal` puts them together.
import path from "node:path";
import { buildErrorText, buildGoal, goalName, isAgentName, repoParts } from "./build-goal.ts";
import { libraryAgent, libraryLoop, newTeam } from "./library.ts";
import { setLimits, type LimitChanges } from "./limits.ts";

/** An agent or a loop: one of the library's, by its file's name, or one of the project repo's. */
export type Choice = { library: string } | { repo: string };

export interface ChosenGoal {
  /** Its file's text, and the folder its relative paths start from, where the goal's do too. `name` is what errors call it. */
  project: { text: string; dir: string; name: string };
  /** The library's folder. */
  library: string;
  /** The goal's name is made from it, and names its branch. */
  title: string;
  /** The names other goals have. */
  used: ReadonlySet<string>;
  objective: string;
  loop: Choice;
  /** Which agent plays each role the loop names. */
  roles: Record<string, Choice>;
  /** Those it has instead of the project's. */
  limits?: LimitChanges | undefined;
}

/** The goal file for these choices, and the goal's name, or what's wrong, as a person reads it. */
export async function buildChosen({ project, library, title, used, objective, loop, roles, limits = {} }: ChosenGoal): Promise<{ ok: true; text: string; name: string } | { ok: false; errors: string[] }> {
  const name = await goalName(title, project, used);
  let file: string;
  const agents: Record<string, string> = {};
  try {
    if ("repo" in loop) {
      const parts = await repoParts(project);
      if (!parts.ok) return { ok: false, errors: parts.errors.map((e) => buildErrorText(e)) };
      const there = parts.loops.find((l) => l.name === loop.repo);
      if (!there) throw new Error(`there's no loop "${loop.repo}" in the repo's .telos/loops`);
      file = there.file;
    } else file = libraryLoop(library, loop.library);
    for (const [role, choice] of Object.entries(roles)) {
      // A repo agent goes in by its name, so it mustn't read as a path.
      if ("repo" in choice && !isAgentName(choice.repo)) throw new Error(`"${choice.repo}" isn't a repo agent's name`);
      agents[role] = "library" in choice ? libraryAgent(library, choice.library) : choice.repo;
    }
  } catch (err) {
    return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
  }
  const built = await buildGoal({
    project,
    team: { text: newTeam(agents), name: "the goal's team" },
    loop: { file },
    name,
    objective: { text: objective },
    goalDir: project.dir,
  });
  if (!built.ok) return { ok: false, errors: built.errors.map((e) => buildErrorText(e, path.basename)) };
  const limited = setLimits(built.text, limits);
  return limited.ok ? { ok: true, text: limited.text, name } : limited;
}
