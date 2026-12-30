import { expect, it } from "vitest";
import { whatToDo } from "./gates/index.ts";
import { workPrompt, type WorkFacts } from "./work.ts";

const first: WorkFacts = { objective: "Export the report.", task: "Do what the objective says.", whatToDo: undefined, lastReply: "", answers: [], partway: false, committed: true };

it("tells a worker its goal and task", () => {
  expect(workPrompt(first)).toBe(`# The goal

Export the report.

# Your task

Do what the objective says.

Your changes are committed for you when you finish: don't commit them or switch branches.

If you can't go on without a decision or information that only a person has, and a wrong guess would waste the work, stop and put it in \`question\`, with what they need to know to answer. First find out yourself what you can. Don't ask for permission, or whether the work is good: others check that.`);
  expect(workPrompt({ ...first, committed: false })).not.toContain("commit");
});

it("tells it what happened, and what to do now, when its work was sent back", () => {
  const answers = [{ agent: "coder", question: "Commas?", answer: "Semicolons." }];
  const prompt = workPrompt({ ...first, whatToDo: whatToDo({ gate: "review", findings: "Quote them." }), lastReply: "Done.\nTested.", answers, partway: true });
  expect(prompt.slice(prompt.indexOf("# Your task so far"), prompt.indexOf("Your changes are"))).toBe(`# Your task so far

You worked on this in an earlier round, and any files from it are in this folder. It wasn't accepted yet. Fix what's below.

## What you replied then

> Done.
> Tested.

## The reviewer's findings

Quote them.

# Decided by a person

Where these differ from the task, they win.

"coder" asked:

> Commas?

The answer: Semicolons.

An earlier run on this stopped partway. Anything it changed is in this folder: check it, and go on from there.

`);
});
