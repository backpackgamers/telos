import { expect, it } from "vitest";
import type { Column, GoalSummary } from "./api.ts";
import { canMove, columnsOf, landsBefore, type Placed } from "./placing.ts";

const goal = (id: string, column: Column, position: number, moves: string[] = []) => ({ id, column, position, moves, createdAt: "" }) as unknown as GoalSummary;
const goals = [goal("b", "backlog", 2), goal("a", "backlog", 1), goal("c", "backlog", 3), goal("s", "stopped", 1), goal("t", "stopped", 5), goal("n", "input", 3)];
const ids = (placed?: Placed) => {
  const { backlog, input, stopped } = columnsOf(goals, ["backlog", "input", "stopped"], placed);
  return [backlog, input, stopped].map((column) => column.map((g) => g.id).join(""));
};

it("orders each column, with a dragged card where it would land", () => {
  expect(ids()).toEqual(["abc", "n", "st"]);
  expect(ids({ id: "c", to: "backlog", before: "a" })).toEqual(["cab", "n", "st"]);
  expect(ids({ id: "a", to: "backlog" })).toEqual(["bca", "n", "st"]);
  // Stopped isn't ordered by you: it goes where the server will put it.
  expect(ids({ id: "n", to: "stopped" })).toEqual(["abc", "", "snt"]);
  expect(ids({ id: "gone", to: "backlog" })).toEqual(["abc", "n", "st"]);
});

it("says which card a dropped one goes before", () => {
  const column = ["a", "b", "c"];
  expect(landsBefore(column, "a", "b")).toBe("c"); // down, past it
  expect(landsBefore(column, "c", "b")).toBe("b"); // up, over it
  expect(landsBefore(column, "a", "c")).toBeUndefined();
  expect(landsBefore(column, "b", "b")).toBe("c"); // where it is
  expect(landsBefore(column, "x", "b")).toBe("b"); // from another column
  expect(landsBefore(column, "x", "backlog")).toBeUndefined(); // the column itself
});

it("lets a card go only where the server says, or back", () => {
  const card = goal("n", "input", 1, ["stopped", "complete"]);
  expect((["input", "stopped", "complete", "ready"] as const).map((to) => canMove(card, to))).toEqual([true, true, true, false]);
});

it("puts the newest on top in Complete, wherever they were before", () => {
  const done = (id: string, position: number, lastAt: string) => ({ ...goal(id, "complete", position), lastAt });
  const { complete } = columnsOf([done("old", 1, "2026-12-01T09:00:00.000Z"), done("new", 2, "2026-12-25T09:00:00.000Z"), done("mid", 3, "2026-12-20T09:00:00.000Z")], ["complete"]);
  expect(complete.map((g) => g.id)).toEqual(["new", "mid", "old"]);
});
