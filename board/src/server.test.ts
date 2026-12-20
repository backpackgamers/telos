import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Board } from "./board.ts";
import { createBoardServer } from "./server.ts";
import { Store } from "./store.ts";
import { GOAL, fakeRunner, makeRepo } from "./testing.ts";

let root: string;
let store: Store;
let board: Board;
let server: Server;
let base: string;
const at = (...parts: string[]) => path.join(root, ...parts);

beforeEach(async () => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "telos-server-")));
  mkdirSync(at("goals"));
  writeFileSync(at("goals/demo.yaml"), GOAL);
  makeRepo(at("app"));
  store = new Store(at("board.db"));
  board = new Board({ store, workDir: at("work"), worktreesDir: at("worktrees"), runners: { "claude-code": fakeRunner() } });
  server = createBoardServer(board, {
    publicDir: path.join(import.meta.dirname, "../public"),
    brandDir: path.join(import.meta.dirname, "../../brand"),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await board.close();
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A POST from the board's own page. */
const post = (url: string, body: unknown = {}) =>
  fetch(`${base}${url}`, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });

/** Reads server-sent events from `url` until `until` says stop. Returns what it read. */
async function read(url: string, until: (data: Record<string, unknown>) => boolean): Promise<Record<string, unknown>[]> {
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
      if (until(data)) {
        await reader.cancel();
        return seen;
      }
    }
  }
}

const statusIs = (status: string) => (data: Record<string, unknown>) => data["type"] === "goal" && (data["goal"] as { status: string }).status === status;

it("runs a goal from the page, and streams it", async () => {
  const added = await post("/api/goals", { file: at("goals/demo.yaml") });
  expect(added.status).toBe(201);
  const { id } = (await added.json()) as { id: string };
  expect(await (await fetch(`${base}/api/goals`)).json()).toMatchObject([{ id, name: "demo", status: "new" }]);

  const waiting = read(`/api/goals/${id}/updates`, statusIs("waiting"));
  expect(await (await post(`/api/goals/${id}/run`)).json()).toEqual({ ok: true });
  const seen = await waiting;
  // First the goal as it was, then what happened.
  expect(seen[0]).toMatchObject({ type: "snapshot", goal: { id, status: "new", events: [] } });
  expect(seen).toContainEqual(expect.objectContaining({ type: "event", event: expect.objectContaining({ type: "goal_started" }) }));
  expect(seen).toContainEqual({ type: "stats", stats: expect.objectContaining({ agentRuns: 1 }) });
  expect(seen.at(-1)).toMatchObject({ goal: { waiting: { kind: "approval", summary: "Built it." } } });

  expect((await post(`/api/goals/${id}/answer`, { answer: "x" })).status).toBe(409);
  expect((await post(`/api/goals/${id}/approve`, { approved: false })).status).toBe(400);
  const passed = read(`/api/goals/${id}/updates`, (data) => data["type"] === "snapshot" ? (data["goal"] as { status: string }).status === "passed" : statusIs("passed")(data));
  expect(await (await post(`/api/goals/${id}/approve`, { approved: true })).json()).toEqual({ ok: true });
  await passed;
  expect(await (await fetch(`${base}/api/goals/${id}`)).json()).toMatchObject({ status: "passed", outcome: { status: "passed" }, stats: { status: "passed" } });
});

it("streams every goal's status", async () => {
  const all = read("/api/updates", (data) => data["type"] === "goal");
  const { id } = (await (await post("/api/goals", { file: at("goals/demo.yaml") })).json()) as { id: string };
  const seen = await all;
  expect(seen).toEqual([{ type: "snapshot", goals: [] }, { type: "goal", goal: expect.objectContaining({ id, status: "new" }) }]);
});

it("says what's wrong", async () => {
  expect(await (await post("/api/goals", { file: "demo.yaml" })).json()).toEqual({ ok: false, errors: ["give the goal file's absolute path: demo.yaml"] });
  expect((await post("/api/goals", { path: "x" })).status).toBe(400);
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
    fetch(`${base}/api/goals`, { method: "POST", headers: { ...(origin && { origin }), "content-type": type }, body: JSON.stringify({ file: at("goals/demo.yaml") }) });
  expect((await from(undefined)).status).toBe(403);
  expect((await from("http://evil.example")).status).toBe(403);
  expect((await from("null")).status).toBe(403);
  expect((await from(base, "text/plain")).status).toBe(415);
  expect(store.goals()).toEqual([]);
});

it("serves the page and the brand's files, and nothing else", async () => {
  const page = await fetch(`${base}/`);
  expect(page.headers.get("content-type")).toContain("text/html");
  expect(await page.text()).toContain("/app.js");
  expect((await fetch(`${base}/app.js`)).headers.get("content-type")).toContain("javascript");
  expect((await fetch(`${base}/brand/assets/continuum/web/favicon.svg`)).headers.get("content-type")).toBe("image/svg+xml");
  expect((await fetch(`${base}/brand/%2e%2e/package.json`)).status).toBe(404);
  expect((await fetch(`${base}/%2e%2e/src/main.ts`)).status).toBe(404);
  expect((await fetch(`${base}/nope.html`)).status).toBe(404);
});
