// Apart from the runner, and importing nothing that runs, so a page can use it too.
import type { Tokens } from "./runner.ts";

/**
 * What counts towards maxTokens. Not cache reads: each turn reads the whole
 * conversation again, so they'd swamp the rest, and they cost about a tenth.
 */
export function countedTokens(t: Omit<Tokens, "complete">): number {
  return t.input + t.output + t.cacheWrite;
}
