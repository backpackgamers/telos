// Stands in for the Claude Code CLI in tests. The prompt says what to do.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "--version" || args[0] === "auth") {
  console.log(args[0] === "auth" ? process.env.FAKE_STATUS : "2.1.0 (Claude Code)");
  process.exit(args[0] === "auth" ? 1 : 0);
}
if (args.includes("--input-format=stream-json")) {
  console.log(JSON.stringify({ type: "control_response", response: { response: { models: [{ value: "opus", resolvedModel: "claude-opus-9" }, { value: "claude-opus-8", resolvedModel: "claude-opus-8" }] } } }));
  await new Promise(() => setInterval(() => {}, 1000)); // open until it's stopped, as the real one
}
const prompt = readFileSync(0, "utf8");
const session_id = args.find((a) => a.startsWith("--resume="))?.split("=")[1] ?? "11111111-2222-4333-8444-555555555555";
const send = (message) => console.log(JSON.stringify({ ...message, session_id }));
const usage = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 };
const result = (fields) => send({ type: "result", subtype: "success", is_error: false, result: "", usage, permission_denials: [], ...fields });

if (prompt === "echo") {
  const file = args.find((a) => a.startsWith("--append-system-prompt-file="))?.split("=")[1];
  result({ result: JSON.stringify({ args, cwd: process.cwd(), instructions: readFileSync(file, "utf8") }) });
} else if (prompt === "work") {
  console.log("not JSON");
  send({ type: "system", subtype: "init" });
  send({ type: "assistant", message: { id: "m1", usage, content: [{ type: "text", text: "Looking." }] } });
  send({ type: "assistant", message: { id: "m1", usage, content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a" } }] } });
  send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: [{ type: "text", text: "no" }] }] } });
  result({ result: "Done.", total_cost_usd: 0.25, num_turns: 2, permission_denials: [{ tool_name: "Write" }, { tool_name: "Write" }] });
} else if (prompt === "answer") {
  send({ type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "StructuredOutput", input: { passed: false } }] } });
  send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
  result({ result: "{}", structured_output: { passed: false } });
} else if (prompt === "lost") {
  result({ subtype: "error_during_execution", is_error: true, errors: ["No conversation found"], usage: {} });
} else if (prompt === "api error") {
  result({ subtype: "error_during_execution", is_error: true, errors: ["overloaded"] });
} else if (prompt === "dear") {
  result({ subtype: "error_max_budget_usd", is_error: true, errors: ["Reached maximum budget"], total_cost_usd: 0.5 });
} else if (prompt === "crash") {
  console.error("bad flag");
  process.exit(3);
} else if (prompt.startsWith("hang ")) {
  // A command the agent started: stopping the run has to stop it too.
  const command = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(prompt.slice(5), String(command.pid));
  send({ type: "assistant", message: { id: "m1", usage, content: [{ type: "text", text: "Started." }] } });
  setInterval(() => {}, 1000);
}
