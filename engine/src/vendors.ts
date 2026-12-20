// Where each vendor keeps skills in a repo, and what its runner can enforce. Adding a
// vendor starts with a row in VENDORS: see docs/other-vendors.md.
import { claudeTools } from "./claude-tools.ts";
import type { Tools } from "./goal.ts";

export interface Vendor {
  /** From the workspace's root. Holds `<name>/SKILL.md`. */
  skillsDir: string;
  /** From the workspace's root: the repo's instructions for its agents, beside AGENTS.md. */
  instructionsFile: string;
  /** The files an instructions file brings in, as written: relative to its folder. */
  imports(text: string): string[];
  /** Throws an Error with a readable message if the runner couldn't enforce them. */
  checkTools(tools: Tools): void;
  /** Whether they let the agent read files: it needs to, to use its skills. Only for tools `checkTools` accepts. */
  readsFiles(tools: Tools): boolean;
}

/** A --- block, then the text. Every vendor's SKILL.md has one. */
export const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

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
      imports: claudeImports,
      checkTools: claudeTools,
      readsFiles: (tools) => claudeTools(tools).available.includes("Read"),
    },
  ],
]);

/** The runners telos can use, e.g. to choose a default. */
export function supportedRunners(): string[] {
  return [...VENDORS.keys()];
}

/**
 * Claude Code's: `@path` anywhere in the text, but not in code. Only paths within the
 * repo are given: `@~/...` is the person's own, and they stay out.
 */
function claudeImports(text: string): string[] {
  const prose = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
  return [...prose.matchAll(/(?<=^|\s)@([^\s`]+)/g)].map((m) => m[1]!).filter((written) => !written.startsWith("~"));
}
