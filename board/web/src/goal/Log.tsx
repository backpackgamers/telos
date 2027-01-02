// A goal's log, or an agent's, as lines that are followed while they come.
import { useLayoutEffect, useRef } from "react";
import type { GoalDetail } from "../api.ts";
import { logLines } from "../rounds.ts";
import { Loader, timeOf } from "../ui.tsx";

/** The goal's own log: what happens outside the rounds, such as starting, setup and how it ended. */
export function GoalLog({ goal, events, title }: { goal: GoalDetail; events: GoalDetail["events"]; title: string }) {
  if (events.length === 0) return null;
  return (
    <section className="panel">
      <header>
        <h3>{title}</h3>
      </header>
      <div className="body">
        <Log events={events} busy={goal.status === "running" && events.at(-1)?.type === "command_started"} />
      </div>
    </section>
  );
}

export function Log({ events, busy }: { events: GoalDetail["events"]; busy: boolean }) {
  const lines = logLines(events);
  // It scrolls once it's long: new lines are followed while you're at the end, and not
  // while you've scrolled up to read.
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines.length, busy]);
  return (
    <div
      className="log"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {lines.length === 0 && !busy && (
        <div>
          <span />
          <span className="muted">Nothing yet</span>
        </div>
      )}
      {lines.map((line, i) => (
        <div key={i}>
          <time>{timeOf(line.at)}</time>
          <span className={line.kind === "tool" ? "tool" : line.kind === "denied" ? "tool denied" : line.kind === "muted" ? "muted" : line.kind === "text" ? undefined : `status ${line.kind} plain`} style={{ whiteSpace: "pre-wrap" }}>
            {line.text}
          </span>
        </div>
      ))}
      {busy && (
        <div>
          <span />
          <span className="row">
            <Loader />
            <span className="muted">Working…</span>
          </span>
        </div>
      )}
    </div>
  );
}
