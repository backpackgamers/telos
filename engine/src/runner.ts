// What every vendor's runner does: run one agent once, and say how it went.
// Steps, gates and limits are runGoal's job, so a runner knows nothing of them.
import path from "node:path";
import type { ResolvedAgent, ResolvedSkill } from "./resolve-goal.ts";
import { FRONTMATTER } from "./agent-file.ts";

export interface Runner {
  run(request: RunRequest): Promise<RunResult>;
  /** Deletes a session that was kept. For vendors that can reopen one. */
  forget?(session: unknown): Promise<void>;
  /** It keeps to a request's `maxCostUsd`. Without this, a goal that limits cost is refused. */
  limitsCost?: true;
  /** Whether it can run agents on this computer, without calling a model. For vendors that can say. */
  status?(): Promise<RunnerStatus>;
}

export interface RunnerStatus {
  /** The first of these that's wrong. `unknown`: it couldn't be found out, so it may work. */
  state: "not_installed" | "signed_out" | "no_plan" | "unknown" | "ready";
  /** What's wrong and how to fix it, for a person. Missing if it's ready. */
  problem?: string;
  version?: string;
  /** Who it's signed in as. */
  account?: string;
  /** As people know it, such as `pro`. */
  plan?: string;
  /** The ones the account can use, as agents name them, if the vendor says. */
  models?: string[];
  /** Others may work too: `models` isn't all of them. */
  moreModels?: boolean;
}

export interface RunRequest {
  agent: ResolvedAgent;
  /** Added to the agent's own: the repo's, then the goal's. */
  instructions: string[];
  prompt: string;
  /** The folder to work in. Absolute. */
  cwd: string;
  /**
   * A copy of each of the agent's skills, offered ones too, in `skillFolder(name)` here, for it to read.
   * Absolute, and outside `cwd`. Missing if it has none. A runner that can't let the
   * agent read it must refuse to run an agent with skills.
   */
  skillsDir?: string;
  /**
   * A folder outside `cwd` that all the goal's agents share, for what isn't part of the work,
   * such as notes or a clone of another repo. Absolute. The runner lets the agent's tools
   * use it as they can the workspace, and tells the agent of it.
   */
  scratchDir: string;
  /**
   * A folder for the runner's own files for this run, such as the agent's
   * instructions, kept for people to look at. `skillsDir` may be in it; nothing
   * else in it is for the agent. Missing: the runner uses a temporary one, and deletes it.
   */
  filesDir?: string;
  /** A JSON schema the agent has to answer in, e.g. a review's verdict. */
  answerSchema?: object;
  /** Keep the session, so it can be reopened: its result then has `session`. */
  keepSession?: boolean;
  /** Reopen this one, from an earlier result: the agent remembers it, and `prompt` is its next message. */
  session?: unknown;
  /** Stop the run once this run alone has cost this much, which is known after each model call. Only given if the runner has `limitsCost`. */
  maxCostUsd?: number;
  /** Stops the run, and everything it started. */
  signal?: AbortSignal;
  onEvent?: (event: RunEvent) => void;
}

/** What the agent is doing, for showing to a person. */
export type RunEvent =
  /** What it's told besides the prompt: its own instructions, the repo's, the goal's, and its skills. Once, when its session starts. */
  | { type: "instructions"; text: string }
  | { type: "text"; text: string }
  /** `detail` is what it's used on, for showing: a file, from `cwd` if it's in there, a command or a search. Missing if there's nothing to say. */
  | { type: "tool"; id: string; name: string; input: unknown; detail?: string }
  /** `id` is of the tool call it's from: several can be going at once. */
  | { type: "tool_result"; id: string; ok: boolean; text: string }
  /** All of the run's tokens so far. Can be low until the run ends. */
  | { type: "tokens"; tokens: Tokens };

export interface RunResult {
  /** `failed` covers everything but the agent finishing: a crash, an API error. */
  status: "done" | "failed" | "stopped";
  /** The agent's last message. */
  text: string;
  /** Matches `answerSchema`, if that was given. Missing if the agent finished without giving one. */
  answer?: unknown;
  /** Why it failed. */
  error?: string;
  /** What `forget` and the next request need. It's the vendor's own, as plain JSON. Missing if the vendor can't reopen sessions. */
  session?: unknown;
  /** It failed because the session to reopen couldn't be: nothing was done yet. */
  sessionLost?: boolean;
  tokens: Tokens;
  /** An estimate, if the vendor gives one. */
  costUsd?: number;
  /** It was stopped because it reached `maxCostUsd`. */
  costLimit?: true;
  /** How many times the model was called, if the vendor says. */
  turns?: number;
  /** Tools the agent tried to use and wasn't allowed to. */
  denied: string[];
}

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** False: the run ended early, so these are what was seen until then, and may be low. */
  complete: boolean;
}

/** Where a skill's copy is in `RunRequest.skillsDir`: `backend:api-style` is in backend/api-style. */
export function skillFolder(name: string): string {
  return name.replaceAll(":", "/");
}

/** What every runner tells an agent about the scratch folder. */
export function scratchSection(scratchDir: string): string {
  return `# The scratch folder\n\nDo your work in the project, the folder you start in. Only for what isn't part of the work, such as notes or a clone of another repo, there's a folder outside it:\n\n${scratchDir}\n\nWhat you can do there depends on your tools. Every agent on this goal shares it, so what's there may be from earlier, and out of date. It's deleted later: what has to last goes in the project.`;
}

/**
 * What every runner tells an agent about its skills. The ones it lists are given in
 * full; of the ones it's offered, what each is for and where its SKILL.md is, to read
 * when one applies. Empty when it has none.
 */
export function skillsSection({ skills, offeredSkills }: Pick<ResolvedAgent, "skills" | "offeredSkills">, skillsDir: string | undefined): string {
  if (!skillsDir) return "";
  const folder = (s: ResolvedSkill) => path.join(skillsDir, skillFolder(s.name));
  const sections: string[] = [];
  if (skills.length > 0) {
    const given = skills.map((s) => {
      const content = s.files["SKILL.md"]!.toString("utf8");
      const body = (FRONTMATTER.exec(content)?.[2] ?? content).trim();
      const others = Object.keys(s.files).some((file) => file !== "SKILL.md") ? `\n\nIts other files are in ${folder(s)}.` : "";
      return `## ${s.name}\n\n${body}${others}`;
    });
    sections.push("# Your skills", "Follow these skills where they apply.", ...given);
  }
  if (offeredSkills.length > 0) {
    const list = offeredSkills.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, " ")}\n  ${path.join(folder(s), "SKILL.md")}`);
    sections.push(
      "# Skills you can use",
      "These skills may help with this task. When one applies, read its SKILL.md first and follow it. A skill's other files are in the same folder.",
      list.join("\n"),
    );
  }
  return sections.join("\n\n");
}
