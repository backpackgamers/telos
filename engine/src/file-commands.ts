// Deleting and renaming files, which vendors have no tool for: agents use rm and mv. An
// agent that may write files may run these on files and folders in its workspace and scratch folder, whatever
// its `shell` lists. A vendor's own limits may not apply to them, so this has to be sure by
// itself: it refuses wildcards, links and anything else it can't tell the end of.
import { lstatSync, readdirSync, realpathSync, type Stats } from "node:fs";
import path from "node:path";
import { listedProblem, splitCommands } from "./command-list.ts";

export type Shell = "bash" | "powershell";

export interface FileRules {
  shell: Shell;
  /** The workspace. */
  root: string;
  /** The goal's scratch folder, where it may too. */
  scratch: string;
  /** Where the shell is, which may be a folder inside it. */
  cwd: string;
  /** What the vendor keeps agents from changing, such as its settings: `.x` or `.x/y`, anywhere in either. */
  closed: string[];
  /** It already ran, so what's there now says nothing. */
  ran?: boolean;
}

const PROGRAMS: Record<Shell, Record<string, "delete" | "move" | "rename">> = {
  bash: { rm: "delete", mv: "move" },
  powershell: {
    ...{ rm: "delete", del: "delete", erase: "delete", ri: "delete", "remove-item": "delete" },
    ...{ mv: "move", move: "move", mi: "move", "move-item": "move" },
    ...{ ren: "rename", rni: "rename", "rename-item": "rename" },
  },
};

export const fileProgramsOf = (shell: Shell) => Object.keys(PROGRAMS[shell]);

/** Then a path in the same line isn't from where the shell is now. */
const MOVES_SHELL = /^(cd|chdir|sl|pushd|popd|(set|push|pop)-location)(\s|$)/i;

/** Whether an agent with these commands could leave the shell somewhere else, for the vendors that don't say where it is. */
export const canMoveShell = (listed: string[]) =>
  ["cd", "chdir", "sl", "pushd", "popd", "Set-Location", "Push-Location", "Pop-Location"].some((program) => [program, `${program} x`, `${program} ..`].some((command) => !listedProblem(command, listed)));

/** What to tell an agent that has these. */
export function fileCommandsSection(shell: Shell, onlyThese: boolean): string {
  const [remove, move, removeFolder] = shell === "bash" ? ["rm <file>", "mv <from> <to>", "rm -r <folder>"] : ["Remove-Item <file>", "Move-Item <from> <to>", "Remove-Item -Recurse <folder>"];
  return [
    "# Deleting and renaming files",
    `Use your shell, for anything in the project or the scratch folder: \`${remove}\`, \`${removeFolder}\` and \`${move}\`. Name each one, by its path from the project's folder, or its whole path in the scratch folder: wildcards, links, folders with links in them, variables, \`cd\` and sending output somewhere are refused.${onlyThese ? " Your shell runs nothing else: create and change files with your other tools." : ""}`,
  ].join("\n\n");
}

/** Whether a command line deletes or renames files. One that can't be read doesn't, for all this can tell. */
export function hasFileCommand(command: string, shell: Shell): boolean {
  const parts = splitCommands(command);
  return Array.isArray(parts) && parts.some((part) => actionOf(part, shell));
}

/** Why the shell can't run it, or undefined if it can: each command has to be listed, or be one of these. */
export function shellProblem(command: string, listed: string[], rules?: FileRules): string | undefined {
  const parts = splitCommands(command);
  if (typeof parts === "string") return `${parts}, so telos can't tell what it would run`;
  const others = parts.filter((part) => listedProblem(part, listed));
  const files = rules ? others.filter((part) => actionOf(part, rules.shell)) : [];
  const unlisted = others.find((part) => !files.includes(part));
  if (unlisted !== undefined) {
    if (rules && listed.length === 0) return `"${unlisted}" can't run: this agent's shell is only for deleting and renaming files`;
    return listedProblem(unlisted, listed);
  }
  if (files.length > 0 && parts.some((part) => MOVES_SHELL.test(part))) return "it changes folder first: name the files from where the shell is";
  for (const part of files) {
    const problem = fileProblem(part, rules!);
    if (problem) return `"${part}" can't run: ${problem}`;
  }
  return undefined;
}

const actionOf = (part: string, shell: Shell) => {
  const program = part.split(/\s/, 1)[0]!;
  const programs = PROGRAMS[shell];
  const name = shell === "powershell" ? program.toLowerCase() : program;
  return Object.hasOwn(programs, name) ? programs[name] : undefined;
};

