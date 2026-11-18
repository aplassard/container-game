// Black-box tests of the HTTP API against a real listening server on an ephemeral port
// (docs/API.md): auth, status codes, check order over the wire, long-poll, SSE, per-seat
// visibility, body limits, static serving and path traversal, a whole game played by three HTTP
// clients, and a server restart in the middle of a game.

import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Choice, Scores } from "@container/engine";
import { afterEach, describe, expect, it } from "vitest";
import { chooseFor, Rng, type Seat } from "../../engine/test/driver.js";
import { type Running, start } from "../src/cli.js";
import { resolutionLogOf } from "../src/game-server.js";
import { createLogger } from "../src/log.js";
import type { EventsPage, SeatState, ServedEvent, SubmitResult } from "../src/types.js";
import { assert, SECRET_SEED, setup, tokenFor } from "./helpers.js";

const dirs: string[] = [];
const running: Running[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Fixture {
  dir: string;
  gamePath: string;
  dbPath: string;
  staticDir: string;
  server: Running;
  base: string;
}

async function boot(
  options: { agentMs?: number; port?: number; dir?: string; seed?: number } = {},
): Promise<Fixture> {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "container-http-"));
  if (!options.dir) dirs.push(dir);
  const gamePath = join(dir, "game.json");
  const dbPath = join(dir, "game.sqlite");
  const staticDir = join(dir, "web");
  if (!existsSync(gamePath)) {
    const s = setup({
      seed: options.seed ?? SECRET_SEED,
      // A short bid window: sealed rounds close at a fixed time (R-AUC-7), on the real clock.
      deadlines: { agentMs: options.agentMs ?? 600_000, bidWindowMs: 400 },
    });
    writeFileSync(gamePath, JSON.stringify(s));
    mkdirSync(join(staticDir, "assets"), { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>app</title>");
    writeFileSync(join(staticDir, "assets", "app.js"), "console.log(1)");
    writeFileSync(join(dir, "secret.txt"), "top secret");
    symlinkSync(join(dir, "secret.txt"), join(staticDir, "link.txt"));
  }
  const server = await start({ gamePath, dbPath, port: options.port ?? 0, staticDir });
  running.push(server);
  return { dir, gamePath, dbPath, staticDir, server, base: `http://127.0.0.1:${server.port}` };
}

const auth = (seat: number) => ({ Authorization: `Bearer ${tokenFor(seat)}` });

async function getJson<T>(
  f: Fixture,
  path: string,
  seat: number,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${f.base}${path}`, { headers: auth(seat) });
  return { status: res.status, body: (await res.json()) as T };
}

async function post(
  f: Fixture,
  seat: number,
  id: number | string,
  choice: unknown,
): Promise<{ status: number; body: SubmitResult }> {
  const res = await fetch(`${f.base}/api/decisions/${id}`, {
    method: "POST",
    headers: { ...auth(seat), "Content-Type": "application/json" },
    body: JSON.stringify({ choice }),
  });
  return { status: res.status, body: (await res.json()) as SubmitResult };
}

/** A raw request, without fetch's URL normalisation (for traversal tests). */
function raw(
  port: number,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((done, fail) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: init.method ?? "GET", headers: init.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          done({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        );
        res.on("error", fail);
      },
    );
    req.on("error", fail);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

async function state(f: Fixture, seat: number): Promise<SeatState> {
  return (await getJson<SeatState>(f, "/api/state", seat)).body;
}

/** The seat that opens the game (seat 0 with the default seed) and its decision id. */
async function opener(f: Fixture): Promise<{ seat: number; id: number }> {
  for (const seat of [0, 1, 2]) {
    const d = (await state(f, seat)).decisions[0];
    if (d) return { seat, id: d.id };
  }
  throw new Error("no open decision");
}

describe("auth and headers", () => {
  it("health needs no token; everything else under /api needs a valid Bearer token", async () => {
    const f = await boot();
    const health = await fetch(`${f.base}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    for (const path of ["/api/state", "/api/events", "/api/stream", "/api/nothing"]) {
      for (const headers of [
        {},
        { Authorization: "Bearer wrong-token-wrong-token" },
        { Authorization: `Basic ${tokenFor(0)}` },
        { Authorization: `Bearer  ${tokenFor(0)}` },
      ]) {
        const res = await raw(f.server.port, path, { headers });
        expect(res.status).toBe(401);
        expect(res.headers["www-authenticate"]).toBe("Bearer");
        expect(JSON.parse(res.body)).toEqual({ error: "unauthorized" });
      }
    }
    const res = await raw(f.server.port, "/api/decisions/1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"choice":{"kind":"endTurn"}}',
    });
    expect(res.status).toBe(401);
  });

  it("serves no-store JSON, no CORS headers, and refuses other methods", async () => {
    const f = await boot();
    const res = await raw(f.server.port, "/api/state", {
      headers: { ...auth(0), Origin: "http://evil.example" },
    });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    const options = await raw(f.server.port, "/api/state", {
      method: "OPTIONS",
      headers: { Origin: "http://evil.example", "Access-Control-Request-Method": "POST" },
    });
    expect([401, 405]).toContain(options.status);
    expect(options.headers["access-control-allow-origin"]).toBeUndefined();
    expect(
      (await raw(f.server.port, "/api/state", { method: "POST", headers: auth(0) })).status,
    ).toBe(405);
    expect((await raw(f.server.port, "/api/decisions/1", { headers: auth(0) })).status).toBe(405);
    expect((await raw(f.server.port, "/api/health", { method: "DELETE" })).status).toBe(405);
    expect((await raw(f.server.port, "/api/unknown", { headers: auth(0) })).status).toBe(404);
  });

  it("binds to 127.0.0.1 by default", async () => {
    const f = await boot();
    const address = f.server.http.address();
    assert(address && typeof address === "object", "a TCP address");
    expect(address.address).toBe("127.0.0.1");
  });
});

