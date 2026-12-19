// Where each vendor keeps skills in a repo, and what its runner can enforce. Adding a
// vendor starts with a row in VENDORS: see docs/other-vendors.md.
import { claudeTools } from "./claude-tools.ts";
import type { Tools } from "./goal.ts";

export interface Vendor {
  /** From the workspace's root. Holds `<name>/SKILL.md`. */
  skillsDir: string;
  /** Throws an Error with a readable message if the runner couldn't enforce them. */
  checkTools(tools: Tools): void;
  /** Whether they let the agent read files: it needs to, to use its skills. Only for tools `checkTools` accepts. */
  readsFiles(tools: Tools): boolean;
}

/** A --- block, then the text. Every vendor's SKILL.md has one. */
export const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

/** Where any vendor's agents may find a repo's skills, beside its own folder. Codex, Copilot and others read it. */
export const SHARED_SKILLS_DIR = ".agents/skills";

export const VENDORS = new Map<string, Vendor>([
  [
    "claude-code",
    {
      skillsDir: ".claude/skills",
      checkTools: claudeTools,
      readsFiles: (tools) => claudeTools(tools).available.includes("Read"),
    },
  ],
]);

/** The runners telos can use, e.g. to choose a default. */
export function supportedRunners(): string[] {
  return [...VENDORS.keys()];
}
