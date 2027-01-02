import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRequest, RunResult } from "@telos/engine";
import { asWritten, columnOf, type BranchesView, type Update } from "./board.ts";
import { fakeRunner, LIBRARY, TestBoard, writeAndFinish } from "./testing.ts";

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

  it("are made in a new folder, with git or without", async () => {
    expect(await t.board.addProject({ name: "new", folder: t.at("new"), git: true, create: true })).toMatchObject({ ok: true });
    expect(t.board.projects()[0]!.yaml).toContain("isolation: worktree\n  base: ");
    expect(await t.board.addProject({ name: "plain", folder: t.at("plain"), git: false, create: true })).toMatchObject({ ok: true });
    expect(t.board.projects().find((p) => p.name === "plain")!.yaml).toContain("isolation: none");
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
    expect(await t.board.deleteProject(projectId)).toEqual({ ok: false, errors: ["stop its running goals first"] });
    t.board.stop(id);
    await t.until(id, "stopped");
    expect(await t.board.deleteProject(projectId)).toEqual({ ok: true });
    expect(existsSync(t.at("runs", id))).toBe(false);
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
    await t.board.updateGoal(id, { loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ["objective: is empty"] });
    await t.board.moveGoal(id, "backlog");

    // Which agents it has is the builder's to judge, when it moves to Ready.
    await t.board.updateGoal(id, { objective: "Do it.", loop: { library: "build-approve" } });
    expect((await t.board.goal(id))!.problems).toEqual([]);
    // The library can change under it: the builder says so when it moves to Ready.
    await t.board.updateGoal(id, { roles: { coder: { library: "coder" } } });
    expect(await t.board.deleteLibraryFile("loops", "build-approve")).toEqual({ ok: true });
    expect((await t.board.goal(id))!.problems).toEqual([]);
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ["build-approve.yaml  isn't there"] });
  });

  it("can't start where their vendor isn't ready, and can still be changed", async () => {
    const signedOut = new TestBoard({ ...fakeRunner(), status: async () => ({ state: "signed_out", problem: "Sign in." }) });
    try {
      const { id } = await signedOut.goal();
      expect(await signedOut.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ["Sign in."] });
      expect(await signedOut.board.goal(id)).toMatchObject({ column: "ready", status: "new", startErrors: ["Sign in."] });
      expect(await signedOut.board.updateGoal(id, { title: "Other" })).toEqual({ ok: true });
    } finally {
      await signedOut.close();
    }
  });

  it("show the goal file they'd get, with choices that aren't saved, and save nothing", async () => {
    const { projectId, id } = await t.goal();
    const before = await t.board.goal(id);
    const unsaved = await t.board.previewGoal(id, { title: "Something else", objective: "Do it well." });
    expect(unsaved).toMatchObject({ ok: true, problems: [], goalText: expect.stringContaining("branch: goals/something-else") });
    expect(unsaved.ok && unsaved.goalText).toContain("Do it well.");
    expect(await t.board.previewGoal(id, { loop: null })).toEqual({ ok: false, errors: ["choose a loop"] });
    expect(await t.board.previewGoal(id, { roles: {} })).toMatchObject({ ok: false, errors: [expect.stringContaining('"coder" isn\'t in the team')] });
    // It can be built, but wouldn't run.
    t.write("config/agents/lost.md", LIBRARY_AGENT.replace("tools:", "skills: [nowhere]\ntools:"));
    expect(await t.board.previewGoal(id, { roles: { coder: { library: "lost" } } })).toMatchObject({ ok: true, problems: [expect.stringContaining("nowhere")] });
    expect(await t.board.goal(id)).toEqual(before);
    expect((await t.board.goals()).length).toBe(1);

    // It's what it starts with.
    const preview = await t.board.previewGoal(id);
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    expect(preview).toEqual({ ok: true, problems: [], goalText: (await t.board.goal(id))!.goalText });
    expect(await t.board.previewGoal(id)).toEqual({ ok: false, errors: ["it has started, so it has its goal file"] });
  });

  it("can't start until they have what they need, and say why on the card", async () => {
    const { projectId } = await t.goal();
    const added = await t.board.addGoal({ projectId, title: "Second", objective: "x", loop: { library: "build-approve" } });
    const id = added.ok ? added.id : "";
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['build-approve.yaml:5  steps[0].agent: "coder" isn\'t in the team (the goal\'s team)'] });
    expect(await t.board.goal(id)).toMatchObject({ column: "ready", status: "new", startErrors: ['build-approve.yaml:5  steps[0].agent: "coder" isn\'t in the team (the goal\'s team)'] });
    await t.board.updateGoal(id, { roles: { coder: { library: "../coder" } } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['"../coder" isn\'t a library agent\'s name'] });
    await t.board.updateGoal(id, { roles: { coder: { library: "gone" } } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: [`the goal's team:4  agents.coder: ${t.at("config/agents/gone.md")} isn't there`] });
  });

  it("can follow one of the project repo's loops", async () => {
    const { projectId, id } = await t.goal();
    await t.board.updateGoal(id, { loop: { repo: "ours" } });
    expect(await t.board.goal(id)).toMatchObject({ loop: { repo: "ours" } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['there\'s no loop "ours" in the repo\'s .telos/loops'] });
    // As it is in the folder: it isn't committed.
    t.write("app/.telos/loops/ours.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - id: ours\n    agent: coder\n    prompt: Do it.\n    gates: [{ type: approval }]\n");
    expect(await t.board.repoParts(projectId)).toMatchObject({ ok: true, loops: [{ name: "ours", roles: ["coder"] }] });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: true });
    expect((await t.board.goal(id))?.plan?.steps.map((s) => s.id)).toEqual(["ours"]);
  });

  it("can have the project repo's vendor agents play a role", async () => {
    const { projectId, id } = await t.goal();
    t.write("app/.claude/agents/helper.md", "---\nname: helper\ndescription: Helps.\nmodel: sonnet\ntools: Read, Edit\n---\nYou help.\n");
    t.write("app/.claude/agents/wide.md", "---\nname: wide\ndescription: All.\nmodel: sonnet\n---\nAnything.\n");
    // As they are in the folder: these aren't committed.
    expect(await t.board.repoParts(projectId)).toMatchObject({
      ok: true,
      agents: [
        { name: "helper", runner: "claude-code", ok: true, agent: { model: "sonnet", tools: ["read", "write"] } },
        { name: "wide", ok: false, errors: [expect.stringContaining("has no tools")] },
      ],
    });
    expect(await t.board.repoParts("nope")).toEqual({ ok: false, errors: ["there's no such project"] });

    await t.board.updateGoal(id, { roles: { coder: { repo: "../agents/x.yaml" } } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ['"../agents/x.yaml" isn\'t a repo agent\'s name'] });
    await t.board.updateGoal(id, { roles: { coder: { repo: "helper" } } });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: true });
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.plan?.agents).toMatchObject({ coder: { name: "helper", runner: "claude-code", model: "sonnet" } });
  });

  it("read a loop and roles saved as names in the library, from before repo ones", async () => {
    const { id } = await t.goal();
    const db = new DatabaseSync(t.at("board.db"));
    db.prepare("UPDATE goals SET roles = ?, loop = ? WHERE id = ?").run('{"coder":"coder"}', "build-approve", id);
    db.close();
    expect(await t.board.goal(id)).toMatchObject({ loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } });
  });

  it("start when moved to Ready, built from the project and the library", async () => {
    const { id } = await t.goal();
    const updates: Update[] = [];
    t.board.listen(id, (update) => updates.push(update));
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: true });
    await t.until(id, "waiting");
    const goal = (await t.board.goal(id))!;
    expect(goal).toMatchObject({ column: "input", name: "make-it-work", startErrors: [], waiting: { kind: "approval", summary: "Built it." }, tokens: 120 });
    expect(goal.stats?.used.tokens).toBe(120);
    expect(goal.goalText).toContain("model: haiku");
    expect(goal.goalText).toContain("branch: goals/make-it-work");
    const none = { shell: false, search: false, fetch: false, skills: false };
    expect(goal.plan).toEqual({
      objective: "Make it work.",
      instructions: [],
      steps: [{ id: "build", agent: "coder", prompt: "Build it.", gates: [{ type: "approval" }] }],
      guardrails: { maxRounds: 3, maxTokens: 400000, maxMinutes: 60 },
      agents: { coder: { name: "coder", runner: "claude-code", model: "haiku", tools: { read: true, write: true, ...none }, skills: [], instructions: [expect.stringContaining("You code.")] } },
      branch: "goals/make-it-work",
      base: "main",
    });
    // A page that's open gets the file, with its steps, before it hears that the goal started.
    const file = updates.findIndex((u) => u.type === "file");
    expect(updates[file]).toEqual({ type: "file", goalId: id, goalText: goal.goalText, plan: goal.plan });
    expect(updates.findIndex((u) => u.type === "goal" && u.goal.name !== undefined)).toBeGreaterThan(file);
    // Its choices are kept as they were.
    expect(await t.board.updateGoal(id, { title: "x" })).toMatchObject({ ok: false });
    expect(await t.board.moveGoal(id, "backlog")).toMatchObject({ ok: false });

    expect(t.board.approve(id, { approved: true })).toEqual({ ok: true });
    await t.until(id, "passed");
    const passed = (await t.board.goal(id))!;
    expect(passed).toMatchObject({ column: "complete", outcome: { status: "passed", branch: "goals/make-it-work" } });
    expect(passed.events.map((e) => e.seq)).toEqual([...passed.events.map((e) => e.seq)].sort((a, b) => a - b));
    expect(updates.flatMap((u) => (u.type === "event" ? [u.event] : []))).toEqual(passed.events);
    expect(passed.stats).toMatchObject({ status: "passed", agentRuns: 1 });
    // As the engine counts them: not cache reads.
    expect(passed.stats!.used).toEqual({ tokens: 120, minutes: expect.any(Number) });
    // While it ran, its card said what it was doing.
    const nows = updates.flatMap((u) => (u.type === "goal" && u.goal.now ? [u.goal.now] : []));
    expect(nows).toContainEqual({ step: "build", round: 1, maxRounds: 3, doing: "coder working", tone: "working" });
    expect(readFileSync(t.at("worktrees/app-goals-make-it-work/made.txt"), "utf8")).toContain("Make it work.");
    expect(existsSync(t.at("runs", id))).toBe(false); // it can't be resumed, and its events have what its agents were told
  });

  it("get a name and branch nothing else uses", async () => {
    const { projectId, id } = await t.goal("Make it work!");
    await t.board.run(id);
    await t.until(id, "waiting");
    const second = await t.board.addGoal({ projectId, title: "make it WORK", objective: "x", loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } });
    await t.board.run(second.ok ? second.id : "");
    expect((await t.board.goal(second.ok ? second.id : ""))!.name).toBe("make-it-work-2");
  });

  it("ask a person an agent's question, with the agent waiting", async () => {
    let asked = false;
    act = (request) => {
      if (asked) return writeAndFinish(request);
      asked = true;
      return { answer: { reply: "Dash or underscore?", outcome: "question" } };
    };
    const { id } = await t.goal();
    await t.board.run(id);
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.waiting).toEqual({ id: expect.any(String), kind: "question", step: "build", round: 1, agent: "coder", name: "coder", question: "Dash or underscore?" });
    expect(t.board.approve(id, { approved: true })).toMatchObject({ ok: false, movedOn: true });
    expect(t.board.answer(id, "underscore")).toEqual({ ok: true });
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.waiting).toMatchObject({ kind: "approval" });
  });

  it("ask a person for a reply each time the agent of an interactive step finishes, until they say it's done", async () => {
    let n = 0;
    act = (request) => (writeAndFinish(request), { answer: { reply: `Reply ${++n}.`, outcome: "done" } });
    t.write("config/loops/build-approve.yaml", LIBRARY["loops/build-approve.yaml"].replace("    gates:", "    interactive: true\n    gates:"));
    const { id } = await t.goal();
    await t.board.run(id);
    await t.until(id, "waiting");
    const first = (await t.board.goal(id))!.waiting!;
    expect(first).toEqual({ id: expect.any(String), kind: "reply", step: "build", round: 1, agent: "coder", name: "coder", summary: "Reply 1." });
    expect(t.board.approve(id, { approved: true })).toMatchObject({ ok: false, errors: ["the goal has moved on: now it's waiting for your reply, on build, round 1"] });
    expect(t.board.respond(id, { done: false, reply: "More." }, first.id)).toEqual({ ok: true });
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.waiting).toMatchObject({ kind: "reply", round: 1, summary: "Reply 2." });
    expect(t.board.respond(id, { done: true }, first.id)).toMatchObject({ ok: false, movedOn: true });
    expect(t.board.respond(id, { done: true })).toEqual({ ok: true });
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.waiting).toMatchObject({ kind: "approval", round: 1, summary: "Reply 2." });
    expect(n).toBe(2);
  });

  it("show what each round changed, or all its step had by then, whenever", async () => {
    let n = 0;
    act = (request) => {
      writeFileSync(path.join(request.cwd, `${++n}.txt`), "x\n");
      return { answer: { reply: "Built it.", outcome: "done" } };
    };
    const { projectId, id } = await t.goal();
    const changed = async (round: number, whole = false) => {
      const found = await t.board.roundChanges(id, "build", round, { whole });
      return found.ok ? found.files.map((f) => f.path) : found.errors;
    };
    expect(await changed(1)).toEqual(["it hasn't started, so it has no branch yet"]);
    await t.board.run(id);
    await t.until(id, "waiting");
    expect(await t.board.roundChanges(id, "build", 1, { whole: false })).toEqual({ ok: true, files: [{ path: "1.txt", status: "A", added: 1, deleted: 0, diff: expect.stringContaining("+x") }] });
    expect(await changed(2)).toEqual(["it has no such round"]);
    t.write("worktrees/app-goals-make-it-work/mine.txt", "mine"); // a person's edit is in the round it was made in
    t.board.approve(id, { approved: false, feedback: "Another." });
    await t.until(id, "waiting");
    const all = [["1.txt", "mine.txt"], ["2.txt"], ["1.txt", "2.txt", "mine.txt"]];
    const now = async () => [await changed(1), await changed(2), await changed(2, true)];
    expect(await now()).toEqual(all);
    // Resumed, it's the same.
    t.board.stop(id);
    await t.until(id, "stopped");
    expect(await now()).toEqual(all);
    await t.board.run(id);
    await t.until(id, "waiting");
    expect(await now()).toEqual(all);
    t.board.approve(id, { approved: true });
    await t.until(id, "passed");
    // And without its branch, while git has the commits.
    expect(await t.board.deleteBranch(projectId, "goals/make-it-work", { force: true })).toMatchObject({ ok: true });
    expect(await now()).toEqual(all);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: t.at("app") });
    git("reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
    git("gc", "-q", "--prune=now");
    expect(await changed(2)).toEqual(["its branch goals/make-it-work was deleted, and git no longer has its commits"]);
  }, 20_000);

  it("stop, and resume from their progress with the goal file they were built with", async () => {
    const { id } = await t.goal();
    await t.board.run(id);
    await t.until(id, "waiting");
    expect(t.board.stop(id)).toBe(true);
    await t.until(id, "stopped");
    expect(await t.board.goal(id)).toMatchObject({ column: "stopped" });
    // A library change doesn't reach a goal that has started.
    await t.board.deleteLibraryFile("agents", "coder");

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
    await t.board.moveGoal(ids[2]!, "backlog", { before: ids[0]! });
    expect((await t.board.goals()).map((g) => g.title)).toEqual(["Third", "First", "Second"]);
    await t.board.moveGoal(ids[1]!, "backlog", { before: ids[0]! });
    expect((await t.board.goals()).map((g) => g.title)).toEqual(["Third", "Second", "First"]);
    expect(await t.board.deleteGoal(ids[1]!)).toEqual({ ok: true });
    expect((await t.board.goals()).map((g) => g.title)).toEqual(["Third", "First"]);
  });
});

