// What Copilot's own file tools would change. Its limits aren't enough: `apply_patch` can move
// a file into the workspace from outside, which deletes it there, and all three can change
// what's in CLOSED, and .git. Tried with 1.0.129.
import { changeProblem, type FileRules } from "../file-commands.ts";

/** They take a path, or a patch that names its files. */
export const FILE_TOOLS = ["create", "edit", "apply_patch"];

/** Why it can't run, or undefined if it can. `input` is as Copilot has it. */
export function fileToolProblem(tool: string, input: unknown, rules: FileRules): string | undefined {
  const files = tool === "apply_patch" ? patched(input) : [pathIn(input)];
  if (!files?.length || files.some((file) => !file)) return "telos can't tell which files it would change";
  for (const file of files) {
    const problem = changeProblem(file!, rules);
    if (problem) return problem;
  }
  return undefined;
}

/** Its arguments, which a hook may get as JSON. */
function parsed(input: unknown): unknown {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input);
  } catch {
    return input;
  }
}

function pathIn(input: unknown): string | undefined {
  const { path } = (parsed(input) ?? {}) as { path?: unknown };
  return typeof path === "string" ? path : undefined;
}

/** Every file a patch names, or undefined if some line can't be read. */
function patched(input: unknown): string[] | undefined {
  const patch = parsed(input);
  if (typeof patch !== "string") return undefined;
  const files: string[] = [];
  for (const line of patch.split(/[\r\n\u2028\u2029]+/)) {
    // An indented one may be the file's own text, or not: it's taken as the patch's.
    if (!/^\s*\*\*\*/.test(line) || /^\s*\*\*\* (Begin Patch|End Patch|End of File)\s*$/.test(line)) continue;
    const file = /^\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/.exec(line)?.[1]?.trim();
    if (!file) return undefined;
    files.push(file);
  }
  return files;
}
