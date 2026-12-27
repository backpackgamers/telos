import { readdirSync, readFileSync, watch } from "node:fs";
import path from "node:path";

/** Calls `onChange` when what's in the TypeScript files of these folders changes, apart from tests. Returns how to stop. */
export function watchCode(folders: string[], onChange: () => void): () => void {
  let before = codeIn(folders);
  let timer: NodeJS.Timeout | undefined;
  const look = () => {
    let now: string;
    try {
      now = codeIn(folders);
    } catch {
      // A file went, or is being written.
      timer = setTimeout(look, WAIT);
      return;
    }
    if (now === before) return;
    before = now;
    onChange();
  };
  const watchers = folders.map((folder) =>
    watch(folder, { recursive: true }, () => {
      // Saving takes several events, and a git pull changes many files.
      clearTimeout(timer);
      timer = setTimeout(look, WAIT);
    }),
  );
  return () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

const WAIT = 200;

function codeIn(folders: string[]): string {
  const files = folders.flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => path.join(folder, file)),
  );
  return JSON.stringify(files.sort().map((file) => [file, readFileSync(file, "utf8")]));
}
