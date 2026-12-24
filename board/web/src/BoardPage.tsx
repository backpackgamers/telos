// A project's board: a column for each place a goal can be. Where a goal is follows from
// what it does and where you put it, and the server says where it can be dragged.
import { useState, type DragEvent, type FormEvent } from "react";
import { choiceText, send, useUnmerged, type Column, type GoalSummary, type Place, type Library, type ProjectSummary } from "./api.ts";
import { EndGoal } from "./EndGoal.tsx";
import { GoalWindow } from "./GoalWindow.tsx";
import { go, href } from "./router.ts";
import { COLUMNS, Errors, Icon, Loader, restedAs, Status } from "./ui.tsx";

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
  const [dragged, setDragged] = useState<string>();
  const [endingId, setEndingId] = useState<string>();
  const unmerged = useUnmerged(project.id, goals);
  const sorted = [...goals].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const ending = goals.find((g) => g.id === endingId && g.moves.includes("complete"));
  const takes = (column: Column) => goals.some((g) => g.id === dragged && (g.moves as Column[]).includes(column));
  const open = openId ? goals.find((g) => g.id === openId) : undefined;

  const drop = async (e: DragEvent, column: Column, before?: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropOn(undefined);
    const id = e.dataTransfer.getData("text/x-telos-goal");
    if (!id || id === before) return;
    // It's for good, so it asks first.
    if (column === "complete") return setEndingId(id);
    const moved = await send("POST", `/api/goals/${id}/move`, { place: column as Place, ...(before && { before }) });
    setErrors(moved.ok ? undefined : moved.errors);
  };
  const droppable = (column: Column) =>
    takes(column)
      ? {
          onDragOver: (e: DragEvent) => {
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
      {ending && <EndGoal key={ending.id} goal={ending} onClose={() => setEndingId(undefined)} className="toast" />}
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
            <section key={id} className={`column${dropOn === id && takes(id) ? " drop-here" : ""}`} id={`col-${id}`} data-tone={tone} {...droppable(id)}>
              <header>
                <span className="dot" />
                {label}
                <span className="n">{inColumn.length}</span>
              </header>
              <div className="cards">
                {inColumn.map((goal) => (
                  <GoalCard key={goal.id} goal={goal} unmerged={unmerged.data?.find((g) => g.id === goal.id)?.base} selected={goal.id === openId} onDrag={setDragged} onDrop={(id === "backlog" || id === "ready") && takes(id) ? (e) => drop(e, id, goal.id) : undefined} />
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

function GoalCard({ goal, unmerged, selected, onDrag, onDrop }: { goal: GoalSummary; /** The branch it's still to be merged into. */ unmerged: string | undefined; selected: boolean; onDrag: (id: string | undefined) => void; onDrop: ((e: DragEvent) => void) | undefined }) {
  // Once it has started, as its goal file names them; before, as they were picked.
  const agents = goal.agents ?? [...new Set(Object.values(goal.roles).map(choiceText))];
  return (
    <a
      className={`goal-card${selected ? " selected" : ""}`}
      href={href("p", goal.projectId, "g", goal.id)}
      draggable={goal.moves.length > 0}
      onDragStart={(e) => (e.dataTransfer.setData("text/x-telos-goal", goal.id), onDrag(goal.id))}
      onDragEnd={() => onDrag(undefined)}
      onDragOver={onDrop && ((e) => e.preventDefault())}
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
      </div>
      {agents.length > 0 && (
        <div className="tags">
          {agents.map((agent) => (
            <span key={agent} className="tag agent">
              {agent}
            </span>
          ))}
        </div>
      )}
      <StepOf goal={goal} />
      <CardState goal={goal} />
    </a>
  );
}

/** Which of its loop's steps it's in, when there's more than one, until it's complete. */
function StepOf({ goal }: { goal: GoalSummary }) {
  const step = goal.column === "complete" ? undefined : (goal.now?.step ?? goal.waiting?.step ?? goal.outcome?.step);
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
  if (status === "passed")
    return (
      <div>
        <Status tone="success">Passed</Status>
      </div>
    );
  // By you, since nothing else ends one, with what it had come to unless you'd stopped it too.
  if (goal.column === "complete")
    return (
      <div>
        <Status>Ended{status === "stopped" ? "" : ` · ${restedAs(outcome)}`}</Status>
      </div>
    );
  if (goal.column === "stopped") return <div className="meta">{status === "stopped" ? `You stopped it${outcome?.step ? ` in ${outcome.step}` : ""}` : `Set aside · ${restedAs(outcome)}`}</div>;
  if (status === "interrupted")
    return (
      <div>
        <Status tone="waiting">Interrupted by a restart</Status>
      </div>
    );
  return (
    <div>
      <Status tone="error">{restedAs(outcome)}</Status>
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
