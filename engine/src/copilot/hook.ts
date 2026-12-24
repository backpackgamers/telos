// Copilot runs this before each shell command by an agent limited to some commands: they
// are in the file it's given. Needed because Copilot's own rules are looser: allowing
// `pnpm test` allows `pnpm test --anything` too, and `node check.mjs` allows any node.
// If this fails, Copilot denies the command.
import { readFileSync } from "node:fs";
import { commandProblem } from "../command-list.ts";

const listed = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as string[];
const { toolArgs } = JSON.parse(readFileSync(0, "utf8")) as { toolArgs: string | { command: string } };
const { command } = typeof toolArgs === "string" ? (JSON.parse(toolArgs) as { command: string }) : toolArgs;
const problem = commandProblem(command, listed);
if (problem) console.log(JSON.stringify({ permissionDecision: "deny", permissionDecisionReason: problem }));
