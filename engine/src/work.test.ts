import { expect, it } from "vitest";
import { whatToDo } from "./gates/index.ts";
import { withReply } from "./prompt-parts.ts";
import type { History } from "./state.ts";
import { workPrompt, workRules, type WorkFacts } from "./work.ts";

const first: WorkFacts = { objective: "Export the report.", task: "Do what the objective says.", agent: "coder", history: [], whatToDo: undefined, partway: false };

it("tells a worker its goal and task", () => {
  expect(workPrompt(first)).toBe(`# The goal

Export the report.

# Your task

Do what the objective says.`);
});

it("gives it the facts about its role as instructions, and not how to behave", () => {
  expect(workRules({ committed: true })).toBe(`# Working on this goal

Your changes are committed for you when you finish: don't commit them or switch branches.

To ask a person something, stop there and finish with it as your \`reply\`, and \`question\` as the \`outcome\`, also partway through the task: once they answer, you go on from where you were. That reply is all they see, so put everything in it that they need to know to answer, such as a plan it's about, and end it with what you're asking.

What a person says during the goal wins over the task, and the latest wins over what they said before.`);
  expect(workRules({ committed: false })).not.toContain("commit");
});

it("tells it what happened in order, and last what to do now, when its work was sent back", () => {
  const history: History = [
    { agent: "coder", question: "Commas?", answer: "Semicolons." },
    { reply: "Done.\nTested." },
    { sentBack: "Next to Print." },
    { reply: "Moved it." },
    { agent: "reviewer", question: "Is it urgent?", answer: "No." },
  ];
  const prompt = workPrompt({ ...first, history, whatToDo: whatToDo({ gate: "review", findings: "Quote them." }) });
  expect(prompt.slice(prompt.indexOf("# Your work so far"))).toBe(`# Your work so far

You've worked on this before, and any files from it are in this folder.

You asked:

> Commas?

A person answered: Semicolons.

You finished, and said:

> Done.
> Tested.

A person replied: Next to Print.

You finished, and said:

> Moved it.

A reviewer asked:

> Is it urgent?

A person answered: No.

# What to do now

A reviewer didn't accept the work. Fix this:

Quote them.`);
});

it("says what to do now for each way the work can come back", () => {
  const now = (facts: Partial<WorkFacts>) => workPrompt({ ...first, history: [{ reply: "Done." }], ...facts }).split("# What to do now\n\n")[1];
  expect(now({ whatToDo: whatToDo({ gate: "check", findings: "`x` failed:\n\nno" }) })).toBe("A check failed. Fix this:\n\n`x` failed:\n\nno");
  expect(now({ whatToDo: whatToDo({ gate: "approval", findings: "Let's do more." }) })).toBe("Go on from the last thing the person said.");
  const stopped = "You stopped partway. Anything you changed is in this folder: check it, and go on from there.";
  expect(now({ partway: true })).toBe(stopped);
  expect(now({ whatToDo: "Fix this.", partway: true })).toBe(`Fix this.\n\n${stopped}`);
});

it("keeps the replies a person sent back, and the last", () => {
  const first = withReply([], "1");
  expect(first).toEqual([{ reply: "1" }]);
  expect(withReply(first, "2")).toEqual([{ reply: "2" }]); // a check or reviewer sent it back
  const asked = { agent: "reviewer", question: "?", answer: "!" };
  const sentBack = [...first, asked, { sentBack: "No." }];
  expect(withReply(sentBack, "2")).toEqual([...sentBack, { reply: "2" }]);
  expect(withReply([...first, asked], "2")).toEqual([asked, { reply: "2" }]);
  expect(withReply(withReply(sentBack, "2"), "3")).toEqual([...sentBack, { reply: "3" }]);
});
