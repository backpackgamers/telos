// A loop's steps, drawn as a path, and its roles in the same colors.
import { works, type LoopSteps } from "../api.ts";
import { Status } from "../ui.tsx";
import { Prose } from "./parts.tsx";

/** A role, in the color of what it does in the loop, as StepFlow has it. */
export function RoleName({ role, steps }: { role: string; steps: LoopSteps }) {
  const working = works(role, steps);
  const reviews = steps.some((step) => step.gates?.some((gate) => gate.type === "review" && gate.agent === role));
  return (
    <div className="row wrap small">
      <Status tone={working ? "working" : "reviewing"}>{role}</Status>
      {working && reviews && <Status tone="reviewing">also reviews</Status>}
    </div>
  );
}

/** The loop's steps, one under another, and what each does from left to right: its work, then its gates. Before them, the project's setup command. */
export function StepFlow({ setup, steps }: { setup?: string | undefined; steps: LoopSteps }) {
  // As many columns in every step, so they line up.
  const parts = Math.min(4, Math.max(2, ...steps.map((step) => 1 + (step.gates?.length ?? 0))));
  // One step has nothing to be told apart from, so it's only its parts.
  const single = steps.length === 1;
  return (
    <div className={`flow${single ? " single" : ""}`} style={{ "--parts": parts } as React.CSSProperties}>
      {setup && (
        <div className="flow-step setup">
          {!single && <i />}
          <div className="row wrap small">
            <span className="muted">Project setup:</span>
            <code>{setup}</code>
          </div>
        </div>
      )}
      {steps.map((step, i) => (
        <div className="flow-step" key={step.id}>
          {!single && <span className="round-n">{i + 1}</span>}
          <div className="stack tight">
            {!single && <b>{step.id}</b>}
            <div className="flow-parts">
              <FlowPart tone="working" label={`${step.agent} works`}>
                <Prose text={step.prompt} />
                {step.interactive && <span className="muted">Each time it finishes, you reply, or say it's done.</span>}
              </FlowPart>
              {step.gates?.map((gate, n) =>
                gate.type === "review" ? (
                  <FlowPart key={n} tone="reviewing" label={`review by ${gate.agent}`}>
                    <Prose text={gate.prompt} />
                  </FlowPart>
                ) : gate.type === "check" ? (
                  <FlowPart key={n} tone="validating" label="check">
                    <code>{gate.command}</code>
                  </FlowPart>
                ) : (
                  <FlowPart key={n} tone="waiting" label="your approval">
                    <span className="muted">You approve it, or send it back.</span>
                  </FlowPart>
                ),
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function FlowPart({ tone, label, children }: { tone: "working" | "validating" | "reviewing" | "waiting"; label: string; children: React.ReactNode }) {
  return (
    <div className={`flow-part does ${tone}`}>
      <Status tone={tone}>{label}</Status>
      {children}
    </div>
  );
}
