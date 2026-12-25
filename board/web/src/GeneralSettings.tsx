// Where the library is, how long finished goals stay on the board, and backups.
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { send, useSettings, type Backup, type SettingsView, type useLibrary } from "./api.ts";
import { FolderPicker } from "./FolderPicker.tsx";
import { ago, Errors } from "./ui.tsx";

/** How long goals can stay, in days. */
const TIMES: [number | null, string][] = [[2, "2 days"], [7, "1 week"], [30, "30 days"], [90, "90 days"], [null, "Never"]];

export function GeneralSettings({ library }: { library: ReturnType<typeof useLibrary> }) {
  const { data, error, reload } = useSettings();
  if (!data) return error ? <Errors errors={[error]} /> : <p className="muted">Loading…</p>;
  return (
    <div className="stack loose">
      <LibraryFolder settings={data} library={library} reload={reload} />
      <Finished settings={data} reload={reload} />
      <Backups settings={data} reload={reload} />
    </div>
  );
}

function LibraryFolder({ settings, library, reload }: { settings: SettingsView; library: ReturnType<typeof useLibrary>; reload: () => Promise<void> }) {
  const [folder, setFolder] = useState(settings.library);
  const [errors, setErrors] = useState<string[]>();
  const save = async (to: string) => {
    const saved = await send("PATCH", "/api/settings", { library: to });
    setErrors(saved.ok ? undefined : saved.errors);
    if (!saved.ok) return;
    setFolder(to);
    await Promise.all([reload(), library.reload()]);
  };
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  return (
    <form
      className="panel"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void save(folder.trim());
      }}
    >
      <header>
        <h3>Library</h3>
      </header>
      <div className="body stack">
        <FolderField label="Folder" value={folder} onChange={(to) => (setFolder(to), setErrors(undefined))}>
          <button className="btn primary" disabled={!folder.trim() || folder.trim() === settings.library}>
            Save
          </button>
          {settings.library !== settings.defaultLibrary && (
            <button type="button" className="btn" onClick={() => save(settings.defaultLibrary)}>
              Use the default
            </button>
          )}
        </FolderField>
        <Errors errors={errors} />
        <p className="hint">
          {library.data && `It has ${count(library.data.agents.length, "agent")} and ${count(library.data.loops.length, "loop")}. `}
          They're in its <code>agents</code> and <code>loops</code> folders. Changing it moves nothing: to keep the ones you have, move those folders there yourself.
        </p>
      </div>
    </form>
  );
}

function Finished({ settings, reload }: { settings: SettingsView; reload: () => Promise<void> }) {
  const [errors, setErrors] = useState<string[]>();
  const { shownDays } = settings;
  const times = TIMES.some(([days]) => days === shownDays) ? TIMES : [[shownDays, `${shownDays} days`] as [number, string], ...TIMES];
  const save = async (value: string) => {
    const saved = await send("PATCH", "/api/settings", { shownDays: value === "never" ? null : Number(value) });
    setErrors(saved.ok ? undefined : saved.errors);
    await reload();
  };
  return (
    <section className="panel">
      <header>
        <h3>Finished goals</h3>
      </header>
      <div className="body stack">
        <label className="field" style={{ width: 240 }}>
          <span>Leave the board after</span>
          <select className="input" value={shownDays ?? "never"} onChange={(e) => save(e.target.value)}>
            {times.map(([days, label]) => (
              <option key={label} value={days ?? "never"}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Errors errors={errors} />
        <p className="hint">Counted from when a goal last did something. They aren't deleted: Search finds them, and so does Show older under the Complete column.</p>
      </div>
    </section>
  );
}

function Backups({ settings, reload }: { settings: SettingsView; reload: () => Promise<void> }) {
  const { database, lastBackup } = settings;
  const [folder, setFolder] = useState(settings.backupDir);
  const [errors, setErrors] = useState<string[]>();
  const [made, setMade] = useState<Backup>();
  const [busy, setBusy] = useState(false);
  const backUp = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const done = await send<{ backup: Backup }>("POST", "/api/backup", { folder: folder.trim() });
    setBusy(false);
    setErrors(done.ok ? undefined : done.errors);
    setMade(done.ok ? done.backup : undefined);
    if (done.ok) await reload();
  };
  return (
    <form className="panel" onSubmit={backUp}>
      <header className="spread">
        <h3>Back up</h3>
        <span className="hint mono">
          {database.file} · {size(database.bytes)}
        </span>
      </header>
      <div className="body stack">
        <FolderField label="Folder for backups" value={folder} onChange={(to) => (setFolder(to), setErrors(undefined))}>
          <button className="btn primary" disabled={busy || !folder.trim()}>
            {busy ? "Backing up…" : "Back up now"}
          </button>
        </FolderField>
        <Errors errors={errors} />
        <div role="status">
          {made ? (
            <p>
              Backed up to <span className="mono">{made.file}</span>, {size(made.bytes)}.
            </p>
          ) : (
            lastBackup && (
              <p className="muted">
                The last one there: {ago(lastBackup.at)}, {size(lastBackup.bytes)}.
              </p>
            )
          )}
        </div>
        <p className="hint">One file with every project, goal and log. It's safe while goals run. It doesn't have your agents and loops, which are files in the library, or your projects' code.</p>
      </div>
    </form>
  );
}

/** A folder's path, typed or found, with what can be done with it beside it. */
function FolderField({ label, value, onChange, children }: { label: string; value: string; onChange: (folder: string) => void; children: ReactNode }) {
  const [browsing, setBrowsing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <label className="field">
        <span>{label}</span>
        <input ref={input} className="input mono" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
      </label>
      <div className="row wrap">
        {children}
        <button type="button" className="btn" aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>
          {browsing ? "Close" : "Browse…"}
        </button>
      </div>
      {browsing && (
        <FolderPicker
          from={value.trim()}
          onPick={(picked, more) => {
            onChange(picked);
            setBrowsing(false);
            // Its name goes at the end.
            if (more) input.current?.focus();
          }}
        />
      )}
    </>
  );
}

function size(bytes: number): string {
  const kb = bytes / 1024;
  return kb < 1024 ? `${Math.ceil(kb)} KB` : `${(kb / 1024).toFixed(kb < 10 * 1024 ? 1 : 0)} MB`;
}