function fileProblem(part: string, rules: FileRules): string | undefined {
  try {
    const action = actionOf(part, rules.shell)!;
    const words = wordsOf(part, rules.shell).slice(1);
    const { paths, recursive } = rules.shell === "bash" ? bashPaths(words, action) : powershellPaths(words, action);
    if (action === "delete") {
      if (paths.length === 0) return "it names no file";
      for (const file of paths) source(file, rules, recursive);
      return undefined;
    }
    if (paths.length < 2) return "it needs a file, and what to call it";
    const to = paths.pop()!;
    if (action === "rename" && /[\\/]/.test(to)) return "a new name can't have a folder in it";
    for (const file of paths) {
      const from = source(file, rules, true);
      const target = action === "rename" ? newPlace(path.join(path.dirname(file), to), rules) : newPlace(to, rules);
      const there = rules.ran ? undefined : statsOf(target);
      if (there?.isSymbolicLink()) return `${to} is a link`;
      // Into a folder, it keeps its name.
      if (there?.isDirectory()) located(path.join(target, path.basename(from)), rules);
    }
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Why a vendor's own file tool can't change this file, for vendors that don't limit it enough. */
export function changeProblem(written: string, rules: FileRules): string | undefined {
  try {
    // The folder's own path may have what `located` refuses.
    const whole = path.isAbsolute(written) && !written.split(/[\\/]/).includes("..");
    const folder = whole ? [rules.root, rules.scratch].find((one) => contains(path.resolve(one), path.resolve(written))) : undefined;
    const file = located(folder === undefined ? written : path.relative(path.resolve(folder), path.resolve(written)) || ".", { ...rules, cwd: folder ?? rules.root });
    return !rules.ran && statsOf(file)?.isSymbolicLink() ? `${written} is a link` : undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

/** A file or folder to delete or move, as a full path. Throws if anything in it has to stay. */
function source(written: string, rules: FileRules, folders: boolean): string {
  const file = located(written, rules);
  const stats = rules.ran ? undefined : statsOf(file);
  if (stats?.isSymbolicLink()) throw new Error(`${written} is a link`);
  if (stats?.isDirectory()) {
    if (!folders) throw new Error(`${written} is a folder: add ${rules.shell === "bash" ? "-r" : "-Recurse"} to delete it and all that's in it`);
    // The rest of the line would then be from somewhere else.
    if (contains(realpathSync.native(file), realpathSync.native(rules.cwd))) throw new Error(`the shell is in ${written}`);
    checkInside(file, written, rules);
  }
  return file;
}

/** Some ways to delete a folder follow the links in it, and a moved link can lead elsewhere. */
function checkInside(folder: string, written: string, rules: FileRules): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    const name = path.relative(folderOf(full, rules)!, full).split(path.sep).join("/");
    if (isClosed(name, rules)) throw new Error(`${written} has ${name} in it, which agents can't change`);
    if (entry.isDirectory()) checkInside(full, written, rules);
    else if (!entry.isFile()) throw new Error(`${written} has a link in it: ${name}`);
  }
}

/** Where something moves to. A folder can't become the `.x` of a closed `.x/y`, since it may have a `y`. */
function newPlace(written: string, rules: FileRules): string {
  const file = located(written, rules, true);
  const above = rules.closed.filter((name) => name.includes("/")).map((name) => path.posix.dirname(name));
  if (above.some((name) => file.split(path.sep).join("/").toLowerCase().endsWith(`/${name}`))) throw new Error(`${written} has settings agents can't change: give the whole new path, such as ${written.replace(/[\\/]+$/, "")}/name`);
  return file;
}

/** Whether it's the folder, or in it. */
function contains(folder: string, file: string): boolean {
  const inside = path.relative(folder, file);
  return inside.split(path.sep)[0] !== ".." && !path.isAbsolute(inside);
}

/** The workspace or the scratch folder, whichever this real path is in. */
function folderOf(real: string, { root, scratch }: FileRules): string | undefined {
  return [root, scratch].filter((one) => statsOf(one)).map((one) => realpathSync.native(one)).find((one) => contains(one, real));
}

/** `name`: its path from the workspace or the scratch folder, with `/`. */
function isClosed(name: string, { closed }: FileRules): boolean {
  const within = `/${name.toLowerCase()}/`;
  return [".git", ...closed].some((one) => within.includes(`/${one}/`));
}

function statsOf(file: string): Stats | undefined {
  return lstatSync(file, { throwIfNoEntry: false });
}

/** Its real path, with any links in its folders followed. Throws unless it's in the workspace or the scratch folder, and not closed. */
function located(written: string, rules: FileRules, orRoot = false): string {
  const { shell, cwd } = rules;
  const windows = process.platform === "win32";
  let file = written;
  // Git Bash's way to write a drive.
  if (windows && shell === "bash" && file.startsWith("/")) {
    if (!/^\/[a-z]\//i.test(file)) throw new Error(`${written} isn't in the project`);
    file = `${file[1]}:${file.slice(2)}`;
  }
  const names = file.split(windows ? /[\\/]+/ : /\/+/);
  if (windows) {
    // A stream, a drive's own current folder, or a short name; and Windows drops dots and spaces at the end.
    if (/:/.test(file.replace(/^[a-z]:[\\/]/i, "")) || file.includes("~") || names.some((name) => /[. ]$/.test(name) && name !== "." && name !== "..")) {
      throw new Error(`${written} isn't a plain path`);
    }
  }
  // What's above a link isn't what's above its name.
  if (names.some((name, i) => name === ".." && names.slice(0, i).some((before) => before !== ".." && before !== "."))) throw new Error(`${written} goes up again after a folder`);

  const full = path.resolve(realpathSync.native(cwd), file);
  let folder = path.dirname(full);
  while (!statsOf(folder) && path.dirname(folder) !== folder) folder = path.dirname(folder);
  const real = path.join(realpathSync.native(folder), path.relative(folder, full));
  const root = folderOf(real, rules);
  if (root === undefined) throw new Error(`${written} isn't in the project or the scratch folder`);
  if (!path.relative(root, real) && !orRoot) throw new Error(`${written} is the ${contains(realpathSync.native(rules.root), real) ? "project's own" : "scratch"} folder`);
  if (isClosed(path.relative(root, real).split(path.sep).join("/"), rules)) throw new Error(`agents can't change ${written}`);
  return real;
}

interface Word {
  text: string;
  quoted: boolean;
}

/** Each is all in quotes or not at all, and has nothing the shell would replace. */
function wordsOf(part: string, shell: Shell): Word[] {
  const words: Word[] = [];
  const next = /\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))(?=\s|$)/y;
  while (next.lastIndex < part.length) {
    const at = next.lastIndex;
    const match = next.exec(part);
    if (!match) throw new Error(`telos can't read ${part.slice(at).trim()}: put a path in quotes as a whole, or not at all`);
    const quoted = match[3] === undefined;
    const text = match[1] ?? match[2] ?? match[3]!;
    if (quoted) {
      if (!text || /[$`~\p{C}]/u.test(text) || (shell === "bash" && process.platform !== "win32" && text.includes("\\"))) throw new Error(`${match[0].trim()} isn't a plain path`);
      if (text.startsWith("-")) throw new Error(`${text} looks like an option: write ./${text}`);
    } else if (/[*?[\]{}]/.test(text)) {
      throw new Error(`${text} has a wildcard: name each file, in quotes if that's its name`);
    } else if (!/^[\p{L}\p{N}_.\\/:+=%@-]+$/u.test(text) || text.startsWith("@") || (shell === "bash" && text.includes("\\"))) {
      throw new Error(`${text} isn't a plain path${text.includes("\\") ? ": use /, or quotes" : ""}`);
    }
    words.push({ text, quoted });
  }
  return words;
}

interface Paths {
  paths: string[];
  /** It may delete folders. */
  recursive: boolean;
}

function bashPaths(words: Word[], action: "delete" | "move" | "rename"): Paths {
  const paths: string[] = [];
  let recursive = false;
  let options = true;
  for (const { text } of words) {
    if (options && text === "--") options = false;
    else if (!options || !text.startsWith("-")) paths.push(text);
    else if (action === "delete" && /^(-[rRfv]*[rR][rRfv]*|--recursive)$/.test(text)) recursive = true;
    else if (!/^(-[fnv]+|--force|--verbose|--no-clobber)$/.test(text)) throw new Error(`telos doesn't know ${text}`);
  }
  return { paths, recursive };
}

function powershellPaths(words: Word[], action: "delete" | "move" | "rename"): Paths {
  const named: { from?: string; to?: string } = {};
  const rest: Word[] = [];
  let literal = false;
  let recursive = false;
  for (let i = 0; i < words.length; i++) {
    const { text, quoted } = words[i]!;
    const option = quoted ? "" : text.toLowerCase();
    if (!option.startsWith("-")) {
      rest.push(words[i]!);
      continue;
    }
    if (option === "-force" || option === "-verbose") continue;
    if (action === "delete" && (option === "-recurse" || option === "-r")) {
      recursive = true;
      continue;
    }
    const side = option === "-path" || option === "-literalpath" ? "from" : (option === "-destination" && action === "move") || (option === "-newname" && action === "rename") ? "to" : undefined;
    const value = words[++i];
    if (!value || (!value.quoted && value.text.startsWith("-"))) throw new Error(`telos doesn't know ${text} there`);
    if (option === "-erroraction" || option === "-ea") continue;
    if (!side || named[side] !== undefined) throw new Error(`telos doesn't know ${text} there`);
    if (option === "-literalpath") literal = true;
    named[side] = value.text;
  }
  const from = named.from ?? rest.shift()?.text;
  const to = action === "delete" ? undefined : (named.to ?? rest.shift()?.text);
  if (rest.length > 0) throw new Error("PowerShell takes one path at a time here");
  // In quotes too, unless it's told not to.
  if (!literal && from !== undefined && /[*?[\]]/.test(from)) throw new Error(`${from} has a wildcard: name the file with -LiteralPath`);
  return { paths: [from, to].filter((file) => file !== undefined), recursive };
}
