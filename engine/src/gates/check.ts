import type { Gate } from "../goal.ts";
import type { GateKind } from "./gate.ts";

/** A command that has to succeed. */
export const check: GateKind<Extract<Gate, { type: "check" }>> = {
  async judge({ command }, run) {
    const { ok, output } = await run.runCommand(command);
    return { passed: ok, findings: ok ? "" : `\`${command}\` failed:\n\n${output}` };
  },

  whatToDo: (findings) => `A check failed. Fix this:\n\n${findings}`,
};
