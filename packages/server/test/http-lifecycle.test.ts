// HTTP lifecycle: a broken or closed game makes health 503 and asks the process to exit (so the
// supervisor restarts it); streams and long-polls are cleaned up on disconnect and on stop; SSE
// replays a backlog of several pages; the long-poll wait is clamped; file modes; Bearer case.

import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Running, type StartOptions, start } from "../src/cli.js";
import { ManualClock } from "../src/clock.js";
import { EVENTS_PAGE_SIZE } from "../src/game-server.js";
import { MAX_WAIT_MS } from "../src/http.js";
import type { SeatState } from "../src/types.js";
import { assert, setup, tokenFor } from "./helpers.js";

const dirs: string[] = [];
const running: Running[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const auth = (seat: number) => ({ Authorization: `Bearer ${tokenFor(seat)}` });

async function boot(extra: Partial<StartOptions> = {}, agentMs = 600_000) {
  const dir = mkdtempSync(join(tmpdir(), "container-life-"));
  dirs.push(dir);
  const gamePath = join(dir, "game.json");
  writeFileSync(gamePath, JSON.stringify(setup({ deadlines: { agentMs } })));
  const r = await start({ gamePath, dbPath: join(dir, "g.sqlite"), port: 0, ...extra });
  running.push(r);
  return { r, base: `http://127.0.0.1:${r.port}`, dir };
}

async function firstDecision(base: string): Promise<number> {
  const st = (await (await fetch(`${base}/api/state`, { headers: auth(0) })).json()) as SeatState;
  const d = st.decisions[0];
  assert(d, "seat 0 opens the game");
  return d.id;
}

describe("an unusable game", () => {
  it("a failed COMMIT: the request is 500, health turns 503, and onFatal asks for an exit", async () => {
    let fail = false;
    const fatal: string[] = [];
    const { r, base } = await boot({
      onFatal: (reason) => fatal.push(reason),
      faults: {
        apply: (s) => {
          if (fail && s === "commit") throw new Error("disk I/O error");
        },
      },
    });
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    const id = await firstDecision(base);
    fail = true;
    const res = await fetch(`${base}/api/decisions/${id}`, {
      method: "POST",
      headers: { ...auth(0), "Content-Type": "application/json" },
      body: JSON.stringify({ choice: { kind: "endTurn" } }),
    });
    expect(res.status).toBe(500);
    expect(fatal).toEqual(["COMMIT failed"]);
    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({ ok: false });
    const state = await fetch(`${base}/api/state`, { headers: auth(0) });
    expect(state.status).toBe(503);
    expect(fatal.length).toBe(1);
    expect(r.game.isOpen).toBe(false);
  });

  it("a game closed under the server gives 503 and asks for an exit; a requested shutdown does not", async () => {
    const fatal: string[] = [];
    const { r, base } = await boot({ onFatal: (reason) => fatal.push(reason) });
    r.game.close();
    const res = await fetch(`${base}/api/state`, { headers: auth(0) });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "the game server is restarting" });
    expect((await fetch(`${base}/api/health`)).status).toBe(503);
    expect(fatal).toEqual(["the game is closed"]);

    const quiet: string[] = [];
    const second = await boot({ onFatal: (reason) => quiet.push(reason) });
    await second.r.close();
    expect(quiet).toEqual([]);
  });
});

