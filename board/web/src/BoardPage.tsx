// A project's board: a column for each place a goal can be. Goals that haven't started
// can be dragged between Backlog and Ready, and Ready starts them. After that, where a
// goal is follows from what it does, as the server says.
import { useState, type DragEvent, type FormEvent } from "react";
import { choiceText, send, useUnmerged, type Column, type GoalSummary, type Library, type ProjectSummary } from "./api.ts";
import { GoalWindow } from "./GoalWindow.tsx";
import { go, href } from "./router.ts";
import { COLUMNS, Errors, Icon, Loader, outOf, Status } from "./ui.tsx";

export function BoardPage({
  project,
  goals,
  openId,
  library,
}: {
  project: ProjectSummary;
  goals: GoalSummary[];
  openId: string | undefined;
  library: { data: Library | undefined; reload: () => Promise<void> };
}) {
  const [errors, setErrors] = useState<string[]>();
  const [dropOn, setDropOn] = useState<Column>();
  const unmerged = useUnmerged(project.id, goals);
  const sorted = [...goals].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const open = openId ? goals.find((g) => g.id === openId) : undefined;

  const drop = async (e: DragEvent, column: Column, before?: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropOn(undefined);
    const id = e.dataTransfer.getData("text/x-telos-goal");
    if (!id || (column !== "backlog" && column !== "ready") || id === before) return;
    const moved = await send("POST", `/api/goals/${id}/move`, { place: column, ...(before && { before }) });
    setErrors(moved.ok ? undefined : moved.errors);
  };
  const droppable = (column: Column) =>
    column === "backlog" || column === "ready"
      ? {
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer.types.includes("text/x-telos-goal")) return;
            e.preventDefault();
            setDropOn(column);
          },
          onDragLeave: () => setDropOn(undefined),
          onDrop: (e: DragEvent) => drop(e, column),
        }
      : {};

  const board = (
    <main className="board-wrap">
      {/* The project's name and folder are in the picker above: this is only for what's wrong. */}
      {project.problems.length > 0 && (
        <div className="board-bar">
          <a className="status error" href={href("p", project.id, "settings")}>
            The project's YAML has mistakes
          </a>
        </div>
      )}
      {errors && (
        <div className="notice error toast" role="alert">
          <div className="spread">
            <strong>That didn't work</strong>
            <button className="close" aria-label="Close" onClick={() => setErrors(undefined)}>
              ×
            </button>
          </div>
          <Errors errors={errors} />
        </div>
      )}
      <nav className="col-jump" aria-label="Columns">
        {COLUMNS.map(([id, label, tone]) => (
          <a key={id} href={`#col-${id}`} data-tone={tone} onClick={(e) => (e.preventDefault(), document.getElementById(`col-${id}`)?.scrollIntoView({ inline: "start" }))}>
            {label} <span>{sorted.filter((g) => g.column === id).length}</span>
          </a>
        ))}
      </nav>
      <div className="board">
        {COLUMNS.map(([id, label, tone]) => {
          const inColumn = sorted.filter((g) => g.column === id);
          return (
            <section key={id} className={`column${dropOn === id ? " drop-here" : ""}`} id={`col-${id}`} data-tone={tone} {...droppable(id)}>
              <header>
                <span className="dot" />
                {label}
                <span className="n">{inColumn.length}</span>
              </header>
              <div className="cards">
                {inColumn.map((goal) => (
                  <GoalCard key={goal.id} goal={goal} unmerged={unmerged.data?.find((g) => g.id === goal.id)?.base} selected={goal.id === openId} onDrop={id === "backlog" || id === "ready" ? (e) => drop(e, id, goal.id) : undefined} />
                ))}
              </div>
              {id === "backlog" && <AddGoal projectId={project.id} />}
            </section>
          );
        })}
      </div>
    </main>
  );

  if (!open) return board;
  return (
    <div className="over-board" onClick={(e) => e.target === e.currentTarget && go("p", project.id)}>
      {board}
      <GoalWindow key={open.id} id={open.id} project={project} library={library.data} onMerged={unmerged.reload} onClose={() => go("p", project.id)} />
    </div>
  );
}