it("refuses a reply to what a goal isn't waiting for any more", async () => {
  const { id } = await t.goal();
  await t.board.run(id);
  await t.until(id, "waiting");
  const first = (await t.board.goal(id))!.waiting!.id;
  const sent = { approved: false, feedback: "Again." } as const;
  expect(t.board.approve(id, sent, first)).toEqual({ ok: true });
  // Sent twice, before the next round is there to approve.
  expect(t.board.approve(id, sent, first)).toEqual({ ok: false, movedOn: true, errors: ["the goal isn't waiting for this any more"] });
  await t.until(id, "waiting");
  expect(t.board.approve(id, { approved: true }, first)).toEqual({ ok: false, movedOn: true, errors: ["the goal has moved on: now it's waiting for your approval, on build, round 2"] });
  const { status, waiting } = (await t.board.goal(id))!;
  expect({ status, round: waiting?.round }).toEqual({ status: "waiting", round: 2 });
  expect(t.board.approve(id, { approved: true }, waiting!.id)).toEqual({ ok: true });
  await t.until(id, "passed");
});

describe("a goal with several steps", () => {
  it("says on its summary which steps its loop has, so its card can say which it's in", async () => {
    t.write("config/loops/two.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - id: plan\n    agent: coder\n    prompt: Plan it.\n  - id: build\n    agent: coder\n    prompt: Build it.\n    gates:\n      - type: approval\n");
    const { id } = await t.goal();
    expect(await t.board.updateGoal(id, { loop: { library: "two" } })).toEqual({ ok: true });
    expect((await t.board.goal(id))?.steps).toBeUndefined(); // not until it's built
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    expect(await t.board.goal(id)).toMatchObject({ steps: ["plan", "build"], waiting: { step: "build" } });
  });

  it("has no steps on its summary when there's only one", async () => {
    const { id } = await t.goal();
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    expect((await t.board.goal(id))?.steps).toBeUndefined();
  });
});

