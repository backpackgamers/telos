import { readFileSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createBoardServer } from "./server.ts";
import { TestBoard } from "./testing.ts";

let t: TestBoard;
let server: Server;
let base: string;

beforeEach(async () => {
  t = new TestBoard();
  // As Vite builds it.
  t.write("page/index.html", '<script src="/assets/app-1a2b.js"></script>');
  t.write("page/assets/app-1a2b.js", "");
  t.write("page/favicon.svg", "<svg/>");
  // With forward slashes, as a path can be given on Windows too.
  server = createBoardServer(t.board, { pageDir: t.at("page").replaceAll("\\", "/") });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await t.close();
});

/** A change from the board's own page. */
const send = (method: string, url: string, body: unknown = {}) =>
  fetch(`${base}${url}`, { method, headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
const post = (url: string, body: unknown = {}) => send("POST", url, body);
const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<Record<string, unknown>>;

/** A project for app/ and a goal in it that's ready to start, made through the API. */
async function makeGoal(): Promise<{ projectId: string; id: string }> {
  const project = await json(post("/api/projects", { name: "app", folder: t.at("app"), test: "true" }));
  const goal = await json(post("/api/goals", { projectId: project["id"], title: "Make it work", objective: "Make it work.", loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } }));
  return { projectId: project["id"] as string, id: goal["id"] as string };
}

/**
 * Reads server-sent events from `url` until `until` says stop, and does `then` once the
 * first has come, so it can't happen before the stream starts. Returns what it read.
 */
async function read(url: string, until: (data: Record<string, unknown>) => boolean, then?: () => Promise<unknown>): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${base}${url}`);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.getReader();
  const seen: Record<string, unknown>[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return seen;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const message = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!message.startsWith("data: ")) continue;
      const data = JSON.parse(message.slice("data: ".length)) as Record<string, unknown>;
      seen.push(data);
      if (seen.length === 1) await then?.();
      if (until(data)) {
        await reader.cancel();
        return seen;
      }
    }
  }
}

const statusIs = (status: string) => (data: Record<string, unknown>) => data["type"] === "goal" && (data["goal"] as { status: string }).status === status;

it("says whether git and the vendors are ready", async () => {
  expect(await json(fetch(`${base}/api/setup`))).toMatchObject({ git: { state: expect.any(String) }, runners: { "claude-code": { state: "unknown" } }, ok: false });
});

it("runs a goal from the page, and streams it", async () => {
  const { projectId, id } = await makeGoal();
  expect(await json(fetch(`${base}/api/goals`))).toMatchObject([{ id, title: "Make it work", column: "backlog", status: "new", problems: [] }]);
  expect(await json(fetch(`${base}/api/projects/${projectId}/old`))).toEqual([]);
  expect(await json(fetch(`${base}/api/search?words=make&project=${projectId}`))).toMatchObject({ goals: [{ goal: { id } }], more: false });
  expect(await json(fetch(`${base}/api/search?words=make&project=other`))).toEqual({ goals: [], more: false });

  const seen = await read(`/api/goals/${id}/updates`, statusIs("waiting"), async () =>
    expect(await json(post(`/api/goals/${id}/move`, { place: "ready" }))).toEqual({ ok: true }),
  );
  // First the goal as it was, then what happened.
  expect(seen[0]).toMatchObject({ type: "snapshot", goal: { id, status: "new", events: [] } });
  expect(seen).toContainEqual(expect.objectContaining({ type: "event", event: expect.objectContaining({ type: "goal_started" }) }));
  expect(seen).toContainEqual({ type: "stats", stats: expect.objectContaining({ agentRuns: 1, used: { tokens: 120, minutes: expect.any(Number) } }) });
  expect(seen.at(-1)).toMatchObject({ goal: { waiting: { kind: "approval", summary: "Built it." } } });

  const { id: to } = (seen.at(-1) as { goal: { waiting: { id: string } } }).goal.waiting;
  expect((await post(`/api/goals/${id}/answer`, { answer: "x", to })).status).toBe(409);
  // It has to say what it's to, and that has to be what the goal is waiting for.
  expect((await post(`/api/goals/${id}/approve`, { approved: true })).status).toBe(400);
  expect((await post(`/api/goals/${id}/approve`, { approved: true, to: "before" })).status).toBe(409);
  expect((await post(`/api/goals/${id}/reply`, { done: true, to })).status).toBe(409); // it's an approval
  expect((await post(`/api/goals/${id}/reply`, { done: false, to })).status).toBe(400);
  expect((await post(`/api/goals/${id}/reply`, { to })).status).toBe(400);
  expect((await post(`/api/goals/${id}/approve`, { approved: false, to })).status).toBe(400);
  const passed = read(`/api/goals/${id}/updates`, (data) => data["type"] === "snapshot" ? (data["goal"] as { status: string }).status === "passed" : statusIs("passed")(data));
  expect(await (await post(`/api/goals/${id}/approve`, { approved: true, to })).json()).toEqual({ ok: true });
  await passed;
  expect(await json(fetch(`${base}/api/goals/${id}`))).toMatchObject({ status: "passed", column: "complete", outcome: { status: "passed" }, stats: { status: "passed" } });
  // What its branch changed, and merging it into main.
  expect(await json(fetch(`${base}/api/goals/${id}/changes`))).toMatchObject({ ok: true, changes: { branch: "goals/make-it-work", merged: false, files: [{ path: "made.txt" }] } });
  expect(await json(fetch(`${base}/api/goals/${id}/folder`))).toMatchObject({ ok: true, path: expect.stringContaining("make-it-work") });
  expect(await json(post(`/api/goals/${id}/open`, { in: "folder" }))).toEqual({ ok: true });
  expect((await post(`/api/goals/${id}/open`, { in: "cmd.exe" })).status).toBe(400);
  expect(await json(post(`/api/goals/${id}/merge`))).toMatchObject({ ok: true, kind: "fast-forward" });
  // A passed goal won't run again, but its limits are only refused while it runs.
  expect(await json(send("PATCH", `/api/goals/${id}/limits`, { maxMinutes: 90 }))).toEqual({ ok: true });
  expect(await json(fetch(`${base}/api/goals/${id}`))).toMatchObject({ plan: { guardrails: { maxMinutes: 90 } } });
  expect((await send("PATCH", `/api/goals/${id}/limits`, { maxMinutes: "90" })).status).toBe(400);
  expect(await json(send("PATCH", `/api/goals/${id}/limits`, { maxRounds: 0 }))).toEqual({ ok: false, errors: ["maxRounds must be at least 1"] });
  expect(await json(post(`/api/goals/${id}/merge`, { deleteBranch: true }))).toMatchObject({ ok: true, kind: "up-to-date", deleted: expect.any(String) });
  expect(await json(fetch(`${base}/api/goals/nope/changes`))).toMatchObject({ ok: false });
  expect((await post("/api/goals/nope/merge")).status).toBe(409);
  expect(await json(post(`/api/projects/${projectId}/branch`, { branch: "feature", create: true, from: "main" }))).toMatchObject({ ok: true, yaml: expect.stringContaining("base: feature") });
  expect(await json(fetch(`${base}/api/projects/${projectId}/branches`))).toMatchObject({ ok: true, base: "feature", current: "feature" });
  expect((await post(`/api/projects/${projectId}/branch`, { branch: "feature" })).status).toBe(400);
  expect((await post(`/api/projects/${projectId}/move`, { branch: "other" })).status).toBe(409); // there's no remote
  expect((await post(`/api/projects/${projectId}/push`)).status).toBe(409); // no remote
  expect(await json(fetch(`${base}/api/projects/${projectId}/changes?branch=feature`))).toMatchObject({ ok: true, changes: { branch: "feature", base: "main" } });
  expect((await send("DELETE", `/api/projects/${projectId}/branch`, { branch: "feature" })).status).toBe(409); // goals start from it
  expect(await json(fetch(`${base}/api/projects/${projectId}/plugins?path=a&path=b`))).toMatchObject([{ written: "a", ok: false, error: "isn't a folder" }, { written: "b" }]);
  expect((await post("/api/goals/nope/push")).status).toBe(409);
});

it("streams every goal's status", async () => {
  let id = "";
  const seen = await read("/api/updates", (data) => data["type"] === "goal", async () => ({ id } = await makeGoal()));
  expect(seen).toEqual([{ type: "snapshot", goals: [] }, { type: "goal", goal: expect.objectContaining({ id, status: "new", column: "backlog" }) }]);
});

it("says what's wrong", async () => {
  expect(await json(post("/api/projects", { name: "x", folder: "app" }))).toEqual({ ok: false, errors: ["give the folder's absolute path: app"] });
  expect(await json(post("/api/goals", { projectId: "nope", title: "x" }))).toEqual({ ok: false, errors: ["there's no such project"] });
  expect((await post("/api/goals", { title: 3 })).status).toBe(400);
  expect((await post("/api/goals", { projectId: "p", title: "x", roles: { coder: 1 } })).status).toBe(400);
  expect((await post("/api/goals/nope/move", { place: "done" })).status).toBe(400);
  expect((await fetch(`${base}/api/goals/nope`)).status).toBe(404);
  expect((await post("/api/goals/nope/run")).status).toBe(400);
  expect((await post("/api/goals/nope/stop")).status).toBe(409);
  expect((await post("/api/goals/nope/fly")).status).toBe(404);
});

it("is only for this machine, and only changed from its own page", async () => {
  // Another name for this machine, as a web page could use.
  const status = await new Promise<number | undefined>((resolve) => {
    const url = new URL(base);
    httpRequest({ host: "127.0.0.1", port: url.port, path: "/api/goals", headers: { host: `evil.example:${url.port}` } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).end();
  });
  expect(status).toBe(403);

  const from = (origin: string | undefined, type = "application/json") =>
    fetch(`${base}/api/projects`, { method: "POST", headers: { ...(origin && { origin }), "content-type": type }, body: JSON.stringify({ name: "app", folder: t.at("app") }) });
  expect((await from(undefined)).status).toBe(403);
  expect((await from("http://evil.example")).status).toBe(403);
  expect((await from("null")).status).toBe(403);
  expect((await from(base, "text/plain")).status).toBe(415);
  expect(t.board.projects()).toEqual([]);
});

it("serves the page's files, and nothing else", async () => {
  const page = await fetch(`${base}/`);
  expect(page.headers.get("content-type")).toContain("text/html");
  expect(await page.text()).toContain("/assets/app-1a2b.js");
  const script = await fetch(`${base}/assets/app-1a2b.js`);
  expect(script.headers.get("content-type")).toContain("javascript");
  expect(script.headers.get("cache-control")).toContain("immutable");
  // The page routes itself.
  expect(await (await fetch(`${base}/projects/x`)).text()).toContain("/assets/app-1a2b.js");
  expect((await fetch(`${base}/favicon.svg`)).headers.get("content-type")).toBe("image/svg+xml");
  expect((await fetch(`${base}/%2e%2e/src/main.ts`)).status).toBe(404);
  expect((await fetch(`${base}/assets/nope.js`)).status).toBe(404);
  expect((await fetch(`${base}/nope.svg`)).status).toBe(404);
});

it("says what's at a folder", async () => {
  expect(await json(fetch(`${base}/api/folder?path=${encodeURIComponent(t.at("app"))}`))).toEqual({ kind: "repo", branch: "main" });
  expect(await json(fetch(`${base}/api/folder?path=${encodeURIComponent(t.at("nope"))}`))).toEqual({ kind: "missing", in: t.at() });
  expect(await json(fetch(`${base}/api/first-commit?path=${encodeURIComponent(t.at("nope"))}`))).toMatchObject({ ok: false });
  t.write("notes/a.md", "a");
  expect(await json(fetch(`${base}/api/first-commit?path=${encodeURIComponent(t.at("notes"))}`))).toEqual({ ok: true, files: ["a.md"], addsIgnore: true, repos: [] });
  expect((await post("/api/projects", { name: "x", folder: t.at("notes"), git: "yes" })).status).toBe(400);
  expect(await json(fetch(`${base}/api/folder?path=app`))).toEqual({ kind: "relative" });
  expect(await json(fetch(`${base}/api/folders?path=${encodeURIComponent(t.at("app"))}`))).toMatchObject({ ok: true, path: t.at("app"), parent: t.at() });
});

it("sends the page's addresses to Vite while `pnpm dev` runs", async () => {
  const dev = createBoardServer(t.board, { pageDir: t.at("page"), devPage: "http://localhost:4626" });
  await new Promise<void>((resolve) => dev.listen(0, "127.0.0.1", resolve));
  const devBase = `http://localhost:${(dev.address() as AddressInfo).port}`;
  try {
    const page = await fetch(`${devBase}/projects?x=1`, { redirect: "manual" });
    expect([page.status, page.headers.get("location")]).toEqual([307, "http://localhost:4626/projects?x=1"]);
    // The API is still the board's.
    expect((await fetch(`${devBase}/api/projects`)).status).toBe(200);
  } finally {
    dev.closeAllConnections();
    await new Promise((resolve) => dev.close(resolve));
  }
});

