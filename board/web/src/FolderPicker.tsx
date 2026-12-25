// Finding a folder on this computer, for a form that needs its path.
import { useEffect, useState } from "react";
import { get, type Folders, type Result } from "./api.ts";
import { Errors, Icon } from "./ui.tsx";

export function FolderPicker({ from, onPick }: { /** Where to start: "" is home. */ from: string; /** `more` when the path still needs a new folder's name. */ onPick: (path: string, more: boolean) => void }) {
  const [shown, setShown] = useState<Folders>();
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);

  const open = async (path?: string) => {
    setBusy(true);
    const found = await get<Result<Folders>>(`/api/folders${path === undefined ? "" : `?path=${encodeURIComponent(path)}`}`).catch((err: Error) => ({ ok: false as const, errors: [err.message] }));
    setBusy(false);
    setErrors(found.ok ? undefined : found.errors);
    if (found.ok) setShown(found);
  };
  useEffect(() => void open(from || undefined), []);

  return (
    <div className="card stack tight" role="group" aria-label="Choose a folder">
      {shown && (
        <>
          <div className="row">
            <button type="button" className="btn small" title="Up a folder" aria-label="Up a folder" disabled={busy || shown.parent === undefined} onClick={() => open(shown.parent)}>
              ↑
            </button>
            <b className="small mono">{shown.path || "This computer"}</b>
          </div>
          {/* By its path, so each folder's list starts at the top. */}
          <div className="list folders" key={shown.path}>
            {shown.folders.map((folder) => (
              <button type="button" key={folder.path} disabled={busy} onClick={() => open(folder.path)}>
                <span className="row">
                  <Icon name="folder" />
                  <span>{folder.name}</span>
                  {folder.repo && <span className="tag">git</span>}
                </span>
              </button>
            ))}
            {shown.folders.length === 0 && <span className="hint">No folders in it</span>}
          </div>
        </>
      )}
      <Errors errors={errors} />
      {shown?.within !== undefined && (
        <div className="row wrap">
          <button type="button" className="btn small" disabled={busy} onClick={() => onPick(shown.path, false)}>
            Use this folder
          </button>
          <button type="button" className="btn small" disabled={busy} onClick={() => onPick(shown.within!, true)}>
            New folder in it
          </button>
        </div>
      )}
    </div>
  );
}
