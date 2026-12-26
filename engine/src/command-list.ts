// Whether a command line is one of those an agent's `shell` lists, for a vendor whose
// own rules are looser. It refuses what it can't be sure of: that's safe, and running
// something that isn't listed isn't.

/** Why it can't run, or undefined if it can. */
export function commandProblem(command: string, listed: string[]): string | undefined {
  const parts = splitCommands(command);
  if (typeof parts === "string") return `${parts}, so telos can't tell what it would run`;
  return parts.map((part) => listedProblem(part, listed)).find(Boolean);
}

/** The same, of one command from a line. */
export function listedProblem(command: string, listed: string[]): string | undefined {
  return listed.some((pattern) => matches(command, pattern)) ? undefined : `"${command}" isn't one of the commands this agent may run: ${listed.join(", ")}`;
}

/** `*` is any text, and ` *` at the end can also be nothing: `git diff *` allows `git diff`. */
function matches(command: string, pattern: string): boolean {
  const written = withoutExtension(pattern);
  const optional = written.endsWith(" *");
  const body = (optional ? written.slice(0, -2) : written).split("*").map((text) => text.replace(/[\\^$.+?()[\]{}|]/g, "\\$&"));
  return new RegExp(`^${body.join(".*")}${optional ? "( .*)?" : ""}$`, "s").test(withoutExtension(command));
}

/** PowerShell may refuse to run `pnpm`, a script, where `pnpm.cmd` is the same program. */
const withoutExtension = (command: string) => (process.platform === "win32" ? command.replace(/^([\w-]+)\.(cmd|exe)(?=\s|$)/i, "$1") : command);

/**
 * The commands in a line for bash or PowerShell, or what in it isn't understood: they
 * quote and escape differently, so anything that they'd read differently is refused.
 */
export function splitCommands(line: string): string[] | string {
  // Where errors go changes nothing, and agents often add it.
  const text = line.replaceAll("2>&1", "").trim();
  if (!text) return "it's empty";
  if (/[\u2018-\u201F]/.test(text)) return "it has curly quotes"; // quotes too, in PowerShell
  if (/\\["']/.test(text)) return "it has an escaped quote";
  if (/@["']|--%/.test(text)) return "it has PowerShell's own quoting";

  const parts = [""];
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quote !== "'" && (char === "`" || text.startsWith("$(", i))) return "it has a command in a command, or a backtick";
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (/[()<>]/.test(char)) return `it has a "${char}"`;
    else if (/[;&|\r\n]/.test(char)) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += char;
  }
  if (quote) return "a quote isn't closed";
  return parts.map((part) => part.trim()).filter(Boolean);
}
