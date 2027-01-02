// Runs an agent with GitHub Copilot CLI, headless.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { fileCommandsSection, shellProblem } from "../file-commands.ts";
import { copilotStatus } from "./status.ts";
import { FILE_TOOLS, fileToolProblem } from "./file-tools.ts";
import { CLOSED, copilotTools, SEARCH, SHELL, type CopilotTools } from "./tools.ts";
import { minus, NOTHING, plus, readUsageFile, UsageLog, type Used } from "./usage.ts";
import { killTree, OWN_GROUP } from "../process.ts";
import { toolDetail } from "../tool-detail.ts";
import { commonInstructions } from "../prompt-parts.ts";
import type { RunEvent, Runner, RunRequest, RunResult, Tokens } from "../runner.ts";

export interface CopilotOptions {
  /** The program and any first arguments. Default: `copilot` on the PATH. Tests give a fake CLI. */
  command?: [program: string, ...args: string[]];
  /** Where the person's own Copilot keeps its files. Only the login's account and the proxy are taken from it. */
  configDir?: string;
  /** How long a model call's record may take to be in the session's log, before the run is stopped. */
  recordWaitMs?: number;
}

interface CopilotSession {
  id: string;
  /** Copilot's folder for this session alone. */
  home: string;
  /** So far: Copilot's usage file counts from a session's start. */
  used: Used;
}

/**
 * Each session has its own COPILOT_HOME, in a folder of this name. So the person's hooks,
 * MCP servers, saved approvals, allowed sites and skills can't widen an agent, a repo's
 * hooks and settings aren't trusted, and forgetting a session is deleting its folder.
 */
const HOME = "copilot-home";

const isUsed = (value: unknown): value is Used => Object.keys(NOTHING).every((key) => typeof (value as Used | null)?.[key as keyof Used] === "number");

/** It ends up in arguments and in a folder to delete, and may come from a saved file. */
const isSession = (value: unknown): value is CopilotSession => {
  const { id, home, used } = (value ?? {}) as Partial<CopilotSession>;
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String(id)) && typeof home === "string" && path.isAbsolute(home) && path.basename(home) === HOME && isUsed(used);
};

const sessionDir = ({ home, id }: Pick<CopilotSession, "home" | "id">) => path.join(home, "session-state", id);

export function copilotRunner({
  command,
  configDir = process.env["COPILOT_HOME"] ?? path.join(homedir(), ".copilot"),
  recordWaitMs = 10_000,
}: CopilotOptions = {}): Runner {
  return {
    limitsCost: true,

    async status() {
      const home = path.join(await mkdtemp(path.join(tmpdir(), TEMP)), HOME);
      try {
        await prepareHome(home, configDir);
        return await copilotStatus([...(command ?? findCopilot())], environment(home));
      } finally {
        await removeHome(home);
      }
    },

    async forget(session) {
      if (isSession(session) && existsSync(sessionDir(session))) await removeHome(session.home);
    },

    async run(request) {
      const { session: earlier, keepSession } = request;
      if (earlier !== undefined && !(isSession(earlier) && existsSync(sessionDir(earlier)))) {
        return { status: "failed", text: "", error: "that Copilot session isn't there any more", sessionLost: true, tokens: tokensOf(NOTHING, true), denied: [] };
      }
      const tools = copilotTools(request.agent.tools);
      const home = earlier?.home ?? path.join(request.filesDir ?? (await mkdtemp(path.join(tmpdir(), TEMP))), HOME);
      const session: CopilotSession = { id: earlier?.id ?? randomUUID(), home, used: earlier?.used ?? NOTHING };
      let kept = false;
      try {
        await prepareHome(home, configDir, tools.commands && { listed: tools.commands, root: request.cwd, scratch: request.scratchDir, files: tools.files === true });
        const input = promptFor(request, tools, earlier !== undefined);
        if (!earlier) {
          const instructions = instructionsFor(request, tools);
          request.onEvent?.({ type: "instructions", text: instructions });
          // For people to look at, as the instructions of other vendors' agents are.
          if (request.filesDir) await writeFile(path.join(request.filesDir, "instructions.md"), instructions);
        }
        const { used, heard, ...result } = await runCli([...(command ?? findCopilot())], argsFor(request, session, tools, earlier !== undefined), input, request, tools, session, recordWaitMs);
        kept = Boolean(keepSession) && existsSync(sessionDir(session));
        return {
          ...result,
          ...(kept && { session: { ...session, used } satisfies CopilotSession }),
          // Whatever it was, it's before the agent said anything, so a new session loses nothing.
          ...(earlier && result.status === "failed" && !heard && { sessionLost: true }),
        };
      } finally {
        if (!kept) await removeHome(home);
      }
    },
  };
}

