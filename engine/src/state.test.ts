import { expect, test } from "vitest";
import { extraRounds } from "./state.ts";

test("rounds from sending work back count only while maxRounds is the one they were added to", () => {
  expect(extraRounds({ extraRounds: 2, extraFor: 5 }, 5)).toBe(2);
  expect(extraRounds({ extraRounds: 2, extraFor: 5 }, 7)).toBe(0);
  // Saved before extraFor was.
  expect(extraRounds({ extraRounds: 3 }, 5)).toBe(0);
  expect(extraRounds({ extraRounds: 0 }, 5)).toBe(0);
});
