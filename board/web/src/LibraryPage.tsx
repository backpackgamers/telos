// The library, in two tabs of the settings: agents, one to a Markdown file, and loops, in YAML. It's files, shared
// with `telos build`, so what's here is read again each time the page asks. Whether a
// file is right is the builder's to say.
import { useEffect, useState } from "react";
import { send, type GoalSummary, type Library, type LibraryFile, type LibraryView, type Problem, type Setup } from "./api.ts";
import { StarterSet } from "./AddProject.tsx";
import { AgentForm } from "./AgentForm.tsx";
import { LoopForm } from "./LoopForm.tsx";
import { go, href } from "./router.ts";
import { Errors, Status } from "./ui.tsx";

type Kind = "agents" | "loops";

export function LibraryPage({ kind, name, library, setup, goals }: { kind: Kind; name: string | undefined; library: { data: LibraryView | undefined; reload: () => Promise<void> }; setup: Setup | undefined; goals: GoalSummary[] }) {
  const [filter, setFilter] = useState("");
  const { data } = library;
  // The files can change outside the board: read them again when you come here.
  useEffect(() => void library.reload(), [kind]);

  const items: { name: string; sub: string; problems: Problem[] }[] = !data
    ? []
    : kind === "loops"
      ? data.loops.map((l) => ({ name: l.name, sub: l.roles.length > 0 ? `roles ${l.roles.join(", ")}` : "", problems: l.problems }))
      : data.agents.map((a) => ({ name: a.name, sub: a.data ? `${a.data.runner}, ${a.data.model}` : "", problems: a.problems }));
  const shown = items.filter((i) => i.name.toLowerCase().includes(filter.toLowerCase()));
  const adding = name === "+new";

  return (
    <>
      {data && <StarterSet library={data} reload={library.reload} />}
      <div className={`split${name ? " has-detail" : ""}`}>
        <div className="stack">
          <div className="row">
            <input className="input grow" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <a className="btn" href={href("library", kind, "+new")}>
              + {kind === "agents" ? "Agent" : "Loop"}
            </a>
          </div>
          <div className="list">
            {shown.map((item) => (
              <a key={item.name} href={href("library", kind, item.name)} className={item.name === name ? "on" : undefined}>
                <span className="row">
                  <b>{item.name}</b>
                  {item.problems.length > 0 && (
                    <Status tone="error" plain>
                      ✕
                    </Status>
                  )}
                </span>
                {item.problems.length > 0 ? (
                  <span className="sub" style={{ color: "var(--status-error-text)" }}>
                    {problemText(item.problems[0]!)}
                  </span>
                ) : (
                  item.sub && <span className="sub">{item.sub}</span>
                )}
              </a>
            ))}
            {data && items.length === 0 && <p className="empty">None yet.</p>}
          </div>
          {data && (
            <p className="hint">
              Files in <code>{`${data.shownDir}/${kind}`}</code>, for every project.
            </p>
          )}
        </div>
        {data && (adding || (name && items.some((i) => i.name === name))) && (
          <FileEditor key={`${kind}/${name}`} kind={kind} file={adding ? undefined : findFile(data, kind, name!)} template={data.templates[kind]} setup={setup} goals={goals} reload={library.reload} />
        )}
        {data && name && !adding && !items.some((i) => i.name === name) && <p className="muted">The library has no {kind === "agents" ? "agent" : "loop"} "{name}".</p>}
      </div>
    </>
  );
}

function findFile(library: Library, kind: "agents" | "loops", name: string): LibraryFile<unknown> | undefined {
  return (kind === "agents" ? library.agents : library.loops).find((f) => f.name === name);
}

