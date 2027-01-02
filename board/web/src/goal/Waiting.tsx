// What a goal is waiting for you to do, and your reply while you write it.
import { useRef, useState } from "react";
import { send, type GoalDetail } from "../api.ts";
import { Errors, Tabs } from "../ui.tsx";
import { RoundChanges, type RoundProps } from "./parts.tsx";

/** What you're approving: all the step changed, or only its last round. */
function ApprovalChanges({ goal, step, round }: RoundProps) {
  const [shown, setShown] = useState<"step" | "round">("step");
  return (
    <div className="stack tight">
      <div className="spread">
        <h4>Changed files</h4>
        {round > 1 && <Tabs plain tabs={[["step", "Whole step"], ["round", `Only round ${round}`]]} value={shown} onChange={setShown} />}
      </div>
      <RoundChanges key={shown} goal={goal} step={step} round={round} whole={shown === "step"} />
    </div>
  );
}

type WaitingFor = NonNullable<GoalDetail["waiting"]>;
export interface LateReply {
  text: string;
  errors: string[];
}

/** One for each thing a goal waits for, so a reply to one is never offered for the next. */
const draftKey = (goalId: string, waiting: WaitingFor) => ["reply", goalId, waiting.kind, waiting.step, waiting.round, waiting.kind === "question" ? waiting.question : ""].join(" ");

/** What you're writing, kept until it's sent, also when the goal's window is closed or the page is loaded again. */
function useDraft(key: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? "");
  const write = (text: string) => {
    setText(text);
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
  };
  return [text, write];
}

/** What the goal is waiting for you to do. First, since it's what you came for. */
export function Waiting({ goal, waiting, onLate }: { goal: GoalDetail; waiting: WaitingFor; /** The goal had moved on, so it wasn't sent. */ onLate: (reply: LateReply) => void }) {
  const [text, setText] = useDraft(draftKey(goal.id, waiting));
  const [errors, setErrors] = useState<string[]>();
  /** Until this is replaced by what comes next, once it's sent: a second click would be too late. */
  const [sent, setSent] = useState(false);
  const sending = useRef(false);
  const reply = async (action: string, body: object) => {
    // Two clicks can come before the buttons are off.
    if (sending.current) return;
    sending.current = true;
    setSent(true);
    const done = await send("POST", `/api/goals/${goal.id}/${action}`, { ...body, to: waiting.id });
    if (done.ok) return setText("");
    if ("movedOn" in done) return setText(""), onLate({ text, errors: done.errors });
    sending.current = false;
    setSent(false);
    setErrors(done.errors);
  };
  if (waiting.kind === "question")
    return (
      <section className="notice stack" aria-label="A question for you">
        <div className="spread">
          <strong>{waiting.name ?? waiting.agent} asks</strong>
          <span className="muted small">
            {waiting.step} · round {waiting.round}
          </span>
        </div>
        <p style={{ fontSize: 15, whiteSpace: "pre-wrap" }}>{waiting.question}</p>
        <label className="field">
          <span>Your answer</span>
          <textarea className="input" rows={3} placeholder="Answer, then the agent goes on" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Errors errors={errors} />
        <div className="spread">
          <span className="hint">Your answer stays with this step in later rounds.</span>
          <button className="btn primary confirm" disabled={sent || !text.trim()} onClick={() => reply("answer", { answer: text })}>
            Send answer
          </button>
        </div>
      </section>
    );
  const { maxRounds } = goal.plan?.guardrails ?? {};
  const last = maxRounds !== undefined && waiting.round >= maxRounds;
  return (
    <section className="notice stack" aria-label="Your approval">
      <div className="spread">
        <strong>Approve the work on {waiting.step}?</strong>
        <span className="muted small">
          {waiting.step} · round {waiting.round}
        </span>
      </div>
      {waiting.summary && (
        <div className="stack tight">
          <h4>What it says it did</h4>
          <p style={{ whiteSpace: "pre-wrap" }}>{waiting.summary}</p>
        </div>
      )}
      {goal.plan?.branch && <ApprovalChanges goal={goal} step={waiting.step} round={waiting.round} />}
      <label className="field">
        <span>Feedback, if you send it back</span>
        <textarea className="input" rows={2} placeholder="What to change. The agent gets this in its next round." value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {last && <span className="hint">This is the step's last round. Sending it back stops the goal at its limit, and keeps your feedback: raise or clear the limit, then Resume goes on with it.</span>}
      <Errors errors={errors} />
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="btn" disabled={sent || !text.trim()} onClick={() => reply("approve", { approved: false, feedback: text })}>
          Send back
        </button>
        <button className="btn primary confirm" disabled={sent} onClick={() => reply("approve", { approved: true })}>
          Approve
        </button>
      </div>
    </section>
  );
}
