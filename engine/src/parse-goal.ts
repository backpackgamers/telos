// Goal file text → Goal, or what's wrong with it and where. Never touches the
// disk: finding the workspace, agents and skills is resolveGoal's job.
import type { z } from "zod";
import type { Goal } from "./goal.ts";
import { parseFile, type FileError } from "./parse-file.ts";
import { goalV1alpha1 } from "./v1alpha1.ts";

export type ParseResult = { ok: true; goal: Goal } | { ok: false; errors: FileError[] };

/** One schema per version. Each gives the same Goal, so only this file knows there are versions. */
const VERSIONS = new Map<unknown, z.ZodType<Goal>>([["goals/v1alpha1", goalV1alpha1]]);

export function parseGoal(text: string): ParseResult {
  const result = parseFile(text, VERSIONS);
  return result.ok ? { ok: true, goal: result.value } : result;
}