function FileEditor({ kind, file, template, setup, goals, reload }: { kind: Kind; file: LibraryFile<unknown> | undefined; template: string; setup: Setup | undefined; goals: GoalSummary[]; reload: () => Promise<void> }) {
  const [name, setName] = useState(file?.name ?? "");
  const [text, setText] = useState(file?.text ?? template);
  const [errors, setErrors] = useState<string[]>();
  const [saved, setSaved] = useState(false);
  const [asText, setAsText] = useState(false);
  const write = (to: string) => (setText(to), setSaved(false));
  const one = kind === "agents" ? "agent" : "loop";
  // Goals that haven't started get the library's copy when they do.
  const users = file ? goals.filter((g) => g.name === undefined && ((kind === "loops" ? [g.loop] : Object.values(g.roles)).some((choice) => choice && "library" in choice && choice.library === file.name))) : [];

  const save = async () => {
    const done = await send("PUT", `/api/library/${kind}/${encodeURIComponent(name)}`, { text, ...(file && file.name !== name && { oldName: file.name }) });
    setErrors(done.ok ? undefined : done.errors);
    setSaved(done.ok);
    if (!done.ok) return;
    await reload();
    if (name !== file?.name) go("library", kind, name);
  };
  const remove = async () => {
    if (!file || !confirm(`Delete the ${one} "${file.name}"?`)) return;
    const done = await send("DELETE", `/api/library/${kind}/${encodeURIComponent(file.name)}`);
    if (!done.ok) return setErrors(done.errors);
    await reload();
    go("library", kind);
  };

  return (
    <div className="panel">
      <a className="back-link" href={href("library", kind)}>
        ← All {kind}
      </a>
      <header className="spread">
        <div className="stack tight">
          <h2>{file ? file.name : `A new ${one}`}</h2>
          {file && <span className="muted small mono">{file.file}</span>}
        </div>
        <div className="toggle" role="group" aria-label="Show">
          <button type="button" className={asText ? "" : "on"} aria-pressed={!asText} onClick={() => setAsText(false)}>
            Form
          </button>
          <button type="button" className={asText ? "on" : ""} aria-pressed={asText} onClick={() => setAsText(true)}>
            {kind === "agents" ? "Markdown" : "YAML"}
          </button>
        </div>
      </header>
      <div className="body stack">
        <label className="field">
          <span>Name</span>
          <input className="input mono" value={name} onChange={(e) => (setName(e.target.value), setSaved(false))} placeholder={kind === "agents" ? "coder" : "build-and-review"} />
          <span className="hint">What goals call it, and its file's name. Letters, digits, - and _.</span>
        </label>
        {asText ? (
          <label className="field">
            <span>{kind === "agents" ? "Markdown: its settings between the --- lines, then its instructions" : "YAML"}</span>
            <textarea className="input code" spellCheck={false} value={text} onChange={(e) => write(e.target.value)} />
          </label>
        ) : kind === "loops" ? (
          <LoopForm text={text} onChange={write} onText={() => setAsText(true)} />
        ) : (
          <AgentForm text={text} onChange={write} setup={setup} onText={() => setAsText(true)} />
        )}
        {file && file.problems.length > 0 && !errors && (
          <div className="notice error stack tight">
            <strong>As it's saved, it has mistakes</strong>
            <Errors errors={file.problems.map(problemText)} />
          </div>
        )}
        <Errors errors={errors} />
        {users.length > 0 && (
          <div className="notice info small">
            <strong>Used by</strong> {users.map((g) => g.title).join(", ")}. Edits reach them when they start. Goals that started keep the copy they began with.
          </div>
        )}
        <div className="spread">
          {file ? (
            <button className="btn danger" onClick={remove}>
              Delete
            </button>
          ) : (
            <span />
          )}
          <div className="row">
            {saved && <span className="hint">✓ Saved</span>}
            <button className="btn primary confirm" onClick={save} disabled={!name.trim()}>
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function problemText(problem: Problem): string {
  return `${problem.line ? `line ${problem.line}: ` : ""}${problem.path ? `${problem.path}: ` : ""}${problem.message}`;
}
