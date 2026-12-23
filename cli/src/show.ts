// How a running goal looks in a terminal.
import path from "node:path";
import { stripVTControlCharacters, styleText } from "node:util";
import type { GoalEvent, GoalResult, RunEvent } from "@telos/engine";

export type Paint = (style: "red" | "green" | "dim" | "bold", text: string) => string;

export const painter =
  (color: boolean): Paint =>
  (style, text) =>
    color ? styleText(style, text, { validateStream: false }) : text;

/** Agents' text can have anything in it, including codes that would control the terminal. */
export const clean = (text: string) => stripVTControlCharacters(text).replace(/[^\P{Cc}\n\t]/gu, "").trim();

export const indent = (text: string) => text.replace(/^(?=.)/gm, "  ");

/**
 * All of them, so the same work shows the same number. How many were cached
 * varies from run to run: those cost much less, and don't count towards maxTokens.
 */
export const tokensText = (t: GoalResult["tokens"]) => {
  const total = `${(t.input + t.output + t.cacheWrite + t.cacheRead).toLocaleString("en-US")} tokens`;
  return t.cacheRead > 0 ? `${total}, ${t.cacheRead.toLocaleString("en-US")} of them cached` : total;
};

/** Turns and cost only if the vendor gave them. */
export const usageText = ({ agentRuns, turns, costUsd }: Pick<GoalResult, "agentRuns" | "turns" | "costUsd">) => {
  const count = (n: number, what: string) => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`;
  return [
    count(agentRuns, "agent run"),
    ...(turns !== undefined ? [count(turns, "turn")] : []),
    ...(costUsd !== undefined ? [`est. cost ${costUsd > 0 && costUsd < 0.01 ? "under $0.01" : `$${costUsd.toFixed(2)}`}`] : []),
  ].join(" · ");
};

const MAX_LINE = 110;

const oneLine = (text: string) => {
  const line = clean(text).replace(/\s+/g, " ");
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
};

/** Prints what happens, as it happens. */
export function progress(print: (text: string) => void, paint: Paint, verbose: boolean): (event: GoalEvent) => void {
  let folder = "";
  // Who each agent is, by its role, as the events that start its runs say.
  const names = new Map<string, string>();
  const who = (agent: string) => names.get(agent) ?? agent;
  return (event) => {
    switch (event.type) {
      case "agent_started":
      case "agent_resumed":
        if (event.name) names.set(event.agent, event.name);
        return;
      case "warning":
        return print(`! ${clean(event.message)}`);
      case "workspace_ready":
        folder = event.path;
        return print(`\nWorking in ${folder}`);
      case "round_started":
        return print(`\n${paint("bold", event.step)} · round ${event.round} of ${event.maxRounds}`);
      case "agent": {
        const text = agentText(event.event, folder, verbose);
        return text ? print(paint("dim", indent(`${who(event.agent)}: ${text}`))) : undefined;
      }
      case "agent_paused":
        return print(`  ${who(event.agent)} has a question (${tokensText(event.tokens)} so far)`);
      case "agent_finished": {
        const { status, tokens, denied } = event;
        if (event.sessionLost) return print(`  ${who(event.agent)} couldn't go on in its earlier session, so it starts a new one`);
        const refused = denied.length > 0 ? `; refused some use of ${denied.join(", ")}` : "";
        // A reviewer's verdict is shown as the gate's.
        if (event.reply && status === "done") print(paint("dim", indent(`${who(event.agent)}: ${verbose ? clean(event.reply) : oneLine(event.reply)}`)));
        return print(`  ${who(event.agent)} ${status === "done" ? "finished" : status} (${tokensText(tokens)}${clean(refused)})`);
      }
      case "commit":
        return print(`  committed ${event.commit.slice(0, 10)}`);
      case "gate_finished":
        if (event.passed) return print(paint("green", `  ✓ ${event.gate} passed`));
        return print(`${paint("red", `  ✗ ${event.gate} sent it back`)}\n${indent(indent(clean(event.findings)))}`);
    }
  };
}

function agentText(event: RunEvent, folder: string, verbose: boolean): string | undefined {
  if (event.type === "text") return verbose ? clean(event.text) : oneLine(event.text);
  if (event.type === "tool") return oneLine(`${event.name} ${mainInput(event.input, folder)}`);
  if (event.type === "tool_result" && !event.ok && verbose) return `✗ ${clean(event.text)}`;
  return undefined;
}

/** What a tool is used on, e.g. its file or command. */
function mainInput(input: unknown, folder: string): string {
  if (typeof input !== "object" || input === null) return "";
  for (const key of ["command", "file_path", "pattern", "url", "query", "path"]) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== "string") continue;
    const where = (input as Record<string, unknown>)["path"];
    // A search outside the folder is refused, so show where it looked.
    const elsewhere = key === "pattern" && typeof where === "string" && !inside(where, folder);
    return (inside(value, folder) ? value.slice(folder.length + 1) : value) + (elsewhere ? ` in ${where}` : "");
  }
  return "";
}

const inside = (file: string, folder: string) => folder !== "" && (file === folder || file.startsWith(folder + path.sep));
