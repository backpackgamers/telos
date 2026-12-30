// Changing a built goal file's limits: for a goal with its own instead of the project's, or
// so one that reached a limit can go on. The rest of the file, comments included, stays as it was.
import { parseGoal } from "@telos/engine";
import { editProject, projectSections } from "./project-edit.ts";

/** A goal's limits, as its file names them. */
export const LIMIT_NAMES = ["maxRounds", "maxTokens", "maxMinutes", "maxCostUsd"] as const;

/** Null takes a limit away. Those left out stay as they are. */
export type LimitChanges = { [name in (typeof LIMIT_NAMES)[number]]?: number | null };

/** What's wrong with them, if anything. */
export function limitProblems(limits: LimitChanges): string[] {
  const errors: string[] = [];
  for (const name of LIMIT_NAMES) {
    const value = limits[name];
    if (value === undefined || value === null) continue;
    if (name === "maxCostUsd") {
      if (!(value > 0)) errors.push(`${name} must be more than 0`);
    } else if (!Number.isInteger(value)) errors.push(`${name} must be a whole number`);
    else if (value < 1) errors.push(`${name} must be at least 1`);
  }
  return errors;
}

/** The goal file with these limits in its `guardrails`, or what's wrong. */
export function setLimits(goalText: string, limits: LimitChanges): { ok: true; text: string } | { ok: false; errors: string[] } {
  const errors = limitProblems(limits);
  if (errors.length > 0) return { ok: false, errors };
  if (!projectSections(goalText).ok) return { ok: false, errors: ["the goal file can't be read"] };

  let text = goalText;
  // A goal file's guardrails are written as a project's are.
  for (const name of LIMIT_NAMES) if (limits[name] !== undefined) text = editProject(text, "guardrails", name, limits[name] ?? undefined);
  const parsed = parseGoal(text);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.map((e) => `${e.path}: ${e.message}`) };
  return { ok: true, text };
}
