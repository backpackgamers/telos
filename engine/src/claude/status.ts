// Whether Claude Code can run agents here, from `claude auth status`, and its models, asked
// for as its SDK does. It calls no model.
import { askProgram } from "../process.ts";
import type { RunnerStatus } from "../runner.ts";

export async function claudeStatus(command: string[]): Promise<RunnerStatus> {
  const [auth, versioned, models] = await Promise.all([askProgram([...command, "auth", "status"]), askProgram([...command, "--version"]), modelsOf(command)]);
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
  return { state: "ready", ...account, ...(models && { models, moreModels: true }) };
}

/** The names it offers: short ones, such as `opus`, and full ones. It takes others too, such as older models'. */
async function modelsOf(command: string[]): Promise<string[] | undefined> {
  const flags = ["-p", "--input-format=stream-json", "--output-format=stream-json", "--verbose", "--no-session-persistence", "--restricted", "--strict-mcp-config", "--tools="];
  const input = `${JSON.stringify({ type: "control_request", request_id: "1", request: { subtype: "initialize" } })}\n`;
  const { output } = await askProgram([...command, ...flags], { input, until: (output) => modelsIn(output) !== undefined });
  return modelsIn(output);
}

function modelsIn(output: string): string[] | undefined {
  for (const line of output.split("\n")) {
    try {
      const message = JSON.parse(line) as { type?: string; response?: { response?: { models?: { value: string; resolvedModel?: string }[] } } };
      const models = message.type === "control_response" ? message.response?.response?.models : undefined;
      if (models) return [...new Set([...models.map((m) => m.value), ...models.flatMap((m) => m.resolvedModel ?? [])])];
    } catch {
      // not JSON, or not all of it yet
    }
  }
  return undefined;
}
