// Copilot runs this before each shell command by an agent limited to some commands, which
// are in the file it's given, and before each change it makes to files. Needed because Copilot's own rules are looser: allowing
// `pnpm test` allows `pnpm test --anything` too, and `node check.mjs` allows any node.
// For files, see file-tools.ts. If this fails, Copilot denies the tool.
import { readFileSync } from "node:fs";
import { shellProblem } from "../file-commands.ts";
import { FILE_TOOLS, fileToolProblem } from "./file-tools.ts";
import { CLOSED, SHELL } from "./tools.ts";

/** `files`: its shell may delete and rename files in the workspace, `root`, and in `scratch`. */
const { listed, root, scratch, files } = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { listed: string[]; root: string; scratch: string; files: boolean };
const { toolName, toolArgs } = JSON.parse(readFileSync(0, "utf8")) as { toolName: string; toolArgs: unknown };
const rules = { shell: SHELL, root, scratch, cwd: root, closed: CLOSED };
const problem = FILE_TOOLS.includes(toolName) ? fileToolProblem(toolName, toolArgs, rules) : shellProblem(commandIn(toolArgs), listed, files ? rules : undefined);
if (problem) console.log(JSON.stringify({ permissionDecision: "deny", permissionDecisionReason: problem }));

function commandIn(args: unknown): string {
  const { command } = (typeof args === "string" ? JSON.parse(args) : args) as { command: string };
  return command;
}
