// An agent's tools, as Claude Code's flags. real/claude.test.ts checks that the
// real CLI enforces what's here: run it after changing this file.
import type { ResolvedAgent } from "./resolve-goal.ts";

export interface ClaudeTools {
  /** The only built-in tools that exist for the agent (--tools). */
  available: string[];
  /** What runs without asking (--allowedTools). Nobody is there to ask, so anything else is denied. */
  allowed: string[];
  /** The only sites WebFetch may open. Missing: any, or it can't fetch at all. */
  sites?: string[];
}

/** `example.com`, or `*.example.com` for what's under it. They go in a command, so nothing else. */
const SITE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/;

const SUPPORTED = ["Read", "Glob", "Grep", "Edit", "Write", "NotebookEdit", "Bash", "WebFetch", "WebSearch"];

/** Tools where `Name(rule)` is a limit the CLI enforces. `Read(src/**)`, say, isn't one: it reads the whole workspace anyway. */
const SCOPED = ["Bash", "WebFetch"];

/** Left out without complaint: helpers an agent can do without. */
const DROPPED = ["TodoWrite", "TodoRead", "LS", "NotebookRead", "BashOutput", "KillShell", "KillBash"];

/** Throws an Error with a readable message if the CLI couldn't enforce them. */
export function claudeTools(tools: ResolvedAgent["tools"]): ClaudeTools {
  const allowed = tools.terms === "neutral" ? translate(tools.allow) : tools.allow;
  const kept: string[] = [];
  const available = new Set<string>();
  for (const rule of allowed) {
    const [, name = "", scope] = /^([A-Za-z_]+)(\(.+\))?$/s.exec(rule) ?? [];
    if (DROPPED.includes(name)) continue;
    if (!SUPPORTED.includes(name)) throw new Error(`the tool "${rule}" isn't supported; use ${SUPPORTED.join(", ")}`);
    if (scope && !SCOPED.includes(name)) throw new Error(`the tool "${rule}" can't be limited like that; only ${SCOPED.join(" and ")} can`);
    kept.push(rule);
    available.add(name);
  }
  const fetches = kept.filter((rule) => rule.startsWith("WebFetch"));
  if (fetches.length === 0 || fetches.includes("WebFetch")) return { available: [...available], allowed: kept };
  const sites = fetches.map((rule) => {
    const site = /^WebFetch\(domain:(.+)\)$/.exec(rule)?.[1]?.toLowerCase() ?? "";
    if (!SITE.test(site)) throw new Error(`the tool "${rule}" must name a site, e.g. example.com`);
    return site;
  });
  return { available: [...available], allowed: kept, sites };
}

type NeutralTools = Extract<ResolvedAgent["tools"], { terms: "neutral" }>["allow"];

function translate({ read, edit, shell, web }: NeutralTools): string[] {
  return [
    ...(read ? ["Read", "Glob", "Grep"] : []),
    ...(edit ? ["Edit", "Write", "NotebookEdit"] : []),
    ...(shell === true ? ["Bash"] : shell ? shell.map((command) => `Bash(${command})`) : []),
    // Searching can't be limited to sites, so a list gives fetching only.
    ...(web === true ? ["WebFetch", "WebSearch"] : web ? web.map((site) => `WebFetch(domain:${site})`) : []),
  ];
}
