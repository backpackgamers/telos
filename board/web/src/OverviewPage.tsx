// Every project at once: what needs you, what's running, and what finished lately.
import { costText } from "@telos/engine/tokens";
import type { ReactNode } from "react";
import { useToMerge, type GoalSummary, type ProjectSummary } from "./api.ts";
import { formatTokens } from "./rounds.ts";
import { href } from "./router.ts";
import { ago, Doing, Ended, Icon, restedAs, Status } from "./ui.tsx";

/** How long a finished goal is listed. */
const LATELY = 3 * 24 * 60 * 60 * 1000;

export function OverviewPage({ projects, goals }: { projects: ProjectSummary[]; goals: GoalSummary[] }) {
  const projectOf = (goal: GoalSummary) => projects.find((p) => p.id === goal.projectId)?.name;
  // An agent is paused on a question or an approval, so those come first. Then the longest wait.
  const needsYou = goals.filter((g) => g.column === "input").sort((a, b) => Number(!a.waiting) - Number(!b.waiting) || a.lastAt.localeCompare(b.lastAt));
  const running = goals.filter((g) => g.column === "progress");
  const since = new Date(Date.now() - LATELY).toISOString();
  const finished = goals.filter((g) => g.column === "complete" && g.lastAt >= since).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  const toMerge = useToMerge(finished);

  return (
    <main className="page">
      <div className="page-inner overview">
        <div className="spread">
          <h1>Overview</h1>
          <span className="muted small">All projects</span>
        </div>
        {needsYou.length === 0 && <p className="muted">Nothing needs you now.</p>}
        <Section title="Needs you" count={needsYou.length}>
          {needsYou.map((goal) => (
            <Row key={goal.id} goal={goal} under={[projectOf(goal), whereIn(goal)]}>
              <td>
                <Why goal={goal} />
              </td>
              <td className="small muted">{ago(goal.lastAt)}</td>
              <td className="act">
                <a className="btn small" href={href("p", goal.projectId, "g", goal.id)}>
                  {goal.waiting?.kind === "question" ? "Answer" : goal.waiting ? "Review" : "Open"}
                </a>
              </td>
            </Row>
          ))}
        </Section>
        <Section title="Running" count={running.length}>
          {running.map((goal) => (
            <Row key={goal.id} goal={goal} under={[projectOf(goal)]}>
              <td>
                <div className="row">
                  <Doing goal={goal} step />
                </div>
              </td>
              <td className="small muted">{goal.tokens !== undefined && `${formatTokens(goal.tokens)} tokens`}</td>
            </Row>
          ))}
        </Section>
        <Section title="Finished lately" count={finished.length}>
          {finished.map((goal) => (
            <Row key={goal.id} goal={goal} under={[projectOf(goal)]} base={toMerge?.get(goal.id)}>
              <td>
                <Said text={goal.outcome?.message ?? goal.outcome?.summary}>
                  <Ended goal={goal} />
                </Said>
              </td>
              <td className="small muted">
                {ago(goal.lastAt)}
                <div>{[goal.tokens !== undefined && `${formatTokens(goal.tokens)} tokens`, goal.outcome?.costUsd !== undefined && costText(goal.outcome.costUsd)].filter(Boolean).join(" · ")}</div>
              </td>
            </Row>
          ))}
        </Section>
      </div>
    </main>
  );
}

/** Left out while there's nothing in it. */
function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <section className="stack tight">
      <h4>
        {title} · {count}
      </h4>
      <div className="panel">
        <table className="table">
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  );
}

/** `base` is the branch its work isn't merged into yet, if there is one. */
function Row({ goal, under, base, children }: { goal: GoalSummary; under: (string | undefined)[]; base?: string | undefined; children: ReactNode }) {
  const left = base && `Not merged into ${base} yet`;
  return (
    <tr>
      <td>
        <a href={href("p", goal.projectId, "g", goal.id)}>
          <b>{goal.title}</b>
        </a>
        {left && (
          <span className="to-merge" role="img" aria-label={left} title={left}>
            <Icon name="merge" />
          </span>
        )}
        <div className="muted small">{under.filter(Boolean).join(" · ")}</div>
      </td>
      {children}
    </tr>
  );
}

const whereIn = ({ waiting, outcome }: GoalSummary) => (waiting ? `${waiting.step} · round ${waiting.round}` : outcome?.step);

/** Why it needs you, and what's asked or went wrong. */
function Why({ goal: { waiting, outcome } }: { goal: GoalSummary }) {
  const text = waiting ? (waiting.kind === "question" ? `${waiting.name ?? waiting.agent}: ${waiting.question}` : waiting.summary) : outcome?.message;
  return (
    <Said text={text}>
      <Status tone={waiting || !outcome ? "waiting" : "error"}>{waiting ? (waiting.kind === "question" ? "A question" : "Your approval") : restedAs(outcome)}</Status>
    </Said>
  );
}

/** A status, and the first lines of what goes with it. */
function Said({ text, children }: { text: string | undefined; children: ReactNode }) {
  return (
    <div className="stack tight">
      {children}
      {text && <div className="small why">{text}</div>}
    </div>
  );
}
