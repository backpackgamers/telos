// The board's HTTP side: its page, a JSON API over Board, and
// server-sent events for what changes. Only for this machine: agents run commands
// with your permissions, so anything that can reach it can too.
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { LIMIT_NAMES, type Choice, type LibraryKind, type LimitChanges } from "@telos/builder";
import type { Approval } from "@telos/engine";
import type { Board, Choices, Done, GoalDetail, Update } from "./board.ts";
import { foldersIn } from "./folders.ts";
import type { Place } from "./store.ts";

export interface ServerOptions {
  /** The page, as Vite builds it. Absolute. */
  pageDir: string;
  /**
   * Where the page is served from instead, while `pnpm dev` runs: such as
   * http://localhost:4626. The page's addresses go there, so its built copy isn't shown.
   */
  devPage?: string;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PLACES: Place[] = ["backlog", "ready", "stopped", "complete"];
const MAX_BODY = 1024 * 1024;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createBoardServer(board: Board, options: ServerOptions): Server {
  return createServer((req, res) => {
    handle(board, options, req, res).catch((err: unknown) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (res.headersSent) return void res.end();
      send(res, status, { ok: false, errors: [err instanceof Error ? err.message : String(err)] });
    });
  });
}

async function handle(board: Board, options: ServerOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  checkLocal(req);
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? "GET";

  if (parts[0] !== "api") {
    if (method !== "GET") throw new HttpError(405, "only GET here");
    if (options.devPage) {
      // The browser keeps the address's #route on the way.
      res.writeHead(307, { location: new URL(url.pathname + url.search, options.devPage).href, "cache-control": "no-store" });
      return void res.end();
    }
    // The page routes itself: a path that isn't a file's is the page.
    if (parts.length > 0 && path.extname(parts.at(-1)!) === "") return serveFile(res, options.pageDir, ["index.html"]);
    return serveFile(res, options.pageDir, parts);
  }

  // The library: its own paths, since a kind and a name follow it.
  if (parts[1] === "library" && parts.length > 2) {
    if (method === "POST" && parts[2] === "starter" && parts.length === 3) {
      const added = await board.addStarterSet();
      return send(res, added.ok ? 200 : 400, added);
    }
    // Its files: /library/agents/<name>, /library/loops/<name>.
    if ((parts[2] === "agents" || parts[2] === "loops") && parts[3] !== undefined && parts.length === 4) {
      const kind = parts[2] as LibraryKind;
      if (method === "PUT") {
        const { text: content, oldName } = await body(req);
        return done(res, await board.saveLibraryFile(kind, parts[3], text(content, "text"), oldName === undefined ? undefined : text(oldName, "oldName")));
      }
      if (method === "DELETE") return done(res, await board.deleteLibraryFile(kind, parts[3]), 404);
    }
    throw new HttpError(404, "no such API");
  }

  const route = `${method} /${parts.slice(1).map((p, i) => (i % 2 === 1 ? ":" : p)).join("/")}`;
  const [, , id, , ...rest] = parts;
  const param = id ?? "";

  switch (route) {
    case "GET /setup":
      return send(res, 200, await board.setup());

    // ---------- Settings ----------
    case "GET /settings":
      return send(res, 200, await board.settings());
    case "PATCH /settings": {
      const { library, shownDays } = await body(req);
      if (shownDays !== undefined && shownDays !== null && typeof shownDays !== "number") throw new HttpError(400, "shownDays must be a number, or null for good");
      return done(res, await board.saveSettings({ ...(library !== undefined && { library: text(library, "library") }), ...(shownDays !== undefined && { shownDays }) }));
    }
    case "POST /backup": {
      const made = await board.backUp(text((await body(req))["folder"], "folder"));
      return send(res, made.ok ? 200 : 409, made);
    }

    // ---------- Projects ----------
    case "GET /folder":
      return send(res, 200, await board.inspect(url.searchParams.get("path") ?? ""));
    case "GET /folders":
      return send(
        res,
        200,
        await foldersIn(url.searchParams.get("path") ?? undefined).then(
          (found) => ({ ok: true, ...found }),
          (err: Error) => ({ ok: false, errors: [`couldn't open it: ${err.message}`] }),
        ),
      );
    case "GET /first-commit":
      return send(res, 200, await board.firstCommit(url.searchParams.get("path") ?? ""));
    case "GET /projects":
      return send(res, 200, board.projects());
    case "POST /projects": {
      const { name, folder, git, create, test, setup } = await body(req);
      return made(
        res,
        await board.addProject({
          name: text(name, "name"),
          folder: text(folder, "folder"),
          ...(git !== undefined && { git: flag(git, "git") }),
          ...(create !== undefined && { create: flag(create, "create") }),
          ...(test !== undefined && { test: text(test, "test") }),
          ...(setup !== undefined && { setup: text(setup, "setup") }),
        }),
      );
    }
    case "PATCH /projects/:": {
      const { name, yaml } = await body(req);
      return done(res, board.updateProject(param, { ...(name !== undefined && { name: text(name, "name") }), ...(yaml !== undefined && { yaml: text(yaml, "yaml") }) }));
    }
    case "GET /projects/:/repo":
      return send(res, 200, await board.repoParts(param));
    case "GET /projects/:/branches":
      return send(res, 200, await board.branches(param));
    case "GET /projects/:/complete":
      return send(res, 200, await board.complete(param));
    case "POST /projects/:/branch": {
      const { branch, create, from } = await body(req);
      if (typeof create !== "boolean") throw new HttpError(400, "say whether the branch is new: { branch, create }");
      const switched = await board.switchProject(param, text(branch, "branch"), { create, ...(from !== undefined && { from: text(from, "from") }) });
      return send(res, switched.ok ? 200 : 409, switched);
    }
    case "POST /projects/:/move": {
      const { branch } = await body(req);
      const moved = await board.moveToBranch(param, text(branch, "branch"));
      return send(res, moved.ok ? 200 : 409, moved);
    }
    case "GET /projects/:/plugins":
      return send(res, 200, await board.plugins(param, url.searchParams.getAll("path")));
    case "GET /projects/:/changes": {
      const found = await board.branchChanges(param, url.searchParams.get("branch") ?? "");
      return send(res, 200, found);
    }
    case "DELETE /projects/:/branch": {
      const { branch, force } = await body(req);
      const deleted = await board.deleteBranch(param, text(branch, "branch"), { force: force === true });
      return send(res, deleted.ok ? 200 : 409, deleted);
    }
    case "POST /projects/:/push": {
      const { squash } = await body(req);
      const pushed = await board.pushProject(param, { ...(squash !== undefined && { squash: text(squash, "squash") }) });
      return send(res, pushed.ok ? 200 : 409, pushed);
    }
    case "DELETE /projects/:":
      return done(res, await board.deleteProject(param));

    // ---------- The library ----------
    case "GET /library":
      return send(res, 200, await board.library());

    // ---------- Goals ----------
    case "GET /goals":
      return send(res, 200, await board.goals());
    case "GET /projects/:/old":
      return send(res, 200, await board.oldGoals(param));
    case "GET /search":
      return send(res, 200, await board.search(url.searchParams.get("words") ?? "", url.searchParams.get("project") ?? undefined));
    case "POST /goals": {
      const { projectId, title, objective, loop, roles, limits } = await body(req);
      return made(
        res,
        await board.addGoal({
          projectId: text(projectId, "projectId"),
          title: text(title, "title"),
          ...(objective !== undefined && { objective: text(objective, "objective") }),
          ...(loop !== undefined && loop !== null && { loop: loopChoice(loop) }),
          ...(roles !== undefined && { roles: roleMap(roles) }),
          ...(limits !== undefined && { limits: limitsIn(limits) }),
        }),
      );
    }
    case "GET /goals/:": {
      const goal = await board.goal(param);
      if (!goal) throw new HttpError(404, "there's no such goal");
      return send(res, 200, goal);
    }
    case "PATCH /goals/:": {
      return done(res, await board.updateGoal(param, choicesIn(await body(req))));
    }
    // Only reads: it's a POST for what's chosen in the form, which may not be saved.
    case "POST /goals/:/preview":
      return send(res, 200, await board.previewGoal(param, choicesIn(await body(req))));
    case "PATCH /goals/:/limits":
      return done(res, board.setLimits(param, limitsIn(await body(req))));
    case "DELETE /goals/:": {
      const { branch, force } = await body(req);
      return done(res, await board.deleteGoal(param, { branch: branch === true, force: force === true }), 409);
    }
    case "GET /goals/:/updates":
      return streamGoal(board, param, req, res);
    case "POST /goals/:/move": {
      const { place, before, uncommitted } = await body(req);
      if (!PLACES.includes(place as Place)) throw new HttpError(400, `place must be ${PLACES.join(", ")}`);
      if (uncommitted !== undefined && uncommitted !== "commit" && uncommitted !== "leave") throw new HttpError(400, "uncommitted must be commit or leave");
      return done(res, await board.moveGoal(param, place as Place, { ...(before !== undefined && before !== null && { before: text(before, "before") }), ...(uncommitted && { uncommitted }) }));
    }
    case "POST /goals/:/run":
      return done(res, await board.run(param));
    case "GET /goals/:/folder":
      return send(res, 200, await board.folder(param));
    case "POST /goals/:/open": {
      const where = (await body(req))["in"];
      if (where !== "folder" && where !== "terminal") throw new HttpError(400, 'say what to open it in: { in: "folder" } or "terminal"');
      const opened = await board.openFolder(param, where);
      return send(res, opened.ok ? 200 : 409, opened);
    }
    case "GET /goals/:/changes": {
      const found = await board.changes(param);
      return send(res, 200, found);
    }
    case "GET /goals/:/round": {
      const { searchParams: its } = url;
      return send(res, 200, await board.roundChanges(param, its.get("step") ?? "", Number(its.get("round")), { whole: its.has("whole") }));
    }
    case "POST /goals/:/merge": {
      const { deleteBranch } = await body(req);
      const merged = await board.merge(param, { deleteBranch: deleteBranch === true });
      return send(res, merged.ok ? 200 : 409, merged);
    }
    case "POST /goals/:/push": {
      const pushed = await board.push(param);
      return send(res, pushed.ok ? 200 : 409, pushed);
    }
    case "POST /goals/:/stop":
      return done(res, board.stop(param) ? { ok: true } : { ok: false, errors: ["it isn't running"] }, 409);
    case "POST /goals/:/answer": {
      const { answer, to } = await body(req);
      const replied = board.answer(param, text(answer, "answer"), text(to, "to, the id of what it's waiting for,"));
      return send(res, replied.ok ? 200 : 409, replied);
    }
    case "POST /goals/:/reply": {
      const { done: isDone, reply, to } = await body(req);
      if (typeof isDone !== "boolean") throw new HttpError(400, "say whether it's done: { done, reply }");
      if (!isDone && (typeof reply !== "string" || !reply.trim())) throw new HttpError(400, "say what's next: { done: false, reply }");
      const replied = board.respond(param, isDone ? { done: true } : { done: false, reply: reply as string }, text(to, "to, the id of what it's waiting for,"));
      return send(res, replied.ok ? 200 : 409, replied);
    }
    case "POST /goals/:/approve": {
      const { approved, feedback, to } = await body(req);
      if (typeof approved !== "boolean") throw new HttpError(400, "say whether it's approved: { approved, feedback }");
      if (!approved && (typeof feedback !== "string" || !feedback.trim())) throw new HttpError(400, "say what should change: { approved: false, feedback }");
      const approval: Approval = approved ? { approved: true } : { approved: false, feedback: feedback as string };
      const replied = board.approve(param, approval, text(to, "to, the id of what it's waiting for,"));
      return send(res, replied.ok ? 200 : 409, replied);
    }

    case "GET /updates":
      return streamAll(board, req, res);
  }

  throw new HttpError(404, "no such API");
}

