// The Goal tab: what the goal was set up to do.
import { useState } from "react";
import { choiceText, nameOf, send, type GoalDetail } from "../api.ts";
import { Errors } from "../ui.tsx";
import { go } from "../router.ts";
import { Limits } from "./Limits.tsx";
import { RoleName, StepFlow } from "./StepFlow.tsx";
import { AgentTags, Prose } from "./parts.tsx";

/** What the goal was set up to do, from the goal file it runs. */
export function WhatItRuns({ goal, toLimits }: { goal: GoalDetail; toLimits: boolean }) {
  const { plan } = goal;
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  /** Puts one with the same choices in Backlog, and opens it to change them. */
  const again = async () => {
    setBusy(true);
    const { projectId, title, objective, loop, roles, limits } = goal;
    const made = await send<{ id: string }>("POST", "/api/goals", { projectId, title, objective, loop, roles, limits });
    setBusy(false);
    if (made.ok) go("p", projectId, "g", made.id);
    else setErrors(made.errors);
  };
  return (
    <>
      <Errors errors={errors} />
      <section className="panel">
        <header className="spread">
          <h3>Objective</h3>
          <button className="btn small" title="Make a goal in Backlog with this objective, loop and agents, to change before you start it" onClick={() => void again()} disabled={busy}>
            New goal from this
          </button>
        </header>
        <div className="body">
          <Prose text={plan?.objective ?? goal.objective} height={400} />
        </div>
      </section>
      {plan && (
        <>
          <section className="panel">
            <header className="row">
              <h3>Loop</h3>
              {goal.loop && <span className="muted small">{nameOf(goal.loop)}</span>}
            </header>
            <div className="body">
              <StepFlow setup={plan.setup} steps={plan.steps} />
            </div>
          </section>
          <section className="panel">
            <header>
              <h3>Agents</h3>
            </header>
            <div className="body stack">
              <div className="tool-grid">
                {Object.entries(plan.agents).map(([role, { name, runner, model, tools, skills, instructions }]) => (
                  <div className="tool-line" key={role}>
                    <div className="row wrap">
                      <RoleName role={role} steps={plan.steps} />
                      <b>{goal.roles[role] ? choiceText(goal.roles[role]) : name}</b>
                      <span className="muted small">{runner}</span>
                    </div>
                    <AgentTags fields={{ model, skills, tools: Object.entries(tools).flatMap(([tool, allowed]) => (allowed ? [allowed === true ? tool : { [tool]: allowed }] : [])) }} />
                    <Instructions title="Its instructions" texts={instructions} />
                  </div>
                ))}
              </div>
              <Instructions title="The project's instructions, for every agent" texts={plan.instructions} />
            </div>
          </section>
          <Limits goal={goal} limits={plan.guardrails} open={toLimits} />
        </>
      )}
    </>
  );
}

function Instructions({ title, texts }: { title: string; texts: string[] }) {
  if (texts.length === 0) return null;
  return (
    <details className="small">
      <summary>{title}</summary>
      <div className="stack" style={{ marginTop: 8 }}>
        {texts.map((text, i) => (
          <div className="prose" key={i}>
            {text.trim()}
          </div>
        ))}
      </div>
    </details>
  );
}
