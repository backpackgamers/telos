// Where each vendor keeps skills in a repo, and what its runner can enforce. Adding a
// vendor starts with a row in VENDORS: see docs/other-vendors.md.
import { readClaudeAgent } from "./claude/agents.ts";
import { claudeTools } from "./claude/tools.ts";
import { readCopilotAgent } from "./copilot/agents.ts";
import { copilotTools } from "./copilot/tools.ts";
import type { Tools } from "./goal.ts";

export interface Vendor {
  /** From the workspace's root. Holds `<name>/SKILL.md`. */
  skillsDir: string;
  /** From the workspace's root: the repo's instructions for its agents, beside AGENTS.md. */
  instructionsFile: string;
  /** The files an instructions file brings in, as written: relative to its folder. */
  imports(text: string): string[];
  /** Whether that's all the file does: then there's nothing in it to give an agent. */
  onlyImports(text: string): boolean;
  /** Its agent files, for a vendor that has them: where they are in a repo, and how to read one. */
  agents?: {
    /** From the workspace's root. Holds `<name><extension>`, with any of these. */
    dir: string;
    /** One that ends in another comes first: `.agent.md`, then `.md`. */
    extensions: string[];
    read(text: string): VendorAgentResult;
  };
  /** Throws an Error with a readable message if the runner couldn't enforce them. */
  checkTools(tools: Tools): void;
  /** Whether they let the agent read files: it needs to, to use its skills. Only for tools `checkTools` accepts. */
  readsFiles(tools: Tools): boolean;
}

/** A vendor's agent, as a goal writes a telos agent: neutral tools, and no runner, which is the vendor's. */
export interface VendorAgent {
  model: string;
  tools: unknown[];
  skills?: string[];
  instructions: string;
}

/** The errors say what in the file can't be used, without its name: the caller adds it. */
export type VendorAgentResult = { ok: true; agent: VendorAgent } | { ok: false; errors: string[] };

/** Where any vendor's agents may find a repo's skills, beside its own folder. Codex, Copilot and others read it. */
export const SHARED_SKILLS_DIR = ".agents/skills";

/** A repo's instructions for any vendor's agents, beside its own file. */
export const SHARED_INSTRUCTIONS_FILE = "AGENTS.md";

export const VENDORS = new Map<string, Vendor>([
  [
    "claude-code",
    {
      skillsDir: ".claude/skills",
      instructionsFile: "CLAUDE.md",
      imports: atImports,
      onlyImports: onlyAtImports,
      agents: { dir: ".claude/agents", extensions: [".md"], read: readClaudeAgent },
      checkTools: claudeTools,
      readsFiles: (tools) => claudeTools(tools).available.includes("Read"),
    },
  ],
  [
    "copilot",
    {
      skillsDir: ".github/skills",
      instructionsFile: ".github/copilot-instructions.md",
      imports: atImports,
      onlyImports: onlyAtImports,
      agents: { dir: ".github/agents", extensions: [".agent.md", ".md"], read: readCopilotAgent },
      checkTools: copilotTools,
      readsFiles: (tools) => copilotTools(tools).available.includes("view"),
    },
  ],
]);

/** The runners telos can use, e.g. to choose a default. */
export function supportedRunners(): string[] {
  return [...VENDORS.keys()];
}

/**
 * Claude Code's and Copilot's: `@path` anywhere in the text, but not in code. Only paths within the
 * repo are given: `@~/...` is the person's own, and they stay out.
 */
function atImports(text: string): string[] {
  const prose = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
  return [...prose.matchAll(/(?<=^|\s)@([^\s`]+)/g)].map((m) => m[1]!).filter((written) => !written.startsWith("~"));
}

/** Whether every word is an import, as atImports finds them. */
function onlyAtImports(text: string): boolean {
  const words = text.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((word) => /^@[^\s`~][^\s`]*$/.test(word));
}
