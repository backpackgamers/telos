// The files a branch changed, each opening to its diff.
import { useState } from "react";
import type { FileChange } from "./api.ts";

export function FileChanges({ files }: { files: FileChange[] }) {
  const [open, setOpen] = useState<string>();
  if (files.length === 0) return <p className="muted">No files changed.</p>;
  return (
    <div className="files">
      {files.map((file) => {
        const toggle = () => setOpen(open === file.path ? undefined : file.path);
        return (
          <div key={file.path}>
            <div className={`file-row${open === file.path ? " open" : ""}`} role="button" tabIndex={0} onClick={toggle} onKeyDown={(e) => e.key === "Enter" && toggle()}>
              <span className="muted">{file.status}</span>
              <span className="grow">{file.path}</span>
              {file.added === undefined ? (
                <span className="muted">binary</span>
              ) : (
                <>
                  <span className="add">+{file.added}</span>
                  <span className="del">−{file.deleted}</span>
                </>
              )}
            </div>
            {open === file.path && <Diff text={file.diff} truncated={file.truncated} />}
          </div>
        );
      })}
    </div>
  );
}

/** A file's unified diff, its added and removed lines marked. */
function Diff({ text, truncated }: { text: string; truncated: boolean | undefined }) {
  const lines = text.replace(/\n$/, "").split("\n");
  const kind = (line: string) => (/^(diff --git|index |--- |\+\+\+ |@@|new file|deleted file|similarity|Binary)/.test(line) ? "h" : line.startsWith("+") ? "a" : line.startsWith("-") ? "d" : undefined);
  return (
    <div className="diff">
      {lines.map((line, i) => (
        <div key={i} className={kind(line)}>
          {line || " "}
        </div>
      ))}
      {truncated && <div className="h">… The rest is left out: it's long. See it with git.</div>}
    </div>
  );
}