describe("POST /api/decisions/:id", () => {
  it("not_owner 403 (identical for unknown, malformed and other seats' ids), rejected 422, accepted, already_resolved", async () => {
    const f = await boot();
    const { seat, id } = await opener(f);
    const other = (seat + 1) % 3;
    const forged = await post(f, other, id, { kind: "endTurn" });
    const unknown = await post(f, other, 987_654, { kind: "endTurn" });
    const malformed = await post(f, other, "abc", { kind: "endTurn" });
    const huge = await post(f, other, "99999999999999999999", { kind: "endTurn" });
    for (const r of [forged, unknown, malformed, huge]) {
      expect(r).toEqual({ status: 403, body: { status: "not_owner" } });
    }
    const rejected = await post(f, seat, id, { kind: "takeLoan", count: 5 });
    expect(rejected.status).toBe(422);
    expect(rejected.body.status).toBe("rejected");
    expect((await state(f, seat)).decisions[0]?.id).toBe(id);
    const accepted = await post(f, seat, id, { kind: "endTurn" });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ status: "accepted", seq: (await state(f, seat)).seq });
    for (const again of [{ kind: "endTurn" }, { kind: "takeLoan", count: 5 }]) {
      expect(await post(f, seat, id, again)).toEqual({
        status: 200,
        body: {
          status: "already_resolved",
          resolution: { choice: { kind: "endTurn" }, by: "player" },
        },
      });
    }
    expect(await post(f, other, id, { kind: "endTurn" })).toEqual({
      status: 403,
      body: { status: "not_owner" },
    });
  });

  it("400 for malformed JSON or a missing choice, 415 for another content type, 413 above 64 KiB", async () => {
    const f = await boot();
    const { seat, id } = await opener(f);
    const send = (body: string | Buffer, type = "application/json") =>
      raw(f.server.port, `/api/decisions/${id}`, {
        method: "POST",
        headers: { ...auth(seat), "Content-Type": type },
        body,
      });
    for (const body of ["{", "", "{'choice':1}", '{"choice":1,}', "NaN", '{"choice":1} x']) {
      const r = await send(body);
      expect(r.status).toBe(400);
      expect(JSON.parse(r.body)).toEqual({ error: "malformed JSON" });
    }
    for (const body of ["[]", "null", "1", '{"choise":{}}'])
      expect((await send(body)).status).toBe(400);
    expect((await send(Buffer.from([0x7b, 0xff, 0x7d]))).status).toBe(400);
    expect((await send('{"choice":{"kind":"endTurn"}}', "text/plain")).status).toBe(415);
    const big = JSON.stringify({ choice: { kind: "endTurn", pad: "x".repeat(70 * 1024) } });
    const tooBig = await send(big);
    expect(tooBig.status).toBe(413);
    // Nothing was applied by any of them.
    expect((await state(f, seat)).decisions[0]?.id).toBe(id);
    expect(
      (await send('{"choice":{"kind":"endTurn"}}', "application/json; charset=utf-8")).status,
    ).toBe(200);
  });
});

