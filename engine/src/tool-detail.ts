// What a tool call is used on, as people read it. Which of the tool's inputs say so is
// the vendor's: each runner gives its own names.
import path from "node:path";

/**
 * The first of `keys` the input has, such as a file or a command, with files in `cwd` from
 * there. A search with a `path` outside it says where it looked. Undefined if it has none.
 */
export function toolDetail(input: unknown, keys: readonly string[], cwd: string): string | undefined {
  if (typeof input === "string") return input;
  if (typeof input !== "object" || input === null) return undefined;
  const fields = input as Record<string, unknown>;
  const key = keys.find((k) => typeof fields[k] === "string");
  if (key === undefined) return undefined;
  const value = fields[key] as string;
  const where = fields["path"];
  const elsewhere = key === "pattern" && typeof where === "string" && path.isAbsolute(where) && !inside(where, cwd);
  return (value !== cwd && inside(value, cwd) ? value.slice(cwd.length + 1) : value) + (elsewhere ? ` in ${where}` : "");
}

const inside = (file: string, folder: string) => file === folder || file.startsWith(folder + path.sep);
