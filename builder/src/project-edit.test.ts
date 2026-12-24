import { expect, it } from "vitest";
import { parse } from "yaml";
import { addPlugin, editProject, projectSections, removePlugin } from "./project-edit.ts";

const TEXT = `# Ours
apiVersion: goals/v1alpha1
kind: Project
workspace:
  path: "../app" # beside this
  isolation: worktree
  base: main

guardrails:
  maxRounds: 3   # each step
  maxTokens: 400000
  maxMinutes: 60
# What the loops call
vars:
  test: 'pnpm test' # all of them
  long: |
    one
    two
instructions: [Be kind.]
`;

it("changes one value where it's written, and nothing else", () => {
  expect(editProject(TEXT, "guardrails", "maxRounds", 5)).toBe(TEXT.replace("maxRounds: 3 ", "maxRounds: 5 "));
  expect(editProject(TEXT, "vars", "test", "npm test")).toBe(TEXT.replace("'pnpm test'", "npm test"));
  expect(editProject(TEXT, "vars", "long", "short")).toBe(TEXT.replace("|\n    one\n    two\n", "short\n"));
  expect(editProject(TEXT.replaceAll("\n", "\r\n"), "guardrails", "maxMinutes", 5)).toBe(TEXT.replace("maxMinutes: 60", "maxMinutes: 5").replaceAll("\n", "\r\n"));
});

it("adds one after the section's last, and takes one away with its line", () => {
  expect(editProject(TEXT, "guardrails", "requireFeatureBranch", true)).toBe(TEXT.replace("maxMinutes: 60\n", "maxMinutes: 60\n  requireFeatureBranch: true\n"));
  expect(editProject(TEXT, "vars", "new", "x")).toBe(TEXT.replace("    two\n", "    two\n  new: x\n"));
  expect(editProject(TEXT, "vars", "test", undefined)).toBe(TEXT.replace("  test: 'pnpm test' # all of them\n", ""));
  expect(editProject(TEXT, "vars", "long", undefined)).toBe(TEXT.replace("  long: |\n    one\n    two\n", ""));
  expect(editProject(TEXT, "vars", "nope", undefined)).toBe(TEXT);
});

it("makes a section with its first value, and drops it with its last", () => {
  const without = "kind: Project\nworkspace: { path: ., isolation: none }";
  const one = editProject(without, "vars", "test", "true");
  expect(one).toBe(`${without}\nvars:\n  test: "true"\n`);
  expect(editProject(one, "vars", "test", undefined)).toBe(`${without}\n`);
});

it("writes any text so it's read back the same, however the file is laid out", () => {
  const flow = "kind: Project # ours\nworkspace: { path: ., isolation: none }\nvars: { a: b }\n";
  for (const text of [TEXT, flow, "kind: Project\nvars:\n", "kind: Project\nvars: {}\n", "x: &t hi\nvars:\n  a: *t\n"]) {
    for (const value of ["123", "null", "a: b # c", "a, b}", "it's \"so\"", " padded ", "two\nlines", "- x", ""]) {
      for (const key of ["a", "new"]) {
        const edited = editProject(text, "vars", key, value);
        const before = parse(text) as { vars?: object };
        expect(parse(edited)).toEqual({ ...before, vars: { ...before.vars, [key]: value } });
      }
    }
  }
  expect(editProject(flow, "workspace", "setup", "pnpm install")).toContain("kind: Project # ours\n");
});

it("says why a form can't show a file, and leaves it as it is", () => {
  for (const [text, error] of [["a: [", "can't be read"], ["vars: [a]", "vars must be names and values"], ["hello", "isn't a project file"], ["a: *b", "can't be read"]] as const) {
    expect(projectSections(text)).toEqual({ ok: false, error: expect.stringContaining(error) });
    expect(editProject(text, "vars", "a", "b")).toBe(text);
  }
  expect(projectSections(TEXT)).toMatchObject({ ok: true, sections: { workspace: { path: "../app", base: "main" }, guardrails: { maxRounds: 3 }, vars: { test: "pnpm test" } } });
});

it("adds plugins to the list, and takes them away, however it's laid out", () => {
  const one = addPlugin(TEXT, "C:\\plugins\\backend");
  expect(one).toBe(`${TEXT}plugins:\n  - C:\\plugins\\backend\n`);
  const two = addPlugin(`${one}# the end\n`, "../my plugins #2");
  expect(two).toBe(`${one}  - "../my plugins #2"\n# the end\n`);
  expect(removePlugin(two, 1)).toBe(`${one}# the end\n`);
  expect(removePlugin(one, 0)).toBe(TEXT);
  expect(removePlugin(one, 5)).toBe(one);

  for (const text of ["plugins: [a, b] # two\n", "plugins:\n- a # one\n- b\nkind: Project\n", "plugins:\nkind: Project\n", "plugins: []\n"]) {
    const { plugins } = parse(text) as { plugins: string[] | null };
    const before = plugins ?? [];
    expect(parse(addPlugin(text, "c"))).toMatchObject({ plugins: [...before, "c"] });
    if (before.length > 0) expect(parse(removePlugin(text, 0))).toMatchObject({ plugins: ["b"] });
  }
  expect(projectSections("plugins: a")).toEqual({ ok: false, error: "plugins must be a list of folders" });
});
