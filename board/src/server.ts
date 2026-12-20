// The board's HTTP side: its page, the brand's files, a JSON API over Board, and
// server-sent events for what changes. Only for this machine: agents run commands
// with your permissions, so anything that can reach it can too.
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import type { Approval } from "@telos/engine";
import type { Board, Update } from "./board.ts";

export interface ServerOptions {
  /** The page's own files. Absolute. */
  publicDir: string;
  /** Served at /brand/: the logo, palette and motion. Absolute. */
  brandDir: string;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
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
      send(res, status, { error: err instanceof Error ? err.message : String(err) });
    });
  });
}

async function handle(board: Board, options: ServerOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  checkLocal(req);
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  const method = req.method ?? "GET";

  if (parts[0] !== "api") {
    if (method !== "GET") throw new HttpError(405, "only GET here");
    if (parts[0] === "brand") return serveFile(res, options.brandDir, parts.slice(1));
    return serveFile(res, options.publicDir, parts.length === 0 ? ["index.html"] : parts);
  }

  const [, collection, id, action] = parts;
  if (collection === "updates" && method === "GET") return streamAll(board, req, res);
  if (collection !== "goals") throw new HttpError(404, "no such API");

  if (id === undefined) {
    if (method === "GET") return send(res, 200, board.goals());
    if (method === "POST") {
      const { file } = await body<{ file?: unknown }>(req);
      if (typeof file !== "string") throw new HttpError(400, "give the goal file: { file }");
      const added = await board.add(file);
      return send(res, added.ok ? 201 : 400, added);
    }
    throw new HttpError(405, "GET or POST");
  }

  if (action === undefined && method === "GET") {
    const goal = board.goal(id);
    if (!goal) throw new HttpError(404, "there's no such goal");
    return send(res, 200, goal);
  }
  if (action === "updates" && method === "GET") return streamGoal(board, id, req, res);
  if (method !== "POST") throw new HttpError(405, "POST");

  switch (action) {
    case "run": {
      const done = await board.run(id);
      return send(res, done.ok ? 200 : 400, done);
    }
    case "stop":
      return answered(res, board.stop(id), "it isn't running");
    case "answer": {
      const { answer } = await body<{ answer?: unknown }>(req);
      if (typeof answer !== "string") throw new HttpError(400, "give the answer: { answer }");
      return answered(res, board.answer(id, answer), "it isn't waiting on a question");
    }
    case "approve": {
      const { approved, feedback } = await body<{ approved?: unknown; feedback?: unknown }>(req);
      if (typeof approved !== "boolean") throw new HttpError(400, "say whether it's approved: { approved, feedback }");
      if (!approved && (typeof feedback !== "string" || !feedback.trim())) throw new HttpError(400, "say what should change: { approved: false, feedback }");
      const approval: Approval = approved ? { approved: true } : { approved: false, feedback: feedback as string };
      return answered(res, board.approve(id, approval), "it isn't waiting on an approval");
    }
    default:
      throw new HttpError(404, "no such action");
  }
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

async function body<T>(req: IncomingMessage): Promise<Partial<T>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "too big");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error();
    return data as Partial<T>;
  } catch {
    throw new HttpError(400, "send a JSON object");
  }
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

function answered(res: ServerResponse, ok: boolean, otherwise: string): void {
  send(res, ok ? 200 : 409, ok ? { ok } : { ok, errors: [otherwise] });
}

async function serveFile(res: ServerResponse, dir: string, parts: string[]): Promise<void> {
  const file = path.resolve(dir, ...parts.map(decodeURIComponent));
  if (!file.startsWith(dir + path.sep)) throw new HttpError(404, "not found");
  let content: Buffer;
  try {
    content = await readFile(file);
  } catch {
    throw new HttpError(404, "not found");
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-cache" });
  res.end(content);
}

/** Starts server-sent events, and stops listening when the page goes. */
function stream(req: IncomingMessage, res: ServerResponse, listen: (send: (data: unknown) => void) => () => void): void {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  const stop = listen((data) => res.write(`data: ${JSON.stringify(data)}\n\n`));
  // Proxies and browsers drop a quiet stream.
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => {
    clearInterval(ping);
    stop();
  });
}

/** Events after which the goal's numbers have changed. */
const COUNTED = new Set(["agent_paused", "agent_finished", "goal_finished"]);

/**
 * The goal as it is, then each update, and its stats again when they change. Listening
 * starts first, so nothing falls between.
 */
function streamGoal(board: Board, id: string, req: IncomingMessage, res: ServerResponse): void {
  if (!board.goal(id)) throw new HttpError(404, "there's no such goal");
  stream(req, res, (write) => {
    const stop = board.listen(id, (update: Update) => {
      write(update);
      if (update.type === "event" && COUNTED.has(update.event.type)) write({ type: "stats", stats: board.goal(id)?.stats });
    });
    write({ type: "snapshot", goal: board.goal(id) });
    return stop;
  });
}

/** Every goal as it is, then each one whose status changes. */
function streamAll(board: Board, req: IncomingMessage, res: ServerResponse): void {
  stream(req, res, (write) => {
    const stop = board.listen("*", (update: Update) => update.type === "goal" && write(update));
    write({ type: "snapshot", goals: board.goals() });
    return stop;
  });
}
