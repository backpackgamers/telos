import { expect, it } from "vitest";
import { whatToDo } from "./gates/index.ts";
import { workPrompt, workRules, type WorkFacts } from "./work.ts";

const first: WorkFacts = { objective: "Export the report.", task: "Do what the objective says.", whatToDo: undefined, lastReply: "", answers: [], partway: false };

it("tells a worker its goal and task", () => {
  expect(workPrompt(first)).toBe(`# The goal

Export the report.

# Your task

Do what the objective says.`);
});

it("gives it the facts about its role as instructions, and not how to behave", () => {
  expect(workRules({ committed: true })).toBe(`# Working on this goal

Your changes are committed for you when you finish: don't commit them or switch branches.

To ask a person something, stop and put it in \`question\`, with what they need to know to answer.

What a person says during the goal wins over the task, and the latest wins over what they said before.`);
  expect(workRules({ committed: false })).not.toContain("commit");
});

it("tells it what happened, and what to do now, when its work was sent back", () => {
  const answers = [{ agent: "coder", question: "Commas?", answer: "Semicolons." }];
  const prompt = workPrompt({ ...first, whatToDo: whatToDo({ gate: "review", findings: "Quote them." }), lastReply: "Done.\nTested.", answers, partway: true });
  expect(prompt.slice(prompt.indexOf("# Your task so far"))).toBe(`# Your task so far

You worked on this in an earlier round, and any files from it are in this folder. It wasn't accepted yet. Fix what's below.

## What you replied then

> Done.
> Tested.

## The reviewer's findings

Quote them.

# Decided by a person

"coder" asked:

> Commas?

The answer: Semicolons.

An earlier run on this stopped partway. Anything it changed is in this folder: check it, and go on from there.`);
});
