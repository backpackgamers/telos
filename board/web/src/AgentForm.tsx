// An agent file as a form. It changes one part of the file's text at a time, so the rest
// stays as it's written. Whether it's right is the builder's to say, when it's saved.
import { agentFields, editAgent, editAgentTool, type AgentTool } from "@telos/builder/agent-edit";
import { useRef, useState, type ReactNode } from "react";
import type { Setup } from "./api.ts";

const TOOLS: [AgentTool, string, string][] = [
  ["read", "Read files", "Look through the project's files, and search in them."],
  ["write", "Write files", "Create, change, rename and delete files and folders."],
  ["shell", "Run commands", "Use the shell, for tests or git."],
  ["search", "Search the web", "Find pages, without opening them."],
  ["fetch", "Read web pages", "Open pages on the web."],
  ["skills", "Use the project's skills", "Be told what skills there are, and open one when it applies. Needs Read files."],
];

export function AgentForm({ text, onChange, setup, onText }: { text: string; onChange: (text: string) => void; setup: Setup | undefined; /** Opens the text. */ onText: () => void }) {
  const read = agentFields(text);
  // To go back to, if you try another runner, or turn a limit or tool off.
  const models = useRef<Record<string, string>>({});
  const limits = useRef<Partial<Record<AgentTool, string[]>>>({ shell: ["${test}"] });
  if (!read.ok)
    return (
      <div className="notice error small spread">
        <span>{read.error}. Fix it to use the form.</span>
        <button type="button" className="btn small" onClick={onText}>
          Open the text
        </button>
      </div>
    );
  const { runner, model, tools, skills, instructions } = read.fields;
  const runners = setup ? Object.keys(setup.runners) : [];
  const known = (name: string) => setup?.runners[name]?.models ?? [];

  const changeRunner = (to: string) => {
    models.current[runner] = model;
    // Each names its own models, so one of the last runner's may mean nothing to this one.
    const kept = models.current[to] ?? (known(to).length === 0 || known(to).includes(model) ? model : "");
    onChange(editAgent(text, { runner: to, model: kept }));
  };
  const changeTool = (tool: AgentTool, value: boolean | string[]) => {
    const was = tools[tool];
    if (Array.isArray(was)) limits.current[tool] = was;
    onChange(editAgentTool(text, tool, value));
  };

  return (
    <>
      <div className="row wrap" style={{ alignItems: "start" }}>
        <label className="field" style={{ flex: "1 1 160px" }}>
          <span>Runner</span>
          <select className="input" value={runner} onChange={(e) => changeRunner(e.target.value)}>
            {!runner && <option value="">Choose one</option>}
            {[...new Set([...runners, ...(runner ? [runner] : [])])].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <span className="hint">What runs the agent</span>
        </label>
        <Model key={runner} value={model} known={known(runner)} onChange={(to) => onChange(editAgent(text, { model: to }))} />
      </div>
      <label className="field">
        <span>Instructions</span>
        <textarea className="input instructions" value={instructions} onChange={(e) => onChange(editAgent(text, { instructions: e.target.value }))} placeholder="You are…" />
        <span className="hint">
          Who it is and how it works. What to do comes from the goal and the loop. The project's vars work here, such as <code>{"${test}"}</code> for the command that tests it.
        </span>
      </label>
      <fieldset className="stack tools">
        <legend>Tools</legend>
        {TOOLS.map(([tool, label, hint]) => (
          <div className="stack tight" key={tool}>
            <Check checked={tools[tool] !== false} onChange={(on) => changeTool(tool, on ? (tool === "shell" ? limits.current.shell! : true) : false)} hint={hint}>
              {label}
            </Check>
            {(tool === "shell" || tool === "fetch") && tools[tool] !== false && (
              <div className="stack tight only">
                <Check checked={tools[tool] === true} onChange={(any) => changeTool(tool, any || (limits.current[tool] ?? []))}>
                  {tool === "shell" ? "Any command" : "Any site"}
                </Check>
                {Array.isArray(tools[tool]) && (
                  <Lines
                    label={tool === "shell" ? "Only these commands" : "Only these sites"}
                    value={tools[tool]}
                    onChange={(list) => changeTool(tool, list)}
                    placeholder={tool === "shell" ? "git diff*" : "nodejs.org"}
                    hint={tool === "shell" ? "One to a line. * is anything, so git diff* allows git diff --stat." : "One to a line."}
                  />
                )}
              </div>
            )}
          </div>
        ))}
      </fieldset>
      <Lines label="Skills it always has" value={skills} onChange={(list) => onChange(editAgent(text, { skills: list }))} placeholder="house-style" hint="Optional, one to a line. It gets each in full when it starts. A plain name is the project repo's, and plugin:name is a plugin's." />
    </>
  );
}

/** One the runner has, if it says which, or any other by name: a plan may have more than are listed. */
function Model({ value, known, onChange }: { value: string; known: string[]; onChange: (model: string) => void }) {
  const [other, setOther] = useState(false);
  const typing = other || known.length === 0;
  return (
    <div className="stack tight" style={{ flex: "2 1 240px" }}>
      <label className="field">
        <span>Model</span>
        {typing ? (
          <input className="input mono" autoFocus={other} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
        ) : (
          <select className="input mono" value={value} onChange={(e) => (e.target.value === "+other" ? setOther(true) : onChange(e.target.value))}>
            {!value && <option value="">Choose one</option>}
            {value && !known.includes(value) && <option>{value}</option>}
            {known.map((m) => (
              <option key={m}>{m}</option>
            ))}
            <option value="+other">Another, by name…</option>
          </select>
        )}
        {!typing && value && !known.includes(value) && <span className="hint">Not one this computer's account lists for the runner.</span>}
      </label>
      {other && known.length > 0 && (
        <button type="button" className="btn ghost small" style={{ justifySelf: "start" }} onClick={() => setOther(false)}>
          Choose from the list
        </button>
      )}
    </div>
  );
}

function Check({ checked, onChange, hint, children }: { checked: boolean; onChange: (on: boolean) => void; hint?: string; children: ReactNode }) {
  return (
    <label className="check-row">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="stack tight">
        <span>{children}</span>
        {hint && <span className="hint">{hint}</span>}
      </span>
    </label>
  );
}

/** A list, one to a line. What's typed stays as typed, with its empty lines, until you leave it. */
function Lines({ label, value, onChange, placeholder, hint }: { label: string; value: string[]; onChange: (list: string[]) => void; placeholder: string; hint: string }) {
  const [typed, setTyped] = useState<string>();
  const change = (text: string) => {
    setTyped(text);
    onChange(text.split("\n").map((line) => line.trim()).filter(Boolean));
  };
  const shown = typed ?? value.join("\n");
  return (
    <label className="field">
      <span>{label}</span>
      <textarea className="input mono" rows={Math.max(2, shown.split("\n").length)} spellCheck={false} value={shown} onChange={(e) => change(e.target.value)} onBlur={() => setTyped(undefined)} placeholder={placeholder} />
      <span className="hint">{hint}</span>
    </label>
  );
}
