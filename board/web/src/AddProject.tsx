// Adding a project: the first screen when there are none. Also offers the starter set
// while the library is empty, since goals need its agents and loops.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { get, send, type FirstCommit, type Library, type ProjectFolder, type Result } from "./api.ts";
import { FolderPicker } from "./FolderPicker.tsx";
import { Errors, Loader } from "./ui.tsx";

export function AddProject({ first, library, reloadLibrary, onAdded }: { first: boolean; library: Library | undefined; reloadLibrary: () => Promise<void>; onAdded: (id: string) => void }) {
  const [folder, setFolder] = useState("");
  // What's been typed or picked; until then, each is what suits the folder.
  const [typedName, setName] = useState<string>();
  const [pickedGit, setGit] = useState<boolean>();
  const [typedTest, setTest] = useState<string>();
  const [typedSetup, setSetup] = useState<string>();
  const [looked, setLooked] = useState<{ path: string; found: ProjectFolder }>();
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const path = folder.trim();
  // What's at the folder, a moment after you stop typing.
  useEffect(() => {
    if (!path) return;
    let current = true;
    const timer = setTimeout(() => {
      get<ProjectFolder>(`/api/folder?path=${encodeURIComponent(path)}`).then(
        (found) => current && setLooked({ path, found }),
        (err: Error) => current && setErrors([err.message]),
      );
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path]);

  const found = looked?.path === path ? looked.found : undefined;
  const there = found?.kind === "folder" || found?.kind === "repo" ? found : undefined;
  const usable = there !== undefined || found?.kind === "missing";
  const git = pickedGit ?? found?.kind !== "folder";
  const name = typedName ?? path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const test = typedTest ?? there?.test ?? "";
  const setup = typedSetup ?? there?.setup ?? "";
  // The repo a folder is inside: goals can't branch from only part of one.
  const inside = found?.kind === "repo" ? found.root : found?.kind === "missing" ? found.repo : undefined;
  const commits = git && !inside && (found?.kind === "folder" || (found?.kind === "repo" && found.empty === true));
  const action = found?.kind === "missing" ? "Create folder and add project" : !commits ? "Add project" : found?.kind === "folder" ? "Set up git and add project" : "Commit and add project";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors(undefined);
    const added = await send<{ id: string }>("POST", "/api/projects", { name, folder: path, git, create: found?.kind === "missing", test, setup });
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
          <p className="muted">A project is a folder that goals work in: one you have, or a new one.</p>
        </div>
        <form className="panel" onSubmit={submit}>
          <div className="body stack loose">
            <label className="field">
              <span>Folder</span>
              <input
                ref={input}
                className="input mono"
                placeholder="D:\develop\my-app"
                value={folder}
                onChange={(e) => {
                  setFolder(e.target.value);
                  setErrors(undefined);
                }}
                spellCheck={false}
                autoFocus
                required
              />
              {found && !browsing && <span className="hint">{describe(found)}</span>}
            </label>
            <button type="button" className="btn small" style={{ justifySelf: "start" }} aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>
              {browsing ? "Close" : "Browse…"}
            </button>
            {browsing && (
              <FolderPicker
                from={path}
                onPick={(picked, more) => {
                  setFolder(picked);
                  setErrors(undefined);
                  setBrowsing(false);
                  // Its name goes at the end.
                  if (more) input.current?.focus();
                }}
              />
            )}
            {usable && !browsing && (
              <>
                <div className="stack tight">
                  <label className="check-row">
                    <input type="checkbox" checked={git} onChange={(e) => setGit(e.target.checked)} />
                    <span className="stack tight">
                      <span>Use git</span>
                      <span className="hint">
                        {git ? "Each goal works on its own branch, in its own copy, and you merge what you like." : "Goals work in the folder itself, so there's no branch to compare or undo."}
                      </span>
                    </span>
                  </label>
                  {git && inside && (
                    <div className="notice small spread">
                      <span>
                        It's inside the repo <code>{inside}</code>. Goals need the whole repo, or no git.
                      </span>
                      <button type="button" className="btn small" onClick={() => setFolder(inside)}>
                        Use the repo
                      </button>
                    </div>
                  )}
                  {commits && <WouldCommit key={path} folder={path} />}
                  {git && found?.kind === "missing" && !inside && <span className="hint">It starts as a git repo, with a first commit that has only a .gitignore.</span>}
                </div>
                <label className="field">
                  <span>Name</span>
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} required />
                </label>
                <label className="field">
                  <span>Tests, if it has them</span>
                  <input className="input mono" placeholder="pnpm test" value={test} onChange={(e) => setTest(e.target.value)} spellCheck={false} />
                  <span className="hint">
                    {typedTest === undefined && there?.test && "Found in the folder. "}Saved as the var <code>test</code>, which loops use for their check. With none, use a loop without that check, such as approve-only.
                  </span>
                </label>
                {git && (
                  <label className="field">
                    <span>Setup, if it needs any</span>
                    <input className="input mono" placeholder="pnpm install" value={setup} onChange={(e) => setSetup(e.target.value)} spellCheck={false} />
                    <span className="hint">{typedSetup === undefined && there?.setup && "Found in the folder. "}Runs in each goal's copy before it starts, to install packages, say.</span>
                  </label>
                )}
              </>
            )}
            <Errors errors={errors} />
            <div className="spread">
              <span className="hint">You can change the rest later, under the project.</span>
              <button className="btn primary confirm" disabled={busy || browsing || !usable || (git && inside !== undefined)}>
                {action}
              </button>
            </div>
          </div>
        </form>
        {library && <StarterSet library={library} reload={reloadLibrary} />}
      </div>
    </main>
  );
}

