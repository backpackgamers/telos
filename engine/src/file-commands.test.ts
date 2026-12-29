import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canMoveShell, shellProblem, type Shell } from "./file-commands.ts";

const windows = process.platform === "win32";
let root: string;
const at = (file: string) => path.join(root, file).replaceAll("\\", "/");

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-files-")));
  for (const dir of ["app/src/[id]", "app/.git", "app/.vendor", "app/a b", "app/empty", "app/deep/er", "app/linked/in", "app/sub/.git", "app/.github/hooks", "app/x/hooks", "outside", "app-too", "scratch/clone/.git", "scratch/dir", "scratch/.vendor"]) mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of ["app/a.txt", "app/src/b.ts", "app/src/[id]/page.tsx", "app/a b/c.txt", "app/.git/config", "app/.vendor/settings.json", "outside/o.txt", "app-too/x.txt", "app/deep/er/d.txt", "app/.github/ci.yml", "app/.github/hooks/h.json", "app/x/hooks/h.json", "scratch/n.txt", "scratch/dir/m.txt"]) writeFileSync(path.join(root, file), "x");
  symlinkSync(path.join(root, "outside"), path.join(root, "app/link"), "junction"); // needs no rights on Windows
  symlinkSync(path.join(root, "outside"), path.join(root, "app/linked/in/link"), "junction");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const problem = (command: string, { shell = "bash" as Shell, listed = [] as string[], cwd = "app", ran = false } = {}) =>
  shellProblem(command, listed, { shell, root: at("app"), scratch: at("scratch"), cwd: at(cwd), closed: [".vendor", ".mcp.json", ".github/hooks"], ran });

describe("in bash", () => {
  it("deletes and renames files in the workspace", () => {
    const commands = [
      "rm a.txt", "rm -f a.txt src/b.ts", "rm ./a.txt", "rm -- a.txt", "rm not-there.txt", 'rm "a b/c.txt"', "rm 'src/[id]/page.tsx'", `rm "${at("app/a.txt")}"`,
      "mv a.txt b.txt", "mv a.txt src", "mv -n a.txt src/b.ts src/", "mv a.txt new/a.txt", "rm a.txt && mv src/b.ts c.ts", "rm a.txt 2>&1", "rm .gitignore",
    ];
    for (const command of commands) expect(problem(command), command).toBeUndefined();
    expect(problem("rm b.ts && rm ../a.txt", { cwd: "app/src" })).toBeUndefined();
  });

  it("deletes, renames and moves folders in the workspace", () => {
    const commands = ["rm -r src", "rm -rf src empty", "rm -fr ./src/", "rm -R src", "rm --recursive -f src", "rm -rf not-there", "rm -r a.txt", "mv src other", "mv deep src", "mv deep/er .", "mv src/b.ts ./", "rm -r x && mv src x", "rm .github/ci.yml", "mv a.txt .github/b.yml"];
    for (const command of commands) expect(problem(command), command).toBeUndefined();
    expect(problem("rm -r er", { cwd: "app/deep" })).toBeUndefined();
  });

  it("refuses a folder with something in it that has to stay, or that the shell is in", () => {
    const commands = [
      "rm -rf .", "rm -rf ..", "rm -rf ../app", "rm -rf ../APP", `rm -rf ${at("app")}`, "rm -rf ../outside", "rm -rf /", "rm -rf ~", "mv ../outside in", "mv src ../outside", "mv src link", "rm -rf link", "rm -rf link/", "rm -rf src ../outside",
      "rm -rf linked", "rm -rf linked/in", "mv linked other", "rm -rf sub", "mv sub other", "rm -rf .git", "rm -rf .vendor", "rm -rf .github", "mv .github other", "mv x/hooks .github", "mv x/hooks .github/", "mv x .github", "mv x src/.github",
    ];
    for (const command of commands) expect(problem(command), command).toBeDefined();
    for (const command of ["rm -r ../er", "mv ../er ../../er && rm ../../outside/o.txt", "mv ../../deep ../../other", "rm -r ."]) expect(problem(command, { cwd: "app/deep/er" }), command).toBeDefined();
    expect(problem("rm -r linked")).toContain("has a link in it: linked/in/link");
    expect(problem("rm -r .github")).toContain("has .github/hooks in it");
    expect(problem("rm src")).toContain("add -r");
  });

  it("refuses what's outside, however it's written", () => {
    const commands = [
      "rm ../outside/o.txt", `rm ${at("outside/o.txt")}`, "rm ../app-too/x.txt", "rm link/o.txt", "rm src/../../outside/o.txt", "rm link/../outside/o.txt", "rm a.txt ../outside/o.txt",
      "mv ../outside/o.txt o.txt", "mv a.txt ../outside/a.txt", "mv a.txt link", "mv a.txt link/", "mv a.txt link/a.txt", "mv a.txt ..", "rm ~/x", "rm '~/x'", "rm $HOME/x", 'rm "$HOME/x"', "rm /etc/passwd",
    ];
    for (const command of commands) expect(problem(command), command).toBeDefined();
    expect(problem("rm ../../outside/o.txt", { cwd: "app/src" })).toContain("isn't in the project");
  });

  it("deletes, renames and moves in the scratch folder too, but not the folder itself or what has to stay", () => {
    const s = at("scratch");
    for (const command of [`rm ${s}/n.txt`, "rm ../scratch/n.txt", `mv ${s}/n.txt ${s}/o.txt`, `mv ${s}/n.txt .`, `mv a.txt ${s}`, `rm -r ${s}/dir`]) expect(problem(command), command).toBeUndefined();
    for (const command of [`rm -rf ${s}`, `rm -rf ${s}/clone`, `rm ${s}/.vendor/x`, `mv a.txt ${s}/.mcp.json`, `rm ${s}/../outside/o.txt`, `mv ${s}/n.txt ../outside`, `rm ${s}-too/x`]) expect(problem(command), command).toBeDefined();
    expect(problem(`rm -rf ${s}`)).toContain("is the scratch folder");
    expect(problem("rm -rf ../app")).toContain("is the project's own folder");
  });

  it("refuses links, wildcards and what it can't read", () => {
    const commands = [
      "rm link", "mv link other", "rm src", "rm -ri src", "mv -r src other", "rm .", "rm -f ..", "rm -rf *", "rm *", "rm src/*.ts", "rm src/?.ts", "rm {a,b}.txt", "rm src/[id]/page.tsx",
      "rm", "rm -f", "mv a.txt", "rm a\\ b/c.txt", 'rm a" b"/c.txt', "rm --files0-from=x", "mv -t link a.txt", "mv a.txt b.txt #x", "rm $(echo a.txt)", "rm `echo a.txt`", "rm a.txt > x", 'rm ""', "rm \"-rf\"",
      "cd src && rm b.ts", "pushd link; rm o.txt",
    ];
    for (const command of commands) expect(problem(command, { listed: ["cd *", "pushd *"] }), command).toBeDefined();
  });

  it("refuses git's files and what the vendor closes", () => {
    for (const command of ["rm .git/config", "rm .GIT/config", "rm .git", "mv a.txt .git/hooks/x", "mv a.txt .git", "rm .vendor/settings.json", "mv a.txt .vendor/", "mv a.txt .mcp.json", "mv a.txt src/.mcp.json"]) {
      expect(problem(command), command).toBeDefined();
    }
  });

  it("goes by the list for anything else", () => {
    expect(problem("rm a.txt && git status", { listed: ["git status"] })).toBeUndefined();
    expect(problem("rm a.txt && node x", { listed: ["git status"] })).toBe('"node x" isn\'t one of the commands this agent may run: git status');
    expect(problem("cat a.txt")).toContain("only for deleting and renaming files");
    expect(problem("rmdir src")).toBeDefined();
    expect(problem("rm -r ../outside", { listed: ["rm *"] })).toBeUndefined(); // the person's own choice
    expect(shellProblem("rm a.txt", ["git status"])).toBeDefined(); // may not write
  });

  it.runIf(windows)("knows Windows' ways to write a path", () => {
    const drive = (file: string) => at(file).replace(/^(\w):/, (_, letter: string) => `/${letter.toLowerCase()}`);
    for (const command of [`rm ${drive("app/a.txt")}`, 'rm "src\\b.ts"']) expect(problem(command), command).toBeUndefined();
    for (const command of [`rm ${drive("outside/o.txt")}`, "rm GIT~1/config", '"rm" a', "rm '.git./config'", "rm '.git /config'", "rm a.txt::\\$DATA", "rm a.txt:x", "rm C:a.txt", "rm src\\b.ts", "rm '//server/share/x'", "rm '\\\\server\\share\\x'"]) {
      expect(problem(command), command).toBeDefined();
    }
  });
});

