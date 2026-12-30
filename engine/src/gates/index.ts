import type { Gate } from "../goal.ts";
import { approval } from "./approval.ts";
import { check } from "./check.ts";
import type { GateKind, GateRun, Verdict } from "./gate.ts";
import { review } from "./review.ts";

const gates: { [T in Gate["type"]]: GateKind<Extract<Gate, { type: T }>> } = { check, review, approval };

export function judge(gate: Gate, run: GateRun): Promise<Verdict> {
  // The gate and its kind have the same type, which TypeScript can't tell.
  return (gates[gate.type] as GateKind<Gate>).judge(gate, run);
}

export const fromPerson = (gate: Gate["type"]): boolean => gates[gate].fromPerson === true;
export const whatToDo = ({ gate, findings }: { gate: Gate["type"]; findings: string }): string => gates[gate].whatToDo(findings);