it("has projects and the library", async () => {
  const { id } = (await json(post("/api/projects", { name: "app", folder: t.at("app") }))) as { id: string };
  expect(await json(fetch(`${base}/api/projects`))).toMatchObject([{ id, name: "app", problems: [] }]);
  expect(await json(send("PATCH", `/api/projects/${id}`, { name: "renamed" }))).toEqual({ ok: true });
  // The vendor agents its repo has, for roles: none here.
  expect(await json(fetch(`${base}/api/projects/${id}/repo`))).toEqual({ ok: true, agents: [], loops: [] });
  const goal = { projectId: id, title: "x", roles: { coder: "coder" } };
  expect(await json(post("/api/goals", goal))).toEqual({ ok: false, errors: ['roles must map each role to { library: "<name>" } or { repo: "<name>" }'] });
  expect(await json(post("/api/goals", { ...goal, roles: { coder: { repo: "helper", library: "coder" } } }))).toMatchObject({ ok: false });

  const planned = (await json(post("/api/goals", { projectId: id, title: "x" }))) as { id: string };
  const choices = { objective: "Do it.", loop: { library: "build-approve" }, roles: { coder: { library: "coder" } } };
  expect(await json(post(`/api/goals/${planned.id}/preview`, choices))).toMatchObject({ ok: true, goalText: expect.stringContaining("Do it."), problems: [] });
  expect(await json(post(`/api/goals/${planned.id}/preview`))).toMatchObject({ ok: false });

  expect(await json(fetch(`${base}/api/library`))).toMatchObject({ agents: [{ name: "coder" }], loops: [{ name: "build-approve", roles: ["coder"] }] });
  const agent = ((await json(fetch(`${base}/api/library`))) as { agents: { text: string }[] }).agents[0]!.text;
  expect(await json(send("PUT", "/api/library/agents/tester", { text: agent }))).toEqual({ ok: true });
  expect((await send("PUT", "/api/library/agents/tester", { text: "kind: Agent" })).status).toBe(400);
  expect(await json(send("DELETE", "/api/library/agents/tester"))).toEqual({ ok: true });
  expect((await send("DELETE", "/api/library/agents/tester")).status).toBe(404);
  expect(await json(post("/api/library/starter"))).toMatchObject({ ok: true, added: ["agents/reviewer", "loops/approve-only", "loops/build-and-approve", "loops/build-and-review", "loops/reproduce-and-fix", "loops/work-together"] });

  expect(await json(send("DELETE", `/api/projects/${id}`))).toEqual({ ok: true });
  expect(await json(fetch(`${base}/api/projects`))).toEqual([]);
});

