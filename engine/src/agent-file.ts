// What vendors' agent files have in common: Markdown with frontmatter, translated into a
// telos agent. Only what telos can enforce: anything else is refused, saying which.
import { parse as parseYaml } from "yaml";
import type { VendorAgent, VendorAgentResult } from "./vendors.ts";

/** What a vendor's agent files are like. */
export interface AgentFormat {
  /** For messages, such as "Claude Code". */
  vendor: string;
  /** Fields that change nothing in telos, such as those for a session choosing an agent: roles are given in a goal. */
  ignored: string[];
  /** Fields that would act outside the tools a goal gives, or can't be enforced. */
  refused: string[];
  /** Its tools as written in a goal: `read`, `{ shell: [...] }` and so on. Adds to `errors` what it can't translate. */
  tools(names: string[], errors: string[]): unknown[];
}

/** A --- block, then the text. Every vendor's SKILL.md has one too. */
export const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

export function readAgentFile(text: string, format: AgentFormat): VendorAgentResult {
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
    if (format.refused.includes(key)) errors.push(`sets ${key}, which telos can't enforce, so it can't be used`);
    else if (!["model", "tools", "skills", ...format.ignored].includes(key)) errors.push(`sets ${key}, which telos doesn't know, so it can't be used`);
  }

  const model = data["model"];
  if (model === undefined || model === "inherit") errors.push("needs a model: there's no session for it to inherit one from");
  else if (typeof model !== "string" || !model.trim()) errors.push("has a model that isn't a name");

  const tools = toolsOf(data["tools"], format, errors);
  const skills = listOf(data["skills"]);
  if (skills === undefined) errors.push("has skills that aren't a list of names");

  const instructions = (match[2] ?? "").trim();
  if (!instructions) errors.push("has no instructions below its frontmatter");

  if (errors.length > 0) return { ok: false, errors };
  const agent: VendorAgent = { model: (model as string).trim(), tools: tools!, instructions };
  if (skills!.length > 0) agent.skills = skills!;
  return { ok: true, agent };
}

function toolsOf(written: unknown, format: AgentFormat, errors: string[]): unknown[] | undefined {
  const names = listOf(written);
  if (names === undefined) return void errors.push("has tools that aren't a list of names");
  // At a terminal the vendor asks a person before each command: a telos agent asks no one.
  if (written === undefined) return void errors.push(`has no tools, which in ${format.vendor} means every tool: name its tools`);
  return format.tools(names, errors);
}

/** "Read, Grep" as well as a list. Undefined if it's neither. */
function listOf(written: unknown): string[] | undefined {
  if (written === undefined || written === null) return [];
  if (typeof written === "string") return written.split(",").map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(written) && written.every((item) => typeof item === "string")) return written.map((s) => s.trim()).filter(Boolean);
  return undefined;
}
