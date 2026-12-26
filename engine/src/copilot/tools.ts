// An agent's tools, as Copilot CLI's flags. real/copilot.test.ts checks that the real
// CLI enforces what's here: run it after changing this file.
import { commandProblem } from "../command-list.ts";
import { canMoveShell, fileProgramsOf, type Shell } from "../file-commands.ts";
import type { Tools } from "../goal.ts";

export interface CopilotTools {
  /** The only tools that exist for the agent (--available-tools). */
  available: string[];
  /** What runs without asking (--allow-tool). Nobody is there to ask, so anything else is denied. */
  allowed: string[];
  /** Sites web_fetch may open (--allow-url). `true` is any. */
  sites: true | string[];
  /** The only commands the shell may run, which hook.ts checks. Missing: any, or it has no shell. */
  commands?: string[];
  /** Its shell may delete and rename files in the workspace too, which hook.ts checks. */
  files?: true;
}

/** What says what Copilot may do, or runs with it. */
export const CLOSED = [".github/hooks", ".github/copilot", ".mcp.json"];

/** From Copilot's built-in GitHub server, which an organization can turn off. The agent gets none of its other tools. */
export const SEARCH = "web_search";

/** `example.com`, or `*.example.com` for what's under it. */
const SITE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** Its shell is PowerShell on Windows. The others only read and stop what that started. */
export const SHELL: Shell = process.platform === "win32" ? "powershell" : "bash";
const SHELL_TOOLS = [SHELL, `read_${SHELL}`, `stop_${SHELL}`, `list_${SHELL}`];

/** Throws an Error with a readable message if the CLI couldn't enforce them. */
export function copilotTools({ read, write, shell, search, fetch }: Tools): CopilotTools {
  // With any command, it already can. One that can move its shell could mean other files than telos thinks.
  const files = write && shell !== true && !canMoveShell(shell || []);
  const commands = shell === true ? undefined : shell || (files ? [] : undefined);
  return {
    // Which of these a model gets depends on the model.
    available: [
      ...(read ? ["view", "grep", "rg", "glob"] : []),
      ...(write ? ["create", "edit", "apply_patch"] : []),
      ...(shell || files ? SHELL_TOOLS : []),
      ...(search ? [SEARCH] : []),
      ...(fetch ? ["web_fetch"] : []),
    ],
    allowed: [
      // The shell needs it too, to send output to a file.
      ...(write || shell === true ? ["write"] : []),
      ...(shell === true ? ["shell"] : [...new Set([...(shell || []).flatMap(rulesFor), ...(files ? fileRules() : [])])]),
    ],
    sites: typeof fetch === "boolean" ? fetch || [] : fetch.map(siteOf),
    ...(commands && { commands }),
    ...(files && { files }),
  };
}

/** Copilot goes by a name's case, though PowerShell doesn't, so these have the usual one. */
function fileRules(): string[] {
  return fileProgramsOf(SHELL).map((program) => `shell(${program.includes("-") ? program.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) : program}:*)`);
}

function siteOf(written: string): string {
  const site = written.toLowerCase();
  if (!SITE.test(site)) throw new Error(`fetch can't open "${written}": it must be a site, e.g. example.com`);
  return site;
}

/**
 * Copilot's rules for a listed command. They're never narrower than the list, and as
 * near to it as they can be: hook.ts does the rest. Git, pnpm and the like go by
 * their subcommand; for other programs a rule can only name the program.
 */
function rulesFor(listed: string): string[] {
  const [program = "", second = "*"] = listed.trim().split(/\s+/);
  if (!/^[\w./\\:-]+$/.test(program)) throw new Error(`shell can't be limited to "${listed}": it must start with a program's name`);
  // The hook would refuse it each time, so say so now.
  if (commandProblem(listed, [listed])) throw new Error(`shell can't be limited to "${listed}": it must be one plain command, without ; & | < > ( ) or a command in it`);
  const script = process.platform === "win32" && /^[\w-]+$/.test(program) ? [`shell(${program}.cmd)`] : [];
  return /^[a-z][\w:-]*$/i.test(second) ? [`shell(${program})`, `shell(${program} ${second})`, ...script] : [`shell(${program}:*)`, ...script];
}
