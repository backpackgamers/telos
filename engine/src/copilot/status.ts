// Whether Copilot can run agents here. It has no command that says, so this asks as its SDK
// does: JSON-RPC with the CLI, over stdin and stdout. It calls no model.
import { askProgram } from "../process.ts";
import type { RunnerStatus } from "../runner.ts";

const QUESTIONS = ["status.get", "auth.getStatus", "account.getCurrentAuth", "models.list"] as const;

type Answer = { result?: Record<string, any>; error?: { message?: string } };

/** Copilot's plans as people know them, by its own names: as VS Code's chatEntitlementService.ts has them. */
const PLANS: Record<string, string> = { individual: "pro", individual_pro: "pro+", individual_max: "max", individual_edu: "student" };
/** These say more than the plan's name: such an account can be "individual" too. */
const SKUS: Record<string, string> = { free_limited_copilot: "free", free_educational_quota: "student" };

/** `env`: as agents get, with a Copilot folder like theirs, so it says whether they can sign in. */
export async function copilotStatus(command: string[], env: NodeJS.ProcessEnv): Promise<RunnerStatus> {
  const input = QUESTIONS.map((method, id) => {
    const message = JSON.stringify({ jsonrpc: "2.0", id, method, params: {} });
    return `Content-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`;
  }).join("");
  const { started, output } = await askProgram([...command, "--headless", "--stdio", "--no-auto-update"], {
    env,
    input,
    until: (output) => answersIn(output).size === QUESTIONS.length,
  });
  if (!started) return { state: "not_installed", problem: "GitHub Copilot CLI isn't installed, or copilot isn't on the PATH" };

  const answers = answersIn(output);
  const [cli, auth, current, listed] = QUESTIONS.map((_, id) => answers.get(id));
  const version = cli?.result?.["version"];
  const known = { ...(typeof version === "string" && { version }) };
  const signedIn = auth?.result?.["isAuthenticated"];
  if (typeof signedIn !== "boolean") return { state: "unknown", ...known, problem: "Copilot didn't say whether it's signed in" };
  if (!signedIn) {
    return { state: "signed_out", ...known, problem: "Copilot isn't signed in: run copilot login. If copilot works by itself, its login is in a plain file, which telos doesn't copy: set COPILOT_GITHUB_TOKEN" };
  }

  const user = current?.result?.["authInfo"]?.["copilotUser"];
  const login = auth?.result?.["login"];
  const sku = user?.["access_type_sku"];
  const named = user?.["copilot_plan"];
  const plan = sku === "no_access" ? undefined : (SKUS[sku] ?? PLANS[named] ?? named);
  const account = { ...known, ...(typeof login === "string" && { account: login }), ...(typeof plan === "string" && { plan }) };
  const found = listed?.result?.["models"];
  if (sku === "no_access" || user?.["chat_enabled"] === false || (Array.isArray(found) && found.length === 0)) {
    return { state: "no_plan", ...account, problem: `${account.account ?? "the account"} has no plan that includes Copilot` };
  }
  if (!Array.isArray(found)) return { state: "unknown", ...account, problem: `Copilot is signed in, but didn't list its models: ${listed?.error?.message ?? "no answer"}` };
  // Some have to be turned on, in Copilot's settings on GitHub.
  const models = found.filter((model) => model?.["policy"]?.["state"] !== "disabled").map((model) => String(model?.["id"]));
  return { state: "ready", ...account, models };
}

/** What it answered so far, by the question's id. */
function answersIn(output: string): Map<number, Answer> {
  const answers = new Map<number, Answer>();
  for (const part of output.split(/Content-Length: \d+\r\n(?:[^\r\n]+\r\n)*\r\n/)) {
    try {
      const message = JSON.parse(part) as Answer & { id?: unknown; method?: unknown };
      if (typeof message.id === "number" && message.method === undefined) answers.set(message.id, message);
    } catch {
      // not all of it yet
    }
  }
  return answers;
}
