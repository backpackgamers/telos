// A project's board: a column for each place a goal can be. Where a goal is follows from
// what it does and where you put it, and the server says where it can be dragged.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { closestCorners, DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type UniqueIdentifier } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { get, loopOf, nameOf, send, useComplete, useRepoParts, works, type Column, type CompleteGoal, type GoalSummary, type LoopSteps, type Place, type LibraryView, type ProjectSummary } from "./api.ts";
import { EndGoal } from "./EndGoal.tsx";
import { GoalWindow } from "./GoalWindow.tsx";
import { canMove, columnsOf, isOrdered, landsBefore, type Placed } from "./placing.ts";
import { formatTokens } from "./rounds.ts";
import { go, href } from "./router.ts";
import { COLUMNS, Errors, Icon, Loader, restedAs, Status } from "./ui.tsx";

const COLUMN_IDS = COLUMNS.map(([id]) => id);

export function BoardPage({
  project,
  goals,
  addGoals,
  openId,
  library,
}: {
  project: ProjectSummary;
  goals: GoalSummary[];
  addGoals: (old: GoalSummary[]) => void;
  openId: string | undefined;
  library: { data: LibraryView | undefined; reload: () => Promise<void> };
}) {
  const [errors, setErrors] = useState<string[]>();
  /** The card being dragged, or dropped and on its way: where it's shown meanwhile. */
  const [placed, setPlaced] = useState<Placed>();
  const [draggedId, setDraggedId] = useState<string>();
  const [endingId, setEndingId] = useState<string>();
  /** With the keyboard, a card stays where it is until it's dropped. */
  const byKeyboard = useRef(false);
  const columnEls = useRef(new Map<Column, HTMLElement>());
  const complete = useComplete(project.id, goals);
  const repo = useRepoParts(project.id);
  /** Its loop's steps as they are now: until it starts, they say what its roles do. */
  const stepsOf = (goal: GoalSummary) => loopOf(goal.loop, library.data, repo.data)?.data?.steps;
  const [showOld, setShowOld] = useState(false);
  const old = complete.data?.filter((g) => g.old).length ?? 0;
  const toggleOld = async () => {
    setShowOld(!showOld);
    if (showOld) return;
    await get<GoalSummary[]>(`/api/projects/${project.id}/old`).then(addGoals, (err: Error) => setErrors([err.message]));
  };
  const shown = goals.filter((g) => showOld || !g.old);
  const columns = columnsOf(shown, COLUMN_IDS, placed);
  const ending = goals.find((g) => g.id === endingId && g.moves.includes("complete"));
  const dragged = goals.find((g) => g.id === draggedId);
  const open = openId ? goals.find((g) => g.id === openId) : undefined;
  // From a search or a link, it can be an old one. If it's gone there's nothing to open.
  const missing = openId !== undefined && !open;
  useEffect(() => {
    if (missing) void get<GoalSummary>(`/api/goals/${encodeURIComponent(openId!)}`).then((goal) => goal.projectId === project.id && addGoals([goal]), () => {});
  }, [missing, openId, project.id, addGoals]);

  const sensors = useSensors(
    // A click still opens the card: dragging takes a move of 5px.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // Enter opens it, as it does any link.
    useSensor(KeyboardSensor, { keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] }, coordinateGetter: (event, args) => {
      const all = args.context.droppableContainers;
      // sortableKeyboardCoordinates only uses these two. The arrows skip columns it can't go to.
      const allowed = { getEnabled: () => allowedTargets(all.getEnabled()), get: (id: UniqueIdentifier) => all.get(id) } as typeof all;
      return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableContainers: allowed } });
    } }),
  );

  /** What it's over: a column, or a card in one. */
  const columnOver = (id: UniqueIdentifier) => COLUMN_IDS.find((c) => c === id || columns[c].some((g) => g.id === id));
  const allowedTargets = <T extends { id: UniqueIdentifier }>(targets: T[]) =>
    targets.filter((t) => {
      const column = columnOver(t.id);
      return !dragged || !column || canMove(dragged, column);
    });
  /** What's nearest in the column under the pointer, however few cards it has. Nothing where it can't go, so it goes back. */
  const collisions: CollisionDetection = (args) => {
    const targets = allowedTargets(args.droppableContainers);
    const x = args.pointerCoordinates?.x;
    const column = COLUMN_IDS.find((c) => {
      const box = columnEls.current.get(c)?.getBoundingClientRect();
      return x !== undefined && box && x >= box.left && x <= box.right;
    });
    if (!column) return closestCorners({ ...args, droppableContainers: targets }); // the keyboard, or between columns
    return closestCorners({ ...args, droppableContainers: targets.filter((t) => columnOver(t.id) === column) });
  };

  const dragOver = ({ active, over }: DragOverEvent) => {
    if (!over || !dragged || byKeyboard.current) return;
    const id = String(active.id);
    const to = columnOver(over.id);
    // Into another column, which makes room. Within one, the cards move by themselves.
    if (!to || to === columnOver(id) || !canMove(dragged, to)) return;
    setPlaced({ id, to, ...(over.id !== to && { before: String(over.id) }) });
  };
  const putBack = () => {
    setDraggedId(undefined);
    setPlaced(undefined);
  };
  const dragEnd = async ({ active, over }: DragEndEvent) => {
    putBack();
    const id = String(active.id);
    const to = over ? columnOver(over.id) : undefined;
    if (!over || !to || !dragged || !canMove(dragged, to)) return;
    const before = isOrdered(to) ? landsBefore(columns[to].map((g) => g.id), id, String(over.id)) : undefined;
    if (to === dragged.column) {
      const was = columnsOf(shown, COLUMN_IDS)[to];
      if (!isOrdered(to) || was[was.findIndex((g) => g.id === id) + 1]?.id === before) return;
    }
    // It's for good, so it asks first.
    if (to === "complete") return setEndingId(id);
    // Kept there until the server has it, so it doesn't jump back and forth.
    const there: Placed = { id, to, ...(before !== undefined && { before }) };
    setPlaced(there);
    const moved = await send("POST", `/api/goals/${id}/move`, { place: to as Place, ...(before !== undefined && { before }) });
    setPlaced((now) => (now === there ? undefined : now));
    setErrors(moved.ok ? undefined : moved.errors);
  };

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
            {label} <span>{columns[id].length}</span>
          </a>
        ))}
      </nav>
      <DndContext
        sensors={sensors}
        collisionDetection={collisions}
        onDragStart={({ active, activatorEvent }) => {
          byKeyboard.current = activatorEvent instanceof KeyboardEvent;
          setDraggedId(String(active.id));
        }}
        onDragOver={dragOver}
        onDragEnd={dragEnd}
        onDragCancel={putBack}
      >
        <div className="board">
          {COLUMNS.map(([id, label, tone]) => (
            <ColumnOf key={id} id={id} label={label} tone={tone} goals={columns[id]} blocked={dragged !== undefined && !canMove(dragged, id)} sectionRef={(el) => void (el ? columnEls.current.set(id, el) : columnEls.current.delete(id))} after={id === "backlog" ? <AddGoal projectId={project.id} /> : id === "complete" && old > 0 && <button className="add-goal" onClick={toggleOld}>{showOld ? "Hide" : "Show"} {old} older</button>}>
              {columns[id].map((goal) => (
                <SortableCard key={goal.id} goal={goal} steps={stepsOf(goal)} branch={complete.data?.find((g) => g.id === goal.id)?.branch} selected={goal.id === openId} />
              ))}
            </ColumnOf>
          ))}
        </div>
        {/* The card itself, under the pointer. */}
        <DragOverlay dropAnimation={null}>
          {dragged && (
            <div className="goal-card lifted">
              <CardBody goal={dragged} steps={stepsOf(dragged)} branch={complete.data?.find((g) => g.id === dragged.id)?.branch} />
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </main>
  );

  if (!open) return board;
  return (
    <div className="over-board" onClick={(e) => e.target === e.currentTarget && go("p", project.id)}>
      {board}
      <GoalWindow key={open.id} id={open.id} library={library.data} onMerged={complete.reload} onClose={() => go("p", project.id)} />
    </div>
  );
}