describe("events", () => {
  it("long-poll returns at once when there is news, wakes on a submission, and times out empty", async () => {
    const f = await boot();
    const { seat, id } = await opener(f);
    const watcher = (seat + 2) % 3;
    const hw = (await state(f, watcher)).seq;
    const t0 = Date.now();
    const empty = await getJson<EventsPage>(f, `/api/events?after=${hw}&waitMs=200`, watcher);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(150);
    expect(empty.body).toEqual({ events: [], seq: hw, more: false });
    const waiting = getJson<EventsPage>(f, `/api/events?after=${hw}&waitMs=20000`, watcher);
    await new Promise((r) => setTimeout(r, 50));
    await post(f, seat, id, { kind: "endTurn" });
    const woke = await waiting;
    expect(woke.body.events.map((e) => e.type)).toContain("turnEnded");
    expect(woke.body.seq).toBe(woke.body.events.at(-1)?.seq);
    const atOnce = await getJson<EventsPage>(f, `/api/events?after=0&waitMs=20000`, watcher);
    expect(atOnce.body.events.length).toBeGreaterThan(0);
    for (const bad of ["after=-1", "after=x", "waitMs=1.5", "waitMs=-3"]) {
      expect((await getJson(f, `/api/events?${bad}`, watcher)).status).toBe(400);
    }
    // waitMs above the maximum is capped, not refused.
    expect((await getJson(f, `/api/events?after=0&waitMs=999999`, watcher)).status).toBe(200);
  });

  it("SSE delivers events as they commit and resumes from after / Last-Event-ID", async () => {
    const f = await boot();
    const { seat, id } = await opener(f);
    await post(f, seat, id, { kind: "endTurn" });
    const first = (await getJson<EventsPage>(f, "/api/events?after=0", 0)).body.events;
    const cut = first[0]?.seq ?? 0;

    const read = async (url: string, headers: Record<string, string>, want: number) => {
      const controller = new AbortController();
      const res = await fetch(url, { headers, signal: controller.signal });
      expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const reader = res.body?.getReader();
      assert(reader, "a body");
      const got: ServedEvent[] = [];
      let buf = "";
      while (got.length < want) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += new TextDecoder().decode(value);
        let i = buf.indexOf("\n\n");
        while (i >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = block.split("\n").find((l) => l.startsWith("data: "));
          const idLine = block.split("\n").find((l) => l.startsWith("id: "));
          if (data) {
            const event = JSON.parse(data.slice(6)) as ServedEvent;
            expect(idLine).toBe(`id: ${event.seq}`);
            got.push(event);
          }
          i = buf.indexOf("\n\n");
        }
      }
      controller.abort();
      return got;
    };

    const resumed = await read(`${f.base}/api/stream?after=${cut}`, auth(0), first.length - 1);
    expect(resumed.map((e) => e.seq)).toEqual(first.slice(1).map((e) => e.seq));
    const byHeader = await read(
      `${f.base}/api/stream`,
      { ...auth(0), "Last-Event-ID": String(cut) },
      first.length - 1,
    );
    expect(byHeader.map((e) => e.seq)).toEqual(first.slice(1).map((e) => e.seq));

    // Live delivery: a stream opened now receives the next submission's events.
    const next = (await state(f, (seat + 1) % 3)).decisions[0];
    assert(next, "the next player has a decision");
    const hw = (await state(f, 0)).seq;
    const live = read(`${f.base}/api/stream?after=${hw}`, auth(0), 1);
    await new Promise((r) => setTimeout(r, 50));
    await post(f, (seat + 1) % 3, next.id, { kind: "endTurn" });
    const got = await live;
    expect(got[0]?.seq).toBeGreaterThan(hw);
  });
});