it("changes the settings, and backs up", async () => {
  const settings = () => json(fetch(`${base}/api/settings`));
  const change = (changes: unknown) => json(send("PATCH", "/api/settings", changes));
  const library = () => json(fetch(`${base}/api/library`));
  expect(await settings()).toMatchObject({ library: t.at("config"), defaultLibrary: t.at("config"), shownDays: 7, backupDir: t.at("backups"), database: { file: t.at("board.db") } });
  expect(await settings()).not.toHaveProperty("lastBackup");

  expect(await change({ library: t.at("mine"), shownDays: null })).toEqual({ ok: true });
  expect(await settings()).toMatchObject({ library: t.at("mine"), shownDays: null });
  expect(await library()).toMatchObject({ dir: t.at("mine"), agents: [] });
  // Back to the default, which isn't written down.
  expect(await change({ library: t.at("config") })).toEqual({ ok: true });
  expect(await library()).toMatchObject({ agents: [{ name: "coder" }] });
  expect(readFileSync(t.at("config", "config.yaml"), "utf8")).not.toContain("library");
  expect(await change({ library: "mine" })).toEqual({ ok: false, errors: ["give the folder's absolute path: mine"] });
  expect(await change({ library: t.at("board.db") })).toEqual({ ok: false, errors: [`that's a file, not a folder: ${t.at("board.db")}`] });
  expect((await send("PATCH", "/api/settings", { shownDays: "7" })).status).toBe(400);

  const made = await json(post("/api/backup", { folder: t.at("copies") }));
  expect(made).toMatchObject({ ok: true, backup: { file: expect.stringContaining(t.at("copies")) } });
  expect(await settings()).toMatchObject({ backupDir: t.at("copies"), lastBackup: made["backup"] });
  expect((await post("/api/backup", { folder: t.at("board.db") })).status).toBe(409);
});
