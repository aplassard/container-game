// The HTTP API over a GameServer (docs/API.md), on node:http only.
//
// - `/api/*` is JSON, `Cache-Control: no-store`, Bearer-token authenticated (except
//   `/api/health`), no CORS headers (same origin only).
// - Everything else is the built web UI from a static directory, safe against path traversal (also
//   through symlinks), with an SPA fallback to index.html for extension-less paths.
// - Nothing logs a header, a body, a token or a query string; request lines are logged at debug
//   level with the path only.

import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import type { PlayerId } from "@container/engine";
import { type GameServer, ServerClosedError } from "./game-server.js";
import { type Logger, silentLogger } from "./log.js";

/** Request bodies above this are refused with 413. */
export const MAX_BODY_BYTES = 64 * 1024;
/** The longest long-poll wait a client may ask for. */
export const MAX_WAIT_MS = 25_000;
/** SSE comment lines keep idle connections open through proxies. */
export const SSE_HEARTBEAT_MS = 15_000;

export interface HttpOptions {
  /** Returns the current game server (it may be replaced, for example after a reopen). */
  game: () => GameServer;
  /** Directory of the built web UI; null or omitted serves no static files (404). */
  staticDir?: string | null;
  logger?: Logger;
  heartbeatMs?: number;
  /**
   * Called when a request finds the game closed or broken (ServerClosedError). The process uses
   * it to exit unless it is shutting down, so its supervisor restarts it (recovery = replay).
   */
  onUnavailable?: () => void;
}

const API_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

const STATIC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
    readonly headers: Record<string, string> = {},
  ) {
    super(String(status));
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...API_HEADERS,
    ...headers,
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

/** The request handler. */
export function createHandler(
  options: HttpOptions,
): (req: IncomingMessage, res: ServerResponse) => void {
  const log = options.logger ?? silentLogger;
  const staticRoot = options.staticDir ? resolve(options.staticDir) : null;
  const heartbeatMs = options.heartbeatMs ?? SSE_HEARTBEAT_MS;

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<number> => {
    // The raw request target, not a URL resolution ("//host/x" must stay a path).
    const target = req.url ?? "/";
    const q = target.indexOf("?");
    const path = q < 0 ? target : target.slice(0, q);
    const query = new URLSearchParams(q < 0 ? "" : target.slice(q + 1));
    if (!path.startsWith("/")) throw new HttpError(400, { error: "bad path" });
    if (path === "/api" || path.startsWith("/api/")) {
      return api(req, res, path, query);
    }
    return serveStatic(req, res, path);
  };

  async function api(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    query: URLSearchParams,
  ): Promise<number> {
    const method = req.method ?? "GET";
    const only = (allowed: string): void => {
      if (method !== allowed) {
        throw new HttpError(405, { error: "method not allowed" }, { Allow: allowed });
      }
    };
    if (path === "/api/health") {
      only("GET");
      if (!options.game().isOpen) {
        options.onUnavailable?.();
        sendJson(res, 503, { ok: false });
        return 503;
      }
      sendJson(res, 200, { ok: true });
      return 200;
    }
    const game = options.game();
    const seat = authenticate(game, req);
    if (path === "/api/state") {
      only("GET");
      sendJson(res, 200, game.stateFor(seat));
      return 200;
    }
    if (path === "/api/events") {
      only("GET");
      const after = intParam(query, "after", 0, Number.MAX_SAFE_INTEGER, 0);
      const waitMs = intParam(query, "waitMs", 0, MAX_WAIT_MS, 0);
      const abort = new AbortController();
      const onClose = (): void => abort.abort();
      res.on("close", onClose);
      try {
        const page = await game.waitForEvents(seat, after, waitMs, abort.signal);
        if (abort.signal.aborted) return 499;
        sendJson(res, 200, page);
        return 200;
      } finally {
        res.off("close", onClose);
      }
    }
    if (path === "/api/stream") {
      only("GET");
      const fromQuery = intParam(query, "after", 0, Number.MAX_SAFE_INTEGER, 0);
      const lastId = req.headers["last-event-id"];
      const fromHeader =
        typeof lastId === "string" && /^\d{1,15}$/.test(lastId) ? Number(lastId) : 0;
      stream(game, seat, Math.max(fromQuery, fromHeader), req, res);
      return 200;
    }
    const match = /^\/api\/decisions\/([^/]+)$/.exec(path);
    if (match) {
      only("POST");
      const raw = match[1] ?? "";
      const body = await readJsonBody(req);
      if (typeof body !== "object" || body === null || Array.isArray(body) || !("choice" in body)) {
        throw new HttpError(400, { error: 'the body must be a JSON object with a "choice"' });
      }
      // A non-numeric id names no decision: the same answer as any id that is not the caller's.
      const id = /^\d{1,15}$/.test(raw) ? Number(raw) : Number.NaN;
      const result = game.submit(seat, id, (body as { choice: unknown }).choice);
      const status = result.status === "not_owner" ? 403 : result.status === "rejected" ? 422 : 200;
      sendJson(res, status, result);
      return status;
    }
    throw new HttpError(404, { error: "not found" });
  }

  function stream(
    game: GameServer,
    seat: PlayerId,
    from: number,
    req: IncomingMessage,
    res: ServerResponse,
  ): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 2000\n\n");
    let after = from;
    let done = false;
    const flush = (): void => {
      if (done) return;
      if (!game.isOpen) {
        finish();
        return;
      }
      for (;;) {
        const page = game.eventsFor(seat, after);
        for (const event of page.events) {
          res.write(`id: ${event.seq}\nevent: game\ndata: ${JSON.stringify(event)}\n\n`);
        }
        if (page.events.length > 0) after = page.seq;
        if (!page.more) break;
      }
    };
    const unsubscribe = game.subscribe(seat, flush);
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), heartbeatMs);
    heartbeat.unref();
    const finish = (): void => {
      if (done) return;
      done = true;
      unsubscribe();
      clearInterval(heartbeat);
      res.end();
    };
    req.on("close", finish);
    flush();
  }

  async function serveStatic(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): Promise<number> {
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      throw new HttpError(405, { error: "method not allowed" }, { Allow: "GET, HEAD" });
    }
    if (!staticRoot) throw new HttpError(404, { error: "not found" });
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      throw new HttpError(400, { error: "bad path" });
    }
    if (decoded.includes("\0") || decoded.includes("\\")) {
      throw new HttpError(400, { error: "bad path" });
    }
    const root = await realpath(staticRoot).catch(() => null);
    if (!root) throw new HttpError(404, { error: "not found" });
    const inside = (p: string): boolean => p === root || p.startsWith(root + sep);
    const candidate = resolve(root, `.${decoded}`);
    if (!inside(candidate)) throw new HttpError(404, { error: "not found" });
    let file = await existingFile(candidate, inside);
    if (!file && extname(decoded) === "") {
      // SPA fallback: client-side routes get the app shell.
      file = await existingFile(join(root, "index.html"), inside);
    }
    if (!file) throw new HttpError(404, { error: "not found" });
    const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      ...STATIC_HEADERS,
      "Content-Type": type,
      "Content-Length": (await stat(file)).size,
      "Cache-Control": file.endsWith(".html") ? "no-cache" : "public, max-age=300",
    });
    if (method === "HEAD") {
      res.end();
      return 200;
    }
    await new Promise<void>((done, fail) => {
      const s = createReadStream(file);
      s.on("error", fail);
      s.on("end", done);
      s.pipe(res);
    });
    return 200;
  }

  return (req, res) => {
    const started = Date.now();
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    handle(req, res)
      .then((status) => {
        log.debug("request", { method: req.method ?? "", path, status, ms: Date.now() - started });
      })
      .catch((error: unknown) => {
        let status = 500;
        if (error instanceof HttpError) {
          status = error.status;
          if (!res.headersSent) sendJson(res, status, error.body, error.headers);
        } else if (error instanceof ServerClosedError) {
          status = 503;
          options.onUnavailable?.();
          if (!res.headersSent) sendJson(res, 503, { error: "the game server is restarting" });
        } else {
          log.error("request failed", { method: req.method ?? "", path, error: errorName(error) });
          if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
        }
        if (res.headersSent && !res.writableEnded) res.end();
        log.debug("request", { method: req.method ?? "", path, status, ms: Date.now() - started });
      });
  };
}

