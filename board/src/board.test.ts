import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunRequest, RunResult } from "@telos/engine";
import { columnOf, type Update } from "./board.ts";
import { fakeRunner, TestBoard, writeAndFinish } from "./testing.ts";

/** What the fake agent does each time it runs. By default, writes a file and finishes. */
let act: (request: RunRequest) => Partial<RunResult>;
let t: TestBoard;
beforeEach(() => {
  act = writeAndFinish;
  t = new TestBoard(fakeRunner((request) => act(request)));
});
afterEach(() => t.close());

describe("projects", () => {
  it("are made for a repo, branching from where it is", async () => {
    const added = await t.board.addProject({ name: "app", folder: t.at("app"), test: "pnpm test" });
    expect(added.ok).toBe(true);
    const [project] = t.board.projects();
    expect(project).toMatchObject({ name: "app", folder: t.at("app"), problems: [] });
    expect(project!.yaml).toContain("isolation: worktree\n  base: main\n");
    expect(project!.yaml).toContain("vars:\n  test: pnpm test\n");
  });

  it("are made for a folder that isn't a repo, worked in as it is", async () => {
    t.write("notes/a.md", "a");
    expect(await t.board.addProject({ name: "notes", folder: t.at("notes") })).toMatchObject({ ok: true });
    expect(t.board.projects()[0]!.yaml).toContain("isolation: none");
    expect(t.board.projects()[0]!.yaml).not.toContain("vars");
  });

  it("say what's wrong", async () => {
    expect(await t.board.addProject({ name: "", folder: "app" })).toEqual({ ok: false, errors: ["give it a name", "give the folder's absolute path: app"] });
    expect(await t.board.addProject({ name: "x", folder: t.at("nope") })).toEqual({ ok: false, errors: [`there's no folder ${t.at("nope")}`] });
    await t.board.addProject({ name: "app", folder: t.at("app") });
    expect(await t.board.addProject({ name: "App", folder: t.at("app") })).toEqual({ ok: false, errors: ['there\'s a project named "App" already'] });
    const id = t.board.projects()[0]!.id;
    expect(t.board.updateProject(id, { yaml: "kind: Project" })).toMatchObject({ ok: false, errors: [expect.stringContaining("apiVersion")] });
    expect(t.board.updateProject(id, { name: "renamed" })).toEqual({ ok: true });
    expect(t.board.projects()[0]!.name).toBe("renamed");
  });

  it("are deleted with their goals, unless one is running", async () => {
    const { projectId, id } = await t.goal();
    await t.board.run(id);
    await t.until(id, "waiting");
    expect(t.board.deleteProject(projectId)).toEqual({ ok: false, errors: ["stop its running goals first"] });
    t.board.stop(id);
    await t.until(id, "stopped");
    expect(t.board.deleteProject(projectId)).toEqual({ ok: true });
    expect(await t.board.goals()).toEqual([]);
  });
});

