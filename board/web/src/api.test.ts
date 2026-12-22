import { expect, it } from "vitest";
import { goalUpdated, type GoalDetail } from "./api.ts";

it("drops what a goal's new summary no longer has, such as a question that's answered or given up", () => {
  const asking = { id: "g", status: "waiting", waiting: { kind: "question", step: "build", round: 1, agent: "coder", question: "Which?" }, events: [{ type: "goal_started" }] } as unknown as GoalDetail;
  const now = goalUpdated(asking, { type: "goal", goal: { id: "g", status: "stopped" } });
  expect(now?.waiting).toBeUndefined();
  expect(now?.status).toBe("stopped");
  expect(now?.events).toEqual(asking.events); // what a summary hasn't got is kept
});

it("takes a goal's changed file and the limits in it", () => {
  const stopped = { id: "g", status: "limit", goalText: "old", plan: { guardrails: { maxRounds: 3 } }, events: [] } as unknown as GoalDetail;
  const now = goalUpdated(stopped, { type: "file", goalId: "g", goalText: "new", plan: { guardrails: { maxRounds: 5 } } });
  expect(now).toMatchObject({ goalText: "new", plan: { guardrails: { maxRounds: 5 } }, status: "limit" });
});
