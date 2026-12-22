// A goal as the engine sees it, whatever apiVersion its file was written in.
// Defaults are already filled in, so nothing after the parser has to know them.

export interface Goal {
  name: string;
  objective: string;
  /** For every agent run, e.g. house rules, in order. Text, or a file's path. */
  instructions: string[];
  /** Plugin folders. As written, like the workspace's path. */
  plugins: string[];
  workspace: Workspace;
  /** Every agent the steps and reviews use, by the name they use. */
  agents: Record<string, Agent>;
  steps: Step[];
  guardrails: Guardrails;
}

export type Workspace = {
  /** As written: may be relative to the goal file's folder. Missing: the caller has to give one. */
  path?: string;
  setup?: string;
  /** Whether agents get the repo's AGENTS.md, and their vendor's file, such as CLAUDE.md. Missing: they do. */
  repoInstructions?: boolean;
} & (
  | { isolation: "none" }
  /** Without `base`, the branch must already exist. */
  | { isolation: "worktree"; branch: string; base?: string }
);

/** Defined in the goal: agents aren't looked up in a vendor's folders, so they stay neutral. */
export interface Agent {
  /** Who it is, such as the agent file it came from. Steps name it by its key, its role. */
  name?: string;
  runner: string;
  model: string;
  tools: Tools;
  /** Loaded in full when it starts. */
  skills: string[];
  /** Its own, in order, as the goal's are: who it is and how it works. */
  instructions: string[];
}

/** What an agent may use. For shell and fetch: true is anything, a list is only those commands or sites. */
export interface Tools {
  read: boolean;
  edit: boolean;
  shell: boolean | string[];
  /** Search the web. */
  search: boolean;
  /** Read pages on the web. */
  fetch: boolean | string[];
  /** Be told of the repo's skills, and open one when it applies. Needs read. */
  skills: boolean;
}

/** One loop: the agent works, then the gates judge in order, for up to `guardrails.maxRounds` rounds. */
export interface Step {
  id: string;
  agent: string;
  prompt: string;
  gates: Gate[];
}

export type Gate =
  | { type: "check"; command: string }
  | { type: "review"; agent: string; prompt: string }
  | { type: "approval" };

/** Limits for the whole goal, except for rounds. */
export interface Guardrails {
  /** For each step. */
  maxRounds: number;
  maxTokens: number;
  maxMinutes: number;
}
