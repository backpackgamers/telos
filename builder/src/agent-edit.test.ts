import { expect, it } from "vitest";
import { agentFields, editAgent, editAgentTool } from "./agent-edit.ts";
import { checkLibraryFile, libraryTemplates, starterSet } from "./index.ts";

const CODER = `---
# who writes the code
apiVersion: goals/v1alpha1
kind: Agent
runner: claude-code
model: haiku # cheap
tools:
  - read
  - write
  - shell: ["\${test}", "git diff*"] # \${test} is each project's own
---

You code.

  Indented, and --- in it.
`;
const fields = (text: string) => {
  const read = agentFields(text);
  if (!read.ok) throw new Error(read.error);
  return read.fields;
};

it("reads an agent file as it's written", () => {
  expect(fields(CODER)).toEqual({
    runner: "claude-code",
    model: "haiku",
    tools: { read: true, write: true, shell: ["${test}", "git diff*"], search: false, fetch: false, skills: false },
    skills: [],
    instructions: "You code.\n\n  Indented, and --- in it.",
  });
  expect(fields("---\nrunner:\n---\n")).toMatchObject({ runner: "", model: "", instructions: "" });
});

it("changes only what's asked, and keeps comments", () => {
  expect(editAgent(CODER, { model: "opus" })).toBe(CODER.replace("model: haiku", "model: opus"));
  expect(editAgent(editAgent(CODER, { model: "" }), { model: "opus" })).toBe(CODER.replace("model: haiku", "model: opus"));
  expect(editAgent(CODER, { instructions: "You test." })).toBe(`${CODER.slice(0, CODER.indexOf("You code."))}You test.\n`);
  const listed = CODER.replace("You code.", "Rules:\n- one");
  expect(editAgent(listed, { model: "opus" })).toBe(listed.replace("model: haiku", "model: opus"));
  expect(editAgentTool(CODER, "write", false)).toBe(CODER.replace("  - write\n", ""));
  expect(editAgentTool(CODER, "search", true)).toBe(CODER.replace("own\n", "own\n  - search\n"));
  expect(editAgentTool(CODER, "shell", ["${test}", "pnpm lint"])).toBe(CODER.replace('"git diff*"', '"pnpm lint"'));
  expect(editAgentTool(CODER, "shell", true)).toBe(CODER.replace(/  - shell.*\n/, "  - shell\n"));
  const skilled = editAgent(CODER, { skills: ["house-style", "a:b"] });
  expect(fields(skilled).skills).toEqual(["house-style", "a:b"]);
  expect(checkLibraryFile("agents", skilled)).toEqual([]);
  expect(editAgent(skilled, { skills: [] })).toBe(CODER);
});

it("gives a tool that's limited, to a list on one line too", () => {
  const text = CODER.replace(/tools:\n[^]*?---/, "tools: [read]\n---");
  const limited = editAgentTool(text, "fetch", ["nodejs.org"]);
  expect(fields(limited).tools).toMatchObject({ read: true, fetch: ["nodejs.org"] });
  expect(checkLibraryFile("agents", limited)).toEqual([]);
  expect(editAgentTool(limited, "fetch", false)).toBe(text);
});

it("changes nothing for the same value, in the files telos starts you with", () => {
  for (const text of [libraryTemplates("claude-code").agents, ...Object.values(starterSet("copilot").agents)]) {
    const { runner, model, instructions } = fields(text);
    expect(editAgent(text, { runner, model })).toBe(text);
    expect(editAgent(text, { instructions })).toBe(text);
  }
});

it("keeps Windows line endings", () => {
  const windows = CODER.replaceAll("\n", "\r\n");
  expect(fields(windows)).toEqual(fields(CODER));
  expect(editAgentTool(windows, "write", false)).toBe(CODER.replace("  - write\n", "").replaceAll("\n", "\r\n"));
  expect(editAgent(windows, { instructions: "One.\nTwo." })).toMatch(/One\.\r\nTwo\.\r\n$/);
});

it("says what a form can't show, and leaves that as it is", () => {
  for (const [text, error] of [
    ["You code.", "no settings"],
    [CODER.replace("model: haiku", "model: [haiku"), "can't be read"],
    [CODER.replace("- read", "- web"), 'the tool "web"'],
    [CODER.replace("- read", "- write"), 'the tool "write"'],
    [CODER.replace("model: haiku", "model: {a: 1}"), "must be names"],
  ] as const) {
    expect(agentFields(text)).toEqual({ ok: false, error: expect.stringContaining(error) });
    expect(editAgent(text, { model: "opus" })).toBe(text);
    expect(editAgentTool(text, "read", false)).toBe(text);
  }
});

it("takes edit, the first name of write", () => {
  const old = CODER.replace("  - write\n", "  - edit\n");
  expect(agentFields(old)).toEqual(agentFields(CODER));
  expect(editAgent(old, { model: "opus" })).toContain("  - edit\n"); // it's the person's file
  expect(editAgentTool(old, "write", false)).toBe(old.replace("  - edit\n", ""));
});
