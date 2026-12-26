// Claude Code's agent files (.claude/agents/<name>.md), translated into a telos agent.
import { readAgentFile } from "../agent-file.ts";
import type { VendorAgentResult } from "../vendors.ts";

const IGNORED = ["name", "description", "color"];
const REFUSED = ["hooks", "mcpServers", "permissionMode", "disallowedTools", "memory"];

/** Its neutral tool, as written in a goal, for each of Claude Code's tools. */
const TOOLS: Record<string, string> = {
  Read: "read",
  Glob: "read",
  Grep: "read",
  Edit: "write",
  Write: "write",
  NotebookEdit: "write",
  Bash: "shell",
  WebSearch: "search",
  WebFetch: "fetch",
  Skill: "skills",
};

export function readClaudeAgent(text: string): VendorAgentResult {
  return readAgentFile(text, { vendor: "Claude Code", ignored: IGNORED, refused: REFUSED, tools });
}

function tools(names: string[], errors: string[]): unknown[] {
  const plain = new Set<string>();
  const shell: string[] = [];
  const fetch: string[] = [];
  let anyShell = false;
  let anyFetch = false;
  for (const name of names) {
    const rule = /^(\w+)\((.*)\)$/s.exec(name);
    const tool = rule ? rule[1]! : name;
    const neutral = TOOLS[tool];
    if (!neutral) {
      errors.push(`has the tool ${name}, which telos has no name for`);
      continue;
    }
    if (!rule) {
      if (neutral === "shell") anyShell = true;
      else if (neutral === "fetch") anyFetch = true;
      else plain.add(neutral);
    } else if (neutral === "shell") {
      shell.push(rule[2]!);
    } else if (neutral === "fetch" && rule[2]!.startsWith("domain:")) {
      fetch.push(rule[2]!.slice("domain:".length));
    } else {
      errors.push(`has the tool ${name}, whose rule telos can't enforce`);
    }
  }
  // In the order goals list them.
  return [
    ...(plain.has("read") ? ["read"] : []),
    ...(plain.has("write") ? ["write"] : []),
    ...(anyShell ? ["shell"] : shell.length > 0 ? [{ shell }] : []),
    ...(plain.has("search") ? ["search"] : []),
    ...(anyFetch ? ["fetch"] : fetch.length > 0 ? [{ fetch }] : []),
    ...(plain.has("skills") ? ["skills"] : []),
  ];
}
