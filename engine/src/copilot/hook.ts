// Copilot runs this before each shell command by an agent limited to some commands: they
// are in the file it's given. Needed because Copilot's own rules are looser: allowing
// `pnpm test` allows `pnpm test --anything` too, and `node check.mjs` allows any node.
// If this fails, Copilot denies the command.
import { readFileSync } from "node:fs";
import { shellProblem } from "../file-commands.ts";
import { CLOSED, SHELL } from "./tools.ts";

/** `root`: the workspace, if it may delete and rename files there. */
const { listed, root } = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { listed: string[]; root?: string };
const { toolArgs } = JSON.parse(readFileSync(0, "utf8")) as { toolArgs: string | { command: string } };
const { command } = typeof toolArgs === "string" ? (JSON.parse(toolArgs) as { command: string }) : toolArgs;
const problem = shellProblem(command, listed, root ? { shell: SHELL, root, cwd: root, closed: CLOSED } : undefined);
if (problem) console.log(JSON.stringify({ permissionDecision: "deny", permissionDecisionReason: problem }));
