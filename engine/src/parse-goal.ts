// Goal file text → Goal, or what's wrong with it and where. Never touches the
// disk: finding the workspace, agents and skills is resolveGoal's job.
import { LineCounter, isAlias, isMap, isNode, isScalar, isSeq, parseDocument, type Document } from "yaml";
import type { z } from "zod";
import type { Goal } from "./goal.ts";
import { goalV1alpha1 } from "./v1alpha1.ts";

export interface GoalError {
  /** From 1. For something missing, the line of what it's missing from. */
  line: number;
  /** e.g. `steps[1].gates[0].agent`. Empty when it's about the whole file. */
  path: string;
  message: string;
}

export type ParseResult = { ok: true; goal: Goal } | { ok: false; errors: GoalError[] };

type Path = readonly PropertyKey[];

/** One schema per version. Each gives the same Goal, so only this file knows there are versions. */
const VERSIONS = new Map<unknown, z.ZodType<Goal>>([["goals/v1alpha1", goalV1alpha1]]);

export function parseGoal(text: string): ParseResult {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false });
  const fail = (errors: GoalError[]): ParseResult => ({ ok: false, errors: errors.sort((a, b) => a.line - b.line) });

  // Warnings too (e.g. an unknown !tag): the value may not be what was meant.
  const yamlErrors = [...doc.errors, ...doc.warnings];
  if (yamlErrors.length > 0) {
    return fail(yamlErrors.map((e) => ({ line: lines.linePos(e.pos[0]).line, path: "", message: `invalid YAML: ${e.message}` })));
  }

  let data: unknown;
  try {
    data = doc.toJS();
  } catch (err) {
    // e.g. aliases that expand to something huge
    return fail([{ line: 1, path: "", message: `invalid YAML: ${err instanceof Error ? err.message : String(err)}` }]);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return fail([{ line: 1, path: "", message: data === null ? "the file is empty" : "must be a list of fields, starting with apiVersion" }]);
  }

  const errorAt = (path: Path, message: string): GoalError => ({
    line: lines.linePos(offsetOf(doc, path)).line,
    path: formatPath(path),
    message,
  });

  // The version first: without it, there's no saying what else is wrong.
  const version = valueAt(data, ["apiVersion"]);
  const schema = VERSIONS.get(version);
  if (!schema) {
    const supported = [...VERSIONS.keys()].join(", ");
    return fail([errorAt(["apiVersion"], version === undefined ? `is required (${supported})` : `isn't supported; use ${supported}`)]);
  }

  const result = schema.safeParse(data);
  if (result.success) return { ok: true, goal: result.data };
  return fail(
    result.error.issues.flatMap((issue) => {
      if (issue.code === "unrecognized_keys") return issue.keys.map((key) => errorAt([...issue.path, key], "unknown field"));
      if (issue.code === "invalid_key") return [errorAt(issue.path, issue.issues[0]?.message ?? issue.message)];
      const value = valueAt(data, issue.path);
      if (value === undefined) return [errorAt(issue.path, "is required")];
      if (value === null) return [errorAt(issue.path, "is empty")];
      return [errorAt(issue.path, issue.message.replace(/^Invalid input: /, ""))];
    }),
  );
}

function valueAt(data: unknown, path: Path): unknown {
  let value = data;
  for (const key of path) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

/** Where `path` starts in the text, or the closest thing above it that's there. */
function offsetOf(doc: Document, path: Path): number {
  let node: unknown = doc.contents;
  let offset = isNode(node) ? (node.range?.[0] ?? 0) : 0;
  for (const key of path) {
    if (isAlias(node)) node = node.resolve(doc);
    let found: unknown; // what to point at: a field's name, or a list's item
    if (isMap(node)) {
      const pair = node.items.find((p) => String(isScalar(p.key) ? p.key.value : p.key) === String(key));
      found = pair?.key;
      node = pair?.value;
    } else if (isSeq(node)) {
      found = node = node.items[Number(key)];
    } else break;
    if (!isNode(found) || !found.range) break;
    offset = found.range[0];
  }
  return offset;
}

function formatPath(path: Path): string {
  return path.reduce<string>((out, key) => (typeof key === "number" ? `${out}[${key}]` : out ? `${out}.${String(key)}` : String(key)), "");
}
