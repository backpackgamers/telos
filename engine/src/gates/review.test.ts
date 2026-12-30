import { expect, it } from "vitest";
import { REVIEW_RULES, reviewPrompt, type ReviewFacts } from "./review.ts";

const facts: ReviewFacts = { task: "Review it.", objective: "Export the report.", workTask: "Do what the objective says.", reply: "Done.", changes: { files: ["A\ta.ts"], since: "abc" }, answers: [] };

it("tells a reviewer what was asked, what was done, and what to do", () => {
  expect(reviewPrompt(facts)).toBe(`# Your task

Review it.

# The goal the work is for

Export the report.

# What the work was asked to do

Do what the objective says.

# The work to judge

The worker replied as below.

> Done.

## Files it changed

A	a.ts

If you can run git, \`git diff abc..HEAD\` shows the changes.`);
});

it("gives it the facts about its role as instructions", () => {
  expect(REVIEW_RULES).toBe(`# Reviewing for this goal

Another agent, the worker, did the work. Judge it, and don't change it: a review that changes files doesn't count. Your findings are all the worker will see.

To ask a person something, stop and put it in \`question\`, with what they need to know to answer.

What a person says during the goal wins over the task, and the latest wins over what they said before.`);
});

it("lists only so many files, and none without a worktree", () => {
  const files = Array.from({ length: 203 }, (_, i) => `A\t${i}.ts`);
  expect(reviewPrompt({ ...facts, changes: { files, since: "abc" } })).toContain("A\t199.ts\n...and 3 more\n");
  expect(reviewPrompt({ ...facts, changes: { files: [], since: "abc" } })).toContain("No files were changed.");
  expect(reviewPrompt({ ...facts, changes: undefined })).not.toContain("Files it changed");
});
