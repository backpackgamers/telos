// Where each vendor keeps agents and skills in a repo, and how to read its agent
// files. Adding a vendor starts with a row in VENDORS: see docs/other-vendors.md.
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { claudeTools } from "./claude-tools.ts";
import type { ResolvedAgent } from "./resolve-goal.ts";

export interface Vendor {
  /** From the workspace's root. */
  agentsDir: string;
  /** From the workspace's root. Holds `<name>/SKILL.md`. */
  skillsDir: string;
  agentExtension: string;
  /** Throws an Error with a readable message if the file can't be used. */
  parseAgent(content: string): AgentFile;
  /** Throws an Error with a readable message if the runner couldn't enforce them. */
  checkTools(tools: ResolvedAgent["tools"]): void;
  /** Whether they let the agent read files: it needs to, to use its skills. Only for tools `checkTools` accepts. */
  readsFiles(tools: ResolvedAgent["tools"]): boolean;
}

export interface AgentFile {
  /** Missing: the file's name is the agent's. */
  name?: string;
  model?: string;
  /** In the vendor's own terms, e.g. `Bash(git diff *)`. */
  tools?: string[];
  skills: string[];
  instructions: string;
}

/** A --- block, then the text. Agent files and every vendor's SKILL.md have one. */
export const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

/** `Read, Bash(a, b)` or a YAML list. Commas inside brackets belong to the rule. */
const nameList = z
  .union([z.string(), z.array(z.string())], { error: "must be a list of names" })
  .transform((v) => (Array.isArray(v) ? v : v.split(/,(?![^(]*\))/)).map((s) => s.trim()).filter(Boolean));

const claudeFields = z.object({
  name: z.string().trim().min(1).nullish(),
  model: z.string().trim().min(1).nullish(),
  tools: nameList.nullish(),
  skills: nameList.nullish(),
});

/** These can limit an agent, and the engine doesn't apply them: ignoring one could loosen it. */
const CLAUDE_REFUSED = ["disallowedTools", "hooks", "permissionMode"];

function parseClaudeAgent(content: string): AgentFile {
  const match = FRONTMATTER.exec(content);
  if (!match) throw new Error("has no frontmatter: it must start with a --- block");
  let data: unknown;
  try {
    data = parseYaml(match[1] ?? "") ?? {};
  } catch (err) {
    throw new Error(`has invalid YAML in its frontmatter: ${err instanceof Error ? err.message : String(err)}`);
  }
  const result = claudeFields.safeParse(data);
  if (!result.success) {
    throw new Error(`has a mistake in its frontmatter: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const refused = CLAUDE_REFUSED.filter((key) => Object.hasOwn(data as object, key));
  if (refused.length > 0) throw new Error(`sets ${refused.join(", ")}, which the engine doesn't support; use tools instead`);

  const instructions = (match[2] ?? "").trim();
  if (!instructions) throw new Error("has no instructions after its frontmatter");
  const { name, model, tools, skills } = result.data;
  return {
    ...(name && { name }),
    // "inherit" means the main conversation's model, and a goal has none.
    ...(model && model !== "inherit" && { model }),
    ...(tools && { tools }),
    skills: skills ?? [],
    instructions,
  };
}

/** Where any vendor's agents may find a repo's skills, beside its own folder. Codex, Copilot and others read it. */
export const SHARED_SKILLS_DIR = ".agents/skills";

export const VENDORS = new Map<string, Vendor>([
  [
    "claude-code",
    {
      agentsDir: ".claude/agents",
      skillsDir: ".claude/skills",
      agentExtension: ".md",
      parseAgent: parseClaudeAgent,
      checkTools: claudeTools,
      readsFiles: (tools) => claudeTools(tools).available.includes("Read"),
    },
  ],
]);

/** The runners telos can use, e.g. to choose a default. */
export function supportedRunners(): string[] {
  return [...VENDORS.keys()];
}
