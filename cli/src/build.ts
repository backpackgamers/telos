// `telos build`: saves the goal that the builder makes, without losing one that's there.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expandHome } from "@telos/engine";
import { buildErrorText, buildGoal } from "@telos/builder";

export interface BuildArgs {
  name: string;
  project: string;
  agents: string;
  loop: string;
  /** A text file with the objective. */
  objective: string;
  force: boolean;
}

/** Saves `<name>.yaml` in `cwd`. Every file is relative to `cwd`, or starts with ~. Returns that file name, or what's wrong. */
export async function build(args: BuildArgs, cwd: string): Promise<{ ok: true; file: string } | { ok: false; message: string }> {
  const wrong = (message: string) => ({ ok: false as const, message });
  const at = (file: string) => path.resolve(cwd, expandHome(file));

  const built = await buildGoal({
    project: { file: at(args.project) },
    agents: { file: at(args.agents) },
    loop: { file: at(args.loop) },
    name: args.name,
    objective: { file: at(args.objective) },
    goalDir: cwd,
  });
  if (!built.ok) {
    const message = built.errors.map((e) => buildErrorText(e, (file) => path.relative(cwd, file))).join("\n");
    return wrong(message);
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