function authenticate(game: GameServer, req: IncomingMessage): PlayerId {
  const header = req.headers.authorization;
  const match = typeof header === "string" ? /^Bearer ([\x21-\x7e]+)$/i.exec(header) : null;
  const seat = match ? game.authenticate(match[1]) : null;
  if (seat === null) {
    throw new HttpError(401, { error: "unauthorized" }, { "WWW-Authenticate": "Bearer" });
  }
  return seat;
}

function intParam(
  query: URLSearchParams,
  name: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const raw = query.get(name);
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,16}$/.test(raw)) throw new HttpError(400, { error: `bad ${name}` });
  const n = Number(raw);
  if (n < min) throw new HttpError(400, { error: `bad ${name}` });
  return Math.min(n, max);
}

/** Reads a JSON body of at most MAX_BODY_BYTES, strictly (UTF-8, JSON.parse). */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const type = req.headers["content-type"] ?? "";
  if (!/^application\/json\s*(;\s*charset=utf-8\s*)?$/i.test(type)) {
    throw new HttpError(415, { error: "the body must be application/json" });
  }
  const declared = Number(req.headers["content-length"] ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError(413, { error: "body too large" }, { Connection: "close" });
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES)
      throw new HttpError(413, { error: "body too large" }, { Connection: "close" });
    chunks.push(buf);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new HttpError(400, { error: "the body is not UTF-8" });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, { error: "malformed JSON" });
  }
}

/** The path of an existing regular file inside the root (after resolving symlinks), or null. */
async function existingFile(
  candidate: string,
  inside: (p: string) => boolean,
): Promise<string | null> {
  try {
    const real = await realpath(candidate);
    if (!inside(real)) return null;
    const info = await stat(real);
    return info.isFile() ? real : null;
  } catch {
    return null;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Starts listening; resolves with the node server and the bound port. */
export async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  options: { port: number; host?: string },
): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  server.requestTimeout = 60_000;
  server.headersTimeout = 30_000;
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port, options.host ?? "127.0.0.1", () => {
      server.off("error", fail);
      done();
    });
  });
  return { server, port: (server.address() as AddressInfo).port };
}

/** Stops accepting, ends open streams and long-polls, and resolves once the server is closed. */
export function stop(server: Server): Promise<void> {
  return new Promise((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
}
