// What the prompts of workers and reviewers share, and the instructions that agents of
// every vendor get. What only one of them is told is in work.ts and gates/.
import path from "node:path";
import { FRONTMATTER } from "./agent-file.ts";
import type { ResolvedAgent, ResolvedSkill } from "./resolve-goal.ts";
import { skillFolder, type RunRequest, type RunResult } from "./runner.ts";
import type { History } from "./state.ts";

/** So another agent can tell where the text starts and ends, and doesn't take it as its own instructions. */
export const quote = (text: string): string => (text.trim() || "(It said nothing.)").replace(/^/gm, "> ");

/** The step so far, as a worker or a reviewer is told it. `you` and `worker` are agents' keys in the goal. */
export function historyText(history: History, role: "worker" | "reviewer", { you, worker }: { you: string; worker: string }): string {
  const asker = (agent: string) => (agent === you ? "You" : agent === worker ? "The worker" : "A reviewer");
  return history
    .map((entry) => {
      if ("question" in entry) return `${asker(entry.agent)} asked:\n\n${quote(entry.question)}\n\nA person answered: ${entry.answer}`;
      if ("reply" in entry) return `${role === "worker" ? "You" : "The worker"} finished, and said:\n\n${quote(entry.reply)}${entry.accepted ? "\n\nA person had nothing more to ask." : ""}`;
      return `A person replied: ${entry.sentBack}`;
    })
    .join("\n\n");
}

/** The history once the worker finished again. Its last reply goes, unless a person accepted it, or sent it back: what they said is about it. */
export function withReply(history: History, reply: string, { accepted = false } = {}): History {
  const last = history.findLastIndex((entry) => "reply" in entry);
  const kept = history.slice(last).some((entry) => "sentBack" in entry || ("accepted" in entry && entry.accepted));
  return [...history.filter((_, i) => i !== last || kept), { reply, ...(accepted && { accepted }) }];
}

const FILES_CHANGED = "Files in this folder were changed while you waited, so look again at those you rely on.";

/** For an agent that goes on in the session where it asked. */
export function answeredPrompt({ question, answer, filesChanged }: { question: string; answer: string; filesChanged: boolean }): string {
  return [
    `A person answered your question:\n\n${quote(question)}\n\nThe answer: ${answer}`,
    ...(filesChanged ? [FILES_CHANGED] : []),
    "Where the answer differs from the task, it wins. Go on from where you were, and finish as you were told to.",
  ].join("\n\n");
}

/** For an agent that goes on in the session where it finished, in an interactive step. */
export function repliedPrompt({ reply, filesChanged }: { reply: string; filesChanged: boolean }): string {
  return [
    `A person replied:\n\n${quote(reply)}`,
    ...(filesChanged ? [FILES_CHANGED] : []),
    "Do what they ask for. If they only asked something, answer it without changing anything. Where they differ from the task, they win. Then finish as you were told to.",
  ].join("\n\n");
}

/** What to do now, for an agent in a new session, when a person's words are the last of the history. */
export const GO_ON_FROM_PERSON = "Go on from the last thing the person said.";

/** Text from a field of the form an agent replied in. */
export const field = (result: RunResult, name: string): string | undefined => {
  const value = (result.answer as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" ? value.trim() : undefined;
};
/** A worker's or reviewer's reply, all it has to say. An agent that didn't answer in the form asked for still said something. */
export const replyIn = (result: RunResult): string => field(result, "reply") || result.text;
export const outcomeIn = (result: RunResult): string | undefined => field(result, "outcome");
export const questionIn = (result: RunResult): string | undefined =>
  outcomeIn(result) === "question" ? field(result, "reply") || "It has a question, but didn't say what." : undefined;

/** Facts that are true for workers and reviewers. How they should behave is for the loop's prompts to say. */
export const SHARED_RULES = [
  "To ask a person something, stop there and finish with it as your `reply`, and `question` as the `outcome`, also partway through the task: once they answer, you go on from where you were. That reply is all they see, so put everything in it that they need to know to answer, such as a plan it's about, and end it with what you're asking.",
  "What a person says during the goal wins over the task, and the latest wins over what they said before.",
];

/**
 * In the forms of both, whose `reply` is all they say, and `outcome` what it is. That comes last,
 * so they choose it for what they wrote. When to ask is up to the loop, so these mustn't say.
 */
export const QUESTION_REPLY = "Or what you want to ask a person, with everything they need to know to answer. Nothing else you say is passed on.";
export const QUESTION_OUTCOME = "`question` if you can't finish until a person answers your reply.";

/**
 * The instructions agents of every vendor get, in order: what people wrote, then what
 * telos adds about its role and where it works. A runner adds what's true only
 * for its own, such as what its shell runs, and gives them to the agent when its session starts.
 */
export function commonInstructions({ agent, instructions, skillsDir, rules, scratchDir }: RunRequest): string[] {
  return [agent.instructions, ...instructions, skillsSection(agent, skillsDir), rules, scratchSection(scratchDir)].filter(Boolean);
}

export function scratchSection(scratchDir: string): string {
  return `# The scratch folder\n\nDo your work in the project, the folder you start in. Only for what isn't part of the work, such as notes or a clone of another repo, there's a folder outside it:\n\n${scratchDir}\n\nWhat you can do there depends on your tools. Every agent on this goal shares it, so what's there may be from earlier, and out of date. It's deleted later: what has to last goes in the project.`;
}

/**
 * The ones it lists are given in full. Of the ones it's offered, what each is for and
 * where its SKILL.md is, to read when one applies. Empty when it has none.
 */
function skillsSection({ skills, offeredSkills }: Pick<ResolvedAgent, "skills" | "offeredSkills">, skillsDir: string | undefined): string {
  if (!skillsDir) return "";
  const folder = (s: ResolvedSkill) => path.join(skillsDir, skillFolder(s.name));
  const sections: string[] = [];
  if (skills.length > 0) {
    const given = skills.map((s) => {
      const content = s.files["SKILL.md"]!.toString("utf8");
      const body = (FRONTMATTER.exec(content)?.[2] ?? content).trim();
      const others = Object.keys(s.files).some((file) => file !== "SKILL.md") ? `\n\nIts other files are in ${folder(s)}.` : "";
      return `## ${s.name}\n\n${body}${others}`;
    });
    sections.push("# Your skills", "Follow these skills where they apply.", ...given);
  }
  if (offeredSkills.length > 0) {
    const list = offeredSkills.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, " ")}\n  ${path.join(folder(s), "SKILL.md")}`);
    sections.push(
      "# Skills you can use",
      "These skills may help with this task. When one applies, read its SKILL.md first and follow it. A skill's other files are in the same folder.",
      list.join("\n"),
    );
  }
  return sections.join("\n\n");
}