function ColumnOf({ id, label, tone, goals, blocked, sectionRef, after, children }: { id: Column; label: string; tone: string; goals: GoalSummary[]; /** A card is being dragged that can't go here. */ blocked: boolean; sectionRef: (el: HTMLElement | null) => void; after: ReactNode; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id });
  return (
    <section className={`column${blocked ? " blocked" : ""}`} id={`col-${id}`} data-tone={tone} ref={sectionRef}>
      <header>
        <span className="dot" />
        {label}
        <span className="n">{goals.length}</span>
      </header>
      <div className="cards">
        {/* No padding of its own: the keyboard's arrows compare its edges with the cards'. */}
        <SortableContext id={id} items={goals.map((g) => g.id)} strategy={isOrdered(id) ? verticalListSortingStrategy : staysPut}>
          <div className="drop-area" ref={setNodeRef}>
            {children}
          </div>
        </SortableContext>
      </div>
      {after}
    </section>
  );
}

/** For the columns whose order isn't yours: their cards don't make way for each other. */
const staysPut = () => null;

interface CardProps {
  goal: GoalSummary;
  steps: LoopSteps | undefined;
  /** Once it's complete, while it has one: to merge or delete. */
  branch: CompleteGoal["branch"];
}

function SortableCard({ goal, steps, branch, selected }: CardProps & { selected: boolean }) {
  const movable = goal.moves.length > 0;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: goal.id, disabled: { draggable: !movable } });
  return (
    <a
      ref={setNodeRef}
      className={`goal-card${selected ? " selected" : ""}${movable ? " movable" : ""}${isDragging ? " dragging" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      href={href("p", goal.projectId, "g", goal.id)}
      {...(movable && { "aria-describedby": attributes["aria-describedby"], "aria-roledescription": "draggable card", ...listeners })}
      // The browser's own dragging, of a link, would take over.
      draggable={false}
    >
      <CardBody goal={goal} steps={steps} branch={branch} />
    </a>
  );
}

function CardBody({ goal, steps, branch }: CardProps) {
  // As its goal file has them once it has started. Grey until it's known what they do.
  const left = branch && (branch.unmerged ? `Not merged into ${branch.base} yet` : `Its branch ${branch.name} is still here, to delete when you're done with it`);
  const roles = Object.entries(goal.roles);
  const agents = goal.agents
    ? goal.agents.map(({ name, reviews }) => ({ name, tone: reviews ? "reviewing" : "working" }))
    : [...new Set(roles.map(([, choice]) => nameOf(choice)))].map((name) => ({ name, tone: !steps ? "code" : roles.some(([role, choice]) => nameOf(choice) === name && works(role, steps)) ? "working" : "reviewing" }));
  return (
    <>
      <div className="title">
        {goal.title}
        {branch && (
          <span className={branch.unmerged ? "to-merge" : "to-delete"} role="img" aria-label={left} title={left}>
            <Icon name={branch.unmerged ? "merge" : "branch"} />
          </span>
        )}
      </div>
      <div className="tags">
        {goal.loop ? <span className="tag code">↻ {nameOf(goal.loop)}</span> : <span className="muted small">No loop yet</span>}
        {goal.tokens !== undefined && <span className="used">{formatTokens(goal.tokens)} tokens</span>}
      </div>
      {agents.length > 0 && (
        <div className="tags">
          {agents.map(({ name, tone }) => (
            <span key={name} className={`tag does ${tone}`}>
              {name}
            </span>
          ))}
        </div>
      )}
      <StepOf goal={goal} />
      <CardState goal={goal} />
    </>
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
          {now ? `Round ${now.round}${now.maxRounds === undefined ? "" : ` of ${now.maxRounds}`}${goal.steps ? "" : ` · ${now.step}`} · ${now.doing}` : "Starting"}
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