const TEMP = "telos-run-";

async function removeHome(home: string): Promise<void> {
  // Windows may take a moment to let go of a program's files.
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const parent = path.dirname(home);
  if (path.basename(parent).startsWith(TEMP)) await rmdir(parent).catch(() => {});
}

/** What Copilot finds in its folder: settings of telos's own, and what it needs to reach GitHub as the person. */
async function prepareHome(home: string, configDir: string, commands?: { listed: string[]; root: string; scratch: string; files: boolean }): Promise<void> {
  await mkdir(home, { recursive: true });
  const { proxyUrl } = await readJson(path.join(configDir, "settings.json"));
  // Telos makes the commits, in the person's name.
  await writeFile(path.join(home, "settings.json"), JSON.stringify({ includeCoAuthoredBy: false, memory: false, ...(proxyUrl !== undefined && { proxyUrl }) }));

  // Which account is signed in. The token itself is in the system's keychain, and isn't copied if it's not.
  const config = path.join(home, "config.json");
  const account = Object.entries(await readJson(path.join(configDir, "config.json"))).filter(([key]) => /^(last_?)?logged_?in_?users?$/i.test(key));
  if (account.length > 0 && !existsSync(config)) await writeFile(config, JSON.stringify(Object.fromEntries(account)));

  const hooks = path.join(home, "hooks");
  await rm(hooks, { recursive: true, force: true });
  if (!commands) return;
  await mkdir(hooks);
  const listed = path.join(home, "commands.json");
  await writeFile(listed, JSON.stringify(commands));
  const parts = [process.execPath, path.join(import.meta.dirname, "hook.ts"), listed];
  const hook = {
    type: "command",
    matcher: ["powershell", "bash", ...FILE_TOOLS].join("|"),
    powershell: `& ${parts.map((part) => `'${part.replaceAll("'", "''")}'`).join(" ")}`,
    bash: parts.map((part) => `'${part.replaceAll("'", "'\\''")}'`).join(" "),
    // Copilot runs the command if this is ever reached, so it mustn't be.
    timeoutSec: 86_400,
  };
  await writeFile(path.join(hooks, "telos.json"), JSON.stringify({ version: 1, hooks: { preToolUse: [hook] } }));
}

/** {} if it isn't there or can't be read. Copilot puts comments at the top of its own. */
async function readJson(file: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse((await readFile(file, "utf8")).replace(/^\s*\/\/.*$/gm, ""));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function argsFor({ agent, skillsDir, scratchDir }: RunRequest, { id, home }: CopilotSession, tools: CopilotTools, reopen: boolean): string[] {
  return [
    "--output-format=json",
    `--usage-output-file=${path.join(home, "usage.json")}`,
    reopen ? `--resume=${id}` : `--session-id=${id}`,
    `--model=${agent.model}`,
    // The agent gets its tools and nothing else, and files only in the workspace.
    "--no-custom-instructions",
    ...(tools.available.includes(SEARCH) ? [] : ["--disable-builtin-mcps"]),
    "--no-ask-user",
    "--disallow-temp-dir",
    `--available-tools=${tools.available.join(",")}`,
    ...tools.allowed.map((rule) => `--allow-tool=${rule}`),
    ...(tools.sites === true ? ["--allow-all-urls"] : tools.sites.map((site) => `--allow-url=${site}`)),
    // Its skills' files: readable there, though nothing else outside the workspace is.
    ...(skillsDir ? [`--add-dir=${skillsDir}`] : []),
    // Without it, Copilot denies a command that names a folder outside the workspace, whatever `shell` allows.
    `--add-dir=${scratchDir}`,
  ];
}

/** The person's environment, without what would give an agent more than its tools. */
function environment(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, COPILOT_HOME: home, COPILOT_PLUGIN_DIR_ONLY: "true" };
  for (const name of ["COPILOT_ALLOW_ALL", "COPILOT_ASSISTED_APPROVAL", "COPILOT_SKILLS_DIRS", "COPILOT_CUSTOM_INSTRUCTIONS_DIRS"]) delete env[name];
  return env;
}

