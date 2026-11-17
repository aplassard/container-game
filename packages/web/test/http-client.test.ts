// HttpClient against a tiny in-test stub of the server API (docs/API.md): a fetch function that
// routes requests the way the server does, and records what it was sent.

import { describe, expect, it } from "vitest";
import { AuthError, TransportError } from "../src/client/api.js";
import { HttpClient } from "../src/client/http.js";
import { takeToken } from "../src/client/token.js";
import { LocalClient } from "../src/local/local-client.js";

interface Seen {
  url: string;
  method: string;
  auth: string | null;
  body: string | null;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A stub server for one seat token; decisions: 7 open, 8 resolved, 9 belongs to someone else. */
function stubServer(token: string) {
  const seen: Seen[] = [];
  const demo = new LocalClient({ seed: 11, players: 3, botDelayMs: 0, autoplayHuman: true });
  demo.close();
  for (let i = 0; i < 30; i++) demo.step();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "http://stub.test");
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : null;
    seen.push({
      url: url.pathname + url.search,
      method: init?.method ?? "GET",
      auth: headers.get("Authorization"),
      body,
    });
    if (headers.get("Authorization") !== `Bearer ${token}`)
      return json(401, { error: "unauthorized" });
    if (url.pathname === "/api/state") return json(200, await demo.getState());
    if (url.pathname === "/api/events") {
      const after = Number(url.searchParams.get("after"));
      return json(200, await demo.getEvents(after, 0));
    }
    const m = /^\/api\/decisions\/(\d+)$/.exec(url.pathname);
    if (m && init?.method === "POST") {
      const id = Number(m[1]);
      if (body === "{") return json(400, { error: "bad json" });
      if (id === 7) {
        const choice = (JSON.parse(body ?? "{}") as { choice: { kind: string } }).choice;
        return choice.kind === "endTurn"
          ? json(200, { status: "accepted", seq: 42 })
          : json(422, { status: "rejected", reason: "you cannot do that now" });
      }
      if (id === 8) {
        return json(200, {
          status: "already_resolved",
          resolution: { choice: { kind: "endTurn" }, by: "timeout" },
        });
      }
      return json(403, { status: "not_owner" });
    }
    if (url.pathname === "/api/boom") return json(500, {});
    return json(404, {});
  };
  return { fetchImpl, seen };
}

