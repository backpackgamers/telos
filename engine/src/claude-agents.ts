// Claude Code's agent files (.claude/agents/<name>.md), translated into a telos agent.
// Only what telos can enforce: anything else is refused, saying which.
import { parse as parseYaml } from "yaml";
import { FRONTMATTER } from "./vendors.ts";
import type { VendorAgent, VendorAgentResult } from "./vendors.ts";

/** Fields that only say what the agent is, for a session choosing one: roles are given in a goal. */
const IGNORED = new Set(["name", "description", "color"]);
/** They'd act outside the tools a goal gives, or can't be enforced. */
const REFUSED = new Set(["hooks", "mcpServers", "permissionMode", "disallowedTools", "memory"]);
const KNOWN = new Set([...IGNORED, ...REFUSED, "tools", "model", "skills"]);

/** Its neutral tool, as written in a goal, for each of Claude Code's tools. */
const TOOLS: Record<string, string> = {
  Read: "read",
  Glob: "read",
  Grep: "read",
  Edit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Bash: "shell",
  WebSearch: "search",
  WebFetch: "fetch",
  Skill: "skills",
};

export function readClaudeAgent(text: string): VendorAgentResult {
  const errors: string[] = [];
  const match = FRONTMATTER.exec(text);
  if (!match) return { ok: false, errors: ["has no frontmatter (---), which says its model and tools"] };
  let fields: unknown;
  try {
    fields = parseYaml(match[1] ?? "");
  } catch {
    return { ok: false, errors: ["has frontmatter that isn't valid YAML"] };
  }
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return { ok: false, errors: ["has frontmatter that isn't fields"] };
  const data = fields as Record<string, unknown>;

  for (const key of Object.keys(data)) {
    if (REFUSED.has(key)) errors.push(`sets ${key}, which telos can't enforce, so it can't be used`);
    else if (!KNOWN.has(key)) errors.push(`sets ${key}, which telos doesn't know, so it can't be used`);
  }

  const model = data["model"];
  if (model === undefined || model === "inherit") errors.push("needs a model: there's no session for it to inherit one from");
  else if (typeof model !== "string" || !model.trim()) errors.push("has a model that isn't a name");

  const tools = toolsOf(data["tools"], errors);
  const skills = listOf(data["skills"]);
  if (skills === undefined) errors.push("has skills that aren't a list of names");

  const instructions = (match[2] ?? "").trim();
  if (!instructions) errors.push("has no instructions below its frontmatter");

  if (errors.length > 0) return { ok: false, errors };
  const agent: VendorAgent = { model: (model as string).trim(), tools: tools!, instructions };
  if (skills!.length > 0) agent.skills = skills!;
  return { ok: true, agent };
}

/** As written in a goal: `read`, `{ shell: [...] }` and so on. */
function toolsOf(written: unknown, errors: string[]): unknown[] | undefined {
  // Claude Code gives it every tool, and asks a person before each command: a telos agent asks no one.
  if (written === undefined) return void errors.push("has no tools, which in Claude Code means every tool: name its tools");
  const names = listOf(written);
  if (names === undefined) return void errors.push("has tools that aren't a list of names");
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
    ...(plain.has("edit") ? ["edit"] : []),
    ...(anyShell ? ["shell"] : shell.length > 0 ? [{ shell }] : []),
    ...(plain.has("search") ? ["search"] : []),
    ...(anyFetch ? ["fetch"] : fetch.length > 0 ? [{ fetch }] : []),
    ...(plain.has("skills") ? ["skills"] : []),
  ];
}

/** Claude Code takes "Read, Grep" as well as a list. Undefined if it's neither. */
function listOf(written: unknown): string[] | undefined {
  if (written === undefined || written === null) return [];
  if (typeof written === "string") return written.split(",").map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(written) && written.every((item) => typeof item === "string")) return written.map((s) => s.trim()).filter(Boolean);
  return undefined;
}