describe("goals", () => {
  it("keep their choices in the Backlog, and say what's missing", async () => {
    const { projectId } = await t.goal();
    const added = await t.board.addGoal({ projectId, title: "Second" });
    const id = added.ok ? added.id : "";
    expect(await t.board.goal(id)).toMatchObject({ column: "backlog", status: "new", problems: ["choose a loop"] });
    // An empty objective is the builder's to say.
    await t.board.updateGoal(id, { loop: "build-approve", roles: { coder: "team/coder" } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ["objective: is empty"] });
    await t.board.moveGoal(id, "backlog");

    // Which agents it has is the builder's to judge, when it moves to Ready.
    await t.board.updateGoal(id, { objective: "Do it.", loop: "build-approve" });
    expect((await t.board.goal(id))!.problems).toEqual([]);
    // The library can change under it: the builder says so when it moves to Ready.
    await t.board.updateGoal(id, { roles: { coder: "team/coder" } });
    expect(await t.board.deleteLibraryFile("loops", "build-approve")).toEqual({ ok: true });
    expect((await t.board.goal(id))!.problems).toEqual([]);
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ["build-approve.yaml  isn't there"] });
  });

  it("can't start until they have what they need, and say why on the card", async () => {
    const { projectId } = await t.goal();
    const added = await t.board.addGoal({ projectId, title: "Second", objective: "x", loop: "build-approve" });
    const id = added.ok ? added.id : "";
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['build-approve.yaml:5  steps[0].agent: "coder" has no agent chosen for it'] });
    expect(await t.board.goal(id)).toMatchObject({ column: "ready", status: "new", startErrors: ['build-approve.yaml:5  steps[0].agent: "coder" has no agent chosen for it'] });
    await t.board.updateGoal(id, { roles: { coder: "gone" } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['"gone" isn\'t a library agent\'s name, <team>/<agent>'] });
    await t.board.updateGoal(id, { roles: { coder: "team/gone" } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['team.yaml  agents: has no agent "gone", which was chosen for coder'] });
    await t.board.updateGoal(id, { roles: { coder: "nobody/coder" } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['nobody.yaml  isn\'t there, so it has no agent "coder" for coder'] });
  });

  it("start when moved to Ready, built from the project and the library", async () => {
    const { id } = await t.goal();
    const updates: Update[] = [];
    t.board.listen(id, (update) => updates.push(update));
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: true });
    await t.until(id, "waiting");
    const goal = (await t.board.goal(id))!;
    expect(goal).toMatchObject({ column: "input", name: "make-it-work", startErrors: [], waiting: { kind: "approval", summary: "Built it.", changes: ["A\tmade.txt"] } });
    expect(goal.goalText).toContain("model: haiku");
    expect(goal.goalText).toContain("branch: goals/make-it-work");
    expect(goal.plan).toEqual({
      steps: [{ id: "build", agent: "coder", prompt: "Build it.", gates: [{ type: "approval" }] }],
      guardrails: { maxRounds: 3, maxTokens: 400000, maxMinutes: 60 },
      agents: { coder: { runner: "claude-code", model: "haiku" } },
      branch: "goals/make-it-work",
      base: "main",
    });
    // Its choices are kept as they were.
    expect(await t.board.updateGoal(id, { title: "x" })).toMatchObject({ ok: false });
    expect(await t.board.moveGoal(id, "backlog")).toMatchObject({ ok: false });

    expect(t.board.approve(id, { approved: true })).toBe(true);
    await t.until(id, "passed");
    const passed = (await t.board.goal(id))!;
    expect(passed).toMatchObject({ column: "complete", outcome: { status: "passed", branch: "goals/make-it-work" } });
    expect(passed.events.map((e) => e.seq)).toEqual([...passed.events.map((e) => e.seq)].sort((a, b) => a - b));
    expect(updates.flatMap((u) => (u.type === "event" ? [u.event] : []))).toEqual(passed.events);
    expect(passed.stats).toMatchObject({ status: "passed", agentRuns: 1 });
    // As the engine counts them: not cache reads.
    expect(passed.used).toEqual({ tokens: 120, minutes: expect.any(Number) });
    // While it ran, its card said what it was doing.
    const nows = updates.flatMap((u) => (u.type === "goal" && u.goal.now ? [u.goal.now] : []));
    expect(nows).toContainEqual({ step: "build", round: 1, maxRounds: 3, doing: "coder working", tone: "working" });
    expect(readFileSync(t.at("worktrees/app-goals-make-it-work/made.txt"), "utf8")).toContain("Make it work.");
    expect(existsSync(t.at("work", id))).toBe(true);
  });

  it("get a name and branch nothing else uses", async () => {
    const { projectId, id } = await t.goal("Make it work!");
    await t.board.run(id);
    await t.until(id, "waiting");
    const second = await t.board.addGoal({ projectId, title: "make it WORK", objective: "x", loop: "build-approve", roles: { coder: "team/coder" } });
    await t.board.run(second.ok ? second.id : "");
    expect((await t.board.goal(second.ok ? second.id : ""))!.name).toBe("make-it-work-2");
  });

  it("ask a person an agent's question, with the agent waiting", async () => {
    let asked = false;
    act = (request) => {
      if (asked) return writeAndFinish(request);
      asked = true;
      return { answer: { reply: "", question: "Dash or underscore?" } };
    };
    const { id } = await t.goal();
    await t.board.run(id);
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.waiting).toEqual({ kind: "question", step: "build", round: 1, agent: "coder", question: "Dash or underscore?" });
    expect(t.board.approve(id, { approved: true })).toBe(false);
    expect(t.board.answer(id, "underscore")).toBe(true);
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.waiting).toMatchObject({ kind: "approval" });
  });

  it("stop, and resume from their progress with the goal file they were built with", async () => {
    const { id } = await t.goal();
    await t.board.run(id);
    await t.until(id, "waiting");
    expect(t.board.stop(id)).toBe(true);
    await t.until(id, "stopped");
    expect(await t.board.goal(id)).toMatchObject({ column: "stopped" });
    // A library change doesn't reach a goal that has started.
    await t.board.deleteLibraryFile("agents", "team");

    await t.board.run(id);
    await t.until(id, "waiting");
    t.board.approve(id, { approved: true });
    await t.until(id, "passed");
    const events = (await t.board.goal(id))!.events;
    expect(events.filter((e) => e.type === "goal_started").map((e) => e.type === "goal_started" && e.resumed)).toEqual([false, true]);
    expect(events.filter((e) => e.type === "agent_started")).toHaveLength(1);
  });

  it("can be resumed after the board stopped while they ran", async () => {
    const { id } = await t.goal();
    await t.board.run(id);
    await t.until(id, "waiting");
    t.board.stop(id);
    await t.until(id, "stopped");
    // As if the program had been killed: no outcome, but events and progress.
    t.store.setOutcome(id, undefined);

    t.board = t.newBoard();
    expect(await t.board.goal(id)).toMatchObject({ status: "interrupted", column: "input" });
    await t.board.run(id);
    await t.until(id, "waiting");
    t.board.approve(id, { approved: true });
    await t.until(id, "passed");
  });

  it("are deleted unless running, and keep their order", async () => {
    const { projectId, id } = await t.goal("First");
    const second = await t.board.addGoal({ projectId, title: "Second" });
    const third = await t.board.addGoal({ projectId, title: "Third" });
    const ids = [id, second.ok && second.id, third.ok && third.id] as string[];
    await t.board.moveGoal(ids[2]!, "backlog", ids[0]);
    expect((await t.board.goals(projectId)).map((g) => g.title)).toEqual(["Third", "First", "Second"]);
    await t.board.moveGoal(ids[1]!, "backlog", ids[0]);
    expect((await t.board.goals(projectId)).map((g) => g.title)).toEqual(["Third", "Second", "First"]);
    expect(t.board.deleteGoal(ids[1]!)).toEqual({ ok: true });
    expect((await t.board.goals(projectId)).map((g) => g.title)).toEqual(["Third", "First"]);
  });
});

