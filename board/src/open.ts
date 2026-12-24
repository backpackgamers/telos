// Opens a folder on this computer for the person at it: in the system's file manager, or a terminal.
import { spawn } from "node:child_process";

export type OpenIn = "folder" | "terminal";

/** Linux has no terminal that's always there. */
export const HAS_TERMINAL = process.platform === "win32" || process.platform === "darwin";

/** The programs to try, in order. Each starts in the folder, so its path is never part of a command. */
function programs(where: OpenIn): string[][] {
  if (process.platform === "win32") return where === "folder" ? [["explorer.exe", "."]] : [["wt.exe", "-d", "."], ["cmd.exe", "/c", "start", "powershell.exe", "-NoLogo"]];
  if (process.platform === "darwin") return where === "folder" ? [["open", "."]] : [["open", "-a", "Terminal", "."]];
  return where === "folder" ? [["xdg-open", "."]] : [];
}

/** Throws an Error with a readable message if there's nothing to open it with. */
export async function openFolder(folder: string, where: OpenIn): Promise<void> {
  for (const [program, ...args] of programs(where)) {
    // Detached, so it stays open when the board stops.
    const child = spawn(program!, args, { cwd: folder, stdio: "ignore", detached: true });
    const started = await new Promise<boolean>((resolve) => child.once("spawn", () => resolve(true)).once("error", () => resolve(false)));
    child.unref();
    if (started) return;
  }
  throw new Error(where === "folder" ? "couldn't open the folder" : "couldn't find a terminal to open");
}
