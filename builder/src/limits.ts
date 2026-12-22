// Changing a built goal file's limits, so a goal that reached one can go on. The rest of
// the file, comments included, stays as it was.
import { parseGoal } from "@telos/engine";
import { isMap, isScalar, parseDocument } from "yaml";

export interface Limits {
  maxRounds: number;
  maxTokens: number;
  maxMinutes: number;
}

const NAMES = ["maxRounds", "maxTokens", "maxMinutes"] as const;

/** The goal file with these limits in its `guardrails`, or what's wrong. */
export function setLimits(goalText: string, limits: Partial<Limits>): { ok: true; text: string } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  for (const name of NAMES) {
    const value = limits[name];
    if (value === undefined) continue;
    if (!Number.isInteger(value)) errors.push(`${name} must be a whole number`);
    else if (value < 1) errors.push(`${name} must be at least 1`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const doc = parseDocument(goalText);
  const guardrails = doc.errors.length === 0 && isMap(doc.contents) ? doc.get("guardrails", true) : undefined;
  if (!isMap(guardrails)) return { ok: false, errors: [doc.errors.length > 0 ? "the goal file can't be read" : "the goal file has no guardrails"] };
  // Each number replaced where it's written, from the end, so the rest of the file stays byte for byte.
  const edits: { from: number; to: number; value: number }[] = [];
  for (const name of NAMES) {
    const value = limits[name];
    if (value === undefined) continue;
    const node = guardrails.get(name, true);
    if (!isScalar(node) || !node.range) return { ok: false, errors: [`the goal file's guardrails have no ${name}`] };
    edits.push({ from: node.range[0], to: node.range[1], value });
  }
  let text = goalText;
  for (const { from, to, value } of edits.sort((x, y) => y.from - x.from)) text = text.slice(0, from) + String(value) + text.slice(to);
  const parsed = parseGoal(text);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.map((e) => `${e.path}: ${e.message}`) };
  return { ok: true, text };
}
