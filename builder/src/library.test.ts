import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGoal } from "@telos/engine";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  addStarterSet,
  buildGoal,
  checkLibraryFile,
  checkProject,
  deleteLibraryFile,
  libraryAgent,
  libraryLoop,
  libraryTemplates,
  newProject,
  newTeam,
  readLibrary,
  saveLibraryFile,
  starterRunners,
  starterSet,
} from "./index.ts";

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
  expect(await readLibrary(at("nowhere"))).toEqual({ dir: at("nowhere"), agents: [], loops: [], skills: [] });
});

it("has a starter set that builds a goal", async () => {
  expect(starterRunners).toContain("claude-code");
  expect(await addStarterSet(dir, "claude-code")).toEqual(["agents/coder", "agents/reviewer", "loops/build-and-review"]);
  const library = await readLibrary(dir);
  expect(library.agents.map((a) => [a.name, a.problems])).toEqual([["coder", []], ["reviewer", []]]);
  expect(library.loops).toMatchObject([{ name: "build-and-review", problems: [], roles: ["coder", "reviewer"] }]);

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

it("keeps what's there when the starter set is added again", async () => {
  write("agents/coder.yaml", "mine");
  expect(await addStarterSet(dir, "claude-code")).toEqual(["agents/reviewer", "loops/build-and-review"]);
  expect(readFileSync(at("agents/coder.yaml"), "utf8")).toBe("mine");
  expect(await addStarterSet(dir, "claude-code")).toEqual([]);
  expect(() => starterSet("other")).toThrow('there\'s no starter set for the runner "other"');
});

it("says what's wrong with a file, and still lists it", async () => {
  write("agents/broken.yaml", "apiVersion: goals/v1alpha1\nkind: Agent\nrunner: claude-code\nmodel: m\ntools: [fly]\ninstructions: x\n");
  write("agents/Bad Name.yaml", starterSet("claude-code").agents["coder"]!);
  write("loops/not-a-loop.yaml", "apiVersion: goals/v1alpha1\nkind: Team\n");
  write("agents/notes.txt", "not a file it reads");
  const library = await readLibrary(dir);
  expect(library.agents.map((a) => a.name)).toEqual(["Bad Name", "broken"]);
  expect(library.agents[0]).toMatchObject({ problems: [{ path: "name", message: expect.stringContaining("the file's name must be") }] });
  expect(library.agents[0]!.data).toBeUndefined();
  expect(library.agents[1]).toMatchObject({ problems: [{ line: 5, path: "tools[0]" }] });
  expect(library.loops).toMatchObject([{ name: "not-a-loop", roles: [], problems: [{ path: "kind", message: "must be Loop" }] }]);
});

it("lists skills, with their descriptions", async () => {
  write("skills/house-style/SKILL.md", "---\nname: house-style\ndescription: How we write code.\n---\nShort lines.\n");
  write("skills/no-description/SKILL.md", "Just text.\n");
  write("skills/not-a-skill/notes.md", "x");
  expect((await readLibrary(dir)).skills).toEqual([
    { name: "house-style", dir: at("skills/house-style"), description: "How we write code.", problems: [] },
    { name: "no-description", dir: at("skills/no-description"), problems: [{ path: "description", message: expect.stringContaining("needs a description") }] },
  ]);
});

it("saves and deletes agents and loops, if they're right", async () => {
  const { agents } = starterSet("claude-code");
  expect(await saveLibraryFile(dir, "agents", "tester", agents["coder"]!)).toEqual({ ok: true });
  expect((await readLibrary(dir)).agents.map((a) => a.name)).toEqual(["tester"]);
  expect(await saveLibraryFile(dir, "agents", "../escape", agents["coder"]!)).toMatchObject({ ok: false, problems: [{ path: "name" }] });
  expect(await saveLibraryFile(dir, "loops", "tester", agents["coder"]!)).toMatchObject({ ok: false, problems: [{ path: "kind" }] });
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
  expect(libraryAgent(dir, "coder")).toBe(at("agents", "coder.yaml"));
  for (const wrong of ["", "../x", "starter/coder"]) expect(() => libraryAgent(dir, wrong)).toThrow("isn't a library agent's name");
  const team = newTeam({ coder: "/lib/agents/coder.yaml", security: "code-reviewer" });
  expect(team).toBe("apiVersion: goals/v1alpha1\nkind: Team\nagents:\n  coder: /lib/agents/coder.yaml\n  security: code-reviewer\n");
  expect(checkLibraryFile("agents", team)).toMatchObject([{ path: "kind", message: "must be Agent" }]);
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
