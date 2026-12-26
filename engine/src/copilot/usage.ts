// What a Copilot session used. Its log has each model call's tokens and cost as soon as
// the call ends, but it's Copilot's own file and may change. So the runner says when to
// expect a record, and a missing or unreadable one is an error: without them maxTokens
// and maxCostUsd would stop nothing. The usage file is a documented output, written when a run ends.
// See docs/other-vendors.md, "How the runner reads usage".
import { open, readFile } from "node:fs/promises";

export interface Used {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** A hundred billion are a dollar. */
  nanoAiu: number;
}

export const NOTHING: Used = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, nanoAiu: 0 };

const KINDS: Record<string, keyof Used> = { input: "input", output: "output", cache_read: "cacheRead", cache_write: "cacheWrite" };

const combine = (a: Used, b: Used, sign: 1 | -1): Used =>
  Object.fromEntries(Object.entries(a).map(([key, value]) => [key, Math.max(0, value + sign * b[key as keyof Used])])) as unknown as Used;
export const plus = (a: Used, b: Used) => combine(a, b, 1);
export const minus = (a: Used, b: Used) => combine(a, b, -1);

/** Reads a session's log as it grows, from where it ended before this run. */
export class UsageLog {
  readonly #file: string;
  #offset: number;
  #rest: Buffer = Buffer.alloc(0);
  /** This run's so far, compactions included. */
  used = NOTHING;
  /** Model calls with a record. A compaction isn't one: Copilot doesn't print it as a call. */
  calls = 0;
  /** What couldn't be read, if anything. */
  problem: string | undefined;

  constructor(file: string, offset: number) {
    this.#file = file;
    this.#offset = offset;
  }

  /** Whether there was more. The file may not be there yet, or be locked for a moment: then there wasn't. */
  async read(): Promise<boolean> {
    const before = this.used;
    let file;
    try {
      file = await open(this.#file, "r");
      const { size } = await file.stat();
      if (size <= this.#offset) return false;
      const { buffer, bytesRead } = await file.read(Buffer.alloc(size - this.#offset), 0, size - this.#offset, this.#offset);
      this.#offset += bytesRead;
      this.#rest = Buffer.concat([this.#rest, buffer.subarray(0, bytesRead)]);
    } catch {
      return false;
    } finally {
      await file?.close();
    }
    // The last line may be half written.
    const end = this.#rest.lastIndexOf("\n") + 1;
    const lines = this.#rest.subarray(0, end).toString("utf8").split("\n");
    this.#rest = this.#rest.subarray(end);
    for (const line of lines) this.#take(line);
    return this.used !== before;
  }

  #take(line: string): void {
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (record?.type === "session.usage_record") {
      this.calls++;
      this.#add(record.data?.usage, "a model call");
    } else if (record?.type === "session.compaction_complete") {
      const used = record.data?.compactionTokensUsed;
      // One that failed or was cancelled may have used nothing.
      if (used || record.data?.success) this.#add(used, "compacting the session");
    }
  }

  #add(usage: any, what: string): void {
    const cost = usage?.copilotUsage;
    const used = usedIn(cost, usage?.aiCreditsStatus, (details: any[]) => details.map((d) => [d?.tokenType, d?.tokenCount]));
    if (used) this.used = plus(this.used, used);
    else this.problem ??= `Copilot's log has no cost for ${what} (its status: ${usage?.aiCreditsStatus ?? "missing"}). Its format may have changed, or the model isn't GitHub's`;
  }
}

/** The whole session's, from `--usage-output-file`. Undefined if it isn't there, or isn't complete. */
export async function readUsageFile(file: string): Promise<Used | undefined> {
  try {
    const usage = JSON.parse(await readFile(file, "utf8"));
    return usedIn(usage, usage.aiCreditsStatus, (details: object) => Object.entries(details).map(([kind, d]) => [kind, d?.tokenCount]));
  } catch {
    return undefined;
  }
}

function usedIn(cost: any, status: unknown, entries: (details: any) => unknown[][]): Used | undefined {
  if (status !== "complete" || typeof cost?.totalNanoAiu !== "number" || typeof cost.tokenDetails !== "object" || !cost.tokenDetails) return undefined;
  const used: Used = { ...NOTHING, nanoAiu: cost.totalNanoAiu };
  for (const [kind, count] of entries(cost.tokenDetails)) {
    if (typeof count !== "number") return undefined;
    used[KINDS[String(kind)] ?? "input"] += count; // a new kind counts towards maxTokens, to be safe
  }
  return used;
}
