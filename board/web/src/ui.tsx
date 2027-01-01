// Small pieces every page uses.
import type { ReactNode } from "react";
import type { Column, GoalSummary } from "./api.ts";
import type { Tone } from "./rounds.ts";

/** What a goal that reached a limit ran out of. "Stopped" is only for a goal you stopped. */
function outOf(limit: string | undefined): string {
  return limit === "rounds" ? "Out of rounds" : limit === "tokens" ? "Out of tokens" : limit === "minutes" ? "Out of time" : limit === "cost" ? "Out of budget" : "Reached a limit";
}

/** How a goal that didn't pass came to rest: with no outcome, the board stopped while it ran. */
export function restedAs(outcome: GoalSummary["outcome"]): string {
  if (!outcome) return "Interrupted by a restart";
  return outcome.status === "limit" ? outOf(outcome.limit) : outcome.status === "failed" ? "Failed" : outcome.status === "stopped" ? "Stopped" : "Needs input";
}

/** The board's columns, in order, with their names and colors. */
export const COLUMNS: [Column, string, Tone][] = [
  ["backlog", "Backlog", "idle"],
  ["ready", "Ready", "idle"],
  ["progress", "In Progress", "working"],
  ["input", "Needs You", "waiting"],
  ["complete", "Complete", "success"],
  // Only goals you stopped or set aside, so it isn't red.
  ["stopped", "Stopped", "idle"],
];

const ICONS = {
  code: <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M10 12.5 7.5 15l2.5 2.5M14 12.5l2.5 2.5-2.5 2.5" />,
  board: <path d="M3 4h5v16H3zM10 4h5v10h-5zM17 4h4v7h-4z" />,
  overview: <path d="M4 4h7v9H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 17h7v3H4z" />,
  folder: <path d="M3 6h6l2 2h10v11H3z" />,
  search: <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5" />,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /></>,
  merge: <><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M6 21V9a9 9 0 0 0 9 9" /></>,
  branch: <><path d="M6 3v12" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></>,
  switch: <path d="M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4" />,
  diff: <path d="M12 4v10M7 9h10M7 20h10" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />,
  chevron: <path d="m6 9 6 6 6-6" />,
};

export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

export function Status({ tone = "idle", plain, children }: { tone?: Tone; plain?: boolean; children: ReactNode }) {
  return <span className={`status ${tone}${plain ? " plain" : ""}`}>{children}</span>;
}

/** The column a goal is in. Complete is only green for one that passed, not one you ended. */
export function Where({ goal }: { goal: GoalSummary }) {
  const [, label, tone] = COLUMNS.find(([c]) => c === goal.column)!;
  return <Status tone={goal.column === "complete" && goal.status !== "passed" ? "idle" : tone}>{label}</Status>;
}

/** The Continuum loader: Mini for working, Pulse for reviewing, validating and waiting. */
export function Loader({ tone = "working", big }: { tone?: Tone; big?: boolean }) {
  const name = big ? "flow" : tone === "working" ? "mini" : "pulse";
  return <img className="telos-continuum-loader" src={`/loaders/${name}.svg`} alt="" />;
}

/** What a running goal is doing. Its step only when its loop has one: with more, a card says it elsewhere, unless `step`. */
export function Doing({ goal: { now, steps }, step = !steps }: { goal: GoalSummary; step?: boolean }) {
  return (
    <>
      <Loader tone={now?.tone ?? "working"} />
      <Status tone={now?.tone ?? "working"} plain>
        {now ? `Round ${now.round}${now.maxRounds === undefined ? "" : ` of ${now.maxRounds}`}${step ? ` · ${now.step}` : ""} · ${now.doing}` : "Starting"}
      </Status>
    </>
  );
}

/** How a goal in Complete ended: passed, or by you, with what it had come to unless you'd stopped it too. */
export function Ended({ goal: { status, outcome } }: { goal: GoalSummary }) {
  return status === "passed" ? <Status tone="success">Passed</Status> : <Status>Ended{status === "stopped" ? "" : ` · ${restedAs(outcome)}`}</Status>;
}

export function Errors({ errors }: { errors: string[] | undefined }) {
  if (!errors?.length) return null;
  return (
    <ul className="errors" role="alert">
      {errors.map((e, i) => (
        <li key={i}>{e}</li>
      ))}
    </ul>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, plain, end }: { tabs: [T, ReactNode][]; value: T; onChange: (tab: T) => void; plain?: boolean; /** The tab set apart from the others, on the right. */ end?: T }) {
  return (
    <div className="tabs" role="tablist" style={plain ? { border: 0 } : undefined}>
      {tabs.map(([id, label]) => (
        <button key={id} role="tab" className={id === end ? "end" : undefined} aria-selected={value === id} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** The label of the tab that shows a file as text, which goes at the `end`. */
export function YamlTab({ title }: { title: string }) {
  return (
    <span className="row" style={{ gap: 6 }} title={title}>
      <Icon name="code" />
      YAML
    </span>
  );
}

export function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function ago(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : new Date(iso).toLocaleDateString();
}

/** What a push did, and the page to open a pull request, if the host has one. */
export function Pushed({ text, link }: { text: string; link: string | undefined }) {
  return (
    <div className="notice info small">
      {text}{" "}
      {link && (
        <a href={link} target="_blank" rel="noreferrer">
          Open a pull request
        </a>
      )}
    </div>
  );
}

/** Whether a goal's branch is deleted with what's being done. */
export function WithBranch({ branch, checked, disabled, onChange }: { branch: string; checked: boolean; disabled: boolean | undefined; onChange: (checked: boolean) => void }) {
  return (
    <label className="row" style={{ flexWrap: "nowrap" }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Delete its branch <span className="mono">{branch}</span> and its worktree too
      </span>
    </label>
  );
}
