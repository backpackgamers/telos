// Runs an agent with the Claude Code CLI, headless.
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { claudeStatus } from "./status.ts";
import { claudeTools, type ClaudeTools } from "./tools.ts";
import { fileCommandsSection } from "../file-commands.ts";
import { killTree, OWN_GROUP } from "../process.ts";
import { toolDetail } from "../tool-detail.ts";
import { scratchSection, skillsSection, type RunEvent, type Runner, type RunRequest, type RunResult, type Tokens } from "../runner.ts";

export interface ClaudeOptions {
  /** The program and any first arguments. Tests give a fake CLI. */
  command?: [program: string, ...args: string[]];
  /** Where Claude Code keeps its sessions. Default: where it does by itself. */
  configDir?: string;
}

interface ClaudeSession {
  id: string;
  /** So far: Claude Code reports a reopened session's cost from its start. */
  costUsd: number;
}

/** It ends up in an argument and a file name, and may come from a saved file. */
const isSession = (value: unknown): value is ClaudeSession =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String((value as ClaudeSession | null)?.id)) && typeof (value as ClaudeSession).costUsd === "number";

export function claudeRunner({
  command = ["claude"],
  configDir = process.env["CLAUDE_CONFIG_DIR"] ?? path.join(homedir(), ".claude"),
}: ClaudeOptions = {}): Runner {
  return {
    limitsCost: true,
    status: () => claudeStatus(command),

    async forget(session) {
      if (!isSession(session)) return;
      const projects = path.join(configDir, "projects");
      // Its folder is named after the one it ran in, in Claude Code's own way: look in all of them.
      for (const name of await readdir(projects).catch(() => [])) {
        const folder = path.join(projects, name);
        const files = (await readdir(folder).catch(() => [])).filter((f) => f === `${session.id}.jsonl` || f === session.id);
        if (files.length === 0) continue;
        for (const file of files) await rm(path.join(folder, file), { recursive: true, force: true });
        await rmdir(folder).catch(() => {}); // only if nothing else is in it
      }
    },

    async run(request) {
      const { session } = request;
      if (session !== undefined && !isSession(session)) {
        const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, complete: true };
        return { status: "failed", text: "", error: "that isn't a Claude Code session", sessionLost: true, tokens, denied: [] };
      }
      const tools = claudeTools(request.agent.tools);
      // In a file, since Windows limits how long a command can be.
      const folder = request.filesDir ?? (await mkdtemp(path.join(tmpdir(), "telos-run-")));
      try {
        const instructionsFile = path.join(folder, "instructions.md");
        const instructions = instructionsFor(request, tools);
        await writeFile(instructionsFile, instructions);
        if (!session) request.onEvent?.({ type: "instructions", text: instructions });
        const args = [
          "-p",
          "--output-format=stream-json",
          "--verbose",
          ...(request.keepSession ? [] : ["--no-session-persistence"]),
          ...(session ? [`--resume=${session.id}`] : []),
          `--model=${request.agent.model}`,
          `--append-system-prompt-file=${instructionsFile}`,
          // The agent gets its tools and nothing else. Restricted: no settings files,
          // whose rules and hooks could widen it, and files only in the workspace.
          "--restricted",
          "--strict-mcp-config",
          "--disable-slash-commands",
          "--permission-mode=manual",
          "--permission-prompts=none",
          `--tools=${tools.available.join(",")}`,
          ...(tools.sites || tools.files ? [`--settings=${JSON.stringify(hooksFor(tools, request))}`] : []),
          // A reopened session's earlier cost doesn't count towards it, though it's in the cost reported.
          ...(request.maxCostUsd !== undefined ? [`--max-budget-usd=${request.maxCostUsd}`] : []),
          ...(request.answerSchema ? [`--json-schema=${JSON.stringify(request.answerSchema)}`] : []),
          // Its skills' files: readable there, though nothing else outside the workspace is.
          ...(request.skillsDir ? [`--add-dir=${request.skillsDir}`] : []),
          `--add-dir=${request.scratchDir}`,
          // Takes every argument after it, so it goes last.
          ...(tools.allowed.length > 0 ? ["--allowedTools", ...tools.allowed] : []),
        ];
        const { total, heard, id, ...result } = await runCli([...command, ...args], request, tools.available);
        return {
          ...result,
          ...(total !== undefined && { costUsd: Math.max(0, total - (session?.costUsd ?? 0)) }),
          ...(request.keepSession && id && { session: { id, costUsd: total ?? session?.costUsd ?? 0 } satisfies ClaudeSession }),
          // Whatever it was, it's before the agent said anything, so a new session loses nothing.
          ...(session && result.status === "failed" && !heard && { sessionLost: true }),
        };
      } finally {
        if (!request.filesDir) await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

/** See web-hook.ts and shell-hook.ts. Claude Code runs them in a shell, where "\\" isn't safe. */
function hooksFor({ sites, files }: ClaudeTools, { cwd, scratchDir }: RunRequest): object {
  const hook = (matcher: string, file: string, args: string[]) => ({
    matcher,
    hooks: [{ type: "command", command: [process.execPath, path.join(import.meta.dirname, file), ...args].map((s) => `"${s.replaceAll("\\", "/")}"`).join(" ") }],
  });
  // Commands can have anything in them, so they go as letters and digits.
  const shell = files && Buffer.from(JSON.stringify({ root: cwd, scratch: scratchDir, listed: files })).toString("base64url");
  return { hooks: { PreToolUse: [...(sites ? [hook("WebFetch", "web-hook.ts", sites)] : []), ...(shell ? [hook("Bash", "shell-hook.ts", [shell])] : [])] } };
}

function instructionsFor({ agent, instructions, skillsDir, scratchDir }: RunRequest, { files }: ClaudeTools): string {
  return [agent.instructions, ...instructions, skillsSection(agent, skillsDir), scratchSection(scratchDir), files && fileCommandsSection("bash", files.length === 0)].filter(Boolean).join("\n\n");
}

/** `total`: the session's cost. `heard`: whether the agent said or did anything. */
type CliResult = RunResult & { total?: number; heard: boolean; id?: string };

async function runCli([program = "", ...args]: string[], request: RunRequest, available: string[]): Promise<CliResult> {
  const { signal, cwd, prompt, onEvent } = request;
  const reader = new OutputReader(cwd);
  // The CLI reports only tools it has: trying one that's off is an unknown tool to it.
  const missing = () => [...reader.tried].filter((name) => !available.includes(name) && name !== ANSWER_TOOL);
  const seen = () => ({ heard: reader.heard, ...(reader.sessionId && { id: reader.sessionId }), tokens: reader.tokens(), denied: missing() });
  const stopped = (): CliResult => ({ status: "stopped", text: "", ...seen() });
  if (signal?.aborted) return stopped();

  const child = spawn(program, args, { ...OWN_GROUP, cwd, stdio: "pipe" });
  const onAbort = () => killTree(child);
  signal?.addEventListener("abort", onAbort);
  try {
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr = (stderr + text).slice(-2000)));
    child.stdin.on("error", () => {}); // it exited before reading the prompt: its exit says why
    child.stdin.end(prompt);

    const exited = new Promise<string>((resolve) => {
      child.on("error", (err) => resolve(`couldn't start ${program}: ${err.message}`));
      child.on("close", (code) => resolve(`Claude Code ended without a result (exit code ${code})${stderr ? `: ${stderr.trim()}` : ""}`));
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      for (const event of reader.read(line)) onEvent?.(event);
    });

    const ending = await exited;
    if (reader.result) return { ...seen(), ...finish(reader.result, reader.tokens(), request, missing()) };
    return signal?.aborted ? stopped() : { status: "failed", text: "", error: ending, ...seen() };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** The tools' inputs that say what they're used on. */
const DETAILS = ["command", "file_path", "notebook_path", "pattern", "url", "query"];

/** What the CLI gives the agent to answer in `answerSchema`. */
const ANSWER_TOOL = "StructuredOutput";

function finish(result: any, tokens: Tokens, request: RunRequest, missing: string[]): RunResult & { total?: number } {
  const text = typeof result.result === "string" ? result.result : "";
  const denials: any[] = Array.isArray(result.permission_denials) ? result.permission_denials : [];
  const denied = [...new Set([...denials.map((d) => String(d.tool_name)), ...missing])];
  const used = {
    tokens,
    ...(typeof result.total_cost_usd === "number" && { total: result.total_cost_usd }),
    ...(typeof result.num_turns === "number" && { turns: result.num_turns }),
    denied,
  };
  if (result.subtype === "error_max_budget_usd") return { status: "stopped", text, costLimit: true, ...used };
  if (result.subtype !== "success" || result.is_error) {
    const errors = Array.isArray(result.errors) ? result.errors.join("; ") : "";
    return { status: "failed", text, error: errors || text || String(result.subtype), ...used };
  }
  const answer: unknown = result.structured_output;
  return { status: "done", text, ...(request.answerSchema && answer !== undefined && { answer }), ...used };
}

/** Reads the CLI's stream-json output, a line at a time. */
class OutputReader {
  /** The last message, once it's there. */
  result: any;
  sessionId: string | undefined;
  /** Whether the agent said or did anything. */
  heard = false;
  /** The tools the agent called, whether or not it could. */
  readonly tried = new Set<string>();
  /** Its calls of ANSWER_TOOL. The caller gets that as `answer`, so it isn't shown. */
  readonly #answers = new Set<string>();
  /** Each message's usage by its id: a message can come in several lines. */
  #usage = new Map<string, any>();
  readonly #cwd: string;

  constructor(cwd: string) {
    this.#cwd = cwd;
  }

  read(line: string): RunEvent[] {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return []; // not ours, e.g. a warning
    }
    if (typeof message?.session_id === "string") this.sessionId = message.session_id;
    if (message?.type === "assistant") this.heard = true;
    if (message?.type === "result") this.result = message;
    if (message?.type !== "assistant" && message?.type !== "user") return [];
    if (message.message?.usage) this.#usage.set(message.message.id, message.message.usage);

    const content: any[] = Array.isArray(message.message?.content) ? message.message.content : [];
    for (const block of content) {
      if (block.type !== "tool_use") continue;
      this.tried.add(block.name);
      if (block.name === ANSWER_TOOL) this.#answers.add(block.id);
    }
    const events = content.flatMap((block): RunEvent[] => {
      if (this.#answers.has(block.id) || this.#answers.has(block.tool_use_id)) return [];
      if (block.type === "text" && message.type === "assistant") return [{ type: "text", text: block.text }];
      if (block.type === "tool_use") {
        const detail = toolDetail(block.input, DETAILS, this.#cwd);
        return [{ type: "tool", id: String(block.id), name: block.name, input: block.input, ...(detail !== undefined && { detail }) }];
      }
      if (block.type === "tool_result") return [{ type: "tool_result", id: String(block.tool_use_id), ok: !block.is_error, text: textOf(block.content) }];
      return [];
    });
    return message.message?.usage ? [...events, { type: "tokens", tokens: this.tokens() }] : events;
  }

  tokens(): Tokens {
    const usages: any[] = this.result?.usage ? [this.result.usage] : [...this.#usage.values()];
    const sum = (key: string) => usages.reduce((total, u) => total + (Number(u[key]) || 0), 0);
    return {
      input: sum("input_tokens"),
      output: sum("output_tokens"),
      cacheRead: sum("cache_read_input_tokens"),
      cacheWrite: sum("cache_creation_input_tokens"),
      complete: this.result?.usage !== undefined,
    };
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((block) => block.text ?? "").join("\n") : "";
}