it("takes one that ran by what it says, since the files have moved", () => {
  rmSync(path.join(root, "app/a.txt"));
  expect(problem("mv a.txt src", { ran: true })).toBeUndefined();
  expect(problem("rm ../outside/o.txt", { ran: true })).toBeDefined();
  writeFileSync(path.join(root, "app/a.txt"), "x");
});

it.runIf(windows)("reads PowerShell", () => {
  const good = [
    "Remove-Item a.txt", "rm a.txt", "del src\\b.ts", "Remove-Item -Path a.txt -Force", "remove-item -literalpath 'src/[id]/page.tsx'", "Remove-Item 'a b\\c.txt' -ErrorAction SilentlyContinue",
    "Move-Item a.txt b.txt", "mv a.txt src", "Move-Item -Path a.txt -Destination src\\a.txt", "Rename-Item a.txt b.txt", "Rename-Item -Path src\\b.ts -NewName c.ts", "rm a.txt; rm src/b.ts",
    "Remove-Item src -Recurse -Force", "rm -r src", "Remove-Item -Recurse -LiteralPath 'src/[id]'", "Move-Item src other", "Rename-Item src other",
  ];
  for (const command of good) expect(problem(command, { shell: "powershell" }), command).toBeUndefined();
  const bad = [
    "rm a.txt src/b.ts", "rm a.txt, src/b.ts", "rm src", "rm -rf src", "rm linked -Recurse", "rm . -Recurse", "rm ../outside -Recurse", "rm .github -Recurse", "Move-Item src other -Recurse", "Rename-Item x .github", "rm *.txt", "rm 'src/[id]/page.tsx'", "rm link/o.txt", "Move-Item a.txt ../outside", "Move-Item a.txt link", "Rename-Item a.txt ../x",
    "Rename-Item a.txt .mcp.json", "Rename-Item .git/config x", "rm $x", "rm env:PATH", "rm HKLM:\\x", "rm @x", "rm {a}", "rm -Path:a.txt", "rm -Filter x", "Remove-Item -Path", "Move-Item a.txt", "rm a.txt \u2013Recurse", "Set-Location ..; rm app/a.txt",
  ];
  for (const command of bad) expect(problem(command, { shell: "powershell", listed: ["Set-Location *"] }), command).toBeDefined();
});

it("knows an agent that can leave its shell elsewhere", () => {
  expect(canMoveShell(["git diff*", "pnpm *"])).toBe(false);
  for (const listed of ["cd *", "*", "cd ..", "Set-Location *"]) expect(canMoveShell([listed]), listed).toBe(true);
});
