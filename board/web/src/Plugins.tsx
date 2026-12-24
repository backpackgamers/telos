// A project's plugins: what each gives its goals, or why it can't be used.
import { useEffect, useState } from "react";
import { get, type PluginInfo } from "./api.ts";
import { Status } from "./ui.tsx";

export function Plugins({ projectId, plugins, onAdd, onRemove }: { projectId: string; plugins: string[]; onAdd: (path: string) => void; onRemove: (index: number) => void }) {
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<PluginInfo[]>();
  // Windows copies a path with quotes around it.
  const path = typed.trim().replace(/^"(.*)"$/, "$1");
  const all = JSON.stringify(path ? [...plugins, path] : plugins);

  // What's at each folder, and the one being typed, a moment after you stop.
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      const query = (JSON.parse(all) as string[]).map((p) => `path=${encodeURIComponent(p)}`).join("&");
      get<PluginInfo[]>(`/api/projects/${projectId}/plugins?${query}`).then((info) => current && setFound(info), () => current && setFound(undefined));
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [projectId, all]);
  // By its path, since what was found may be from before the last change.
  const at = (index: number, written: string) => (found?.[index]?.written === written ? found[index] : undefined);
  const added = path ? at(plugins.length, path) : undefined;

  return (
    <div className="stack">
      <span className="hint">
        Claude Code plugin folders, for their skills only. Agents with the <code>skills</code> tool are offered them all, whichever vendor runs them. A plugin with hooks, MCP servers or anything else that runs by itself can't be used.
      </span>
      {plugins.length === 0 && <span className="muted small">No plugins yet.</span>}
      {plugins.map((written, i) => (
        <div className="card spread" key={`${i} ${written}`}>
          <div className="stack tight" style={{ minWidth: 0 }}>
            <span className="mono small" style={{ overflowWrap: "anywhere" }}>
              {written}
            </span>
            <Found info={at(i, written)} />
          </div>
          <button type="button" className="btn small danger" aria-label={`Remove ${written}`} onClick={() => onRemove(i)}>
            Remove
          </button>
        </div>
      ))}
      <form className="stack tight" onSubmit={(e) => (e.preventDefault(), added?.ok && (onAdd(path), setTyped("")))}>
        <div className="row" style={{ alignItems: "end" }}>
          <label className="field" style={{ flex: 1 }}>
            <span>Add a plugin's folder</span>
            <input className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="D:\develop\plugins\backend" spellCheck={false} />
          </label>
          <button className="btn" disabled={!added?.ok}>
            Add
          </button>
        </div>
        {path && <Found info={added} />}
      </form>
    </div>
  );
}

function Found({ info }: { info: PluginInfo | undefined }) {
  if (!info) return <span className="hint">Looking…</span>;
  if (!info.ok) return <Status tone="error">It {info.error}</Status>;
  if (info.skills.length === 0) return <Status tone="waiting">{info.name} has no skills, so it adds nothing</Status>;
  return (
    <span className="row wrap">
      {info.skills.map((skill) => (
        <span className="tag tool" key={skill}>
          {info.name}:{skill}
        </span>
      ))}
    </span>
  );
}