describe("HttpClient", () => {
  it("sends the bearer token and reads the state", async () => {
    const { fetchImpl, seen } = stubServer("tok-a");
    const client = new HttpClient({ token: "tok-a", fetch: fetchImpl });
    const state = await client.getState();
    expect(state.you).toBe(0);
    expect(state.view.you.player).toBe(0);
    expect(seen[0]).toMatchObject({ url: "/api/state", auth: "Bearer tok-a" });
  });

  it("long-polls events with after and a clamped waitMs", async () => {
    const { fetchImpl, seen } = stubServer("t");
    const client = new HttpClient({ token: "t", fetch: fetchImpl });
    const pageA = await client.getEvents(0, 60_000);
    expect(pageA.events.length).toBeGreaterThan(0);
    expect(seen[0]?.url).toBe("/api/events?after=0&waitMs=25000");
    const last = pageA.events[pageA.events.length - 1]?.seq ?? 0;
    const pageB = await client.getEvents(last, -5);
    expect(pageB.events).toEqual([]);
    expect(seen[1]?.url).toBe(`/api/events?after=${last}&waitMs=0`);
  });

  it("maps every decision reply", async () => {
    const { fetchImpl, seen } = stubServer("t");
    const client = new HttpClient({ token: "t", fetch: fetchImpl });
    expect(await client.submit(7, { kind: "endTurn" })).toEqual({ status: "accepted", seq: 42 });
    expect(seen[0]).toMatchObject({
      url: "/api/decisions/7",
      method: "POST",
      body: JSON.stringify({ choice: { kind: "endTurn" } }),
    });
    expect(await client.submit(7, { kind: "takeLoan", count: 1 })).toEqual({
      status: "rejected",
      reason: "you cannot do that now",
    });
    expect(await client.submit(8, { kind: "endTurn" })).toEqual({
      status: "already_resolved",
      resolution: { choice: { kind: "endTurn" }, by: "timeout" },
    });
    expect(await client.submit(9, { kind: "endTurn" })).toEqual({ status: "not_owner" });
  });

  it("throws AuthError on 401 and TransportError when the server is unreachable or failing", async () => {
    const { fetchImpl } = stubServer("right");
    await expect(
      new HttpClient({ token: "wrong", fetch: fetchImpl }).getState(),
    ).rejects.toBeInstanceOf(AuthError);
    const down: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(new HttpClient({ token: "x", fetch: down }).getState()).rejects.toBeInstanceOf(
      TransportError,
    );
    expect(
      await new HttpClient({ token: "x", fetch: down, submitRetryMs: [0, 0] }).submit(1, {
        kind: "endTurn",
      }),
    ).toEqual({
      status: "error",
      message: "Cannot reach the game server.",
      unconfirmed: true,
    });
    const failing: typeof fetch = async () => json(503, {});
    await expect(
      new HttpClient({ token: "x", fetch: failing }).getEvents(0, 0),
    ).rejects.toBeInstanceOf(TransportError);
  });

  it("re-sends a decision after a connection reset or a 503 while the server restarts", async () => {
    let calls = 0;
    const flaky: typeof fetch = async () => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed: ECONNRESET");
      if (calls === 2) return json(503, { error: "restarting" });
      if (calls === 3) throw new TypeError("fetch failed: ECONNREFUSED");
      return json(200, { status: "accepted", seq: 9 });
    };
    const client = new HttpClient({ token: "x", fetch: flaky, submitRetryMs: [0, 0, 0, 0] });
    expect(await client.submit(4, { kind: "endTurn" })).toEqual({ status: "accepted", seq: 9 });
    expect(calls).toBe(4);
  });

  it("turns a refused token and malformed-request answers on submit into results", async () => {
    const answer =
      (status: number): typeof fetch =>
      async () =>
        json(status, { error: "x" });
    const submit = (status: number) =>
      new HttpClient({ token: "t", fetch: answer(status), submitRetryMs: [] }).submit(1, {
        kind: "endTurn",
      });
    expect(await submit(401)).toEqual({ status: "auth" });
    for (const status of [400, 413, 415, 500]) {
      const r = await submit(status);
      expect(r.status).toBe("error");
      if (r.status === "error") expect(r.message).not.toMatch(/answered/);
    }
  });

  it("prefixes a base URL", async () => {
    const urls: string[] = [];
    const record: typeof fetch = async (input) => {
      urls.push(String(input));
      return json(200, { events: [], seq: 0 });
    };
    await new HttpClient({
      baseUrl: "http://127.0.0.1:4173/",
      token: "t",
      fetch: record,
    }).getEvents(3, 10);
    expect(urls).toEqual(["http://127.0.0.1:4173/api/events?after=3&waitMs=10"]);
  });
});

describe("seat token from the URL fragment", () => {
  it("is taken from #token=, stored for the tab and stripped from the address bar", () => {
    window.history.replaceState(null, "", "/play?x=1#token=abc123&other=2");
    const token = takeToken(window.location, window.history, window.sessionStorage);
    expect(token).toBe("abc123");
    expect(window.location.hash).toBe("#other=2");
    expect(window.location.search).toBe("?x=1");
    // A reload of the same tab finds it again.
    window.history.replaceState(null, "", "/play");
    expect(takeToken(window.location, window.history, window.sessionStorage)).toBe("abc123");
    window.sessionStorage.clear();
    expect(takeToken(window.location, window.history, window.sessionStorage)).toBeNull();
  });

  it("keeps a + in a base64 token and strips an empty token=", () => {
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/#token=ab+c/d%3D");
    expect(takeToken(window.location, window.history, window.sessionStorage)).toBe("ab+c/d=");
    expect(window.location.hash).toBe("");
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/#token=&x=1");
    expect(takeToken(window.location, window.history, window.sessionStorage)).toBeNull();
    expect(window.location.hash).toBe("#x=1");
  });
});
