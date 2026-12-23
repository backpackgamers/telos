import { describe, expect, it } from "vitest";
import { commandProblem } from "./command-list.ts";

const allowed = (command: string, ...listed: string[]) => commandProblem(command, listed) === undefined;

describe("commandProblem", () => {
  it("lets through what's listed, and only that", () => {
    expect(allowed("pnpm test", "pnpm test")).toBe(true);
    expect(allowed(" pnpm test 2>&1 ", "pnpm test")).toBe(true);
    for (const command of ["pnpm test --watch", "pnpm testing", "xpnpm test", "node check.mjs"]) expect(allowed(command, "pnpm test"), command).toBe(false);
    expect(allowed("nodeXcheck.mjs", "node.check.mjs")).toBe(false); // a dot is a dot
  });

  it("takes * as any text, and a last one as optional", () => {
    for (const command of ["git diff", "git diff --stat", 'git diff "a b"']) expect(allowed(command, "git diff *"), command).toBe(true);
    expect(allowed("git difftool", "git diff *")).toBe(false);
    expect(allowed("git difftool", "git diff*")).toBe(true);
    expect(allowed("pnpm --filter a test", "pnpm --filter * test")).toBe(true);
    expect(allowed("pnpm --filter a build", "pnpm --filter * test")).toBe(false);
  });

  it("wants every command in a line to be listed", () => {
    expect(allowed("git diff && git log | git status", "git diff *", "git log *", "git status")).toBe(true);
    for (const command of ["git diff; rm x", "git diff && rm x", "git diff | tee x", "git diff & rm x", "git diff\nrm x", "git diff || rm x"]) {
      expect(allowed(command, "git diff *"), command).toBe(false);
    }
    expect(allowed('git log --format="%h; %s | x"', "git log *")).toBe(true); // in quotes they're text
  });

  it("refuses what bash and PowerShell could read as something else", () => {
    const commands = [
      "git diff $(rm x)", 'git diff "$(rm x)"', "git diff `rm x`", "git diff (rm x)", "git diff > x", "git diff <(rm x)",
      'git diff "a\\" "; rm x "', "git diff 'a\u2019; rm x '", "git diff @'\n'; rm x\n'@", "git diff --% ' | rm x '", 'git diff "a', "", "  ",
    ];
    for (const command of commands) expect(allowed(command, "git diff *"), command).toBe(false);
  });

  it.runIf(process.platform === "win32")("takes pnpm.cmd as pnpm", () => {
    expect(allowed("pnpm.cmd test", "pnpm test")).toBe(true);
    expect(allowed("pnpm.cmd test", "pnpm.cmd test")).toBe(true);
    expect(allowed("pnpm.cmd install", "pnpm test")).toBe(false);
  });
});
