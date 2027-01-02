// Small parts that more than one of a goal's views use.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFetched, type FileChange, type GoalDetail, type Result } from "../api.ts";
import { FileChanges } from "../FileChanges.tsx";
import { Errors, Loader, Where } from "../ui.tsx";

export function Header({ goal, onClose, actions }: { goal: GoalDetail; onClose: () => void; actions: React.ReactNode }) {
  return (
    <div className="goal-top">
      <div className="row wrap">
        <h2>{goal.title}</h2>
        <Where goal={goal} />
      </div>
      <div className="row actions">{actions}</div>
      <button className="close" aria-label="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

/** A goal file as text, with what to know about it. */
export function GoalText({ text, children }: { text: string; children: string }) {
  return (
    <section className="panel">
      <div className="body stack">
        <div className="spread" style={{ flexWrap: "nowrap", alignItems: "start" }}>
          <p className="hint">{children}</p>
          <CopyButton text={text} label="Copy" />
        </div>
        <pre className="block whole">{text}</pre>
      </div>
    </section>
  );
}

/** An agent's model, tools and skills. */
export function AgentTags({ fields }: { fields: object }) {
  const { model, tools, skills } = fields as Record<string, unknown>;
  return (
    <div className="row wrap small">
      {typeof model === "string" && <span className="tag">{model}</span>}
      {Array.isArray(tools) &&
        tools.map((tool, i) => (
          <span className="tag tool" key={i}>
            {typeof tool === "string" ? tool : Object.entries(tool as Record<string, unknown>).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : String(value)}`)}
          </span>
        ))}
      {Array.isArray(skills) &&
        skills.map((skill) => (
          <span className="tag" key={String(skill)}>
            skill: {String(skill)}
          </span>
        ))}
    </div>
  );
}

/** Text people wrote, as they wrote it. */
export function Prose({ text, height }: { text: string; height?: number }) {
  return (
    <ShowMore {...(height && { height })}>
      <div className="prose">{text.trim()}</div>
    </ShowMore>
  );
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [said, setSaid] = useState<string>();
  const copy = async () => {
    setSaid(await navigator.clipboard.writeText(text).then(() => "Copied", () => "Couldn't copy: select it instead"));
    setTimeout(() => setSaid(undefined), 2000);
  };
  return (
    <button type="button" className="btn small" onClick={() => void copy()}>
      {said ?? label}
    </button>
  );
}

export interface RoundProps {
  goal: GoalDetail;
  step: string;
  round: number;
}

/** What a round changed, or with `whole`, all its step had by then. Read again when more of it is committed. */
export function RoundChanges({ goal, step, round, whole = false, busy = false }: RoundProps & { whole?: boolean; busy?: boolean }) {
  const { data, error, reload } = useFetched<Result<{ files: FileChange[] }>>(`/api/goals/${goal.id}/round?step=${encodeURIComponent(step)}&round=${round}${whole ? "&whole" : ""}`);
  const commits = goal.events.filter((e) => e.type === "commit" && e.step === step && e.round === round).length;
  useEffect(() => void reload(), [commits, reload]);
  if (!data) return error ? <Errors errors={[error]} /> : <Loader />;
  if (error) return <Errors errors={[error]} />;
  if (!data.ok) return <p className="hint">There are no changes to show: {data.errors.join("; ")}.</p>;
  if (busy && data.files.length === 0) return <p className="muted">Its changes show once the agent is done.</p>;
  return <FileChanges files={data.files} />;
}

/** Its children, cut to a few lines with a fade, and a button to show the rest, when they're longer. */
export function ShowMore({ children, height = 168 }: { children: React.ReactNode; height?: number }) {
  const inner = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    // A little slack, so it isn't cut for a line or two.
    const measure = () => setLong(el.scrollHeight > height + 40);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [height]);
  const cut = long && !open;
  return (
    <div className="stack tight">
      <div className={cut ? "show-more cut" : "show-more"} style={cut ? { maxHeight: height } : undefined}>
        <div ref={inner}>{children}</div>
      </div>
      {long && (
        <button className="btn ghost small show-more-button" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
