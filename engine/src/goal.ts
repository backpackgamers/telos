// A goal as the engine sees it, whatever apiVersion its file was written in.
// Defaults are already filled in, so nothing after the parser has to know them.

export interface Goal {
  name: string;
  objective: string;
  /** Files every agent run gets, e.g. house rules. As written, like the workspace's path. */
  instructionFiles: string[];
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
} & (
  | { isolation: "none" }
  /** Without `base`, the branch must already exist. */
  | { isolation: "worktree"; branch: string; base?: string }
);

export type Agent = InlineAgent | FileAgent;

/** Defined in the goal. */
export interface InlineAgent {
  source: "goal";
  runner: string;
  model: string;
  tools: Tools;
  skills: string[];
  instructions: string;
}

/** Still to be found: in a vendor's agents folder in the repo, or in a plugin. */
export interface FileAgent {
  source: "file";
  /** Missing: the vendor whose folder has it. */
  runner?: string;
  /** Its name in the repo, or `<plugin>:<name>`. */
  use: string;
  /** Only for what the agent's own file leaves out. */
  model?: string;
  tools?: Tools;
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
