// An agent's tools, as Copilot CLI's flags. real/copilot.test.ts checks that the real
// CLI enforces what's here: run it after changing this file.
import { commandProblem } from "./command-list.ts";
import type { Tools } from "./goal.ts";

export interface CopilotTools {
  /** The only tools that exist for the agent (--available-tools). */
  available: string[];
  /** What runs without asking (--allow-tool). Nobody is there to ask, so anything else is denied. */
  allowed: string[];
  /** Sites web_fetch may open (--allow-url). `true` is any. */
  sites: true | string[];
  /** The only commands the shell may run, which copilot-hook.ts checks. Missing: any, or it has no shell. */
  commands?: string[];
}

/** From Copilot's built-in GitHub server, which an organization can turn off. The agent gets none of its other tools. */
export const SEARCH = "web_search";

/** `example.com`, or `*.example.com` for what's under it. */
const SITE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** Its shell is PowerShell on Windows. The others only read and stop what that started. */
const SHELL = process.platform === "win32" ? "powershell" : "bash";
const SHELL_TOOLS = [SHELL, `read_${SHELL}`, `stop_${SHELL}`, `list_${SHELL}`];

/** Throws an Error with a readable message if the CLI couldn't enforce them. */
export function copilotTools({ read, edit, shell, search, fetch }: Tools): CopilotTools {
  return {
    // Which of these a model gets depends on the model.
    available: [
      ...(read ? ["view", "grep", "rg", "glob"] : []),
      ...(edit ? ["create", "edit", "apply_patch"] : []),
      ...(shell ? SHELL_TOOLS : []),
      ...(search ? [SEARCH] : []),
      ...(fetch ? ["web_fetch"] : []),
    ],
    allowed: [
      // The shell needs it too, to send output to a file.
      ...(edit || shell === true ? ["write"] : []),
      ...(shell === true ? ["shell"] : shell ? [...new Set(shell.flatMap(rulesFor))] : []),
    ],
    sites: typeof fetch === "boolean" ? fetch || [] : fetch.map(siteOf),
    ...(Array.isArray(shell) && { commands: shell }),
  };
}

function siteOf(written: string): string {
  const site = written.toLowerCase();
  if (!SITE.test(site)) throw new Error(`fetch can't open "${written}": it must be a site, e.g. example.com`);
  return site;
}

/**
 * Copilot's rules for a listed command. They're never narrower than the list, and as
 * near to it as they can be: copilot-hook.ts does the rest. Git, pnpm and the like go by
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
