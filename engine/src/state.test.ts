import { expect, it } from "vitest";
import { goalState } from "./state.ts";

const currentIn = (current: object) =>
  goalState.parse({
    version: 1,
    workspace: { path: "/app", isolation: "none" },
    passedSteps: [],
    current: { step: "s", round: 2, stage: "work", started: false, summary: "Done.", passedGates: [], ...current },
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    minutes: 0,
  }).current;
const feedbackIn = (feedback?: unknown) => currentIn(feedback === undefined ? {} : { feedback })?.feedback;

it("still reads feedback that was saved as text", () => {
  expect(feedbackIn("")).toBeUndefined();
  expect(feedbackIn("## The check's output\n\n`x` failed:\n\n## Not a heading of ours")).toEqual({ gate: "check", findings: "`x` failed:\n\n## Not a heading of ours" });
  expect(feedbackIn("## The reviewer's findings\n\nWrong.")).toEqual({ gate: "review", findings: "Wrong." });
  expect(feedbackIn("## A person's feedback\n\nShorter.")).toEqual({ gate: "approval", findings: "Shorter." });
  expect(feedbackIn({ gate: "check", findings: "No." })).toEqual({ gate: "check", findings: "No." });
  expect(feedbackIn()).toBeUndefined();
});

it("makes a history of progress saved before there was one", () => {
  const answers = [{ agent: "coder", question: "?", answer: "!" }];
  expect(currentIn({ answers, feedback: "## A person's feedback\n\nShorter." })?.history).toEqual([...answers, { reply: "Done." }, { sentBack: "Shorter." }]);
  expect(currentIn({ answers, feedback: "## The reviewer's findings\n\nWrong." })?.history).toEqual([...answers, { reply: "Done." }]);
  expect(currentIn({ round: 1, answers, summary: "", feedback: "" })?.history).toEqual(answers); // still in its first round
  expect(currentIn({ history: [{ reply: "New." }] })?.history).toEqual([{ reply: "New." }]);
});
