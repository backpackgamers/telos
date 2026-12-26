// Copilot's agent files (.github/agents/<name>.agent.md or <name>.md), translated into a telos agent.
import { readAgentFile } from "../agent-file.ts";
import type { VendorAgentResult } from "../vendors.ts";

/** For a session choosing an agent, or for an editor. */
const IGNORED = ["name", "description", "target", "disable-model-invocation", "user-invocable", "infer", "metadata", "argument-hint", "handoffs"];
const REFUSED = ["hooks", "mcp-servers", "reasoning-effort", "model-policy", "include-custom-instructions", "strict-tools-list", "deferred-tool-loading", "github"];

/** Neutral tools, in a goal's order, and Copilot's names for each. It takes them in any case. */
const TOOLS: [neutral: string, names: string[]][] = [
  // Its search is of files. The web's is in "web".
  ["read", ["read", "notebookread", "view", "search", "grep", "glob"]],
  ["write", ["edit", "multiedit", "write", "notebookedit"]],
  ["shell", ["shell", "execute", "bash", "powershell"]],
  ["search", ["web", "websearch"]],
  ["fetch", ["web", "webfetch"]],
  ["skills", ["skill"]],
];

export function readCopilotAgent(text: string): VendorAgentResult {
  return readAgentFile(text, { vendor: "Copilot", ignored: IGNORED, refused: REFUSED, tools });
}

function tools(names: string[], errors: string[]): unknown[] {
  if (names.includes("*")) return errors.push("has the tool *, which is every tool: name its tools"), [];
  const has = new Set<string>();
  for (const name of names) {
    const neutral = TOOLS.filter(([, theirs]) => theirs.includes(name.toLowerCase())).map(([tool]) => tool);
    // Copilot skips a name it doesn't know, and one with a rule, such as shell(git diff): there's no limiting it here.
    if (neutral.length === 0) errors.push(`has the tool ${name}, which telos has no name for`);
    for (const tool of neutral) has.add(tool);
  }
  // Copilot gives every agent its skill tool, listed or not. In telos, using skills takes reading files.
  if (has.has("read")) has.add("skills");
  return TOOLS.map(([tool]) => tool).filter((tool) => has.has(tool));
}
