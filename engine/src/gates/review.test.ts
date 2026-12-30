import { expect, it } from "vitest";
import { reviewPrompt, type ReviewFacts } from "./review.ts";

const facts: ReviewFacts = { task: "Review it.", objective: "Export the report.", workTask: "Do what the objective says.", reply: "Done.", changes: { files: ["A\ta.ts"], since: "abc" }, answers: [] };

it("tells a reviewer what was asked, what was done, and what to do", () => {
  expect(reviewPrompt(facts)).toBe(`# Your task

Review it.

# The goal the work is for

Export the report.

# What the work was asked to do

Do what the objective says.

# The work to judge

The agent doing the work replied as below. Where it says it did something, check that it did.

> Done.

## Files it changed

A	a.ts

If you can run git, \`git diff abc..HEAD\` shows the changes.

Judge the work, and don't change it: a review that changes files doesn't count. Your findings are all the agent doing the work will see.

If you can't judge it without something only a person has, put that in \`question\` instead of failing the work for it.`);
});

it("lists only so many files, and none without a worktree", () => {
  const files = Array.from({ length: 203 }, (_, i) => `A\t${i}.ts`);
  expect(reviewPrompt({ ...facts, changes: { files, since: "abc" } })).toContain("A\t199.ts\n...and 3 more\n");
  expect(reviewPrompt({ ...facts, changes: { files: [], since: "abc" } })).toContain("No files were changed.");
  expect(reviewPrompt({ ...facts, changes: undefined })).not.toContain("Files it changed");
});
