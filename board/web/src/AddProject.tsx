// Adding a project: the first screen when there are none. Also offers the starter set
// while the library is empty, since goals need its agents and loops.
import { useEffect, useState, type FormEvent } from "react";
import { get, send, type Library } from "./api.ts";
import { Errors, Loader } from "./ui.tsx";

type Found = { kind: "missing" } | { kind: "folder" } | { kind: "relative" } | { kind: "repo"; branch?: string };

export function AddProject({ first, library, reloadLibrary, onAdded }: { first: boolean; library: Library | undefined; reloadLibrary: () => Promise<void>; onAdded: (id: string) => void }) {
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [named, setNamed] = useState(false);
  const [test, setTest] = useState("");
  const [found, setFound] = useState<Found>();
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);

  // What's at the folder, a moment after you stop typing.
  useEffect(() => {
    const path = folder.trim();
    if (!path) return setFound(undefined);
    const timer = setTimeout(() => {
      get<Found>(`/api/folder?path=${encodeURIComponent(path)}`).then(setFound, () => setFound(undefined));
    }, 300);
    return () => clearTimeout(timer);
  }, [folder]);

  const changeFolder = (value: string) => {
    setFolder(value);
    if (!named) setName(value.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const added = await send<{ id: string }>("POST", "/api/projects", { name, folder: folder.trim(), test });
    setBusy(false);
    if (added.ok) onAdded(added.id);
    else setErrors(added.errors);
  };

  return (
    <main className="welcome">
      <div className="box">
        <div className="hero">
          {first && <Loader big />}
          <h1>{first ? "Start with a project" : "Add a project"}</h1>
          <p className="muted">A project is a folder that goals work in, usually a git repo.</p>
        </div>
        <form className="panel" onSubmit={submit}>
          <div className="body stack loose">
            <label className="field">
              <span>Folder</span>
              <input className="input mono" placeholder="D:\develop\my-app" value={folder} onChange={(e) => changeFolder(e.target.value)} autoFocus required />
              <FolderHint found={found} />
            </label>
            <label className="field">
              <span>Name</span>
              <input className="input" value={name} onChange={(e) => (setName(e.target.value), setNamed(true))} required />
            </label>
            <label className="field">
              <span>Tests, if it has them</span>
              <input className="input mono" placeholder="pnpm test" value={test} onChange={(e) => setTest(e.target.value)} />
              <span className="hint">
                Saved as the var <code>test</code>, which loops use for their check.
              </span>
            </label>
            <Errors errors={errors} />
            <div className="spread">
              <span className="hint">You can change the rest later, under the project.</span>
              <button className="btn primary confirm" disabled={busy}>
                Add project
              </button>
            </div>
          </div>
        </form>
        {library && <StarterSet library={library} reload={reloadLibrary} />}
      </div>
    </main>
  );
}

function FolderHint({ found }: { found: Found | undefined }) {
  if (!found) return null;
  switch (found.kind) {
    case "repo":
      return <span className="hint">{found.branch ? `✓ A git repo, on ${found.branch}` : "⚠ A git repo that isn't on a branch: check one out first"}</span>;
    case "folder":
      return <span className="hint">✓ A folder, not a git repo: goals will work in it as it is</span>;
    case "relative":
      return <span className="hint">Give the whole path</span>;
    case "missing":
      return <span className="hint">⚠ There's no folder there</span>;
  }
}

/** Offered while the library has no agents or loops. */
export function StarterSet({ library, reload }: { library: Library; reload: () => Promise<void> }) {
  const [errors, setErrors] = useState<string[]>();
  if (library.agents.length > 0 || library.loops.length > 0) return null;
  const add = async () => {
    const added = await send("POST", "/api/library/starter");
    if (added.ok) await reload();
    else setErrors(added.errors);
  };
  return (
    <div className="card stack tight">
      <div className="spread">
        <b>Library</b>
        <span className="muted small mono">{library.dir}</span>
      </div>
      <p className="small">It's empty. Goals need agents and loops from it.</p>
      <div className="row wrap">
        <button className="btn small" onClick={add}>
          Add the starter set
        </button>
        <span className="hint">A coder, a reviewer, and two loops, to change as you like: the reviewer judges the work in one, and you do in the other.</span>
      </div>
      <Errors errors={errors} />
    </div>
  );
}
