// `telos build`: saves the goal that the builder makes, without losing one that's there.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { buildGoal, isLibraryName } from "@telos/builder";

export interface BuildArgs {
  name: string;
  project: string;
  agents: string;
  /** A file, or a plain name for the library's. */
  loop: string;
  /** A text file with the objective. */
  objective: string;
  force: boolean;
  /** From the user's settings. */
  defaultRunner?: string;
  /** From the user's settings: where plain names are looked up. Absolute. */
  library: string;
}

/** Saves `<name>.yaml` in `cwd`. Every file is relative to `cwd`. Returns that file name, or what's wrong. */
export async function build(args: BuildArgs, cwd: string): Promise<{ ok: true; file: string } | { ok: false; message: string; noRunner?: true }> {
  const wrong = (message: string) => ({ ok: false as const, message });
  const at = (file: string) => path.resolve(cwd, file);

  const built = await buildGoal({
    project: { file: at(args.project) },
    agents: { file: at(args.agents) },
    loop: isLibraryName(args.loop) ? { library: args.loop } : { file: at(args.loop) },
    name: args.name,
    objective: { file: at(args.objective) },
    goalDir: cwd,
    library: args.library,
    ...(args.defaultRunner !== undefined && { defaultRunner: args.defaultRunner }),
  });
  if (!built.ok) {
    const message = built.errors
      .map((e) => `${e.file ? `${path.relative(cwd, e.file)}${e.line ? `:${e.line}` : ""}  ` : ""}${e.path ? `${e.path}: ` : ""}${e.message}`)
      .join("\n");
    return { ...wrong(message), ...(built.errors.some((e) => e.noRunner) && { noRunner: true as const }) };
  }

  const file = `${args.name}.yaml`;
  // Even with --force. path.relative knows that Windows ignores case.
  if (built.sources.some((source) => path.relative(source, at(file)) === "")) {
    return wrong(`${file} is one of the files this goal is built from; choose another name`);
  }
  try {
    await writeFile(at(file), built.text, { flag: args.force ? "w" : "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return wrong(`${file} exists already. To replace it, and any changes you made to it, add --force`);
    return wrong(`couldn't save ${at(file)}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { ok: true, file };
}
