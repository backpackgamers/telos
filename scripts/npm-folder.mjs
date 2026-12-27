// Where `npm install -g` can add a command without sudo. On a Mac or Linux the folders it
// uses often belong to the system, as with Node.js's own installer or apt.
// Plain JavaScript with only Node.js's own modules, as setup.mjs is.
import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** `~/.local`, to give npm as `--prefix`, if it can't write under `prefix`, which is what `npm prefix -g` says. Undefined if it can. */
export function ownFolder(prefix, { platform = process.platform, home = homedir(), canWrite = isWritable } = {}) {
  // On Windows it's in the user's own files.
  if (platform === "win32") return undefined;
  const works = ["lib/node_modules", "bin"].every((folder) => canWrite(path.posix.join(prefix, folder)));
  return works ? undefined : path.posix.join(home, ".local");
}

/** What to do so a terminal finds the commands in `~/.local/bin`. Undefined if it does. */
export function pathProblem(own, searched = process.env.PATH ?? "", platform = process.platform) {
  const bin = path.posix.join(own, "bin");
  if (searched.split(":").some((folder) => folder && path.posix.join(folder, ".") === bin)) return undefined;
  const [shell, profile] = platform === "darwin" ? ["zsh", "~/.zshrc"] : ["bash", "~/.bashrc"];
  return `One step left: your terminal doesn't look for commands in ${bin}, where telos is.
Run this once, then open a new terminal:

  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${profile}

That's for ${shell}. If you use another shell, add the folder to its PATH in its own way.`;
}

/** For a folder that isn't there yet, whether it could be made. */
function isWritable(folder) {
  let at = folder;
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  try {
    accessSync(at, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
