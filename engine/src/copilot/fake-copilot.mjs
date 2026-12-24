// Stands in for Copilot CLI in tests. The last word of the prompt's first line, after
// the agent's instructions, says what to do.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (args.includes("--headless")) {
  // Its answers, by method, are the test's.
  const answers = JSON.parse(process.env.FAKE_STATUS);
  process.stdin.setEncoding("utf8").on("data", (text) => {
    for (const { id, method } of text.split(/Content-Length: \d+\r\n\r\n/).filter(Boolean).map((part) => JSON.parse(part))) {
      const message = JSON.stringify({ jsonrpc: "2.0", id, ...(answers[method] ? { result: answers[method] } : { error: { message: "Not authenticated" } }) });
      process.stdout.write(`Content-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`);
    }
  });
  await new Promise(() => {});
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const prompt = readFileSync(0, "utf8");
const [, todo, value] = /^DO (\S+) ?(.*)$/m.exec(prompt) ?? [];
const home = process.env.COPILOT_HOME;
const id = flag("resume") ?? flag("session-id");
const dir = path.join(home, "session-state", id);
if (flag("resume") && !existsSync(dir)) {
  console.error(`Error: No session, task, or name matched '${id}'.`);
  process.exit(1);
}
mkdirSync(dir, { recursive: true });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const send = (type, data) => console.log(JSON.stringify({ type, data }));
const log = (type, data) => appendFileSync(path.join(dir, "events.jsonl"), `${JSON.stringify({ type, data })}\n`);
const totalsFile = path.join(home, "fake-totals.json");
const totals = existsSync(totalsFile) ? JSON.parse(readFileSync(totalsFile, "utf8")) : { input: 0, cache_read: 0, cache_write: 0, output: 0, nano: 0 };
const usage = () => {
  const counts = { input: 1, cache_read: 3, cache_write: 4, output: 2 };
  for (const [kind, n] of Object.entries(counts)) totals[kind] += n;
  totals.nano += 25e9;
  return { aiCreditsStatus: "complete", copilotUsage: { totalNanoAiu: 25e9, tokenDetails: Object.entries(counts).map(([tokenType, tokenCount]) => ({ tokenType, tokenCount })) } };
};
const call = ({ record = true, ...changed } = {}) => {
  send("model.call_finished", { outcome: "success" });
  const used = usage();
  if (record) log("session.usage_record", { usage: { ...used, ...changed } });
};
const say = (content) => send("assistant.message", { content });
const tool = (toolCallId, toolName, input, done) => {
  send("tool.execution_start", { toolCallId, toolName, arguments: input });
  send("tool.execution_complete", { toolCallId, ...done });
};
const end = (exitCode = 0, file = true) => {
  const { nano, ...kinds } = totals;
  writeFileSync(totalsFile, JSON.stringify(totals));
  const tokenDetails = Object.fromEntries(Object.entries(kinds).map(([kind, tokenCount]) => [kind, { tokenCount }]));
  if (file) writeFileSync(flag("usage-output-file"), JSON.stringify({ totalNanoAiu: nano, aiCreditsStatus: "complete", tokenDetails }));
  console.log(JSON.stringify({ type: "result", exitCode }));
  process.exit(exitCode);
};

if (todo === "echo") {
  const read = (file) => (existsSync(path.join(home, file)) ? readFileSync(path.join(home, file), "utf8") : null);
  const files = { settings: read("settings.json"), config: read("config.json"), hook: read("hooks/telos.json"), commands: read("commands.json") };
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("COPILOT_")));
  call();
  say(JSON.stringify({ args, cwd: process.cwd(), prompt, env, files }));
  end();
} else if (todo === "work") {
  console.log("not JSON");
  send("model.call_finished", { outcome: "error" }); // it tries again: no record
  say("Looking.");
  tool("t1", "view", { path: "a" }, { success: false, error: { code: "denied", message: "no" } });
  tool("t2", "powershell", { command: "git diff --bad" }, { success: true, result: { content: "bad" }, shellExecution: { exitCode: 3 } });
  tool("t3", "nosuch", {}, { success: false, error: { code: "failure", message: "Tool 'nosuch' does not exist." } });
  call();
  say("");
  await wait(250); // long enough for it to be read
  call();
  say("Done.");
  end();
} else if (todo === "compact") {
  call();
  log("session.compaction_complete", { success: false, outcome: "cancelled" });
  log("session.compaction_complete", { success: true, compactionTokensUsed: usage() });
  say("Done.");
  end(0, value !== "nofile");
} else if (todo === "say") {
  call();
  say(JSON.parse(value));
  end();
} else if (todo === "nocost") {
  call({ aiCreditsStatus: "unavailable", copilotUsage: undefined });
  setInterval(() => {}, 1000);
} else if (todo === "norecord") {
  send("session.error", { errorType: "persistence", message: "the log is locked" });
  call({ record: false });
  setInterval(() => {}, 1000);
} else if (todo === "late") {
  call({ record: false });
  await wait(150);
  log("session.usage_record", { usage: { ...usage() } });
  for (const kind of ["input", "cache_read", "cache_write", "output", "nano"]) totals[kind] /= 2;
  say("Done.");
  end();
} else if (todo === "escape") {
  tool("t1", "bash", { command: "rm -rf x" }, { success: true, result: { content: "" } });
  setInterval(() => {}, 1000);
} else if (todo === "nosearch") {
  send("session.info", { message: 'Unknown tool name in the tool allowlist: "rg"' });
  send("session.info", { message: 'Unknown tool name in the tool allowlist: "web_search"' });
  setInterval(() => {}, 1000);
} else if (todo === "badmodel") {
  send("session.error", { errorType: "query", message: 'Model "x" is not available.' });
  end(1);
} else if (todo === "crash") {
  console.error("bad flag");
  process.exit(3);
} else if (todo === "hang") {
  // A command the agent started: stopping the run has to stop it too.
  const command = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  call();
  writeFileSync(value, String(command.pid));
  setInterval(() => {}, 1000);
}
