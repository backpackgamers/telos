import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal, type RunnerStatus } from "@telos/engine";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  addStarterSet,
  buildGoal,
  checkLibraryFile,
  checkProject,
  deleteLibraryFile,
  libraryTemplates,
  newProject,
  readLibrary,
  saveLibraryFile,
  starterFor,
  starterSet,
} from "./index.ts";
import { libraryAgent, libraryLoop, newTeam } from "./library.ts";

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-library-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const project = () => `apiVersion: goals/v1alpha1
kind: Project
workspace: { path: ${JSON.stringify(at("app"))}, isolation: worktree, base: main }
guardrails: { maxRounds: 3, maxTokens: 400000, maxMinutes: 60 }
vars: { test: pnpm test }
`;

it("is empty when it isn't there", async () => {
  expect(await readLibrary(at("nowhere"))).toEqual({ dir: at("nowhere"), agents: [], loops: [] });
});

it("has a starter set that builds a goal", async () => {
  expect(await addStarterSet(dir, "claude-code")).toEqual(["agents/coder", "agents/reviewer", "loops/approve-only", "loops/build-and-approve", "loops/build-and-review", "loops/reproduce-and-fix", "loops/work-together"]);
  const library = await readLibrary(dir);
  expect(library.agents.map((a) => [a.name, a.problems])).toEqual([["coder", []], ["reviewer", []]]);
  expect(library.loops).toMatchObject([
    { name: "approve-only", problems: [], roles: ["coder"] },
    { name: "build-and-approve", problems: [], roles: ["coder"] },
    { name: "build-and-review", problems: [], roles: ["coder", "reviewer"] },
    { name: "reproduce-and-fix", problems: [], roles: ["coder", "reviewer"] },
    { name: "work-together", problems: [], roles: ["coder"] },
  ]);

  const built = await buildGoal({
    project: { text: project(), name: "app" },
    team: { text: newTeam({ coder: libraryAgent(dir, "coder"), reviewer: libraryAgent(dir, "reviewer") }), name: "the goal's team" },
    loop: { file: at("loops/build-and-review.yaml") },
    name: "login",
    objective: { text: "Limit logins." },
    goalDir: dir,
  });
  expect(built.ok, JSON.stringify(built)).toBe(true);
  const goal = built.ok && parseGoal(built.text);
  expect(goal && goal.ok && goal.goal.agents["coder"]?.tools.shell).toEqual(["pnpm test", "git diff*", "git status*"]);
});

it("has models that the plan has, in the starter set and for new agents", () => {
  const models = (has?: string[]) => Object.values(starterSet("copilot", has).agents).map((text) => /^model: (.*)$/m.exec(text)![1]);
  expect(models(["auto", "claude-sonnet-5.5", "claude-sonnet-5.6"])).toEqual(["claude-sonnet-5.5", "claude-sonnet-5.6"]);
  expect(models(["auto", "something-else"])).toEqual(["auto", "auto"]);
  expect(models()).toEqual(["claude-sonnet-5.5", "claude-opus-5.5"]);
  expect(libraryTemplates("copilot", ["claude-sonnet-5"]).agents).toContain("model: claude-sonnet-5\n");
});

it("starts new agents on the first vendor that's ready, or else the first there is", () => {
  const git = { state: "ready" as const, version: "2", name: "t", email: "t@example.com" };
  const setup = (copilot: RunnerStatus) => ({ git, ok: true, runners: { "claude-code": { state: "signed_out" as const }, copilot } });
  const both = ["claude-code", "copilot"];
  expect(starterFor(both, undefined)).toEqual(["claude-code"]);
  expect(starterFor(both, setup({ state: "ready", models: ["auto"] }))).toEqual(["copilot", ["auto"]]);
  // It may have others, so none is ruled out.
  expect(starterFor(both, setup({ state: "ready", models: ["auto"], moreModels: true }))).toEqual(["copilot"]);
  expect(starterFor(both, setup({ state: "signed_out" }))).toEqual(["claude-code"]);
  expect(starterFor(["new-vendor", "copilot"], undefined)).toEqual(["copilot"]);
  expect(starterFor(["new-vendor"], undefined)).toEqual(["new-vendor"]);
});

it("keeps what's there when the starter set is added again", async () => {
  write("agents/coder.md", "mine");
  expect(await addStarterSet(dir, "claude-code")).toEqual(["agents/reviewer", "loops/approve-only", "loops/build-and-approve", "loops/build-and-review", "loops/reproduce-and-fix", "loops/work-together"]);
  expect(readFileSync(at("agents/coder.md"), "utf8")).toBe("mine");
  expect(await addStarterSet(dir, "claude-code")).toEqual([]);
  expect(() => starterSet("other")).toThrow('there\'s no starter set for the runner "other"');
});