it("says on a goal's summary which of its agents only review", async () => {
  t.write("config/agents/reviewer.md", LIBRARY_AGENT);
  t.write("config/loops/reviewed.yaml", "apiVersion: goals/v1alpha1\nkind: Loop\nsteps:\n  - id: build\n    agent: coder\n    prompt: Build it.\n    gates: [{ type: approval }, { type: review, agent: coder, prompt: Check it. }, { type: review, agent: reviewer, prompt: Check it. }]\n");
  const { id } = await t.goal();
  await t.board.updateGoal(id, { loop: { library: "reviewed" }, roles: { coder: { library: "coder" }, reviewer: { library: "reviewer" } } });
  expect((await t.board.goal(id))!.agents).toBeUndefined();
  await t.board.moveGoal(id, "ready");
  await t.until(id, "waiting");
  expect((await t.board.goal(id))!.agents).toEqual([{ name: "coder", reviews: false }, { name: "reviewer", reviews: true }]);
});

describe("a goal's limits", () => {
  it("can be its own before it starts, and the project's otherwise", async () => {
    const { id } = await t.goal();
    expect(await t.board.updateGoal(id, { limits: { maxRounds: 0 } })).toEqual({ ok: false, errors: ["maxRounds must be at least 1"] });
    expect(await t.board.updateGoal(id, { limits: { maxRounds: null, maxCostUsd: 2.5 } })).toEqual({ ok: true });
    expect(await t.board.updateGoal(id, { title: "Another" })).toEqual({ ok: true }); // it keeps them
    expect((await t.board.goal(id))?.limits).toEqual({ maxRounds: null, maxCostUsd: 2.5 });
    const unsaved = await t.board.previewGoal(id, { limits: {} });
    expect(unsaved.ok && unsaved.goalText).toContain("maxRounds: 3");
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    expect((await t.board.goal(id))?.plan?.guardrails).toEqual({ maxTokens: 400_000, maxMinutes: 60, maxCostUsd: 2.5 });
  });

  it("are the project's again once they're cleared", async () => {
    const { projectId } = await t.goal();
    const made = await t.board.addGoal({ projectId, title: "Big one", limits: { maxTokens: 5 } });
    if (!made.ok) throw new Error(made.errors.join());
    expect((await t.board.goal(made.id))?.limits).toEqual({ maxTokens: 5 });
    await t.board.updateGoal(made.id, { limits: {} });
    expect(await t.board.goal(made.id)).not.toHaveProperty("limits");
    expect(await t.board.addGoal({ projectId, title: "Wrong", limits: { maxCostUsd: -1 } })).toEqual({ ok: false, errors: ["maxCostUsd must be more than 0"] });
  });

  it("can be raised once it has stopped, so resuming goes on past one", async () => {
    let runs = 0;
    act = (request) => ({ ...writeAndFinish(request), tokens: { input: ++runs === 1 ? 100 : 500_000, output: 0, cacheRead: 0, cacheWrite: 0, complete: true } });
    const { id } = await t.goal();
    expect(t.board.setLimits(id, { maxTokens: 1 })).toEqual({ ok: false, errors: ["it hasn't started: change its limits with its other choices"] });
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    expect(t.board.setLimits(id, { maxTokens: 1 })).toEqual({ ok: false, errors: ["stop it first: it's running with the limits it started with"] });
    // The second run goes past 400,000 tokens, so the third doesn't start.
    t.board.approve(id, { approved: false, feedback: "Again." });
    await t.until(id, "waiting");
    t.board.approve(id, { approved: false, feedback: "Again." });
    await t.until(id, "limit");
    expect((await t.board.goal(id))?.outcome).toMatchObject({ status: "limit", limit: "tokens" });

    // Resuming as it is stops again at once.
    expect(await t.board.run(id)).toEqual({ ok: true });
    await t.until(id, "limit");

    expect(t.board.setLimits(id, { maxTokens: 0 })).toEqual({ ok: false, errors: ["maxTokens must be at least 1"] });
    const updates: Update[] = [];
    const stop = t.board.listen(id, (update) => void updates.push(update));
    expect(t.board.setLimits(id, { maxTokens: 2_000_000 })).toEqual({ ok: true });
    stop();
    // An open goal window gets the new file, and the limits in it.
    expect(updates[0]).toMatchObject({ type: "file", goalId: id, goalText: expect.stringContaining("maxTokens: 2000000"), plan: { guardrails: { maxTokens: 2_000_000 } } });
    expect((await t.board.goal(id))?.plan?.guardrails).toEqual({ maxRounds: 3, maxTokens: 2_000_000, maxMinutes: 60 });
    expect(await t.board.run(id)).toEqual({ ok: true });
    await t.until(id, "waiting");
    t.board.approve(id, { approved: true });
    await t.until(id, "passed");
  });

  it("can be cleared, so work sent back in the last round goes on with its feedback", async () => {
    const { id } = await t.goal();
    await t.board.moveGoal(id, "ready");
    for (let round = 1; round <= 3; round++) {
      await t.until(id, "waiting");
      t.board.approve(id, { approved: false, feedback: "Again." });
      await t.until(id, "running", "limit");
    }
    await t.until(id, "limit");
    expect((await t.board.goal(id))?.outcome).toMatchObject({ limit: "rounds" });
    expect(t.board.setLimits(id, { maxRounds: null })).toEqual({ ok: true });
    expect((await t.board.goal(id))?.plan?.guardrails).not.toHaveProperty("maxRounds");
    expect(await t.board.run(id)).toEqual({ ok: true });
    await t.until(id, "waiting");
    expect((await t.board.goal(id))?.waiting).toMatchObject({ round: 4 });
  }, 20_000);
});