/**
 * Refuses requests from other machines' names, which a web page could use to reach
 * this one (DNS rebinding), and changes from other sites' pages.
 */
function checkLocal(req: IncomingMessage): void {
  const host = req.headers.host;
  const hostname = host && parsed(`http://${host}`)?.hostname;
  if (!hostname || !LOCAL.has(hostname)) throw new HttpError(403, "only for this machine: use localhost");
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.origin;
  if (origin === undefined || parsed(origin)?.host !== host) throw new HttpError(403, "only from the board's own page");
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "send JSON");
}

function parsed(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

function choicesIn({ title, objective, loop, roles, limits }: Record<string, unknown>): Choices {
  return {
    ...(title !== undefined && { title: text(title, "title") }),
    ...(objective !== undefined && { objective: text(objective, "objective") }),
    ...(loop !== undefined && { loop: loop === null ? null : loopChoice(loop) }),
    ...(roles !== undefined && { roles: roleMap(roles) }),
    ...(limits !== undefined && { limits: limitsIn(limits) }),
  };
}

function limitsIn(given: unknown): LimitChanges {
  if (typeof given !== "object" || given === null) throw new HttpError(400, "limits must be names and numbers");
  const limits: LimitChanges = {};
  for (const name of LIMIT_NAMES) {
    const value = (given as Record<string, unknown>)[name];
    if (value === undefined) continue;
    if (typeof value !== "number" && value !== null) throw new HttpError(400, `${name} must be a number, or null for no limit`);
    limits[name] = value;
  }
  return limits;
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "too big");
    chunks.push(chunk as Buffer);
  }
  const content = Buffer.concat(chunks).toString("utf8");
  if (!content) return {};
  try {
    const data: unknown = JSON.parse(content);
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error();
    return data as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "send a JSON object");
  }
}

