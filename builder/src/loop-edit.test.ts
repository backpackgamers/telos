import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkLibraryFile, libraryTemplates, starterSet } from "./index.ts";
import { addGate, addStep, editGate, editStep, loopSteps, moveIn, removeFrom } from "./loop-edit.ts";

const LOOP = `# ours
apiVersion: goals/v1alpha1
kind: Loop
steps:
  - id: build
    # a role
    agent: coder
    prompt: Build it.
    gates:
      - type: check
        command: \${test} # the project's
      - type: review
        agent: reviewer
        prompt: Review it.

  - id: docs # last
    agent: writer
    prompt: Write it up.
`;
const steps = (text: string) => {
  const read = loopSteps(text);
  if (!read.ok) throw new Error(read.error);
  return read.steps;
};

it("reads a loop's steps as they're written", () => {
  expect(steps(LOOP)).toEqual([
    { id: "build", agent: "coder", prompt: "Build it.", gates: [{ type: "check", command: "${test}" }, { type: "review", agent: "reviewer", prompt: "Review it." }] },
    { id: "docs", agent: "writer", prompt: "Write it up.", gates: [] },
  ]);
  expect(steps("kind: Loop\nsteps:\n  - id: a\n")).toEqual([{ id: "a", agent: "", prompt: "", gates: [] }]);
  expect(steps("kind: Loop\n")).toEqual([]);
});

it("changes only what's asked, and keeps comments", () => {
  expect(editStep(LOOP, 0, { agent: "engineer" })).toBe(LOOP.replace("agent: coder", "agent: engineer"));
  expect(editStep(LOOP, 1, { id: "notes" })).toBe(LOOP.replace("id: docs", "id: notes"));
  expect(editGate(LOOP, 0, 0, { command: "pnpm lint" })).toBe(LOOP.replace("${test}", "pnpm lint"));
  expect(editStep(editStep(LOOP, 0, { prompt: "" }), 0, { prompt: "Build it." })).toBe(LOOP);
  const long = editStep(LOOP, 0, { prompt: "First: this.\n\nThen that." });
  expect(long).toBe(LOOP.replace("prompt: Build it.", "prompt: |-\n      First: this.\n\n      Then that."));
  expect(editStep(long, 0, { prompt: "Build it." })).toBe(LOOP);
});

it("makes a step interactive, and takes that away again", () => {
  const on = editStep(LOOP, 0, { interactive: true });
  expect(on).toBe(LOOP.replace("prompt: Build it.\n", "prompt: Build it.\n    interactive: true\n"));
  expect(steps(on).map((s) => s.interactive)).toEqual([true, undefined]);
  expect(checkLibraryFile("loops", on)).toEqual([]);
  expect(editStep(on, 0, { interactive: false })).toBe(LOOP);
  expect(editStep(LOOP, 1, { interactive: true })).toBe(`${LOOP}    interactive: true\n`); // it has no gates
  expect(editStep(LOOP.replace("prompt: Build it.\n", "prompt: Build it.\n    interactive: false\n"), 0, { interactive: true })).toBe(on);
});

it("adds, removes and moves steps and gates", () => {
  const more = addStep(LOOP);
  expect(more.startsWith(`${LOOP}  - id: step-3\n    agent: writer\n    prompt: |-\n      Do what the objective says.\n\n      Ask a person only for`)).toBe(true);
  expect(steps(removeFrom(more, "steps", 0)).map((s) => s.id)).toEqual(["docs", "step-3"]);
  expect(steps(addStep(removeFrom(more, "steps", 0))).map((s) => s.id)).toEqual(["docs", "step-3", "step-4"]);

  const approved = addGate(LOOP, 1, "approval");
  expect(approved).toBe(`${LOOP}    gates:\n      - type: approval\n`);
  expect(removeFrom(approved, { gatesOf: 1 }, 0)).toBe(LOOP);
  expect(checkLibraryFile("loops", addGate(addGate(approved, 1, "check"), 1, "review"))).toEqual([]);

  const swapped = moveIn(LOOP, { gatesOf: 0 }, 0, 1);
  expect(steps(swapped)[0]!.gates.map((g) => g.type)).toEqual(["review", "check"]);
  expect(swapped).toContain("command: ${test} # the project's");
  expect(steps(moveIn(LOOP, "steps", 1, 0)).map((s) => s.id)).toEqual(["docs", "build"]);
  expect(moveIn(LOOP, "steps", 1, 2)).toBe(LOOP);
  expect(steps(addStep("kind: Loop\n"))).toMatchObject([{ id: "step-1", agent: "coder", gates: [] }]);
});

it("starts new steps and reviews with when to ask a person, as the starter loops do", () => {
  const added = steps(addGate(addStep("kind: Loop\n"), 0, "review"))[0]!;
  const [, whenToAsk = ""] = added.prompt.split("\n\n");
  const [reviewing = "", whenToAskInstead = ""] = (added.gates[0] as { prompt: string }).prompt.split("\n\n");
  const checking = reviewing.slice(reviewing.indexOf(". ") + 2);
  const words = (text: string) => text.replace(/\s+/g, " ").trim();
  const { "work-together": _, ...loops } = starterSet("copilot").loops; // its agent has a person to reply to
  for (const text of [libraryTemplates("claude-code").loops, ...Object.values(loops)]) {
    for (const step of steps(text)) {
      expect(words(step.prompt)).toContain(words(whenToAsk));
      for (const gate of step.gates) if (gate.type === "review") for (const line of [checking, whenToAskInstead]) expect(words(gate.prompt)).toContain(words(line));
    }
  }
});

it("changes only its line in the files telos starts you with, and with Windows line endings", () => {
  const template = readFileSync(new URL("../../docs/templates/loop.yaml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  for (const text of [template, libraryTemplates("claude-code").loops, ...Object.values(starterSet("copilot").loops).map((t) => t.replaceAll("\r\n", "\n"))]) {
    const changed = text.replace("agent: coder", "agent: engineer");
    expect(editStep(text, 0, { agent: "engineer" })).toBe(changed);
    expect(editStep(text.replaceAll("\n", "\r\n"), 0, { agent: "engineer" })).toBe(changed.replaceAll("\n", "\r\n"));
  }
  const flat = "kind: Loop\nsteps:\n- id: a\n  agent: b\n  prompt: c\n";
  expect(editStep(flat, 0, { agent: "d" })).toBe(flat.replace("agent: b", "agent: d"));
});

it("says what a form can't show, and leaves that as it is", () => {
  for (const [text, error] of [
    ["steps: [", "can't be read"],
    ["hello", "isn't a loop"],
    [LOOP.replace("prompt: Build it.", "prompt: [a]"), "step 1"],
    [LOOP.replace("prompt: Build it.", "prompt: Build it.\n    interactive: maybe"), "step 1"],
    [LOOP.replace("type: review", "type: vote"), "gate 2 of step 1"],
  ] as const) {
    expect(loopSteps(text)).toEqual({ ok: false, error: expect.stringContaining(error) });
    expect(editStep(text, 0, { agent: "x" })).toBe(text);
    expect(addStep(text)).toBe(text);
  }
});
