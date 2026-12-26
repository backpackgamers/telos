import { parseGoal } from "@telos/engine";
import { expect, it } from "vitest";
import { setLimits } from "./limits.ts";

const GOAL = `# Built from the project "app".
apiVersion: goals/v1alpha1
kind: Goal
metadata:
  name: g
objective: Do it.
workspace:
  path: .
  isolation: none
agents:
  coder:
    runner: claude-code
    model: haiku
    tools: [read]
    instructions: You code.
steps:
  - id: build
    agent: coder
    prompt: Build it.
guardrails:
  maxRounds: 3 # per step
  maxTokens: 400000
  maxMinutes: 60
`;

it("changes only the limits given, and keeps the rest of the file", () => {
  const result = setLimits(GOAL, { maxRounds: 5, maxTokens: 800000 });
  expect(result).toEqual({ ok: true, text: GOAL.replace("maxRounds: 3", "maxRounds: 5").replace("maxTokens: 400000", "maxTokens: 800000") });
  expect(result.ok && parseGoal(result.text)).toMatchObject({ ok: true, goal: { guardrails: { maxRounds: 5, maxTokens: 800000, maxMinutes: 60 } } });
});

it("takes a limit away, and gives one to a goal without it", () => {
  const without = GOAL.replace("  maxRounds: 3 # per step\n", "");
  expect(setLimits(GOAL, { maxRounds: null })).toEqual({ ok: true, text: without });
  expect(setLimits(without, { maxRounds: 4, maxMinutes: null })).toMatchObject({ ok: true, text: expect.stringContaining("maxRounds: 4") });
  const none = setLimits(GOAL, { maxRounds: null, maxTokens: null, maxMinutes: null });
  expect(none.ok && parseGoal(none.text)).toMatchObject({ ok: true, goal: { guardrails: {} } });
  expect(none.ok && setLimits(none.text, { maxTokens: 5 })).toMatchObject({ ok: true, text: expect.stringContaining("guardrails:\n  maxTokens: 5") });
});

it("takes a cost with cents", () => {
  const dear = setLimits(GOAL, { maxCostUsd: 2.5 });
  expect(dear.ok && parseGoal(dear.text)).toMatchObject({ ok: true, goal: { guardrails: { maxCostUsd: 2.5 } } });
  expect(setLimits(GOAL, { maxCostUsd: 0 })).toEqual({ ok: false, errors: ["maxCostUsd must be more than 0"] });
});

it("takes only whole numbers of at least 1", () => {
  expect(setLimits(GOAL, { maxRounds: 0, maxMinutes: 1.5 })).toEqual({ ok: false, errors: ["maxRounds must be at least 1", "maxMinutes must be a whole number"] });
  expect(setLimits("kind: [", { maxRounds: 2 })).toEqual({ ok: false, errors: ["the goal file can't be read"] });
});