function flag(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new HttpError(400, `${name} must be true or false`);
  return value;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw new HttpError(400, `${name} must be text`);
  return value;
}

function isChoice(value: unknown): value is Choice {
  if (typeof value !== "object" || value === null) return false;
  const keys = Object.keys(value);
  const [key] = keys;
  return keys.length === 1 && (key === "library" || key === "repo") && typeof (value as Record<string, unknown>)[key] === "string";
}

function loopChoice(value: unknown): Choice {
  if (!isChoice(value)) throw new HttpError(400, 'loop must be { library: "<name>" } or { repo: "<name>" }');
  return value;
}

function roleMap(value: unknown): Record<string, Choice> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.values(value).every(isChoice)) {
    throw new HttpError(400, 'roles must map each role to { library: "<name>" } or { repo: "<name>" }');
  }
  return value as Record<string, Choice>;
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

function done(res: ServerResponse, result: Done, failed = 400): void {
  send(res, result.ok ? 200 : failed, result);
}

function made(res: ServerResponse, result: { ok: true; id: string } | { ok: false; errors: string[] }): void {
  send(res, result.ok ? 201 : 400, result);
}

async function serveFile(res: ServerResponse, dir: string, parts: string[]): Promise<void> {
  const root = path.resolve(dir);
  const file = path.resolve(root, ...(parts.length === 0 ? ["index.html"] : parts));
  if (!file.startsWith(root + path.sep)) throw new HttpError(404, "not found");
  let content: Buffer;
  try {
    content = await readFile(file);
  } catch {
    throw new HttpError(404, "not found");
  }
  // Vite names its built files by their content, so they never change.
  const cache = parts[0] === "assets" ? "public, max-age=31536000, immutable" : "no-cache";
  res.writeHead(200, { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": cache });
  res.end(content);
}

/**
 * Starts server-sent events: what `snapshot` gives, then each update. Listening starts
 * first, and updates wait until the snapshot is sent, so nothing falls between. `skip`
 * leaves out the ones the snapshot already has.
 */
function stream<S>(
  req: IncomingMessage,
  res: ServerResponse,
  listen: (listener: (update: Update) => void) => () => void,
  snapshot: () => Promise<S>,
  skip: (snapshot: S, update: Update) => boolean = () => false,
  extra: (update: Update) => Promise<unknown | undefined> = async () => undefined,
): void {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  // Now, so the page knows it's connected before the snapshot is ready.
  res.flushHeaders();
  const write = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  let waiting: Update[] | undefined = [];
  let taken: S | undefined;
  const handle = (update: Update) => {
    if (taken !== undefined && skip(taken, update)) return;
    write(update);
    void extra(update).then((more) => more !== undefined && write(more));
  };
  const stop = listen((update) => (waiting ? waiting.push(update) : handle(update)));
  void snapshot().then((value) => {
    taken = value;
    write({ type: "snapshot", ...value });
    for (const update of waiting ?? []) handle(update);
    waiting = undefined;
  });
  // Proxies and browsers drop a quiet stream.
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => {
    clearInterval(ping);
    stop();
  });
}

/** Events after which the goal's numbers have changed. */
const COUNTED = new Set(["agent_paused", "agent_finished", "goal_finished"]);

/** The goal as it is, then each update, and its stats again when they change. */
async function streamGoal(board: Board, id: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!(await board.goal(id))) throw new HttpError(404, "there's no such goal");
  stream<{ goal: GoalDetail | undefined }>(
    req,
    res,
    (listener) => board.listen(id, listener),
    async () => ({ goal: await board.goal(id) }),
    // An event the snapshot has, by its run and number.
    ({ goal }, update) => update.type === "event" && !!goal?.events.some((e) => e.runId === update.event.runId && e.seq === update.event.seq),
    async (update) => (update.type === "event" && COUNTED.has(update.event.type) ? await statsOf(board, id) : undefined),
  );
}

async function statsOf(board: Board, id: string) {
  const goal = await board.goal(id);
  return { type: "stats", stats: goal?.stats };
}

/** Every goal as it is, then each one that changes or goes. */
function streamAll(board: Board, req: IncomingMessage, res: ServerResponse): void {
  stream(
    req,
    res,
    (listener) => board.listen("*", (update) => update.type !== "event" && update.type !== "file" && listener(update)),
    async () => ({ goals: await board.goals() }),
  );
}
