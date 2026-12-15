// Runs an agent with the Claude Code CLI, headless.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { claudeTools } from "./claude-tools.ts";
import { killTree, OWN_GROUP } from "./process.ts";
import type { RunEvent, Runner, RunRequest, RunResult, Tokens } from "./runner.ts";

export interface ClaudeOptions {
  /** The program and any first arguments. Tests give a fake CLI. */
  command?: [program: string, ...args: string[]];
}

export function claudeRunner({ command = ["claude"] }: ClaudeOptions = {}): Runner {
  return {
    async run(request) {
      const tools = claudeTools(request.agent.tools);
      // In a file, since Windows limits how long a command can be.
      const folder = await mkdtemp(path.join(tmpdir(), "goals-run-"));
      try {
        const instructionsFile = path.join(folder, "instructions.md");
        await writeFile(instructionsFile, instructionsFor(request));
        const args = [
          "-p",
          "--output-format=stream-json",
          "--verbose",
          "--no-session-persistence",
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
          ...(tools.sites ? [`--settings=${JSON.stringify(webHook(tools.sites))}`] : []),
          ...(request.answerSchema ? [`--json-schema=${JSON.stringify(request.answerSchema)}`] : []),
          // Takes every argument after it, so it goes last.
          ...(tools.allowed.length > 0 ? ["--allowedTools", ...tools.allowed] : []),
        ];
        return await runCli([...command, ...args], request, tools.available);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

/** See web-hook.ts. Claude Code runs the command in a shell, where "\\" isn't safe. */
function webHook(sites: string[]): object {
  const quoted = [process.execPath, path.join(import.meta.dirname, "web-hook.ts"), ...sites].map((s) => `"${s.replaceAll("\\", "/")}"`);
  return { hooks: { PreToolUse: [{ matcher: "WebFetch", hooks: [{ type: "command", command: quoted.join(" ") }] }] } };
}

function instructionsFor({ agent, instructions }: RunRequest): string {
  const skills = agent.skills.map(
    (s) => `# Skill: ${s.name}\n\n${s.dir ? `This skill's other files are in ${s.dir}.\n\n` : ""}${s.instructions}`,
  );
  return [agent.instructions, ...instructions, ...skills].join("\n\n");
}

async function runCli([program = "", ...args]: string[], request: RunRequest, available: string[]): Promise<RunResult> {
  const { signal, cwd, prompt, onEvent } = request;
  const reader = new OutputReader();
  // The CLI reports only tools it has: trying one that's off is an unknown tool to it.
  const missing = () => [...reader.tried].filter((name) => !available.includes(name) && name !== ANSWER_TOOL);
  const stopped = (): RunResult => ({ status: "stopped", text: "", tokens: reader.tokens(), denied: missing() });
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
    if (reader.result) return finish(reader.result, reader.tokens(), request, missing());
    return signal?.aborted ? stopped() : { status: "failed", text: "", error: ending, tokens: reader.tokens(), denied: missing() };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** What the CLI gives the agent to answer in `answerSchema`. */
const ANSWER_TOOL = "StructuredOutput";

function finish(result: any, tokens: Tokens, request: RunRequest, missing: string[]): RunResult {
  const text = typeof result.result === "string" ? result.result : "";
  const denials: any[] = Array.isArray(result.permission_denials) ? result.permission_denials : [];
  const denied = [...new Set([...denials.map((d) => String(d.tool_name)), ...missing])];
  if (result.subtype !== "success" || result.is_error) {
    const errors = Array.isArray(result.errors) ? result.errors.join("; ") : "";
    return { status: "failed", text, error: errors || text || String(result.subtype), tokens, denied };
  }
  if (!request.answerSchema) return { status: "done", text, tokens, denied };
  const answer: unknown = result.structured_output;
  if (answer === undefined || answer === null) return { status: "failed", text, error: "the agent gave no answer in the form asked for", tokens, denied };
  return { status: "done", text, answer, tokens, denied };
}

/** Reads the CLI's stream-json output, a line at a time. */
class OutputReader {
  /** The last message, once it's there. */
  result: any;
  /** The tools the agent called, whether or not it could. */
  readonly tried = new Set<string>();
  /** Each message's usage by its id: a message can come in several lines. */
  #usage = new Map<string, any>();

  read(line: string): RunEvent[] {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return []; // not ours, e.g. a warning
    }
    if (message?.type === "result") this.result = message;
    if (message?.type !== "assistant" && message?.type !== "user") return [];
    if (message.message?.usage) this.#usage.set(message.message.id, message.message.usage);

    const content: any[] = Array.isArray(message.message?.content) ? message.message.content : [];
    for (const block of content) if (block.type === "tool_use") this.tried.add(block.name);
    const events = content.flatMap((block): RunEvent[] => {
      if (block.type === "text" && message.type === "assistant") return [{ type: "text", text: block.text }];
      if (block.type === "tool_use") return [{ type: "tool", name: block.name, input: block.input }];
      if (block.type === "tool_result") return [{ type: "tool_result", ok: !block.is_error, text: textOf(block.content) }];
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
