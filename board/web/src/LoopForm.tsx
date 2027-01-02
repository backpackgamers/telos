// A loop file as a form: its steps in order, and each one's gates. As the agent's form
// does, it changes one part of the file's text at a time.
import { addGate, addStep, editGate, editStep, loopSteps, moveIn, removeFrom, type LoopGate, type LoopList, type LoopStep } from "@telos/builder/loop-edit";
import { Icon, Status } from "./ui.tsx";

const GATES = {
  check: ["validating", "check"],
  review: ["reviewing", "review"],
  approval: ["waiting", "your approval"],
} as const;

export function LoopForm({ text, onChange, onText }: { text: string; onChange: (text: string) => void; /** Opens the text. */ onText: () => void }) {
  const read = loopSteps(text);
  if (!read.ok)
    return (
      <div className="notice error small spread">
        <span>{read.error}. Fix it to use the form.</span>
        <button type="button" className="btn small" onClick={onText}>
          Open the text
        </button>
      </div>
    );
  const { steps } = read;
  return (
    <div className="stack">
      <span className="hint">
        Steps run in order. In each, an agent works, then the gates judge it in order. The first that doesn't pass sends the work back for another round. Agents are named by role: each goal picks who plays it. A step's name is small letters, digits and -.
      </span>
      {/* As the goal form shows a loop, but with a step's parts one under another, for the room to type. */}
      <div className="flow">
        {steps.map((step, i) => (
          // By its place: its name changes as it's typed.
          <Step key={i} text={text} onChange={onChange} step={step} index={i} count={steps.length} />
        ))}
      </div>
      <button type="button" className="btn" style={{ justifySelf: "start" }} onClick={() => onChange(addStep(text))}>
        + Step
      </button>
    </div>
  );
}

function Step({ text, onChange, step, index, count }: { text: string; onChange: (text: string) => void; step: LoopStep; index: number; count: number }) {
  const edit = (change: Parameters<typeof editStep>[2]) => onChange(editStep(text, index, change));
  const gates: LoopList = { gatesOf: index };
  return (
    <section className="flow-step" aria-label={`Step ${index + 1}`}>
      <span className="round-n">{index + 1}</span>
      <div className="stack tight">
        <div className="row step-name">
          <input className="input mono" aria-label="Step's name" title="Its name: small letters, digits and -" value={step.id} onChange={(e) => edit({ id: e.target.value })} placeholder="build" spellCheck={false} />
          <Arrange text={text} onChange={onChange} list="steps" index={index} count={count} what={`step ${step.id || index + 1}`} />
        </div>
        <div className="flow-parts stacked">
          <div className="flow-part does working">
            <Status tone="working">{step.agent || "an agent"} works</Status>
            <label className="field">
              <span>Who works</span>
              <input className="input mono" value={step.agent} onChange={(e) => edit({ agent: e.target.value })} placeholder="coder" spellCheck={false} />
            </label>
            <Prompt value={step.prompt} onChange={(prompt) => edit({ prompt })} hint="What this step does about the objective, which every agent gets too, and how. When it should ask you something is only said here." />
            <label className="row" style={{ flexWrap: "nowrap" }}>
              <input type="checkbox" checked={step.interactive === true} onChange={(e) => edit({ interactive: e.target.checked })} />
              <span>Work with it: each time it finishes, you reply, or say it's done. Only then the gates judge.</span>
            </label>
          </div>
          {step.gates.map((gate, g) => (
            <div className={`flow-part does ${GATES[gate.type][0]}`} key={g}>
              <div className="spread">
                <Status tone={GATES[gate.type][0]}>{gate.type === "review" && gate.agent ? `review by ${gate.agent}` : GATES[gate.type][1]}</Status>
                <Arrange text={text} onChange={onChange} list={gates} index={g} count={step.gates.length} what={`gate ${g + 1}, ${GATES[gate.type][1]}`} />
              </div>
              <Gate gate={gate} onChange={(change) => onChange(editGate(text, index, g, change))} />
            </div>
          ))}
        </div>
        <div className="row wrap">
          <span className="hint">{step.gates.length === 0 ? "No gates: the step is done when the agent is. Add" : "Add a gate"}</span>
          {(Object.keys(GATES) as LoopGate["type"][]).map((type) => (
            <button type="button" className="btn small" key={type} onClick={() => onChange(addGate(text, index, type))}>
              + {GATES[type][1][0]!.toUpperCase() + GATES[type][1].slice(1)}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function Gate({ gate, onChange }: { gate: LoopGate; onChange: (change: Parameters<typeof editGate>[3]) => void }) {
  if (gate.type === "approval") return <span className="hint">You look at the work, and approve it or send it back.</span>;
  if (gate.type === "check")
    return (
      <label className="field">
        <span>Command</span>
        <input className="input mono" value={gate.command} onChange={(e) => onChange({ command: e.target.value })} placeholder={"${test}"} spellCheck={false} />
        <span className="hint">
          Passes when it exits with 0. <code>{"${test}"}</code> is the project's own test command, from its vars.
        </span>
      </label>
    );
  return (
    <>
      <label className="field">
        <span>Who reviews</span>
        <input className="input mono" value={gate.agent} onChange={(e) => onChange({ agent: e.target.value })} placeholder="reviewer" spellCheck={false} />
      </label>
      <Prompt value={gate.prompt} onChange={(prompt) => onChange({ prompt })} />
    </>
  );
}

function Prompt({ value, onChange, hint }: { value: string; onChange: (prompt: string) => void; hint?: string }) {
  return (
    <label className="field">
      <span>Prompt</span>
      <textarea className="input" rows={Math.max(2, value.split("\n").length)} value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

/** Moving a step or gate up or down, and removing it. */
function Arrange({ text, onChange, list, index, count, what }: { text: string; onChange: (text: string) => void; list: LoopList; index: number; count: number; what: string }) {
  const move = (to: number) => onChange(moveIn(text, list, index, to));
  return (
    <span className="row">
      {count > 1 && (
        <>
          <button type="button" className="btn small" title="Move up" aria-label={`Move ${what} up`} disabled={index === 0} onClick={() => move(index - 1)}>
            ↑
          </button>
          <button type="button" className="btn small" title="Move down" aria-label={`Move ${what} down`} disabled={index === count - 1} onClick={() => move(index + 1)}>
            ↓
          </button>
        </>
      )}
      <button type="button" className="btn small danger" title="Remove" aria-label={`Remove ${what}`} onClick={() => onChange(removeFrom(text, list, index))}>
        <Icon name="trash" />
      </button>
    </span>
  );
}