function describe(found: ProjectFolder): string {
  switch (found.kind) {
    case "repo":
      if (found.root) return "✓ A folder inside a git repo";
      if (found.empty) return "✓ A git repo with no commits yet";
      return found.branch ? `✓ A git repo, on ${found.branch}` : "⚠ A git repo that isn't on a branch: check one out first, or don't use git";
    case "folder":
      return "✓ A folder, not a git repo";
    case "missing":
      return `There's no folder there yet: it will be made in ${found.in}`;
    case "file":
      return "⚠ That's a file, not a folder";
    case "relative":
      return "Give the whole path";
  }
}

/** What the folder's first commit would have, to look over before it's made. */
function WouldCommit({ folder }: { folder: string }) {
  const [first, setFirst] = useState<Result<FirstCommit>>();
  useEffect(() => {
    let current = true;
    const show = (result: Result<FirstCommit>) => void (current && setFirst(result));
    get<Result<FirstCommit>>(`/api/first-commit?path=${encodeURIComponent(folder)}`).then(show, (err: Error) => show({ ok: false, errors: [err.message] }));
    return () => void (current = false);
  }, [folder]);
  if (!first) return <span className="hint">Looking at what it would commit…</span>;
  if (!first.ok) return <Errors errors={first.errors} />;
  const { files, addsIgnore, repos } = first;
  if (repos.length > 0) return <Errors errors={[`it has git repos inside it, so it can't be one: ${repos.join(", ")}`]} />;
  return (
    <details className="small">
      <summary>
        It gets a first commit of {files.length === 1 ? "1 file" : `${files.length.toLocaleString()} files`}
        {addsIgnore && ", and a .gitignore"}
      </summary>
      <div className="stack tight">
        {addsIgnore && <span className="hint">The .gitignore leaves out node_modules, .env files and the like. Check that nothing else here is secret.</span>}
        <pre className="block first-commit">{files.slice(0, SHOWN).join("\n")}</pre>
        {files.length > SHOWN && <span className="hint">And {(files.length - SHOWN).toLocaleString()} more.</span>}
      </div>
    </details>
  );
}

const SHOWN = 500;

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
        <span className="hint">A coder, a reviewer, and loops to change as you like: in some the reviewer judges the work, in some you do, and in one you and the agent work on it together.</span>
      </div>
      <Errors errors={errors} />
    </div>
  );
}