describe("the library", () => {
  it("is read, changed and given a starter set through the board", async () => {
    expect((await t.board.library()).loops.map((l) => [l.name, l.roles])).toEqual([["build-approve", ["coder"]]]);
    expect(await t.board.saveLibraryFile("agents", "renamed", LIBRARY_TEAM, "team")).toEqual({ ok: true });
    expect((await t.board.library()).agents.map((a) => a.name)).toEqual(["renamed/coder"]);
    expect(await t.board.saveLibraryFile("agents", "broken", "kind: Agents\n")).toMatchObject({ ok: false, errors: [expect.stringContaining("apiVersion")] });
    expect(await t.board.addStarterSet()).toEqual({ ok: true, added: ["agents/starter", "loops/build-and-review"] });
    // Its agents name the runner there is, and nothing is saved as a default.
    expect(readFileSync(t.at("config/library/agents/starter.yaml"), "utf8")).toContain("\n    runner: claude-code\n");
    expect(existsSync(t.at("config/config.yaml"))).toBe(false);
  });
});

it("puts each goal in a column from where it was put and what it does", () => {
  expect(columnOf("backlog", "new")).toBe("backlog");
  expect(columnOf("ready", "new")).toBe("ready");
  expect(columnOf("ready", "running")).toBe("progress");
  expect(columnOf(undefined, "running")).toBe("progress");
  for (const status of ["waiting", "interrupted", "needs_input", "limit", "failed"] as const) expect(columnOf(undefined, status)).toBe("input");
  expect(columnOf(undefined, "passed")).toBe("complete");
  expect(columnOf(undefined, "stopped")).toBe("stopped");
});

const LIBRARY_TEAM = "apiVersion: goals/v1alpha1\nkind: Agents\nagents:\n  coder: { runner: claude-code, model: haiku, tools: [read, edit], instructions: You code. }\n";
