// The library: agents and loops, edited as YAML, and skills, listed. It's files, shared
// with `telos build`, so what's here is read again each time the page asks. Whether a
// file is right is the builder's to say.
import { useEffect, useState } from "react";
import { send, type GoalSummary, type Library, type LibraryFile, type Problem } from "./api.ts";
import { StarterSet } from "./AddProject.tsx";
import { AgentTags } from "./GoalWindow.tsx";
import { go, href } from "./router.ts";
import { Errors, Status } from "./ui.tsx";

type Kind = "agents" | "loops" | "skills";

const NEW: Record<"agents" | "loops", string> = {
  agents: `apiVersion: goals/v1alpha1
kind: Agent
model: claude-sonnet-5-5
tools: [read, edit]
instructions: |-
  You are ...
`,
  loops: `apiVersion: goals/v1alpha1
kind: Loop
steps:
  - id: build
    agent: coder
    prompt: Do what the objective says.
    gates:
      - type: approval
`,
};

export function LibraryPage({ kind: given, name, library, goals }: { kind: string | undefined; name: string | undefined; library: { data: Library | undefined; reload: () => Promise<void> }; goals: GoalSummary[] }) {
  const kind: Kind = given === "loops" || given === "skills" ? given : "agents";
  const [filter, setFilter] = useState("");
  const { data } = library;
  // The files can change outside the board: read them again when you come here.
  useEffect(() => void library.reload(), [kind]);

  const items: { name: string; sub: string; problems: Problem[] }[] = !data
    ? []
    : kind === "skills"
      ? data.skills.map((s) => ({ name: s.name, sub: s.description ?? "", problems: s.problems }))
      : kind === "loops"
        ? data.loops.map((l) => ({ name: l.name, sub: l.roles.length > 0 ? `roles ${l.roles.join(", ")}` : "", problems: l.problems }))
        : data.agents.map((a) => ({ name: a.name, sub: typeof a.data?.["model"] === "string" ? a.data["model"] : "", problems: a.problems }));
  const shown = items.filter((i) => i.name.toLowerCase().includes(filter.toLowerCase()));
  const adding = name === "+new";

  return (
    <main className="page">
      <div className="page-inner">
        <div className="spread">
          <div className="row">
            <h1>Library</h1>
            <nav className="subnav" aria-label="Library">
              {(["agents", "loops", "skills"] as const).map((k) => (
                <a key={k} href={href("library", k)} aria-current={kind === k ? "page" : undefined}>
                  {k[0]!.toUpperCase() + k.slice(1)}
                </a>
              ))}
            </nav>
          </div>
          {data && <code className="small muted">{data.dir}</code>}
        </div>
        {data && <StarterSet library={data} reload={library.reload} />}
        <div className={`split${name ? " has-detail" : ""}`}>
          <div className="stack">
            <div className="row">
              <input className="input grow" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
              {kind !== "skills" && (
                <a className="btn" href={href("library", kind, "+new")}>
                  + {kind === "agents" ? "Agent" : "Loop"}
                </a>
              )}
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
            {kind === "skills" && (
              <p className="hint">
                A skill is a folder with a <code>SKILL.md</code> in the library's <code>skills/</code>. Add and edit them in your editor. Skills in a project's repo aren't listed here, but agents can still name them.
              </p>
            )}
          </div>
          {data && kind === "skills" && name && <SkillDetail library={data} name={name} />}
          {data && kind !== "skills" && (adding || (name && items.some((i) => i.name === name))) && (
            <FileEditor key={`${kind}/${name}`} kind={kind} file={adding ? undefined : findFile(data, kind, name!)} goals={goals} reload={library.reload} />
          )}
          {data && kind !== "skills" && name && !adding && !items.some((i) => i.name === name) && <p className="muted">The library has no {kind === "agents" ? "agent" : "loop"} "{name}".</p>}
        </div>
      </div>
    </main>
  );
}

function findFile(library: Library, kind: "agents" | "loops", name: string): LibraryFile<unknown> | undefined {
  return (kind === "agents" ? library.agents : library.loops).find((f) => f.name === name);
}

function FileEditor({ kind, file, goals, reload }: { kind: "agents" | "loops"; file: LibraryFile<unknown> | undefined; goals: GoalSummary[]; reload: () => Promise<void> }) {
  const [name, setName] = useState(file?.name ?? "");
  const [text, setText] = useState(file?.text ?? NEW[kind]);
  const [errors, setErrors] = useState<string[]>();
  const [saved, setSaved] = useState(false);
  const one = kind === "agents" ? "agent" : "loop";
  // Goals that haven't started get the library's copy when they do.
  const users = file ? goals.filter((g) => g.name === undefined && (kind === "loops" ? g.loop === file.name : Object.values(g.roles).includes(file.name))) : [];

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
      </header>
      <div className="body stack">
        <label className="field">
          <span>Name</span>
          <input className="input mono" value={name} onChange={(e) => (setName(e.target.value), setSaved(false))} placeholder={kind === "agents" ? "coder" : "build-and-review"} />
          <span className="hint">What goals call it, and its file's name. Letters, digits, - and _.</span>
        </label>
        {kind === "agents" && file?.data !== undefined && <AgentTags agent={file as LibraryFile<Record<string, unknown>>} />}
        <label className="field">
          <span>YAML</span>
          <textarea className="input code" spellCheck={false} value={text} onChange={(e) => (setText(e.target.value), setSaved(false))} />
        </label>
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

function SkillDetail({ library, name }: { library: Library; name: string }) {
  const skill = library.skills.find((s) => s.name === name);
  if (!skill) return <p className="muted">The library has no skill "{name}".</p>;
  const users = library.agents.filter((a) => Array.isArray(a.data?.["skills"]) && (a.data["skills"] as unknown[]).includes(name));
  return (
    <div className="panel">
      <a className="back-link" href={href("library", "skills")}>
        ← All skills
      </a>
      <header className="stack tight">
        <h2>{skill.name}</h2>
        <span className="muted small mono">{skill.dir}</span>
      </header>
      <div className="body stack loose">
        <div className="stack tight">
          <h4>Description</h4>
          {skill.description ? <p>{skill.description}</p> : <p className="muted">None</p>}
          <p className="hint">This is all an agent sees until it opens the skill, so it's what decides whether the skill gets used.</p>
        </div>
        <Errors errors={skill.problems.map(problemText)} />
        {users.length > 0 && (
          <div className="notice info small">
            <strong>Used by</strong> {users.map((a) => a.name).join(", ")}.
          </div>
        )}
        <p className="hint">Edit its files in your editor.</p>
      </div>
    </div>
  );
}

export function problemText(problem: Problem): string {
  return `${problem.line ? `line ${problem.line}: ` : ""}${problem.path ? `${problem.path}: ` : ""}${problem.message}`;
}
