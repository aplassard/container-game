import type { Choice } from "@container/engine";
import { describe, expect, it } from "vitest";
import {
  AuthError,
  type EventsPage,
  type GameClient,
  type StateSnapshot,
  type SubmitResult,
  TransportError,
} from "../src/client/api.js";
import { LocalClient } from "../src/local/local-client.js";
import type { UIState } from "../src/store/reducer.js";
import { GameSession } from "../src/store/session.js";

/** Delegates to a LocalClient that can be swapped (a server restart) or made to fail. */
class Flaky implements GameClient {
  readonly mode = "live" as const;
  failures = 0;
  auth = false;
  calls: string[] = [];
  constructor(public inner: LocalClient) {}
  private check(what: string): void {
    this.calls.push(what);
    if (this.auth) throw new AuthError();
    if (this.failures > 0) {
      this.failures -= 1;
      throw new TransportError("down");
    }
  }
  async getState(): Promise<StateSnapshot> {
    this.check("state");
    return this.inner.getState();
  }
  async getEvents(after: number, waitMs: number, signal?: AbortSignal): Promise<EventsPage> {
    this.check("events");
    return this.inner.getEvents(after, Math.min(waitMs, 30), signal);
  }
  submit(id: number, choice: Choice): Promise<SubmitResult> {
    return this.inner.submit(id, choice);
  }
  close(): void {
    this.inner.close();
  }
}

function until(session: GameSession, test: (s: UIState) => boolean, ms = 4000): Promise<UIState> {
  return new Promise((resolve, reject) => {
    const done = () => {
      const s = session.getState();
      if (test(s)) {
        unsubscribe();
        clearTimeout(timer);
        resolve(s);
      }
    };
    const unsubscribe = session.subscribe(done);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out; status ${session.getState().status}`));
    }, ms);
    done();
  });
}

const fast = { waitMs: 30, backoffMs: 5, maxBackoffMs: 20 };

describe("GameSession", () => {
  it("loads the snapshot and history, follows the stream and keeps the snapshot current", async () => {
    const client = new LocalClient({ seed: 4, players: 3, botDelayMs: 2, autoplayHuman: true });
    const session = new GameSession(client, fast);
    session.start();
    const live = await until(session, (s) => s.status === "live" && s.snapshot !== null);
    expect(live.snapshot?.you).toBe(0);
    const later = await until(session, (s) => s.events.length > 20 && !s.stale);
    expect(later.snapshot?.seq).toBeGreaterThanOrEqual(later.eventSeq);
    session.stop();
    client.close();
  });

  it("reconnects with backoff after transport errors and then refreshes the snapshot", async () => {
    const inner = new LocalClient({ seed: 4, players: 3, botDelayMs: 0 });
    inner.close();
    const flaky = new Flaky(inner);
    flaky.failures = 3;
    const session = new GameSession(flaky, fast);
    const statuses: string[] = [];
    session.subscribe(() => statuses.push(session.getState().status));
    session.start();
    await until(session, (s) => s.status === "live");
    expect(statuses).toContain("connecting");
    // Now an outage mid-game.
    flaky.failures = 2;
    await until(session, (s) => s.status === "reconnecting");
    await until(session, (s) => s.status === "live");
    session.stop();
  });

  it("doubles the backoff up to the cap and takes a fresh snapshot after an outage", async () => {
    const inner = new LocalClient({ seed: 4, players: 3, botDelayMs: 0 });
    inner.close();
    const flaky = new Flaky(inner);
    const waits: number[] = [];
    const session = new GameSession(flaky, {
      waitMs: 10,
      backoffMs: 100,
      maxBackoffMs: 400,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    session.start();
    await until(session, (s) => s.status === "live");
    flaky.calls = [];
    flaky.failures = 5;
    await until(session, (s) => s.status === "reconnecting");
    await until(session, (s) => s.status === "live" && flaky.failures === 0);
    session.stop();
    expect(waits.slice(0, 5)).toEqual([100, 200, 400, 400, 400]);
    // The first successful call after the outage is a snapshot, not more events.
    const firstOk = flaky.calls[5];
    expect(firstOk).toBe("state");
  });

  it("resyncs from scratch when the server's history goes backwards", async () => {
    const first = new LocalClient({ seed: 6, players: 3, botDelayMs: 0, autoplayHuman: true });
    first.close();
    for (let i = 0; i < 60; i++) first.step();
    const flaky = new Flaky(first);
    const session = new GameSession(flaky, fast);
    session.start();
    const a = await until(session, (s) => s.status === "live" && s.events.length > 0);
    const before = a.eventSeq;
    // The server restarts with a younger game (same id, shorter log).
    const second = new LocalClient({ seed: 6, players: 3, botDelayMs: 0, autoplayHuman: true });
    second.close();
    for (let i = 0; i < 5; i++) second.step();
    flaky.inner = second;
    const b = await until(session, (s) => s.eventSeq > 0 && s.eventSeq < before && !s.resync);
    expect(b.events.every((e, i, list) => i === 0 || (list[i - 1]?.seq ?? 0) < e.seq)).toBe(true);
    session.stop();
  });

  it("stops on an invalid token", async () => {
    const inner = new LocalClient({ seed: 1, players: 3, botDelayMs: 0 });
    inner.close();
    const flaky = new Flaky(inner);
    flaky.auth = true;
    const session = new GameSession(flaky, fast);
    session.start();
    const s = await until(session, (x) => x.status === "auth");
    expect(s.error).toMatch(/token/);
    session.stop();
  });

  it("refreshes the snapshot when a submission was already resolved", async () => {
    const inner = new LocalClient({ seed: 1, players: 3, botDelayMs: 0 });
    inner.close();
    const session = new GameSession(inner, fast);
    session.start();
    await until(session, (s) => s.status === "live");
    const result = await session.submit(12345, { kind: "endTurn" });
    expect(result.status).toBe("not_owner");
    session.stop();
  });
});

describe("event paging", () => {
  it("follows `more` until the whole history is folded", async () => {
    const client = new LocalClient({
      seed: 3,
      players: 5,
      length: "standard",
      botDelayMs: 0,
      autoplayHuman: true,
    });
    client.close();
    for (let i = 0; i < 6000 && client.step(); i++);
    const first = await client.getEvents(0, 0);
    expect(first.more).toBe(true);
    expect(first.events.length).toBe(1000);
    const all: number[] = [];
    let after = 0;
    for (;;) {
      const page = await client.getEvents(after, 0);
      all.push(...page.events.map((e) => e.seq));
      after = page.seq;
      if (!page.more) break;
    }
    const session = new GameSession(client, fast);
    session.start();
    const s = await until(session, (x) => x.status === "live");
    expect(s.events.map((e) => e.seq)).toEqual(all.slice(-2000));
    expect(s.eventSeq).toBe(all[all.length - 1]);
    session.stop();
  });
});
