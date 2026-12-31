import { expect, it } from "vitest";
import { REVIEW_RULES, reviewPrompt, type ReviewFacts } from "./review.ts";

const facts: ReviewFacts = {
  objective: "Export the report.",
  workTask: "Do what the objective says.\n\nAsk a person only when you must.",
  history: [
    { agent: "coder", question: "Commas?", answer: "Semicolons." },
    { reply: "Done." },
    { agent: "reviewer", question: "Is it urgent?", answer: "No." },
    { sentBack: "Next to Print." },
    { reply: "Moved it." },
  ],
  reviewer: "reviewer",
  worker: "coder",
  changes: { files: ["A\ta.ts"], since: "abc" },
  task: "Review it.",
};

it("tells a reviewer what was asked and done, and last what to do", () => {
  expect(reviewPrompt(facts)).toBe(`# The goal

Export the report.

# The worker's task

> Do what the objective says.
> 
> Ask a person only when you must.

# The worker's work

The worker asked:

> Commas?

A person answered: Semicolons.

The worker finished, and said:

> Done.

You asked:

> Is it urgent?

A person answered: No.

A person replied: Next to Print.

The worker finished, and said:

> Moved it.

## Files it changed

A	a.ts

If you can run git, \`git diff abc..HEAD\` shows the changes.

# Your task

Review it.`);
});

it("gives it the facts about its role as instructions", () => {
  expect(REVIEW_RULES).toBe(`# Reviewing for this goal

Another agent, the worker, did the work. Judge it, and don't change it: a review that changes files doesn't count. Your reply is all the worker will see.

To ask a person something, stop there and finish with it as your \`reply\`, and \`question\` as the \`outcome\`, also partway through the task: once they answer, you go on from where you were. That reply is all they see, so put everything in it that they need to know to answer, such as a plan it's about, and end it with what you're asking.

What a person says during the goal wins over the task, and the latest wins over what they said before.`);
});

it("lists only so many files, and none without a worktree", () => {
  const files = Array.from({ length: 203 }, (_, i) => `A\t${i}.ts`);
  expect(reviewPrompt({ ...facts, changes: { files, since: "abc" } })).toContain("A\t199.ts\n...and 3 more\n");
  expect(reviewPrompt({ ...facts, changes: { files: [], since: "abc" } })).toContain("No files were changed.");
  expect(reviewPrompt({ ...facts, changes: undefined })).not.toContain("Files it changed");
});