describe("a passed goal", () => {
  const app = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: t.at("app"), encoding: "utf8" }).trim();
  async function passed(): Promise<string> {
    const { id } = await t.goal();
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    t.board.approve(id, { approved: true });
    await t.until(id, "passed");
    return id;
  }

  it("shows what its branch changed, and merges it into its base", async () => {
    const id = await passed();
    const found = await t.board.changes(id);
    expect(found).toMatchObject({
      ok: true,
      changes: { branch: "goals/make-it-work", base: "main", merged: false, files: [{ path: "made.txt", status: "A", added: expect.any(Number), deleted: 0, diff: expect.stringContaining("diff --git a/made.txt b/made.txt") }] },
    });
    const commits = found.ok ? found.changes.commits : 0;
    const { projectId } = (await t.board.goal(id))!;
    const its = { id, title: "Make it work", passed: true };
    expect(await t.board.complete(projectId)).toEqual([{ ...its, branch: { name: "goals/make-it-work", base: "main", unmerged: true } }]);
    expect(commits).toBeGreaterThan(0);

    expect(await t.board.merge(id)).toEqual({ ok: true, kind: "fast-forward", commits });
    expect(readFileSync(t.at("app/made.txt"), "utf8")).toContain("Build it.");
    // Still what the goal changed, from where it started.
    expect(await t.board.changes(id)).toMatchObject({ ok: true, changes: { merged: true, commits: 0, files: [{ path: "made.txt" }] } });
    expect(await t.board.complete(projectId)).toEqual([{ ...its, branch: { name: "goals/make-it-work", base: "main", unmerged: false } }]);
    expect(await t.board.merge(id)).toEqual({ ok: true, kind: "up-to-date", commits: 0 });
  });

  it("has its branch deleted once it's merged, if asked to and there's nothing to lose", async () => {
    const id = await passed();
    const tree = t.at("worktrees/app-goals-make-it-work");
    // Not if it couldn't be merged.
    app("checkout", "-q", "-b", "other");
    expect(await t.board.merge(id, { deleteBranch: true })).toMatchObject({ ok: false });
    expect(existsSync(tree)).toBe(true);
    app("checkout", "-q", "main");

    t.write("worktrees/app-goals-make-it-work/mine.txt", "mine");
    expect(await t.board.merge(id, { deleteBranch: true })).toMatchObject({ ok: true, kind: "fast-forward", kept: ["its worktree has changes that aren't committed: mine.txt"] });
    expect(existsSync(path.join(tree, "mine.txt"))).toBe(true);

    rmSync(path.join(tree, "mine.txt"));
    expect(await t.board.merge(id, { deleteBranch: true })).toEqual({ ok: true, kind: "up-to-date", commits: 0, deleted: app("rev-parse", "main") });
    expect(existsSync(tree)).toBe(false);
    expect(app("branch", "--list", "goals/*")).toBe("");
  });

  it("has its base from its goal file, if it's from before that was saved", async () => {
    const id = await passed();
    const { workspace, ...progress } = t.store.progress(id)!;
    expect(workspace.base).toBe("main");
    const { base: _, ...before } = workspace;
    t.store.saveProgress(id, { ...progress, workspace: before });
    expect(await t.board.changes(id)).toMatchObject({ ok: true, changes: { base: "main" } });
  });

  it("merges only into its base, checked out with nothing uncommitted, and never half", async () => {
    const id = await passed();
    app("checkout", "-q", "-b", "other");
    expect(await t.board.merge(id)).toEqual({ ok: false, errors: ["the project folder is on other: check out main there to merge into it"] });
    app("checkout", "-q", "main");
    t.write("app/a.txt", "changed");
    expect(await t.board.merge(id)).toEqual({ ok: false, errors: ["the project folder has uncommitted changes on main: commit or stash them first"], files: ["a.txt"] });
    app("checkout", "-q", "--", "a.txt");

    // main changed the same file meanwhile.
    t.write("app/made.txt", "mine");
    app("add", "made.txt");
    app("commit", "-q", "-m", "mine");
    const head = app("rev-parse", "HEAD");
    expect(await t.board.merge(id)).toEqual({ ok: false, errors: ["merging goals/make-it-work into main has conflicts, so nothing was merged: resolve them yourself"], files: ["made.txt"] });
    expect(app("rev-parse", "HEAD")).toBe(head);
    expect(app("status", "--porcelain")).toBe("");
  });

  it("is pushed for a pull request, without merging it", async () => {
    const id = await passed();
    expect(await t.board.push(id)).toMatchObject({ ok: false, errors: [expect.stringContaining("no remote")] });
    execFileSync("git", ["init", "-q", "--bare", t.at("remote.git")]);
    app("remote", "add", "origin", t.at("remote.git"));
    expect(await t.board.push(id)).toEqual({ ok: true, remote: "origin" });
    expect(app("ls-remote", "--heads", "origin")).toContain("refs/heads/goals/make-it-work");
    expect(await t.board.changes(id)).toMatchObject({ changes: { merged: false } });

    // As a pull request does when it's squashed: main has the changes, not the commits.
    const { projectId } = (await t.board.goal(id))!;
    expect(await t.board.complete(projectId)).toMatchObject([{ branch: { unmerged: true } }]);
    app("merge", "-q", "--squash", "goals/make-it-work");
    app("commit", "-q", "-m", "squashed");
    expect(await t.board.complete(projectId)).toMatchObject([{ branch: { unmerged: false } }]);
    app("branch", "-m", "main", "trunk"); // nowhere to merge it now
    expect(await t.board.complete(projectId)).toMatchObject([{ branch: { unmerged: false } }]);
  });

  it("starts from the branch the project is switched to", async () => {
    const id = await passed();
    const { id: projectId } = t.board.projects()[0]!;
    expect(await t.board.switchProject(projectId, "feature", { create: true })).toMatchObject({ ok: true, yaml: expect.stringContaining("base: feature\n") });
    expect(await t.board.branches(projectId)).toEqual({ ok: true, base: "feature", current: "feature", branches: ["feature", "main"], inWorktrees: ["goals/make-it-work"], mainBranches: ["main"], canPush: true, unpushed: false, goals: [expect.objectContaining({ id, branch: "goals/make-it-work", base: "main", commits: 1, canMerge: false })] }); // not checked out
    expect(await t.board.pushProject(projectId)).toMatchObject({ ok: false, errors: [expect.stringContaining("no remote")] });
    expect(t.board.projects()[0]!.yaml).toContain("base: feature\n");
    // One that started before keeps its base.
    expect(await t.board.changes(id)).toMatchObject({ changes: { base: "main" } });
    expect(await t.board.switchProject(projectId, "main", { create: true })).toEqual({ ok: false, errors: ["the repo has a branch main already"] });
    expect(t.board.projects()[0]!.yaml).toContain("base: feature\n");
    expect(await t.board.switchProject("nope", "x", { create: true })).toEqual({ ok: false, errors: ["there's no such project"] });
  });

  it("follows its work to a new branch when that's moved off main", async () => {
    const id = await passed();
    const { id: projectId } = t.board.projects()[0]!;
    app("remote", "add", "origin", "nowhere");
    app("update-ref", "refs/remotes/origin/main", "main");
    const pushed = app("rev-parse", "main");
    const old = await t.board.addGoal({ projectId, title: "Waits", objective: "x", loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } });
    if (!old.ok) throw new Error(old.errors.join());
    act = (request) => {
      writeFileSync(path.join(request.cwd, "other.txt"), "other"); // so the two don't conflict
      return { answer: { reply: "Done.", outcome: "done" } };
    };
    await t.board.moveGoal(old.id, "ready");
    await t.until(old.id, "waiting");
    expect(await t.board.merge(id)).toMatchObject({ ok: true });
    expect(await t.board.branches(projectId)).toMatchObject({ canPush: true, toMove: [expect.any(String)] });

    expect(await t.board.moveToBranch(projectId, "feature")).toMatchObject({ ok: true, yaml: expect.stringContaining("base: feature\n") });
    expect([app("branch", "--show-current"), app("rev-parse", "main")]).toEqual(["feature", pushed]);
    expect(await t.board.changes(id)).toMatchObject({ changes: { base: "feature", merged: true, files: [{ path: "made.txt" }] } });
    // The one that was running goes on, and merges there too.
    t.board.approve(old.id, { approved: true });
    await t.until(old.id, "passed");
    expect(await t.board.complete(projectId)).toMatchObject([{ id, branch: { base: "feature", unmerged: false } }, { id: old.id, branch: { base: "feature" } }]);
    expect(await t.board.merge(old.id)).toMatchObject({ ok: true });
    expect(app("rev-parse", "main")).toBe(pushed);
    expect(await t.board.moveToBranch(projectId, "another")).toEqual({ ok: false, errors: ["git doesn't know a feature on a remote, to put this one back to"] });
  });

  it("keeps its branch until it's complete, and asks before deleting one it started from", async () => {
    const { projectId, id } = await t.goal();
    await t.board.switchProject(projectId, "feature", { create: true });
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    const its = { id, projectId, title: "Make it work", branch: "goals/make-it-work" };
    expect(await t.board.branches(projectId)).toMatchObject({ goals: [{ ...its, canMerge: false, canDelete: false }] });
    expect(await t.board.deleteBranch(projectId, "goals/make-it-work", { force: true })).toEqual({ ok: false, errors: ['the goal "Make it work" needs it until it\'s complete'] });
    t.board.approve(id, { approved: true });
    await t.until(id, "passed");
    expect(await t.board.branches(projectId)).toMatchObject({ goals: [{ ...its, base: "feature", commits: 1, canMerge: true, canDelete: true }] });
    expect(await t.board.deleteBranch(projectId, "feature", { force: true })).toMatchObject({ ok: false, errors: [expect.stringContaining("goals start from feature")] });
    await t.board.switchProject(projectId, "main", { create: false });
    expect(await t.board.deleteBranch(projectId, "feature", { force: false })).toEqual({ ok: false, errors: ['the goal "Make it work" started from it and isn\'t merged into it'], asks: true });
    expect(await t.board.deleteBranch(projectId, "feature", { force: true })).toMatchObject({ ok: true, commit: expect.any(String) });
    const { goals } = (await t.board.branches(projectId)) as BranchesView;
    expect(goals).toEqual([{ ...its, base: "feature", canMerge: false, canDelete: true }]); // no base to count from
  });

  it("opens the folder it worked in, until that's deleted", async () => {
    expect(await t.board.folder("nope")).toEqual({ ok: false, errors: ["there's no such goal"] });
    const id = await passed();
    const tree = t.at("worktrees", "app-goals-make-it-work");
    expect(await t.board.folder(id)).toEqual({ ok: true, path: tree, terminal: expect.any(Boolean) });
    expect(await t.board.openFolder(id, "terminal")).toEqual({ ok: true });
    expect(t.opened).toEqual([`terminal ${tree}`]);
    await t.board.deleteBranch(t.board.projects()[0]!.id, "goals/make-it-work", { force: true });
    expect(await t.board.openFolder(id, "folder")).toEqual({ ok: false, errors: [`its folder is gone: ${tree}`] });
    expect(t.opened).toHaveLength(1);
  });

  it("has its branch deleted with its worktree, asking first if there's work to lose", async () => {
    const id = await passed();
    const { projectId } = (await t.board.goal(id))!;
    const remove = (force: boolean) => t.board.deleteBranch(projectId, "goals/make-it-work", { force });
    expect(await remove(false)).toEqual({ ok: false, errors: [expect.stringContaining("on no other branch, here or pushed")], asks: true });
    await t.board.merge(id);
    t.write("worktrees/app-goals-make-it-work/mine.txt", "mine");
    expect(await remove(false)).toEqual({ ok: false, errors: ["its worktree has changes that aren't committed: mine.txt"], asks: true });
    expect(existsSync(t.at("worktrees/app-goals-make-it-work/mine.txt"))).toBe(true);
    expect(await remove(true)).toEqual({ ok: true, commit: app("rev-parse", "main") });
    expect(existsSync(t.at("worktrees/app-goals-make-it-work"))).toBe(false);
    expect(app("branch", "--list", "goals/*")).toBe("");
    // The goal stays, without changes to show.
    expect(await t.board.changes(id)).toEqual({ ok: false, errors: ["its branch goals/make-it-work was deleted"], gone: true });
    expect(await t.board.branches(projectId)).toMatchObject({ goals: [] });
    expect(await t.board.deleteGoal(id, { branch: true })).toEqual({ ok: true }); // nothing left to ask about
  });

  it("leaves the board after a while", async () => {
    const id = await passed();
    const { projectId } = (await t.board.goal(id))!;
    const shown = async () => (await t.board.goals()).map((g) => g.id);
    const old = async () => (await t.board.oldGoals(projectId)).map((g) => [g.id, g.old]);
    const marked = async () => (await t.board.complete(projectId)).map((g) => g.old);
    const left = await t.board.addGoal({ projectId, title: "Never started" });
    if (!left.ok) throw new Error();
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: now + (7 * 24 - 1) * 60 * 60 * 1000 });
    try {
      expect([await shown(), await old(), await marked()]).toEqual([[id, left.id], [], [undefined]]);
      vi.setSystemTime(now + (7 * 24 + 1) * 60 * 60 * 1000);
      // Only left out, even with its branch. One that isn't complete stays.
      expect([await shown(), await old(), await marked()]).toEqual([[left.id], [[id, true]], [true]]);
      expect((await t.board.search("make work")).goals.map((g) => g.goal.old)).toEqual([true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves it after as long as you set, and pages hear of it", async () => {
    const id = await passed();
    const shown = async () => (await t.board.goals()).map((g) => g.id);
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: now + 3 * 24 * 60 * 60 * 1000 });
    try {
      const heard: unknown[] = [];
      t.board.listen("*", (update) => heard.push(update.type === "goal" && [update.goal.id, update.goal.old]));
      expect(await t.board.saveSettings({ shownDays: 2 })).toEqual({ ok: true });
      expect([await shown(), heard]).toEqual([[], [[id, true]]]);
      expect(await t.board.saveSettings({ shownDays: null })).toEqual({ ok: true });
      vi.setSystemTime(now + 5000 * 24 * 60 * 60 * 1000);
      expect([await shown(), heard]).toEqual([[id], [[id, true], [id, undefined]]]);
      expect(await t.board.saveSettings({ shownDays: 0 })).toEqual({ ok: false, errors: ["days must be a whole number from 1 to 3650"] });
      expect(await t.board.settings()).toMatchObject({ shownDays: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("can be deleted with its branch and worktree, or without them", async () => {
    const { id, projectId } = await t.goal();
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    expect(await t.board.deleteGoal(id, { branch: true, force: true })).toEqual({ ok: false, errors: ["stop it first"] });
    t.board.stop(id);
    await t.until(id, "stopped");
    expect(await t.board.deleteGoal(id, { branch: true })).toMatchObject({ ok: false, asks: true });
    expect(await t.board.goal(id)).toBeDefined();
    expect(await t.board.deleteGoal(id, { branch: true, force: true })).toEqual({ ok: true });
    expect(await t.board.goal(id)).toBeUndefined();
    expect(existsSync(t.at("worktrees/app-goals-make-it-work"))).toBe(false);
    expect(app("branch", "--list", "goals/*")).toBe("");

    const other = await t.board.addGoal({ projectId, title: "Other", objective: "x", loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } });
    if (!other.ok) throw new Error(other.errors.join());
    await t.board.moveGoal(other.id, "ready");
    await t.until(other.id, "waiting");
    await t.board.moveGoal(other.id, "stopped");
    expect(existsSync(t.at("runs", other.id))).toBe(true); // it could be resumed
    expect(await t.board.deleteGoal(other.id)).toEqual({ ok: true });
    expect(existsSync(t.at("runs", other.id))).toBe(false);
    expect(app("branch", "--list", "goals/*")).toContain("goals/other");
    expect(existsSync(t.at("worktrees/app-goals-other"))).toBe(true);
  });

  it("starts from main though its project's file is from when it could forbid that", async () => {
    const { projectId, id } = await t.goal();
    const { yaml } = t.board.projects()[0]!;
    expect(t.board.updateProject(projectId, { yaml: yaml.replace("  maxMinutes: 60\n", "  maxMinutes: 60\n  requireFeatureBranch: true\n") })).toEqual({ ok: true });
    expect(await t.board.moveGoal(id, "ready")).toMatchObject({ ok: true });
    await t.until(id, "waiting");
    expect((await t.board.goal(id))!.goalText).not.toContain("requireFeatureBranch");
  });

  it("is merged or pushed only once it's complete", async () => {
    const { id } = await t.goal();
    expect(await t.board.changes(id)).toEqual({ ok: false, errors: ["it hasn't started, so it has no branch yet"] });
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    expect(await t.board.merge(id)).toEqual({ ok: false, errors: ["it's running: merge it once it has passed"] });
    t.board.approve(id, { approved: false, feedback: "No." });
    await t.until(id, "waiting");
    expect(t.board.stop(id)).toBe(true);
    await t.until(id, "stopped");
    expect(await t.board.merge(id)).toEqual({ ok: false, errors: ["it can still be resumed: move it to Complete, to merge it"] });
    expect(await t.board.push(id)).toEqual({ ok: false, errors: ["it can still be resumed: move it to Complete, to push it"] });
    expect(await t.board.changes("nope")).toEqual({ ok: false, errors: ["there's no such goal"] });
  });
});

describe("the library", () => {
  it("is read, changed and given a starter set through the board", async () => {
    expect((await t.board.library()).loops.map((l) => [l.name, l.roles])).toEqual([["build-approve", ["coder"]]]);
    expect(await t.board.saveLibraryFile("agents", "renamed", LIBRARY_AGENT, "coder")).toEqual({ ok: true });
    expect((await t.board.library()).agents.map((a) => a.name)).toEqual(["renamed"]);
    expect(asWritten(path.join(homedir(), ".telos", "agents"))).toBe("~/.telos/agents");
    expect(asWritten(path.resolve(homedir(), "..", "shared"))).toBe(path.resolve(homedir(), "..", "shared").replaceAll(path.sep, "/"));
    expect(await t.board.saveLibraryFile("agents", "broken", "---\nkind: Agent\n---\nx")).toMatchObject({ ok: false, errors: [expect.stringContaining("apiVersion")] });
    expect(await t.board.addStarterSet()).toEqual({ ok: true, added: ["agents/coder", "agents/reviewer", "loops/approve-only", "loops/build-and-approve", "loops/build-and-review", "loops/reproduce-and-fix", "loops/work-together"] });
    // Its agents name the runner there is, and nothing is saved as a default.
    expect(readFileSync(t.at("config/agents/coder.md"), "utf8")).toContain("\nrunner: claude-code\n");
    expect(existsSync(t.at("config/config.yaml"))).toBe(false);
  });

  it("starts with agents for the vendor that's ready, with models it has", async () => {
    const out = { ...fakeRunner(), status: async () => ({ state: "not_installed" as const, problem: "Not here." }) };
    const ready = { ...fakeRunner(), status: async () => ({ state: "ready" as const, models: ["auto", "claude-sonnet-5"] }) };
    const other = new TestBoard(out, { copilot: ready });
    try {
      await other.board.deleteLibraryFile("agents", "coder");
      await other.board.addStarterSet();
      const agents = (await other.board.library()).agents.map((a) => [a.name, a.data?.runner, a.data?.model]);
      expect(agents).toEqual([["coder", "copilot", "claude-sonnet-5"], ["reviewer", "copilot", "auto"]]);
      expect((await other.board.library()).templates.agents).toContain("runner: copilot\nmodel: claude-sonnet-5\n");
    } finally {
      await other.close();
    }
  });
});

describe("moving a goal that has started", () => {
  const app = (...args: string[]) => execFileSync("git", args, { cwd: t.at("app"), encoding: "utf8" }).trim();
  const worktree = "worktrees/app-goals-make-it-work";
  const waiting = async () => {
    const { projectId, id } = await t.goal();
    await t.board.moveGoal(id, "ready");
    await t.until(id, "waiting");
    return { projectId, id };
  };
  const failed = async () => {
    act = () => ({ status: "failed", error: "overloaded" });
    const { id } = await t.goal();
    await t.board.moveGoal(id, "ready");
    await t.until(id, "failed");
    return id;
  };

  it("to Stopped stops it, and from there Ready resumes it", async () => {
    const { id } = await waiting();
    expect(await t.board.goal(id)).toMatchObject({ column: "input", moves: ["stopped", "complete"] });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ["resume it, or move it to Stopped first"] });
    expect(await t.board.moveGoal(id, "backlog")).toEqual({ ok: false, errors: ["it has started, so it can't go back to Backlog"] });
    expect(await t.board.moveGoal(id, "stopped")).toEqual({ ok: true });
    await t.until(id, "stopped");
    expect(await t.board.goal(id)).toMatchObject({ column: "stopped", moves: ["ready", "complete"] });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: true });
    await t.until(id, "waiting");
    t.board.approve(id, { approved: true });
    await t.until(id, "passed");
    expect(await t.board.goal(id)).toMatchObject({ column: "complete", moves: [] });
    expect(await t.board.moveGoal(id, "ready")).toEqual({ ok: false, errors: ["it's complete: make a new goal to go on from its work"] });
  });

  it("to Stopped sets aside one that failed, until it's resumed", async () => {
    const id = await failed();
    expect(await t.board.goal(id)).toMatchObject({ column: "input" });
    expect(await t.board.moveGoal(id, "stopped")).toEqual({ ok: true });
    t.board = t.newBoard(); // kept through a restart
    expect(await t.board.goal(id)).toMatchObject({ column: "stopped", status: "failed" });
    // It failed again, which needs you again.
    await t.board.moveGoal(id, "ready");
    await t.until(id, "failed");
    expect(await t.board.goal(id)).toMatchObject({ column: "input" });
  });

  it("to Complete ends it as it is, for good, to merge", async () => {
    const { projectId, id } = await waiting();
    expect(existsSync(t.at("runs", id))).toBe(true);
    expect(await t.board.moveGoal(id, "complete")).toEqual({ ok: true }); // stopping it first
    expect(existsSync(t.at("runs", id))).toBe(false);
    t.board = t.newBoard();
    expect(await t.board.goal(id)).toMatchObject({ column: "complete", status: "stopped", moves: [] });
    const complete = { ok: false, errors: ["it's complete: make a new goal to go on from its work"] };
    expect(await t.board.run(id)).toEqual(complete);
    expect(await t.board.moveGoal(id, "stopped")).toEqual(complete);
    expect(await t.board.complete(projectId)).toMatchObject([{ id, passed: false, branch: { unmerged: true } }]);
    expect(await t.board.merge(id)).toMatchObject({ ok: true, kind: "fast-forward" });
  });

  it("says so when its project's folder is gone, and can be started again", async () => {
    const { id } = await t.goal();
    renameSync(t.at("app"), t.at("moved"));
    expect(await t.board.run(id)).toMatchObject({ ok: false });
    expect((await t.board.goal(id))!).toMatchObject({ status: "new", startErrors: [expect.any(String)] });
    renameSync(t.at("moved"), t.at("app"));
    expect(await t.board.run(id)).toEqual({ ok: true });
    await t.until(id, "waiting");
  });

  it("to Complete, or deleting it, leaves nothing of an agent that waits for an answer", async () => {
    const kept = new Set<number>();
    let made = 0;
    const asks = new TestBoard({
      ...fakeRunner(() => (kept.add(++made), { session: made, answer: { reply: "Which?", outcome: "question" } })),
      forget: async (session) => void kept.delete(session as number),
    });
    try {
      const { projectId, id } = await asks.goal();
      await asks.board.run(id);
      await asks.until(id, "waiting");
      expect([...kept]).toEqual([1]);
      expect(await asks.board.moveGoal(id, "complete", { uncommitted: "leave" })).toEqual({ ok: true });
      expect([...kept]).toEqual([]);

      const other = await asks.board.addGoal({ projectId, title: "Other", objective: "Do it.", loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } });
      if (!other.ok) throw new Error(other.errors.join());
      await asks.board.run(other.id);
      await asks.until(other.id, "waiting");
      asks.board.stop(other.id);
      await asks.until(other.id, "stopped");
      expect([...kept]).toEqual([2]); // it could be resumed
      expect(await asks.board.deleteGoal(other.id)).toEqual({ ok: true });
      expect([...kept]).toEqual([]);
    } finally {
      await asks.close();
    }
  });

  it("to Complete asks about changes that aren't committed, leaving it as it was", async () => {
    const { id } = await waiting();
    t.write(`${worktree}/mine.txt`, "mine");
    expect(await t.board.moveGoal(id, "complete")).toEqual({ ok: false, errors: ["its worktree has changes that aren't committed"], asks: true, files: ["mine.txt"] });
    expect(await t.board.goal(id)).toMatchObject({ status: "waiting" });
    expect(await t.board.moveGoal(id, "complete", { uncommitted: "commit" })).toEqual({ ok: true });
    expect(app("ls-tree", "--name-only", "goals/make-it-work")).toContain("mine.txt");
  });

  it("to Complete can leave them uncommitted", async () => {
    const id = await failed();
    t.write(`${worktree}/mine.txt`, "mine");
    expect(await t.board.moveGoal(id, "complete", { uncommitted: "leave" })).toEqual({ ok: true });
    expect(app("ls-tree", "--name-only", "goals/make-it-work")).not.toContain("mine.txt");
    expect(existsSync(t.at(worktree, "mine.txt"))).toBe(true);
  });

  it("isn't for one that hasn't started", async () => {
    const { id } = await t.goal();
    expect(await t.board.goal(id)).toMatchObject({ moves: ["backlog", "ready"] });
    for (const place of ["stopped", "complete"] as const) expect(await t.board.moveGoal(id, place)).toEqual({ ok: false, errors: ["it hasn't started"] });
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
  // Where a person puts one that has come to rest.
  for (const status of ["interrupted", "needs_input", "limit", "failed", "stopped"] as const) {
    for (const place of ["stopped", "complete"] as const) expect(columnOf(place, status)).toBe(place);
  }
});

const LIBRARY_AGENT = "---\napiVersion: goals/v1alpha1\nkind: Agent\nrunner: claude-code\nmodel: haiku\ntools: [read, write]\n---\nYou code.\n";