function GoalCard({ goal, unmerged, selected, onDrop }: { goal: GoalSummary; /** The branch it's still to be merged into. */ unmerged: string | undefined; selected: boolean; onDrop: ((e: DragEvent) => void) | undefined }) {
  const movable = goal.name === undefined && goal.status !== "running";
  // Once it has started, as its goal file names them; before, as they were picked.
  const agents = goal.agents ?? [...new Set(Object.values(goal.roles).map(choiceText))];
  return (
    <a
      className={`goal-card${selected ? " selected" : ""}`}
      href={href("p", goal.projectId, "g", goal.id)}
      draggable={movable}
      onDragStart={(e) => e.dataTransfer.setData("text/x-telos-goal", goal.id)}
      onDragOver={onDrop && ((e) => e.dataTransfer.types.includes("text/x-telos-goal") && e.preventDefault())}
      onDrop={onDrop}
    >
      <div className="title">
        {goal.title}
        {unmerged !== undefined && (
          <span className="to-merge" role="img" aria-label={`Not merged into ${unmerged} yet`} title={`Not merged into ${unmerged} yet`}>
            <Icon name="merge" />
          </span>
        )}
      </div>
      <div className="tags">
        {goal.loop ? <span className="tag code">↻ {goal.loop}</span> : <span className="muted small">No loop yet</span>}
        {agents.map((agent) => (
          <span key={agent} className="tag agent">
            {agent}
          </span>
        ))}
      </div>
      <StepOf goal={goal} />
      <CardState goal={goal} />
    </a>
  );
}

/** Which of its loop's steps it's in, when there's more than one, until it has passed. */
function StepOf({ goal }: { goal: GoalSummary }) {
  const step = goal.status === "passed" ? undefined : (goal.now?.step ?? goal.waiting?.step ?? goal.outcome?.step);
  const index = step && goal.steps ? goal.steps.indexOf(step) : -1;
  if (!goal.steps || index < 0) return null;
  return (
    <div className="meta">
      Step {index + 1} of {goal.steps.length}: {step}
    </div>
  );
}

/** What the card says about where the goal is. */
function CardState({ goal }: { goal: GoalSummary }) {
  const { status, now, waiting, outcome } = goal;
  if (status === "new") {
    const problem = goal.column === "ready" ? (goal.startErrors[0] ?? goal.problems[0]) : goal.problems[0];
    return problem ? <div className="err">⚠ {problem}</div> : null;
  }
  if (status === "running")
    return (
      <div className="now">
        <Loader tone={now?.tone ?? "working"} />
        <Status tone={now?.tone ?? "working"} plain>
          {now ? `Round ${now.round} of ${now.maxRounds}${goal.steps ? "" : ` · ${now.step}`} · ${now.doing}` : "Starting"}
        </Status>
      </div>
    );
  if (status === "waiting")
    return (
      <div>
        <Status tone="waiting">{waiting?.kind === "question" ? `${waiting.name ?? waiting.agent} asks a question` : "Waiting for your approval"}</Status>
      </div>
    );
  if (status === "interrupted")
    return (
      <div>
        <Status tone="waiting">Interrupted by a restart</Status>
      </div>
    );
  if (status === "passed") return <div className="meta">Passed{goal.name ? ` · goals/${goal.name}` : ""}</div>;
  if (status === "stopped") return <div className="meta">You stopped it{outcome?.step ? ` in ${outcome.step}` : ""}</div>;
  const text = status === "limit" ? outOf(outcome?.limit) : status === "failed" ? "Failed" : "Needs input";
  return (
    <div>
      <Status tone="error">{text}</Status>
    </div>
  );
}

function AddGoal({ projectId }: { projectId: string }) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [errors, setErrors] = useState<string[]>();
  if (!adding)
    return (
      <button className="add-goal" onClick={() => setAdding(true)}>
        + Add a goal
      </button>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const added = await send<{ id: string }>("POST", "/api/goals", { projectId, title });
    if (!added.ok) return setErrors(added.errors);
    setAdding(false);
    setTitle("");
    go("p", projectId, "g", added.id);
  };
  return (
    <form className="stack tight" style={{ margin: "0 8px 8px" }} onSubmit={submit}>
      <input className="input" placeholder="What should it do?" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setAdding(false)} autoFocus required />
      <Errors errors={errors} />
      <div className="row">
        <button className="btn small primary">Add</button>
        <button type="button" className="btn small" onClick={() => setAdding(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
