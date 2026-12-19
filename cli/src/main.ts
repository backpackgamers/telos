#!/usr/bin/env node
// Connects the `telos` command to the real terminal.
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { telos } from "./cli.ts";

const { stdin, stdout } = process;
const stop = new AbortController();

function onInterrupt() {
  if (stop.signal.aborted) process.exit(130);
  console.log("\nStopping, and keeping the work so far. Ctrl+C again quits at once.");
  stop.abort();
}
process.on("SIGINT", onInterrupt);

async function ask(question: string, signal: AbortSignal): Promise<string> {
  const lines = createInterface({ input: stdin, output: stdout });
  // While it's asking, it gets Ctrl+C instead of the process.
  lines.on("SIGINT", onInterrupt);
  try {
    return await lines.question(question, { signal });
  } finally {
    lines.close();
  }
}

process.exitCode = await telos(process.argv.slice(2), {
  cwd: process.cwd(),
  print: (text) => console.log(text),
  ...(stdin.isTTY && stdout.isTTY && { ask }),
  color: stdout.isTTY === true && !process.env["NO_COLOR"],
  signal: stop.signal,
  worktreesDir: path.join(homedir(), ".telos", "worktrees"),
  runsDir: path.join(homedir(), ".telos", "runs"),
  historyDir: path.join(homedir(), ".telos", "history"),
  configDir: path.join(homedir(), ".telos"),
});
