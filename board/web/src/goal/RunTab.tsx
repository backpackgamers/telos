// The top of the Run tab: how the goal ended, and what it has used.
import { costText } from "@telos/engine/tokens";
import type { GoalDetail } from "../api.ts";
import { formatTokens, type Part, type StepView } from "../rounds.ts";
import { restedAs } from "../ui.tsx";
import { ShowMore } from "./parts.tsx";

/** How it ended, or why it stopped. */
export function Outcome({ goal, onLimits }: { goal: GoalDetail; /** Opens the form for its limits. */ onLimits: () => void }) {
  const { status, outcome } = goal;
  const ended = goal.column === "complete" && status !== "passed";
  if (status === "interrupted" && !ended)
    return (
      <section className="notice stack tight">
        <strong>Interrupted by a restart</strong>
        <p>The board stopped while it ran. Resume goes on from its saved progress.</p>
      </section>
    );
  if ((!outcome && !ended) || status === "running" || status === "waiting") return null;
  const details = outcome && (
    <>
      {(outcome.message || outcome.summary) && (
        <ShowMore>
          <div className="stack tight">
            {outcome.message && <p style={{ whiteSpace: "pre-wrap" }}>{outcome.message}</p>}
            {outcome.summary && (
              <div className="stack tight">
                <h4>What the last agent said</h4>
                <p style={{ whiteSpace: "pre-wrap" }}>{outcome.summary}</p>
              </div>
            )}
          </div>
        </ShowMore>
      )}
    </>
  );
  if (ended)
    return (
      <section className="notice ended stack tight">
        <strong>Ended</strong>
        <p>Before that: {restedAs(outcome)}.</p>
        {details}
        {goal.plan?.branch && <p className="hint">See what it changed, and merge it, in Workspace.</p>}
      </section>
    );
  switch (status) {
    case "passed":
      return (
        <section className="notice success stack tight">
          <strong>Passed</strong>
          {details}
          {goal.plan?.branch && <p className="hint">See what it changed, and merge it, in Workspace.</p>}
        </section>
      );
    case "stopped":
      return (
        <section className="notice stack tight">
          <strong>You stopped it</strong>
          {details}
          <p className="hint">Resume goes on from where it stopped.</p>
        </section>
      );
    case "limit":
      return (
        <section className="notice error stack tight">
          <strong>{restedAs(outcome)}</strong>
          {details}
          <p className="hint">What it used still counts, so raise or clear the limit first. Then Resume goes on from where it stopped.</p>
          <button className="btn small" style={{ justifySelf: "start" }} onClick={onLimits}>
            Change limits
          </button>
        </section>
      );
    default:
      return (
        <section className="notice error stack tight">
          <strong>{status === "failed" ? "Failed" : "It needs input"}</strong>
          {details}
          <p className="hint">Resume tries again from its saved progress.</p>
        </section>
      );
  }
}

/** What it has used: tokens, minutes, rounds and cost, against the goal's limits, as the engine counts them. */
export function Usage({ goal, view }: { goal: GoalDetail; view: StepView[] }) {
  const limits = goal.plan?.guardrails;
  if (!limits || !goal.stats) return null;
  const { maxTokens, maxMinutes, maxRounds, maxCostUsd } = limits;
  const { tokens, minutes } = goal.stats.used;
  const current = [...view].reverse().find((s) => s.rounds.length > 0);
  const meter = (used: number, max: number) => {
    const v = Math.min(100, (used / max) * 100);
    return (
      <div className={`meter${v >= 100 ? " full" : v >= 80 ? " near" : ""}`}>
        <i style={{ "--v": `${v}%` } as React.CSSProperties} />
      </div>
    );
  };
  return (
    <section className="panel">
      <header className="spread">
        <h3>Usage</h3>
        <span className="hint">As the engine counts it</span>
      </header>
      <div className="body">
        <div className="stats">
          <div className="stat limit">
            <span className="label">Tokens</span>
            <b>
              {formatTokens(tokens)}
              <small>{maxTokens === undefined ? "no limit" : `/ ${formatTokens(maxTokens)}`}</small>
            </b>
            {maxTokens !== undefined && meter(tokens, maxTokens)}
          </div>
          <div className="stat limit">
            <span className="label">Minutes</span>
            <b>
              {Math.round(minutes)}
              <small>{maxMinutes === undefined ? "no limit" : `/ ${maxMinutes}`}</small>
            </b>
            {maxMinutes !== undefined && meter(minutes, maxMinutes)}
          </div>
          {current && (
            <div className="stat limit">
              <span className="label">Rounds of {current.id}</span>
              <b>
                {current.rounds.length}
                <small>{maxRounds === undefined ? "no limit" : `/ ${maxRounds}`}</small>
              </b>
              <div className="pips">
                {Array.from({ length: Math.max(maxRounds ?? 0, current.rounds.length) }, (_, i) => {
                  const round = current.rounds[i];
                  const parts = round?.parts.filter((p): p is Part => !!p) ?? [];
                  const tone = !round ? "" : parts.some((p) => p.busy) ? "working" : parts.some((p) => p.tone === "error") ? "error" : parts.every((p) => p.tone === "success") ? "success" : "";
                  return <i key={i} className={tone} title={`Round ${i + 1}`} />;
                })}
              </div>
            </div>
          )}
          {maxCostUsd !== undefined && (
            <div className="stat limit">
              <span className="label">Cost</span>
              <b>
                {costText(goal.stats.costUsd ?? 0)}
                <small>/ {costText(maxCostUsd)}</small>
              </b>
              {meter(goal.stats.costUsd ?? 0, maxCostUsd)}
            </div>
          )}
          {goal.stats?.turns !== undefined && (
            <div className="stat quiet">
              <span className="label">Turns</span>
              <b>{goal.stats.turns}</b>
            </div>
          )}
          {maxCostUsd === undefined && goal.stats?.costUsd !== undefined && (
            <div className="stat quiet">
              <span className="label">Cost</span>
              <b>{costText(goal.stats.costUsd)}</b>
              <span className="note">as the runner reports it</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
