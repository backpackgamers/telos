// Whether Claude Code can run agents here, from `claude auth status`. It calls no model.
import { askProgram } from "./process.ts";
import type { RunnerStatus } from "./runner.ts";

export async function claudeStatus(command: string[]): Promise<RunnerStatus> {
  const [auth, versioned] = await Promise.all([askProgram([...command, "auth", "status"]), askProgram([...command, "--version"])]);
  if (!auth.started) return { state: "not_installed", problem: "Claude Code isn't installed, or claude isn't on the PATH" };
  const version = /\d+\.\d+\.\d+/.exec(versioned.output)?.[0];
  const known = { ...(version && { version }) };

  let status: Record<string, unknown>;
  try {
    status = JSON.parse(auth.output) as Record<string, unknown>;
  } catch {
    return { state: "unknown", ...known, problem: "Claude Code didn't say whether it's signed in" };
  }
  const { loggedIn, email, subscriptionType: plan, apiProvider } = status;
  if (loggedIn !== true) {
    // Through a cloud provider, the login is that provider's.
    if (loggedIn !== false || (apiProvider !== undefined && apiProvider !== "firstParty")) return { state: "unknown", ...known, problem: "Claude Code didn't say whether it's signed in" };
    return { state: "signed_out", ...known, problem: "Claude Code isn't signed in: run claude auth login" };
  }
  const account = { ...known, ...(typeof email === "string" && { account: email }), ...(typeof plan === "string" && { plan }) };
  if (plan === "free") return { state: "no_plan", ...account, problem: "Claude's free plan doesn't include Claude Code" };
  return { state: "ready", ...account };
}
