// An agent's tools, as Claude Code's flags. real/claude.test.ts checks that the
// real CLI enforces what's here: run it after changing this file.
import type { Tools } from "../goal.ts";

export interface ClaudeTools {
  /** The only built-in tools that exist for the agent (--tools). */
  available: string[];
  /** What runs without asking (--allowedTools). Nobody is there to ask, so anything else is denied. */
  allowed: string[];
  /** The only sites WebFetch may open. Missing: any, or it can't fetch at all. */
  sites?: string[];
  /** Its shell may delete and rename files too, which shell-hook.ts checks. These are its other commands. */
  files?: string[];
}

/** What Claude Code keeps its own edits from, mostly because programs run what's in them. */
export const CLOSED = [
  ...[".claude", ".claude.json", ".mcp.json", ".vscode", ".idea", ".husky", ".gitconfig", ".gitmodules"],
  ...[".bashrc", ".bash_profile", ".zshrc", ".zprofile", ".profile", ".ripgreprc"],
];

/** `example.com`, or `*.example.com` for what's under it. They go in a command, so nothing else. */
const SITE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** Throws an Error with a readable message if the CLI couldn't enforce them. */
export function claudeTools(tools: Tools): ClaudeTools {
  const allowed = translate(tools);
  // With any command, it already can.
  const files = tools.write && tools.shell !== true && { files: tools.shell || [] };
  const available = [...new Set([...allowed.map((rule) => rule.replace(/\(.*$/s, "")), ...(files ? ["Bash"] : [])])];
  if (typeof tools.fetch === "boolean") return { available, allowed, ...files };
  const sites = tools.fetch.map((written) => {
    const site = written.toLowerCase();
    if (!SITE.test(site)) throw new Error(`fetch can't open "${written}": it must be a site, e.g. example.com`);
    return site;
  });
  return { available, allowed, sites, ...files };
}

function translate({ read, write, shell, search, fetch }: Tools): string[] {
  return [
    ...(read ? ["Read", "Glob", "Grep"] : []),
    ...(write ? ["Edit", "Write", "NotebookEdit"] : []),
    ...(shell === true ? ["Bash"] : shell ? shell.map((command) => `Bash(${command})`) : []),
    ...(search ? ["WebSearch"] : []),
    ...(fetch === true ? ["WebFetch"] : fetch ? fetch.map((site) => `WebFetch(domain:${site})`) : []),
  ];
}
