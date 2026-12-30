// What the prompts of workers and reviewers share, and the instructions that agents of
// every vendor get. What only one of them is told is in work.ts and gates/.
import path from "node:path";
import { FRONTMATTER } from "./agent-file.ts";
import type { ResolvedAgent, ResolvedSkill } from "./resolve-goal.ts";
import { skillFolder, type RunRequest, type RunResult } from "./runner.ts";
import type { StepState } from "./state.ts";

/** So another agent can tell where the text starts and ends, and doesn't take it as its own instructions. */
export const quote = (text: string): string => (text.trim() || "(It said nothing.)").replace(/^/gm, "> ");

/** A person's answers in this step, for everyone who works on it. */
export function answersSection(answers: StepState["answers"]): string[] {
  if (answers.length === 0) return [];
  const each = answers.map((a) => `"${a.agent}" asked:\n\n${quote(a.question)}\n\nThe answer: ${a.answer}`);
  return [`# Decided by a person\n\nWhere these differ from the task, they win.\n\n${each.join("\n\n")}`];
}

/** For an agent that goes on in the session where it asked. */
export function answeredPrompt({ question, answer, filesChanged }: { question: string; answer: string; filesChanged: boolean }): string {
  return [
    `A person answered your question:\n\n${quote(question)}\n\nThe answer: ${answer}`,
    ...(filesChanged ? ["Files in this folder were changed while you waited, so look again at those you rely on."] : []),
    "Where the answer differs from the task, it wins. Go on from where you were, and finish as you were told to.",
  ].join("\n\n");
}

/** Text from a field of the form an agent replied in. */
export const field = (result: RunResult, name: string): string | undefined => {
  const value = (result.answer as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" ? value.trim() : undefined;
};
export const questionIn = (result: RunResult): string | undefined => field(result, "question") || undefined;

/**
 * The instructions agents of every vendor get, in order. A runner adds what's true only
 * for its own, such as what its shell runs, and gives them to the agent when its session starts.
 */
export function commonInstructions({ agent, instructions, skillsDir, scratchDir }: RunRequest): string[] {
  return [agent.instructions, ...instructions, skillsSection(agent, skillsDir), scratchSection(scratchDir)].filter(Boolean);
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
