// Where cards are on the board, with one being dragged where it would land.
import type { Column, GoalSummary } from "./api.ts";

/** A card held somewhere other than where the server has it: before another, or at the end. */
export interface Placed {
  id: string;
  to: Column;
  before?: string;
}

/** The columns whose order is yours. In Complete it's the newest first, and in the others a card goes where its position puts it. */
export const isOrdered = (column: Column) => column === "backlog" || column === "ready";

export const canMove = (goal: GoalSummary, to: Column) => goal.column === to || (goal.moves as Column[]).includes(to);

/** Each column's goals, in order. */
export function columnsOf(goals: GoalSummary[], columns: readonly Column[], placed?: Placed): Record<Column, GoalSummary[]> {
  const sorted = [...goals].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const found = Object.fromEntries(columns.map((c) => [c, sorted.filter((g) => (g.id === placed?.id ? placed.to : g.column) === c)])) as Record<Column, GoalSummary[]>;
  // By when each last did something, as is how long it stays there.
  found.complete?.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  if (placed && isOrdered(placed.to)) {
    const others = found[placed.to].filter((g) => g.id !== placed.id);
    const card = found[placed.to].filter((g) => g.id === placed.id);
    const at = others.findIndex((g) => g.id === placed.before);
    others.splice(at < 0 ? others.length : at, 0, ...card);
    found[placed.to] = others;
  }
  return found;
}

/** The card that `id` goes before when it's dropped on `over`, among a column's `ids`. Undefined at the end. */
export function landsBefore(ids: string[], id: string, over: string): string | undefined {
  const at = ids.indexOf(over);
  return at < 0 ? undefined : ids.filter((other) => other !== id)[at];
}
