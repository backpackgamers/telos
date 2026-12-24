// Which commits each round's work is between, from a goal's events, to show what it changed.
import type { GoalEvent } from "./events.ts";

/** `from` and `to` are the same if the round changed nothing, or nothing is committed yet. */
export interface RoundCommits {
  step: string;
  round: number;
  from: string;
  to: string;
}

/**
 * In the order they ran. `startCommit` is where the goal started, from its progress. A
 * commit an agent makes itself has no event, so it counts towards the next one that has.
 */
export function roundCommits(events: readonly GoalEvent[], startCommit: string): RoundCommits[] {
  const rounds: RoundCommits[] = [];
  let head = startCommit;
  for (const event of events) {
    if (event.type !== "round_started" && event.type !== "commit") continue;
    const { step, round } = event;
    const last = rounds.at(-1);
    // A resumed round starts again, and what's committed between steps is in round 0: neither is a new one.
    if (round > 0 && (last?.step !== step || last.round !== round)) rounds.push({ step, round, from: head, to: head });
    if (event.type !== "commit") continue;
    head = event.commit;
    if (round > 0) rounds.at(-1)!.to = head;
  }
  return rounds;
}
