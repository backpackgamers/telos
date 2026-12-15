// Stands in for the Claude Code CLI in tests. The prompt says what to do.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const prompt = readFileSync(0, "utf8");
const send = (message) => console.log(JSON.stringify(message));
const usage = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 };
const result = (fields) => send({ type: "result", subtype: "success", is_error: false, result: "", usage, permission_denials: [], ...fields });

if (prompt === "echo") {
  const file = args.find((a) => a.startsWith("--append-system-prompt-file="))?.split("=")[1];
  result({ result: JSON.stringify({ args, cwd: process.cwd(), instructions: readFileSync(file, "utf8") }) });
} else if (prompt === "work") {
  console.log("not JSON");
  send({ type: "system", subtype: "init" });
  send({ type: "assistant", message: { id: "m1", usage, content: [{ type: "text", text: "Looking." }] } });
  send({ type: "assistant", message: { id: "m1", usage, content: [{ type: "tool_use", name: "Read", input: { file_path: "a" } }] } });
  send({ type: "user", message: { content: [{ type: "tool_result", is_error: true, content: [{ type: "text", text: "no" }] }] } });
  result({ result: "Done.", permission_denials: [{ tool_name: "Write" }, { tool_name: "Write" }] });
} else if (prompt === "answer") {
  result({ result: "{}", structured_output: { passed: false } });
} else if (prompt === "api error") {
  result({ subtype: "error_during_execution", is_error: true, errors: ["overloaded"] });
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