describe("per-seat visibility over the wire", () => {
  it("a sealed bid's amount reaches only its bidder until the reveal", async () => {
    const f = await boot();
    const rng = new Rng(3);
    // Play from the API until a delivery auction opens.
    for (let i = 0; i < 2000; i++) {
      const states = await Promise.all([0, 1, 2].map((s) => state(f, s)));
      const bidders = states.filter((s) => s.decisions.some((d) => d.kind === "deliveryBid"));
      if (bidders.length > 0) {
        const bidder = bidders[0];
        assert(bidder, "a bidder");
        const d = bidder.decisions.find((x) => x.kind === "deliveryBid");
        assert(d, "a bid decision");
        const before = await Promise.all([0, 1, 2].map((s) => state(f, s)));
        assert(bidders.length === 2, "two bidders: the first bid leaves the round open");
        const amount = Math.min(bidder.view.you.cash, 3);
        expect((await post(f, bidder.you, d.id, { kind: "deliveryBid", amount })).body.status).toBe(
          "accepted",
        );
        for (const s of [0, 1, 2]) {
          const events = (
            await getJson<EventsPage>(f, `/api/events?after=${before[s]?.seq ?? 0}`, s)
          ).body.events;
          const escrow = events.filter((e) => e.type === "bidEscrowed");
          expect(escrow.length).toBe(s === bidder.you ? 1 : 0);
          if (s !== bidder.you) {
            // Not even that it has bid (R-AUC-7): the other seats' state is byte for byte the
            // same, their seq included, and they have no new event.
            expect(events).toEqual([]);
            const after = await state(f, s);
            expect(JSON.stringify(after)).toBe(JSON.stringify(before[s]));
            const view = after.view.delivery?.bidders.find((b) => b.player === bidder.you);
            expect(view).toMatchObject({ hasBid: null, bid: null });
          }
        }
        return;
      }
      const mover = states.find((s) => s.decisions.length > 0);
      assert(mover, "someone can move");
      const d = mover.decisions[0];
      assert(d, "a decision");
      const me = mover.view.players[mover.you];
      assert(me, "own board");
      const seat: Seat = {
        me,
        borrower: false,
        gameEndTriggered: mover.view.turn.gameEndTriggered,
      };
      await post(f, mover.you, d.id, chooseFor(d, seat, rng));
    }
    throw new Error("no delivery auction");
  });
});

