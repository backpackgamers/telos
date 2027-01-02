// A goal once it has started: its buttons and its tabs.
import { Activity, useLayoutEffect, useMemo, useRef, useState } from "react";
import { nameOf, send, type GoalDetail } from "../api.ts";
import { DeleteGoal } from "../DeleteGoal.tsx";
import { EndGoal } from "../EndGoal.tsx";
import { timeline } from "../rounds.ts";
import { ago, Errors, Tabs, YamlTab } from "../ui.tsx";
import { WhatItRuns } from "./GoalTab.tsx";
import { GoalLog } from "./Log.tsx";
import { Rounds } from "./Rounds.tsx";
import { Outcome, Usage } from "./RunTab.tsx";
import { Waiting, type LateReply } from "./Waiting.tsx";
import { Workspace } from "./WorkspaceTab.tsx";
import { Header, GoalText, CopyButton } from "./parts.tsx";

export function StartedGoal({ goal, onMerged, onClose }: { onMerged: () => Promise<void>; goal: GoalDetail; onClose: () => void }) {
  const [tab, setTab] = useState<"goal" | "run" | "workspace" | "file">("run");
  // The tabs share what scrolls, so each one's place is put back when it's shown again.
  const scroll = useRef<HTMLDivElement>(null);
  const places = useRef<Partial<Record<typeof tab, number>>>({});
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = places.current[tab] ?? 0;
  }, [tab]);
  const show = (to: typeof tab) => {
    if (scroll.current) places.current[tab] = scroll.current.scrollTop;
    setTab(to);
  };
  /** Asked for from the notice that a limit ran out: the Goal tab opens on its limits. */
  const [toLimits, setToLimits] = useState(false);
  const [errors, setErrors] = useState<string[]>();
  const live = goal.status === "running" || goal.status === "waiting";
  const view = useMemo(() => timeline(goal.plan?.steps ?? [], goal.events, live, goal.plan?.agents), [goal.plan, goal.events, live]);
  const act = async (action: string) => {
    const done = await send("POST", `/api/goals/${goal.id}/${action}`);
    setErrors(done.ok ? undefined : done.errors);
    // To watch it, as when it first starts.
    if (done.ok && action === "run") (show("run"), setToLimits(false));
  };
  const [ending, setEnding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canEnd = goal.moves.includes("complete");
  const canResume = !live && goal.column !== "complete";
  const started = goal.events[0]?.at;
  // Each start checks again, so only the last one's.
  const sinceStart = goal.events.slice(goal.events.findLastIndex((e) => e.type === "goal_started"));
  // For what shouldn't outlast a start, such as limits you changed but didn't save.
  const starts = goal.events.filter((e) => e.type === "goal_started").length;
  const { waiting } = goal;
  /** A reply that came too late. Here, since what it was to is replaced. */
  const [late, setLate] = useState<LateReply>();
  const warnings = sinceStart.flatMap((e) => (e.type === "warning" ? [e.message] : []));

  return (
    <>
      <header>
        <Header
          goal={goal}
          onClose={onClose}
          actions={
            <>
              {live && (
                <button className="btn small" onClick={() => act("stop")}>
                  Stop
                </button>
              )}
              {!live && (
                <button className="btn small danger" onClick={() => (setDeleting(true), setEnding(false))} disabled={deleting}>
                  Delete
                </button>
              )}
              {canEnd && (
                <button className="btn small" onClick={() => (setEnding(true), setDeleting(false))} disabled={ending}>
                  End goal
                </button>
              )}
              {canResume && (
                <button className="btn small primary" onClick={() => act("run")}>
                  Resume
                </button>
              )}
            </>
          }
        />
        <Tabs
          tabs={[
            ["goal", "Goal"],
            ["run", "Run"],
            ["workspace", "Workspace"],
            ["file", <YamlTab title="The goal file it runs, as text" />],
          ]}
          end="file"
          value={tab}
          onChange={(to) => (show(to), setToLimits(false))}
        />
      </header>
      <div className="scroll" ref={scroll}>
        <Errors errors={errors} />
        {deleting && !live && <DeleteGoal goal={goal} onDeleted={() => (onClose(), void onMerged())} onClose={() => setDeleting(false)} />}
        {ending && canEnd && <EndGoal goal={goal} onClose={() => setEnding(false)} />}
        {/* Hidden, not taken away, so what's typed, picked or opened in a tab is there when you come back. */}
        <Activity mode={tab === "goal" ? "visible" : "hidden"}>
          <WhatItRuns key={starts} goal={goal} toLimits={toLimits} />
        </Activity>
        <Activity mode={tab === "run" ? "visible" : "hidden"}>
          {late && (
            <section className="notice stack tight" aria-label="Your reply wasn't sent">
              <div className="spread">
                <strong>Your reply wasn't sent</strong>
                <div className="row">
                  {late.text && <CopyButton text={late.text} label="Copy it" />}
                  <button className="btn small" onClick={() => setLate(undefined)}>
                    Dismiss
                  </button>
                </div>
              </div>
              <Errors errors={late.errors} />
              {late.text && <p style={{ whiteSpace: "pre-wrap" }}>{late.text}</p>}
            </section>
          )}
          {waiting && <Waiting key={waiting.id} goal={goal} waiting={waiting} onLate={setLate} />}
          {warnings.length > 0 && (
            <section className="notice stack tight">
              <strong>Worth checking</strong>
              {warnings.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </section>
          )}
          {/* For reading once: in the tab, so it scrolls away, after anything waiting for you. */}
          <div className="row small muted wrap">
            {goal.loop && <span>↻ {nameOf(goal.loop)}</span>}
            {goal.plan?.branch && (
              <>
                <span>·</span>
                <span className="mono">{goal.plan.branch}</span>
                {goal.plan.base && <span>from {goal.plan.base}</span>}
              </>
            )}
            {started && (
              <>
                <span>·</span>
                <span title={new Date(started).toLocaleString()}>started {ago(started)}</span>
              </>
            )}
          </div>
          <Outcome goal={goal} onLimits={() => (show("goal"), setToLimits(true))} />
          {/* Until there's a round to watch. After that it's in Workspace. */}
          {live && !sinceStart.some((e) => e.type === "round_started") && <GoalLog goal={goal} events={view.goal} title="Setting up" />}
          <Usage goal={goal} view={view.steps} />
          <Rounds goal={goal} view={view} live={live} />
        </Activity>
        {tab === "file" && goal.goalText !== undefined && <GoalText text={goal.goalText}>The file the engine runs, kept as it was when the goal started. Only its limits change, with Change in the Goal tab.</GoalText>}
        <Activity mode={tab === "workspace" ? "visible" : "hidden"}>
          <Workspace key={starts} goal={goal} live={live} onMerged={onMerged} />
          <GoalLog goal={goal} events={view.goal} title="Log" />
        </Activity>
      </div>
    </>
  );
}
