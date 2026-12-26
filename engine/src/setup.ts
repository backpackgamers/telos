// Whether this computer can run goals: git, and each vendor's CLI. Nothing here uses tokens.
import { gitSetup, type GitSetup } from "@telos/git";
import { claudeRunner } from "./claude/runner.ts";
import { copilotRunner } from "./copilot/runner.ts";
import { homedir } from "node:os";
import type { ResolvedGoal } from "./resolve-goal.ts";
import type { Runner, RunnerStatus } from "./runner.ts";

/** With the real CLIs. */
export const builtInRunners = (): Record<string, Runner> => ({ "claude-code": claudeRunner(), copilot: copilotRunner() });

export interface Setup {
  git: GitSetup;
  /** By the name agents use. */
  runners: Record<string, RunnerStatus>;
  /** Git and at least one vendor are ready. */
  ok: boolean;
}

export async function checkSetup(runners: Record<string, Runner> = builtInRunners()): Promise<Setup> {
  const [git, ...statuses] = await Promise.all([gitSetup(homedir()), ...Object.values(runners).map(statusOf)]);
  return {
    git,
    runners: Object.fromEntries(Object.keys(runners).map((name, i) => [name, statuses[i]!])),
    ok: git.state === "ready" && statuses.some((status) => status.state === "ready"),
  };
}

/**
 * Whether the goal can start here. `problems` are why not: what git, and the vendors its
 * agents run on, are missing. What a vendor couldn't tell is no reason. `warnings` don't stop it.
 */
export async function checkStart(goal: ResolvedGoal, runners: Record<string, Runner> = builtInRunners()): Promise<{ problems: string[]; warnings: string[] }> {
  const agents = Object.entries(goal.agents);
  const used = [...new Set(agents.map(([, agent]) => agent.runner))].filter((name) => Object.hasOwn(runners, name));
  // Without a worktree, nothing is committed.
  const [git, ...statuses] = await Promise.all([
    goal.workspace.isolation === "worktree" ? gitSetup(goal.workspace.path) : undefined,
    ...used.map((name) => statusOf(runners[name]!)),
  ]);
  const problems = git && git.state !== "ready" ? [git.problem] : [];
  const warnings: string[] = [];
  if (goal.guardrails.maxCostUsd !== undefined) {
    for (const name of used) if (!runners[name]!.limitsCost) problems.push(`${name} can't limit cost, so leave out maxCostUsd: maxTokens works with every vendor`);
  }
  used.forEach((name, i) => {
    const { state, problem, models, moreModels, account } = statuses[i]!;
    if (state !== "ready") return void (state !== "unknown" && problems.push(problem ?? `${name} isn't ready`));
    if (!models) return;
    for (const [key, { runner, model }] of agents) {
      if (runner !== name || models.includes(model)) continue;
      if (moreModels) warnings.push(`agents.${key}: "${model}" isn't one of the models ${name} lists. It may still work, but check its spelling`);
      else problems.push(`agents.${key}: ${name} doesn't have the model "${model}"${account ? ` for ${account}` : ""}. It has ${models.join(", ")}`);
    }
  });
  return { problems, warnings };
}

async function statusOf(runner: Runner): Promise<RunnerStatus> {
  try {
    return (await runner.status?.()) ?? { state: "unknown", problem: "it can't be checked" };
  } catch (err) {
    return { state: "unknown", problem: `couldn't check it: ${err instanceof Error ? err.message : String(err)}` };
  }
}