it("says what's wrong with a file, and still lists it", async () => {
  write("agents/broken.md", "---\napiVersion: goals/v1alpha1\nkind: Agent\nrunner: claude-code\nmodel: m\ntools: [fly]\n---\n");
  write("agents/Bad Name.md", starterSet("claude-code").agents["coder"]!);
  write("loops/not-a-loop.yaml", "apiVersion: goals/v1alpha1\nkind: Team\n");
  write("agents/notes.yaml", "not a file it reads");
  const library = await readLibrary(dir);
  expect(library.agents.map((a) => a.name)).toEqual(["Bad Name", "broken"]);
  expect(library.agents[0]).toMatchObject({ problems: [{ path: "name", message: expect.stringContaining("the file's name must be") }] });
  expect(library.agents[0]!.data).toBeUndefined();
  expect(library.agents[1]).toMatchObject({ problems: [{ line: 6, path: "tools[0]" }, { line: 8, path: "instructions", message: "are missing: write them below the frontmatter" }] });
  expect(library.loops).toMatchObject([{ name: "not-a-loop", roles: [], problems: [{ path: "kind", message: "must be Loop" }] }]);
});

it("saves and deletes agents and loops, if they're right", async () => {
  const { agents } = starterSet("claude-code");
  expect(await saveLibraryFile(dir, "agents", "tester", agents["coder"]!)).toEqual({ ok: true });
  expect((await readLibrary(dir)).agents.map((a) => a.name)).toEqual(["tester"]);
  expect(await saveLibraryFile(dir, "agents", "../escape", agents["coder"]!)).toMatchObject({ ok: false, problems: [{ path: "name" }] });
  expect(await saveLibraryFile(dir, "loops", "tester", agents["coder"]!)).toMatchObject({ ok: false });
  expect(await saveLibraryFile(dir, "agents", "tester", agents["coder"]!.replace("kind: Agent", "kind: Loop"))).toMatchObject({ ok: false, problems: [{ line: 3, path: "kind", message: "must be Agent" }] });
  expect(await saveLibraryFile(dir, "agents", "tester", agents["coder"]!.replace("kind: Agent", "kind: Agent\ninstructions: x"))).toMatchObject({ ok: false, problems: [{ line: 4, path: "instructions", message: "go below the frontmatter" }] });
  expect(await deleteLibraryFile(dir, "agents", "tester")).toBe(true);
  expect(await deleteLibraryFile(dir, "agents", "tester")).toBe(false);
  expect(await deleteLibraryFile(dir, "agents", "../x")).toBe(false);
});

it("checks files and projects without saving them", () => {
  expect(checkLibraryFile("loops", starterSet("claude-code").loops["build-and-review"]!)).toEqual([]);
  expect(checkProject(project())).toEqual([]);
  expect(checkProject(project().replace("base: main ", ""))).toMatchObject([{ path: "workspace.base", message: "is required" }]);
});

it("names a library agent by its file's name, and makes teams of them", () => {
  expect(libraryAgent(dir, "coder")).toBe(at("agents", "coder.md"));
  for (const wrong of ["", "../x", "starter/coder"]) expect(() => libraryAgent(dir, wrong)).toThrow("isn't a library agent's name");
  const team = newTeam({ coder: "/lib/agents/coder.md", security: "code-reviewer" });
  expect(team).toBe("apiVersion: goals/v1alpha1\nkind: Team\nagents:\n  coder: /lib/agents/coder.md\n  security: code-reviewer\n");
  expect(checkLibraryFile("agents", team)).toMatchObject([{ line: 1, message: expect.stringContaining("has no frontmatter") }]);
});

it("names a library loop by its file's name", () => {
  expect(libraryLoop(dir, "build-and-review")).toBe(at("loops", "build-and-review.yaml"));
  for (const wrong of ["", "../x", "a/b"]) expect(() => libraryLoop(dir, wrong)).toThrow("isn't a library loop's name");
});

it("starts new files and projects that are right as they are", () => {
  const templates = libraryTemplates("claude-code");
  expect(checkLibraryFile("agents", templates.agents)).toEqual([]);
  expect(checkLibraryFile("loops", templates.loops)).toEqual([]);
  expect(templates.agents).toContain("model: claude-sonnet-5-5");
  expect(newProject({ folder: "/code/app", base: "main", test: " pnpm test " })).toBe(
    "apiVersion: goals/v1alpha1\nkind: Project\nworkspace:\n  path: /code/app\n  isolation: worktree\n  base: main\nguardrails:\n  maxRounds: 3\n  maxTokens: 400000\n  maxMinutes: 60\nvars:\n  test: pnpm test\n",
  );
  expect(checkProject(newProject({ folder: "/code/app", base: "main" }))).toEqual([]);
  expect(checkProject(newProject({ folder: "/notes" }))).toEqual([]);
  expect(newProject({ folder: "/notes" })).toContain("isolation: none");
});
