import { expect, it } from "vitest";
import type { EventBody, GoalEvent } from "./events.ts";
import { roundCommits } from "./round-commits.ts";

const log = (...events: EventBody[]): GoalEvent[] => events.map((event, i) => ({ runId: "r", seq: i + 1, at: "", ...event }));
const begin = (step: string, round: number): EventBody => ({ type: "round_started", maxRounds: 3, step, round });
const commit = (step: string, round: number, commit: string): EventBody => ({ type: "commit", commit, step, round });

it("says which commits each round is between", () => {
  const events = log(
    begin("a", 1),
    commit("a", 1, "1"),
    commit("a", 1, "2"), // a person's edits, after the agent's work
    begin("a", 2), // changes nothing
    begin("a", 3),
    begin("a", 3), // resumed
    commit("a", 3, "3"),
    commit("between steps", 0, "4"),
    begin("b", 1),
    commit("b", 1, "5"),
    commit("b", 2, "6"), // edits found when it's resumed, before its round starts
    begin("b", 2),
    commit("b", 2, "7"),
  );
  expect(roundCommits(events, "0")).toEqual([
    { step: "a", round: 1, from: "0", to: "2" },
    { step: "a", round: 2, from: "2", to: "2" },
    { step: "a", round: 3, from: "2", to: "3" },
    { step: "b", round: 1, from: "4", to: "5" },
    { step: "b", round: 2, from: "5", to: "7" },
  ]);
  expect(roundCommits([], "0")).toEqual([]);
});