describe("connections", () => {
  it("an SSE stream unsubscribes when the client goes away", async () => {
    const { r, base } = await boot();
    const ac = new AbortController();
    const res = await fetch(`${base}/api/stream`, { headers: auth(1), signal: ac.signal });
    const reader = res.body?.getReader();
    await reader?.read();
    expect(r.game.subscriberCount).toBe(1);
    ac.abort();
    for (let i = 0; i < 100 && r.game.subscriberCount > 0; i++) await sleep(10);
    expect(r.game.subscriberCount).toBe(0);
  });

  it("a long-poll unsubscribes when the client goes away", async () => {
    const { r, base } = await boot();
    const ac = new AbortController();
    const poll = fetch(`${base}/api/events?after=0&waitMs=25000`, {
      headers: auth(1),
      signal: ac.signal,
    }).catch(() => null);
    for (let i = 0; i < 100 && r.game.subscriberCount === 0; i++) await sleep(10);
    expect(r.game.subscriberCount).toBe(1);
    ac.abort();
    await poll;
    for (let i = 0; i < 100 && r.game.subscriberCount > 0; i++) await sleep(10);
    expect(r.game.subscriberCount).toBe(0);
  });

  it("stop() is prompt with open streams and long-polls", async () => {
    const { r, base } = await boot();
    const polls = Array.from({ length: 20 }, () =>
      fetch(`${base}/api/events?after=0&waitMs=25000`, { headers: auth(2) }).catch(() => null),
    );
    const stream = await fetch(`${base}/api/stream`, { headers: auth(2) });
    const reading = stream.body
      ?.getReader()
      .read()
      .catch(() => null);
    await reading;
    for (let i = 0; i < 200 && r.game.subscriberCount < 21; i++) await sleep(10);
    expect(r.game.subscriberCount).toBe(21);
    const t0 = Date.now();
    await r.close();
    expect(Date.now() - t0).toBeLessThan(2000);
    await Promise.all(polls);
  });
});

describe("events over HTTP with a manual clock", () => {
  it("SSE replays a backlog of more than one page", async () => {
    const clock = new ManualClock();
    const { r, base } = await boot({ clock }, 1000);
    // All seats silent: every turn times out; collect more than a page of events.
    while (r.game.eventsFor(0, 0).more === false) {
      const next = clock.nextAt();
      assert(next !== null, "a deadline is armed");
      clock.advanceTo(next);
    }
    const total = (() => {
      let after = 0;
      let n = 0;
      for (;;) {
        const page = r.game.eventsFor(0, after);
        n += page.events.length;
        after = page.seq;
        if (!page.more) return { n, last: after };
      }
    })();
    expect(total.n).toBeGreaterThan(EVENTS_PAGE_SIZE);
    const ac = new AbortController();
    const res = await fetch(`${base}/api/stream?after=0`, { headers: auth(0), signal: ac.signal });
    const reader = res.body?.getReader();
    assert(reader, "a body");
    let text = "";
    const ids: number[] = [];
    while (ids.at(-1) !== total.last) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
      const blocks = text.split("\n\n");
      text = blocks.pop() ?? "";
      for (const b of blocks) {
        const m = /^id: (\d+)$/m.exec(b);
        if (m) ids.push(Number(m[1]));
      }
    }
    ac.abort();
    expect(ids.length).toBe(total.n);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("a long-poll wait above the maximum is clamped to 25 s", async () => {
    const clock = new ManualClock();
    const { r, base } = await boot({ clock }, 600_000);
    const hw = r.game.stateFor(1).seq;
    let answered = false;
    const poll = fetch(`${base}/api/events?after=${hw}&waitMs=999999`, { headers: auth(1) }).then(
      async (x) => {
        answered = true;
        return (await x.json()) as { events: unknown[] };
      },
    );
    for (let i = 0; i < 100 && r.game.subscriberCount === 0; i++) await sleep(10);
    clock.advance(MAX_WAIT_MS - 1);
    await sleep(50);
    expect(answered).toBe(false);
    clock.advance(1);
    expect(await poll).toEqual({ events: [], seq: hw, more: false });
  });
});

describe("misc", () => {
  it("accepts the Bearer scheme in any case", async () => {
    const { base } = await boot();
    for (const scheme of ["Bearer", "bearer", "BEARER", "bEaReR"]) {
      const res = await fetch(`${base}/api/state`, {
        headers: { Authorization: `${scheme} ${tokenFor(0)}` },
      });
      expect(res.status).toBe(200);
    }
  });

  it("the database files are owner-only", async () => {
    const { dir } = await boot();
    for (const f of ["g.sqlite", "g.sqlite-wal"]) {
      let mode: number | null = null;
      try {
        mode = statSync(join(dir, f)).mode & 0o777;
      } catch {
        mode = null; // the WAL may not exist yet
      }
      if (mode !== null) expect(mode).toBe(0o600);
    }
  });
});
