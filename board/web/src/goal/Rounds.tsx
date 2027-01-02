// Each step's rounds on the Run tab, and the detail of the part you pick.
import { useState } from "react";
import type { GoalDetail } from "../api.ts";
import { latestPart, timeline, type Part } from "../rounds.ts";
import { Loader, Status, Tabs } from "../ui.tsx";
import { Log } from "./Log.tsx";
import { RoundChanges } from "./parts.tsx";

/** Who does a part, as a tag in the color of what it does. How it went is the status beside it. */
function Who({ kind, who }: { kind: Part["kind"]; who: string }) {
  const tone = { work: "working", check: "validating", review: "reviewing", approval: "waiting" }[kind];
  return <span className={`tag does ${tone}`}>{kind === "approval" ? "you" : who}</span>;
}

/** Each step's rounds, and the log of the part you pick. */
export function Rounds({ goal, view, live }: { goal: GoalDetail; view: ReturnType<typeof timeline>; live: boolean }) {
  const [picked, setPicked] = useState<{ step: string; round: number; index: number }>();
  // Follow what's going on, until you pick something else. Picking the latest follows again.
  const latest = latestPart(view);
  const shown = picked ?? latest;
  const part = shown && view.steps.find((s) => s.id === shown.step)?.rounds.find((r) => r.round === shown.round)?.parts[shown.index];
  const step = shown && view.steps.find((s) => s.id === shown.step);
  const again = view.steps.some((s) => s.rounds.length > 1);
  // One step is only its rounds, numbered.
  const single = view.steps.length === 1;

  return (
    <section className="panel">
      <header>
        <h3>{single ? "Rounds" : "Steps"}</h3>
      </header>
      <div className="body">
        {/* Steps are numbered, as on the Goal tab. With only one, its rounds are instead. Phones, where a round's parts are stacked, have a label above them. */}
        <div className={`flow${single ? " single" : ""}`}>
          {view.steps.map((s, i) => {
            const at = s.passed ? "passed" : s.rounds.length === 0 ? "not-started" : live ? "now" : "";
            return (
              <section key={s.id} className={`flow-step ${at}`} aria-label={`Step ${i + 1}: ${s.id}${s.passed ? ", passed" : ""}`}>
                {!single && (
                  <span className="round-n" title={s.passed ? "Passed" : undefined}>
                    {i + 1}
                  </span>
                )}
                <div className="stack">
                  {!single && (
                    <div className="row">
                      <b>{s.id}</b>
                      {s.rounds.length === 0 && <Status tone="idle">Not started</Status>}
                    </div>
                  )}
                  {s.rounds.length === 0 ? (
                    <p className="muted small">{i === 0 ? "Its first round hasn't started." : "It starts once the step before it passes."}</p>
                  ) : (
                    <div className="rounds" style={{ "--parts": s.kinds.length } as React.CSSProperties}>
                      {s.rounds.map((round) => (
                        <div className="round" key={round.round} role="group" aria-label={`Round ${round.round}`}>
                          {single && <span className="round-n">{round.round}</span>}
                          {again && <span className="round-label">Round {round.round}</span>}
                          {round.parts.map((p, index) =>
                            p ? (
                              <button
                                key={index}
                                className={`part ${p.tone}${shown?.step === s.id && shown.round === round.round && shown.index === index ? " shown" : ""}`}
                                title={p.status}
                                onClick={() => setPicked(latest?.step === s.id && latest.round === round.round && latest.index === index ? undefined : { step: s.id, round: round.round, index })}
                              >
                                <span className="part-head">
                                  <Who kind={p.kind} who={p.who} />
                                  {p.busy ? (
                                    <span className="row">
                                      <Loader tone={p.tone} />
                                      <Status tone={p.tone} plain>
                                        {p.status}
                                      </Status>
                                    </span>
                                  ) : (
                                    // One that went well is only green at its edge, so the others stand out.
                                    p.tone !== "success" && <Status tone={p.tone}>{p.status || "—"}</Status>
                                  )}
                                </span>
                                {p.nums.length > 0 && <span className="nums">{p.nums.join(" · ")}</span>}
                              </button>
                            ) : (
                              <div key={index} className="part future">
                                <span className="part-head">
                                  <Who kind={s.kinds[index]!} who={s.whos[index] ?? ""} />
                                </span>
                                <span className="nums">{live && round === s.rounds.at(-1) ? "Not yet" : "Not reached"}</span>
                              </div>
                            ),
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Under its own step, so it's clear which step's round it is. */}
                  {part && step?.id === s.id && shown && (
                    <PartDetail part={part} title={`Round ${shown.round} · ${part.kind}`}>
                      {goal.plan?.branch && part.kind === "work" && <RoundChanges key={`${s.id} ${shown.round}`} goal={goal} step={s.id} round={shown.round} busy={part.busy} />}
                    </PartDetail>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** `children` are what it changed, for a tab, if it's work on a branch. */
function PartDetail({ part, title, children }: { part: Part; title: string; children?: React.ReactNode }) {
  type Tab = "log" | "changes" | "told" | "findings";
  const [tab, setTab] = useState<Tab>("log");
  const tabs: [Tab, string][] = [["log", part.busy ? "Live log" : "Log"]];
  if (children) tabs.push(["changes", "Changes"]);
  if (part.told.length > 0) tabs.push(["told", "What it was told"]);
  if (part.findings) tabs.push(["findings", part.kind === "approval" ? "Your feedback" : part.tone === "success" ? "What it checked" : "Findings"]);
  const shown = tabs.some(([t]) => t === tab) ? tab : "log";
  return (
    <div className="panel">
      <header className="stack tight">
        <div className="row">
          <h3>{title}</h3>
          <span className="muted">{part.who}</span>
        </div>
        <Tabs tabs={tabs} value={shown} onChange={setTab} />
      </header>
      <div className="body">
        {/* Waiting for you isn't working: the log's last line already says what it waits for. */}
        {shown === "log" && <Log events={part.events} busy={part.busy && part.tone !== "waiting"} />}
        {shown === "changes" && children}
        {shown === "told" && (
          <div className="stack told">
            {part.told.map(({ what, text }, i) => (
              <div className="stack tight" key={i}>
                <b className="small">{what}</b>
                <pre className="block">{text}</pre>
              </div>
            ))}
          </div>
        )}
        {shown === "findings" && <p className="findings">{part.findings}</p>}
      </div>
    </div>
  );
}
