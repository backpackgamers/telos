// An agent file: Markdown, with the agent's fields as frontmatter and its instructions
// below, as vendors' own agent files are.
import { FRONTMATTER, parseFile, type FileResult } from "@telos/engine";
import { AGENT, type AgentFile } from "./sources.ts";

export function parseAgentFile(text: string): FileResult<unknown> {
  const match = FRONTMATTER.exec(text);
  if (!match) return { ok: false, errors: [{ line: 1, path: "", message: "has no frontmatter: put its runner, model and tools between two --- lines at the top" }] };
  const [, fields = "", below = ""] = match;
  // The empty line stands for the first ---, so errors have the file's own lines.
  const result = parseFile(`\n${fields}`, AGENT);
  const line = text.slice(0, text.length - below.trimStart().length).split("\n").length;
  const missing = below.trim() ? [] : [{ line, path: "instructions", message: "are missing: write them below the frontmatter" }];
  if (!result.ok || missing.length > 0) return { ok: false, errors: [...(result.ok ? [] : result.errors), ...missing] };
  const data: AgentFile = { ...(result.data as Omit<AgentFile, "instructions">), instructions: below.trim() };
  return {
    ...result,
    data,
    errorAt: (path, message) => (path[0] === "instructions" ? { line, path: "instructions", message } : result.errorAt(path, message)),
  };
}
