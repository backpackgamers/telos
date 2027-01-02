// A goal's limits: the fields, for before it starts, and the panel that changes them after.
import { useEffect, useRef, useState } from "react";
import { send, type GoalDetail, type LimitChanges } from "../api.ts";
import { Errors } from "../ui.tsx";

const LIMITS = [
  ["maxTokens", "Tokens"],
  ["maxMinutes", "Minutes"],
  ["maxRounds", "Rounds a step"],
  ["maxCostUsd", "Cost in dollars"],
] as const;
type LimitName = (typeof LIMITS)[number][0];
/** As typed. Empty is no limit. */
export type LimitTexts = Partial<Record<LimitName, string>>;

export const limitTexts = (limits: Partial<Record<LimitName, unknown>>) => Object.fromEntries(LIMITS.map(([name]) => [name, String(limits[name] ?? "")])) as Record<LimitName, string>;
export const limitsFrom = (texts: LimitTexts): LimitChanges => Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, text === "" ? null : Number(text)]));
export const sameLimits = (a: LimitChanges, b: LimitChanges) => LIMITS.every(([name]) => a[name] === b[name]);

export function LimitFields({ values, onChange, note }: { values: LimitTexts; onChange: (name: LimitName, text: string) => void; note?: (name: LimitName) => string | undefined }) {
  return (
    <div className="row wrap" style={{ alignItems: "start" }}>
      {LIMITS.map(([name, label]) => (
        <label className="field" key={name}>
          <span>{label}</span>
          <input className="input" type="number" {...(name === "maxCostUsd" ? { min: 0.01, step: "any" } : { min: 1, step: 1 })} placeholder="No limit" value={values[name] ?? ""} onChange={(e) => onChange(name, e.target.value)} />
          {note?.(name) && <span className="hint">{note(name)}</span>}
        </label>
      ))}
    </div>
  );
}

/** The limits it runs with, to change while it isn't running. `open` opens the form. */
export function Limits({ goal, limits, open }: { goal: GoalDetail; limits: NonNullable<GoalDetail["plan"]>["guardrails"]; open: boolean }) {
  // Not while it runs, which started with these, nor once it's complete, which won't run again.
  const changeable = goal.status !== "running" && goal.status !== "waiting" && goal.column !== "complete";
  const [editing, setEditing] = useState<LimitTexts>();
  const [errors, setErrors] = useState<string[]>();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) setEditing((had) => had ?? limitTexts(limits));
  }, [open]);
  // Once the form is there, since it's taller.
  const form = editing !== undefined;
  useEffect(() => {
    if (open && form) panel.current?.scrollIntoView({ block: "center" });
  }, [open, form]);
  const close = () => {
    setEditing(undefined);
    setErrors(undefined);
  };
  const save = async () => {
    if (!editing) return;
    const done = await send("PATCH", `/api/goals/${goal.id}/limits`, limitsFrom(editing));
    if (done.ok) close();
    else setErrors(done.errors);
  };
  return (
    <section className="panel" ref={panel}>
      <header className="spread">
        <h3>Limits</h3>
        {changeable && !editing ? (
          <button className="btn small" onClick={() => setEditing(limitTexts(limits))}>
            Change
          </button>
        ) : (
          <span className="hint">What it used is in the Run tab</span>
        )}
      </header>
      <div className="body">
        {editing && changeable ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <LimitFields values={editing} onChange={(name, text) => setEditing({ ...editing, [name]: text })} />
            <Errors errors={errors} />
            <p className="hint">Leave one empty for no limit. What it has used still counts. The goal's file keeps the new limits, and Resume goes on with them.</p>
            <div className="row">
              <button className="btn small primary" type="submit">
                Save
              </button>
              <button className="btn small" type="button" onClick={close}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="stats">
            {LIMITS.map(([name, label]) => (
              <div className={`stat${limits[name] === undefined ? " quiet" : ""}`} key={name}>
                <span className="label">{label}</span>
                <b>{limits[name]?.toLocaleString() ?? "No limit"}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
