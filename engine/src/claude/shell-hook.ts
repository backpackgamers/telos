// Claude Code runs this before each shell command by an agent that may write files, so it
// can delete and rename them too. Its argument has the workspace, the scratch folder, and the commands the
// agent's `shell` lists. What it allows runs even where Claude Code's own limits wouldn't
// let it. If this fails, Claude Code goes by its own rules, which refuse rm and mv.
import { readFileSync } from "node:fs";
import { hasFileCommand, shellProblem } from "../file-commands.ts";
import { CLOSED } from "./tools.ts";

const { root, scratch, listed } = JSON.parse(Buffer.from(process.argv[2]!, "base64url").toString()) as { root: string; scratch: string; listed: string[] };
const { cwd, tool_input } = JSON.parse(readFileSync(0, "utf8")) as { cwd: string; tool_input: { command: string } };
// Anything else is for Claude Code's own rules, unless this is all its shell is for.
if (listed.length === 0 || hasFileCommand(tool_input.command, "bash")) {
  const problem = shellProblem(tool_input.command, listed, { shell: "bash", root, scratch, cwd, closed: CLOSED });
  const decision = problem ? { permissionDecision: "deny", permissionDecisionReason: problem } : { permissionDecision: "allow" };
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...decision } }));
}