describe("static files", () => {
  it("serves the UI, falls back to index.html for app routes, and never leaves the directory", async () => {
    const f = await boot();
    const port = f.server.port;
    const index = await raw(port, "/");
    expect(index.status).toBe(200);
    expect(index.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(index.body).toContain("<title>app</title>");
    expect(index.headers["x-content-type-options"]).toBe("nosniff");
    expect(index.headers["content-security-policy"]).toContain("default-src 'self'");
    const js = await raw(port, "/assets/app.js");
    expect(js.status).toBe(200);
    expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect((await raw(port, "/game/42")).body).toContain("<title>app</title>");
    expect((await raw(port, "/assets/missing.js")).status).toBe(404);
    expect((await raw(port, "/", { method: "HEAD" })).body).toBe("");
    expect((await raw(port, "/", { method: "POST" })).status).toBe(405);
    for (const path of [
      "/../secret.txt",
      "/assets/../../secret.txt",
      "/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "/%2e%2e%2fsecret.txt",
      "/assets/%2e%2e/%2e%2e/game.json",
      "/..%5csecret.txt",
      "/link.txt",
      "/%00",
      "/%E0%A4%A",
      "//etc/passwd",
    ]) {
      const r = await raw(port, path);
      // 400 / 404, or the app shell for an extension-less path that stays inside the directory.
      if (r.status === 200) expect(r.body).toContain("<title>app</title>");
      else expect([400, 404]).toContain(r.status);
      expect(r.body).not.toContain("top secret");
      expect(r.body).not.toContain("seed");
    }
  });

  it("serves nothing without a static directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "container-http-"));
    dirs.push(dir);
    writeFileSync(join(dir, "game.json"), JSON.stringify(setup()));
    const r = await start({
      gamePath: join(dir, "game.json"),
      dbPath: join(dir, "g.sqlite"),
      port: 0,
    });
    running.push(r);
    expect((await raw(r.port, "/")).status).toBe(404);
  });
});

/** One HTTP client playing its seat from the API only; retries across server restarts. */
async function client(
  base: () => string,
  seat: number,
  rng: Rng,
  observed: string[],
  stats: { accepted: number; resolved: number },
): Promise<Scores> {
  let last: { id: number; choice: Choice } | null = null;
  const retry = async <T>(fn: () => Promise<T>): Promise<T> => {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (error) {
        if (i > 400) throw error;
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  };
  const call = async (
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: unknown }> =>
    retry(async () => {
      const res = await fetch(`${base()}${path}`, {
        ...init,
        headers: { ...auth(seat), ...init?.headers },
      });
      if (res.status === 503) throw new Error("restarting");
      const text = await res.text();
      observed.push(text);
      return { status: res.status, body: JSON.parse(text) as unknown };
    });
  const submit = async (id: number, choice: Choice): Promise<SubmitResult> => {
    const r = await call(`/api/decisions/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ choice }),
    });
    return r.body as SubmitResult;
  };
  for (;;) {
    // After a restart (or any doubt) the client first resubmits its last submission.
    if (last) {
      const again = await submit(last.id, last.choice);
      expect(again.status).toBe("already_resolved");
      last = null;
    }
    const st = (await call("/api/state")).body as SeatState;
    if (st.phase === "finished") {
      assert(st.scores, "scores once finished");
      return st.scores;
    }
    const d = st.decisions[0];
    if (!d) {
      await call(`/api/events?after=${st.seq}&waitMs=2000`);
      continue;
    }
    const me = st.view.players[seat];
    assert(me, "own board");
    const choice = chooseFor(
      d,
      { me, borrower: seat === 1, gameEndTriggered: st.view.turn.gameEndTriggered },
      rng,
    );
    last = { id: d.id, choice };
    const result = await submit(d.id, choice);
    if (result.status === "accepted") stats.accepted += 1;
    else if (result.status === "already_resolved") stats.resolved += 1;
    else throw new Error(`unexpected ${JSON.stringify(result)}`);
  }
}

describe("whole games over HTTP", () => {
  it("three HTTP clients play a game to the end with scores, the seed never on the wire", async () => {
    const f = await boot();
    const observed: string[] = [];
    const stats = { accepted: 0, resolved: 0 };
    const scores = await Promise.all(
      [0, 1, 2].map((seat) => client(() => f.base, seat, new Rng(seat + 1), observed, stats)),
    );
    expect(scores[0]?.ranking.length).toBe(3);
    expect(scores[1]).toEqual(scores[0]);
    expect(f.server.game.phase).toBe("finished");
    const log = resolutionLogOf(f.server.game);
    expect(new Set(log.map((r) => r.decisionId)).size).toBe(log.length);
    // Every resolution was a client's, but the sealed rounds' fixed closes (and any bid that
    // missed its window).
    const server = log.filter((r) => r.by === "timeout");
    expect(server.filter((r) => r.choice.kind === "roundClose").length).toBeGreaterThan(0);
    expect(
      server.every((r) => ["roundClose", "deliveryBid", "runoffBid"].includes(r.choice.kind)),
    ).toBe(true);
    expect(stats.accepted).toBe(log.length - server.length);
    const wire = observed.join("\n");
    expect(wire).not.toMatch(new RegExp(`\\b${SECRET_SEED}\\b`));
    expect(wire).not.toMatch(/"seed"|"prng"/);
    for (const s of [0, 1, 2]) expect(wire).not.toContain(tokenFor(s));
  });

  it("a server restart mid-game (same database and port): clients retry, nothing is duplicated, the game finishes", async () => {
    const f = await boot();
    let current = f.server;
    const port = current.port;
    const base = () => `http://127.0.0.1:${port}`;
    const observed: string[] = [];
    const stats = { accepted: 0, resolved: 0 };
    const game = Promise.all(
      [0, 1, 2].map((seat) => client(base, seat, new Rng(seat + 7), observed, stats)),
    );
    let restarts = 0;
    for (const at of [15, 40, 70]) {
      while (
        current.game.isOpen &&
        current.game.phase !== "finished" &&
        resolutionLogOf(current.game).length < at
      ) {
        await new Promise((r) => setTimeout(r, 2));
      }
      if (current.game.phase === "finished") break;
      await current.close();
      restarts += 1;
      await new Promise((r) => setTimeout(r, 30));
      current = await start({
        gamePath: f.gamePath,
        dbPath: f.dbPath,
        port,
        staticDir: f.staticDir,
      });
      running.push(current);
    }
    const scores = await game;
    expect(restarts).toBeGreaterThanOrEqual(2);
    expect(scores[0]?.winners.length).toBeGreaterThan(0);
    const log = resolutionLogOf(current.game);
    expect(new Set(log.map((r) => r.decisionId)).size).toBe(log.length);
    const server = log.filter((r) => r.by === "timeout");
    expect(
      server.every((r) => ["roundClose", "deliveryBid", "runoffBid"].includes(r.choice.kind)),
    ).toBe(true);
    expect(stats.accepted + stats.resolved).toBe(log.length - server.length);
  });
});