/** Copilot has no flag for these, so they start the session's first prompt, which it remembers. */
function instructionsFor(request: RunRequest, { commands, files }: CopilotTools): string {
  const shell =
    commands &&
    commands.length > 0 &&
    [
      `# Your shell\n\nIt runs only these commands, where \`*\` is anything:\n\n${commands.map((c) => `- \`${c}\``).join("\n")}`,
      ...(process.platform === "win32" ? ["If PowerShell won't run one because scripts are disabled, add `.cmd` to the program's name, such as `pnpm.cmd`."] : []),
    ].join("\n\n");
  return [...commonInstructions(request), shell, files && fileCommandsSection(SHELL, commands?.length === 0)].filter(Boolean).join("\n\n");
}

function promptFor(request: RunRequest, tools: CopilotTools, reopen: boolean): string {
  const { prompt, answerSchema } = request;
  // There's no flag for a schema. Asked for only the JSON, agents put all they have to say in it.
  const form = answerSchema && [
    "# Your final reply",
    "When you're done, your final reply must be only your answer: one line of JSON, not in a code block, with nothing before or after it. That line is all anyone sees, so put everything in it, as fully as it needs, with \\n for line breaks. It must match this JSON schema:",
    JSON.stringify(answerSchema),
  ];
  return [...(reopen ? [] : [instructionsFor(request, tools)]), prompt, ...(form ?? [])].filter(Boolean).join("\n\n");
}

/** npm installs `copilot` on Windows as a script for a shell. This runs what the script would, without one. */
function findCopilot(): string[] {
  if (process.platform !== "win32") return ["copilot"];
  for (const dir of (process.env["PATH"] ?? "").split(path.delimiter).filter(Boolean)) {
    if (existsSync(path.join(dir, "copilot.exe"))) return [path.join(dir, "copilot.exe")];
    const script = path.join(dir, "copilot.cmd");
    if (!existsSync(script)) continue;
    const file = /"%(?:~dp0|dp0%)\\?([^"%]+\.[cm]?js)"/i.exec(readFileSync(script, "utf8"))?.[1];
    if (file) return [process.execPath, path.join(dir, file)];
  }
  return ["copilot"];
}

/** `used`: the session's so far. `heard`: whether the agent said or did anything. */
type CliResult = RunResult & { used: Used; heard: boolean };

async function runCli(
  [program = "", ...first]: string[],
  args: string[],
  input: string,
  request: RunRequest,
  tools: CopilotTools,
  session: CopilotSession,
  recordWaitMs: number,
): Promise<CliResult> {
  const { signal, cwd, onEvent } = request;
  const reader = new OutputReader(request.answerSchema, tools, request);
  const logFile = path.join(sessionDir(session), "events.jsonl");
  const log = new UsageLog(logFile, await stat(logFile).then((s) => s.size, () => 0));
  const usageFile = path.join(session.home, "usage.json");
  await rm(usageFile, { force: true });
  const result = (status: RunResult["status"], used: Used, complete: boolean, error?: string): CliResult => ({
    status,
    text: reader.text,
    ...(status === "done" && reader.answer !== undefined && { answer: reader.answer }),
    ...(error && { error }),
    tokens: tokensOf(used, complete),
    ...((complete || used.nanoAiu > 0) && { costUsd: costOf(used) }),
    turns: reader.calls.length,
    denied: reader.denied(),
    used: plus(session.used, used),
    heard: reader.heard,
  });
  if (signal?.aborted) return result("stopped", NOTHING, true);

  const child = spawn(program, [...first, ...args], { ...OWN_GROUP, cwd, env: environment(session.home), stdio: "pipe" });
  const onAbort = () => killTree(child);
  signal?.addEventListener("abort", onAbort);

  /** Why the run can't go on, though Copilot would. */
  let problem: string | undefined;
  const stop = (why: string) => {
    if (problem) return;
    problem = why;
    killTree(child);
  };
  // Not by --max-ai-credits: it takes no less than 30 credits, and counts a reopened session from its start.
  let costLimit = false;
  const readLog = async () => {
    if (await log.read()) onEvent?.({ type: "tokens", tokens: tokensOf(log.used, false) });
    if (log.problem) stop(log.problem);
  };
  let reading = Promise.resolve();
  let idle = true;
  const timer = setInterval(() => {
    if (!idle) return;
    idle = false;
    reading = readLog()
      .then(() => {
        if (costLimit || request.maxCostUsd === undefined || costOf(log.used) < request.maxCostUsd) return;
        costLimit = true;
        killTree(child);
      })
      .finally(() => (idle = true));
    // The oldest call without a record.
    const since = reader.calls[log.calls];
    if (since !== undefined && performance.now() - since > recordWaitMs) {
      stop(`can't read what Copilot used, so its limits can't be kept: ${reader.saveError ?? `a model call isn't in ${logFile}`}`);
    }
  }, 100);

  try {
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr = (stderr + text).slice(-2000)));
    child.stdin.on("error", () => {}); // it exited before reading the prompt: its exit says why
    child.stdin.end(input);

    const exited = new Promise<string>((resolve) => {
      child.on("error", (err) => resolve(`couldn't start ${program}: ${err.message}`));
      child.on("close", (code) => resolve(`Copilot ended without a result (exit code ${code})${stderr ? `: ${stderr.trim()}` : ""}`));
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      for (const event of reader.read(line)) onEvent?.(event);
      if (reader.noSearch) stop("Copilot has no web_search here, which this agent's search needs. It's in Copilot's built-in GitHub server: an organization's policy can turn that off");
      if (reader.escaped) stop(`Copilot did something that the agent's tools don't allow: ${reader.escaped}`);
    });

    const ending = await exited;
    clearInterval(timer);
    await reading;
    await readLog();

    // It's killed when it's stopped, and then writes no file.
    const whole = await readUsageFile(usageFile);
    const used = whole ? minus(whole, session.used) : log.used;
    if (signal?.aborted) return result("stopped", used, whole !== undefined);
    if (problem) return result("failed", used, whole !== undefined, problem);
    // Unless it had just finished.
    if (costLimit && reader.exitCode !== 0) return { ...result("stopped", used, whole !== undefined), costLimit: true };
    if (reader.exitCode !== 0) return result("failed", used, whole !== undefined, reader.error ?? reader.saveError ?? ending);
    if (!whole && reader.calls.length > log.calls) return result("failed", used, false, `Copilot didn't say what the run used: there's no complete ${usageFile}`);
    return result("done", used, whole !== undefined);
  } finally {
    clearInterval(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

const costOf = ({ nanoAiu }: Used): number => nanoAiu / 1e11;

const tokensOf = ({ input, output, cacheRead, cacheWrite }: Used, complete: boolean): Tokens => ({ input, output, cacheRead, cacheWrite, complete });

/** The tools' inputs that say what they're used on. */
const DETAILS = ["command", "pattern", "url", "query", "path"];

/**
 * JSON as an agent meant it, where that's clear: with fullwidth commas and colons between
 * its values, or line breaks, tabs and single backslashes in its text. The text itself stays as it was.
 */
function repaired(json: string): string {
  return json.replace(/"(?:[^"\\]|\\[^])*"|[，：]/g, (part) => {
    if (part === "，") return ",";
    if (part === "：") return ":";
    return part
      .replace(/\\(["\\/bfnrt]|u[\da-fA-F]{4})?/g, (escape, known) => (known ? escape : "\\\\"))
      .replace(/[\n\r\t]/g, (c) => JSON.stringify(c).slice(1, -1));
  });
}

/** Reads the CLI's JSON output, a line at a time. */
class OutputReader {
  readonly #schema: z.ZodType | undefined;
  readonly #tools: CopilotTools;
  readonly #cwd: string;
  readonly #scratch: string;
  /** The agent's last message. */
  text = "";
  answer: unknown;
  /** From the last line. Missing: it never got there. */
  exitCode: number | undefined;
  error: string | undefined;
  /** Copilot couldn't write its log, perhaps for a moment: that alone doesn't fail a run. */
  saveError: string | undefined;
  /** Whether the agent said or did anything. */
  heard = false;
  /** When each model call ended, of those that worked: a failed one has no record. */
  readonly calls: number[] = [];
  /** A command or a change to a file that got through though it may not: then hook.ts didn't do its work. */
  escaped: string | undefined;
  /** The agent was to have it, and Copilot doesn't. */
  noSearch = false;
  /** Each tool call by its id. */
  readonly #called = new Map<string, { name: string; input: any }>();
  readonly #denied = new Set<string>();

  constructor(answerSchema: object | undefined, tools: CopilotTools, { cwd, scratchDir }: RunRequest) {
    this.#cwd = cwd;
    this.#scratch = scratchDir;
    this.#schema = answerSchema && z.fromJSONSchema(answerSchema as Parameters<typeof z.fromJSONSchema>[0]);
    this.#tools = tools;
  }

  read(line: string): RunEvent[] {
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      return []; // not ours, e.g. a warning
    }
    const data = event?.data ?? {};
    switch (event?.type) {
      case "assistant.message": {
        this.heard = true;
        const text = typeof data.content === "string" ? data.content.trim() : "";
        if (!text) return []; // it only called tools
        this.text = text;
        const { answer, before } = this.#answerIn(text);
        this.answer = answer;
        // The caller gets the answer as `answer`, so it isn't shown.
        const shown = answer === undefined ? text : before;
        return shown ? [{ type: "text", text: shown }] : [];
      }
      case "tool.execution_start": {
        this.heard = true;
        this.#called.set(String(data.toolCallId), { name: String(data.toolName), input: data.arguments });
        const detail = toolDetail(data.arguments, DETAILS, this.#cwd);
        return [{ type: "tool", id: String(data.toolCallId), name: String(data.toolName), input: data.arguments, ...(detail !== undefined && { detail }) }];
      }
      case "tool.execution_complete": {
        const call = this.#called.get(String(data.toolCallId));
        if (call && data.error?.code === "denied") this.#denied.add(call.name);
        const { commands, files } = this.#tools;
        const rules = { shell: SHELL, root: this.#cwd, scratch: this.#scratch, cwd: this.#cwd, closed: CLOSED, ran: true };
        if (call && commands && data.success) {
          if (typeof call.input?.command === "string" && shellProblem(call.input.command, commands, files ? rules : undefined)) this.escaped ??= call.input.command;
          else if (FILE_TOOLS.includes(call.name) && fileToolProblem(call.name, call.input, rules)) this.escaped ??= call.name;
        }
        const text = String(data.result?.content ?? data.error?.message ?? "");
        // Copilot counts a command that failed as a tool that worked.
        return [{ type: "tool_result", id: String(data.toolCallId), ok: data.success === true && !data.shellExecution?.exitCode, text }];
      }
      case "model.call_finished":
        if (data.outcome === "success") this.calls.push(performance.now());
        return [];
      case "session.info":
        // It says so of each tool it doesn't have, and some are only there for other models.
        if (String(data.message).startsWith("Unknown tool name") && String(data.message).includes(`"${SEARCH}"`)) this.noSearch = true;
        return [];
      case "session.error":
        if (data.errorType === "persistence") this.saveError = String(data.message);
        else this.error = String(data.message);
        return [];
      case "result":
        this.exitCode = Number(event.exitCode);
        return [];
      default:
        return [];
    }
  }

  /** Tools the agent tried that were denied, or that it doesn't have. */
  denied(): string[] {
    const missing = [...this.#called.values()].map((call) => call.name).filter((name) => !this.#tools.available.includes(name));
    return [...new Set([...this.#denied, ...missing])];
  }

  /** The last line, or the whole text if it's in several lines after all. */
  #answerIn(text: string): { answer?: unknown; before: string } {
    if (!this.#schema) return { before: text };
    const plain = text.replace(/\n?```\s*$/, "").trimEnd();
    const line = plain.lastIndexOf("\n") + 1;
    const start = plain.indexOf("{");
    for (const json of [(text: string) => text, repaired]) {
      for (const from of [line, start]) {
        try {
          const parsed = this.#schema.safeParse(JSON.parse(json(plain.slice(from))));
          if (parsed.success) return { answer: parsed.data, before: plain.slice(0, from).replace(/```\w*\s*$/, "").trim() };
        } catch {
          // not JSON from there
        }
      }
    }
    return { before: text };
  }
}
