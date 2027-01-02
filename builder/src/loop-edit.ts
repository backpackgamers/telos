// Reading and changing one part of a loop file's text, for a form beside the text, as
// agent-edit.ts does for an agent. What's right in a loop is checkLibraryFile's.
import { isMap, isSeq, parseDocument, type Document, type YAMLSeq } from "yaml";
import { setText, yamlText } from "./yaml-text.ts";

export type LoopGate = { type: "check"; command: string } | { type: "review"; agent: string; prompt: string } | { type: "approval" };
export interface LoopStep {
  id: string;
  /** The role that works. */
  agent: string;
  prompt: string;
  /** A person replies each time the agent finishes. Missing is no. */
  interactive?: boolean;
  gates: LoopGate[];
}

/** A list of the loop's: its steps, or the gates of the step at this place. */
export type LoopList = "steps" | { gatesOf: number };

/** The steps as they're written, right or not: what's missing is "". An error if a form can't show them. */
export function loopSteps(text: string): { ok: true; steps: LoopStep[] } | { ok: false; error: string } {
  const doc = parseDocument(text);
  const wrong = doc.errors[0];
  if (wrong) return { ok: false, error: `The YAML can't be read: ${wrong.message.split("\n")[0]!.replace(/:$/, "")}` };
  let file: unknown;
  try {
    file = doc.toJS();
  } catch (err) {
    return { ok: false, error: `The YAML can't be read: ${(err as Error).message}` };
  }
  if (!isObject(file)) return { ok: false, error: "The YAML isn't a loop" };
  const listed = file["steps"] ?? [];
  if (!Array.isArray(listed)) return { ok: false, error: "Its steps must be a list" };
  const steps: LoopStep[] = [];
  for (const [i, step] of (listed as unknown[]).entries()) {
    const gates = isObject(step) ? (step["gates"] ?? []) : undefined;
    const read = isObject(step) && texts(step, ["id", "agent", "prompt"]);
    const interactive = isObject(step) ? step["interactive"] : undefined;
    if (!read || !Array.isArray(gates) || (interactive !== undefined && typeof interactive !== "boolean")) return { ok: false, error: `A form can't show step ${i + 1}` };
    const shown = gates.map(gateOf);
    const odd = shown.indexOf(undefined);
    if (odd >= 0) return { ok: false, error: `A form can't show gate ${odd + 1} of step ${i + 1}` };
    steps.push({ ...(read as Pick<LoopStep, "id" | "agent" | "prompt">), ...(interactive !== undefined && { interactive }), gates: shown as LoopGate[] });
  }
  return { ok: true, steps };
}

function gateOf(gate: unknown): LoopGate | undefined {
  if (!isObject(gate)) return undefined;
  const { type } = gate;
  const fields = type === "check" ? ["command"] : type === "review" ? ["agent", "prompt"] : type === "approval" ? [] : undefined;
  const read = fields && texts(gate, fields);
  return read && ({ type, ...read } as LoopGate);
}

/** The text with a step's name, role or prompt changed, or whether it's interactive. Text that can't be read is left as it is, here and below. */
export function editStep(text: string, step: number, change: Partial<Omit<LoopStep, "gates">>): string {
  return edit(text, (doc) => {
    const { interactive, ...words } = change;
    for (const [key, value] of Object.entries(words)) setText(doc, ["steps", step, key], value);
    if (interactive !== undefined) setInteractive(doc, step, interactive);
  });
}

/** Above its gates, as the templates have it. Without it is no, so that's how no is written. */
function setInteractive(doc: Document, step: number, on: boolean): void {
  const map = doc.getIn(["steps", step]);
  if (!isMap(map)) return;
  if (!on) map.delete("interactive");
  else if (map.has("interactive")) map.set("interactive", true);
  else {
    const gates = map.items.findIndex((pair) => String(pair.key) === "gates");
    map.items.splice(gates === -1 ? map.items.length : gates, 0, doc.createPair("interactive", true));
  }
}

/** The text with a gate's command, role or prompt changed. */
export function editGate(text: string, step: number, gate: number, change: { command?: string; agent?: string; prompt?: string }): string {
  return edit(text, (doc) => {
    for (const [key, value] of Object.entries(change)) setText(doc, ["steps", step, "gates", gate, key], value);
  });
}

/** What new steps and reviews start with, as the starter loops have it. Telos says only how to ask a person something, so when is here. */
const STEP_PROMPT = `Do what the objective says.

Ask a person only for a decision or information that only they have, when a wrong guess
would waste the work. First find out yourself what you can. Don't ask for permission, or
whether the work is good: others check that.`;
const REVIEW_PROMPT = `Review the changes for bugs and missing tests. Where the worker says it did something,
check that it did.

If you can't judge it without something only a person has, ask them instead of failing
the work for it.`;

/** The text with another step at the end, for the role of the one before it. */
export function addStep(text: string): string {
  const read = loopSteps(text);
  if (!read.ok) return text;
  const { steps } = read;
  let n = steps.length + 1;
  while (steps.some((s) => s.id === `step-${n}`)) n++;
  return edit(text, (doc) => add(doc, "steps", { id: `step-${n}`, agent: steps.at(-1)?.agent || "coder", prompt: STEP_PROMPT }));
}

/** The text with another gate at the end of a step's. */
export function addGate(text: string, step: number, type: LoopGate["type"]): string {
  const gate: LoopGate =
    type === "check" ? { type, command: "${test}" } : type === "review" ? { type, agent: "reviewer", prompt: REVIEW_PROMPT } : { type };
  return edit(text, (doc) => add(doc, { gatesOf: step }, gate));
}

/** The text without the step or gate at this place. */
export function removeFrom(text: string, list: LoopList, index: number): string {
  return edit(text, (doc) => {
    const items = itemsOf(doc, list);
    items?.items.splice(index, 1);
    if (items?.items.length === 0 && list !== "steps") doc.deleteIn(pathOf(list));
  });
}

/** The text with the step or gate at this place at another one. */
export function moveIn(text: string, list: LoopList, from: number, to: number): string {
  return edit(text, (doc) => {
    const items = itemsOf(doc, list)?.items;
    if (items?.[from] && items[to]) items.splice(to, 0, ...items.splice(from, 1));
  });
}

function edit(text: string, change: (doc: Document) => void): string {
  if (!loopSteps(text).ok) return text;
  const doc = parseDocument(text.replaceAll("\r\n", "\n"));
  const before = JSON.stringify(doc.toJS());
  change(doc);
  if (JSON.stringify(doc.toJS()) === before) return text;
  const edited = yamlText(doc, text);
  return text.includes("\r\n") ? edited.replaceAll("\n", "\r\n") : edited;
}

const pathOf = (list: LoopList) => (list === "steps" ? ["steps"] : ["steps", list.gatesOf, "gates"]);

function itemsOf(doc: Document, list: LoopList): YAMLSeq | undefined {
  const items = doc.getIn(pathOf(list), true);
  return isSeq(items) ? items : undefined;
}

function add(doc: Document, list: LoopList, item: object): void {
  const items = itemsOf(doc, list);
  if (items) items.add(doc.createNode(item));
  else if (list === "steps" || isMap(doc.getIn(["steps", list.gatesOf]))) doc.setIn(pathOf(list), doc.createNode([item]));
}

/** These fields, which are text or missing. Undefined if one is something else. */
function texts(from: Record<string, unknown>, keys: string[]): Record<string, string> | undefined {
  const values = keys.map((key) => [key, from[key] ?? ""] as const);
  return values.every(([, value]) => typeof value === "string") ? (Object.fromEntries(values) as Record<string, string>) : undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
