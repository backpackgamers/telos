// Running programs so that stopping one stops everything it started.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

/** For spawn: its own process group except on Windows, which is what killTree ends. */
export const OWN_GROUP: SpawnOptions = { windowsHide: true, detached: process.platform !== "win32" };

/** Ending only the program itself would leave what it started running. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL"); // the group is already gone
  }
}

const MAX_OUTPUT = 4000;

/** Runs a command line in the system's shell. `output` is the end of what it printed. */
export function runCommand(
  command: string,
  cwd: string,
  signal: AbortSignal,
  onOutput: (text: string) => void = () => {},
): Promise<{ ok: boolean; exitCode: number | null; output: string }> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ ok: false, exitCode: null, output: "" });
    const child = spawn(command, { ...OWN_GROUP, cwd, shell: true, stdio: ["ignore", "pipe", "pipe"] });
    const onAbort = () => killTree(child);
    signal.addEventListener("abort", onAbort);

    let output = "";
    let cut = false;
    const add = (text: string) => {
      onOutput(text);
      output += text;
      if (output.length > MAX_OUTPUT * 4) [output, cut] = [output.slice(-MAX_OUTPUT * 2), true];
    };
    child.stdout?.setEncoding("utf8").on("data", add);
    child.stderr?.setEncoding("utf8").on("data", add);

    const end = (code: number | null, error = "") => {
      signal.removeEventListener("abort", onAbort);
      const text = stripVTControlCharacters(output + error).trim();
      const tail = text.length > MAX_OUTPUT || cut ? `(start left out)\n${text.slice(-MAX_OUTPUT)}` : text;
      resolve({ ok: code === 0, exitCode: code, output: code === 0 || code === null ? tail : `${tail}\n(exit code ${code})`.trim() });
    };
    child.on("error", (err) => end(null, err.message));
    child.on("close", (code) => end(code));
  });
}