describe("process start", () => {
  it("refuses a game file that does not match the database, naming fields but not values", async () => {
    const f = await boot();
    await f.server.close();
    const s = setup({ seed: SECRET_SEED + 1 });
    const seat2 = s.seats[2];
    assert(seat2, "seat 2");
    seat2.token = "a-completely-different-token";
    writeFileSync(f.gamePath, JSON.stringify(s));
    const error = await start({ gamePath: f.gamePath, dbPath: f.dbPath, port: 0 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(error)).toContain("config.seed");
    expect(String(error)).toContain("seats[2].token");
    expect(String(error)).not.toContain(String(SECRET_SEED));
    expect(String(error)).not.toContain("a-completely-different-token");
  });

  it("logs no token or seed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "container-http-"));
    dirs.push(dir);
    const s = setup();
    writeFileSync(join(dir, "game.json"), JSON.stringify(s));
    const lines: string[] = [];
    const r = await start({
      gamePath: join(dir, "game.json"),
      dbPath: join(dir, "g.sqlite"),
      port: 0,
      logger: createLogger({ level: "debug", write: (l) => lines.push(l) }),
    });
    running.push(r);
    const base = `http://127.0.0.1:${r.port}`;
    await fetch(`${base}/api/state?token=${tokenFor(0)}`, { headers: auth(0) });
    await fetch(`${base}/api/state`, { headers: { Authorization: `Bearer ${tokenFor(1)}x` } });
    await r.close();
    const all = lines.join("\n");
    expect(lines.length).toBeGreaterThan(3);
    for (const seat of [0, 1, 2]) expect(all).not.toContain(tokenFor(seat));
    expect(all).not.toContain(String(SECRET_SEED));
  });
});
