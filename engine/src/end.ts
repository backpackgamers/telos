import type { GoalResult } from "./run-goal.ts";

/** Ends the goal from anywhere in it. */
export class End extends Error {
  // Error's own, but it can be added to.
  declare message: string;
  readonly status: Exclude<GoalResult["status"], "passed">;
  readonly limit: GoalResult["limit"];

  constructor(status: End["status"], message: string, limit?: GoalResult["limit"]) {
    super(message);
    this.status = status;
    this.limit = limit;
  }
}
