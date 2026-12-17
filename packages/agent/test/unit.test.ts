// Unit tests: options grammar, prompt rendering, HTTP client against the stub, fallback and
// deadline logic with a fake clock and a test brain, log redaction, configuration.

import { createGame, type GameState, resolve, validate, viewFor } from "@container/engine";
import { afterEach, describe, expect, it } from "vitest";
import { AgentLoop, DEFAULT_SETTINGS, type DecisionBrain } from "../src/agent.js";
import type { ApiClient } from "../src/api.js";
import { createHttpApi, FatalApiError, TransientError } from "../src/api.js";
import { ConfigError, DEFAULT_MODEL, loadConfig } from "../src/config.js";
import type { RunOutcome } from "../src/durable.js";
import { decisionIdOf } from "../src/faux.js";
import { createLogger, redact, silentLogger } from "../src/log.js";
import { buildMenu, expandPick, intParam } from "../src/options.js";
import { decisionPrompt, eventText, systemPrompt } from "../src/prompt.js";
import { type StubOptions, StubServer } from "../src/testing/stub-server.js";
import { autoplayer } from "./helpers.js";

let stubs: StubServer[] = [];
afterEach(async () => {
  for (const s of stubs) await s.stop();
  stubs = [];
});

function firstTurn(): { state: GameState; seat: number } {
  const state = createGame({ players: 3, length: "standard", seed: 42 });
  const d = state.openDecisions[0];
  if (!d) throw new Error("no decision");
  return { state, seat: d.player };
}

describe("options layer", () => {
  it("offers a docked Bank load with a legal default and supports partial loads", () => {
    const { state, seat } = firstTurn();
    const player = state.players[seat];
    if (!player) throw new Error("missing seat");
    player.ship.location = "bank";
    player.holdingArea.red = 2;
    state.supply.containers.red -= 2;
    const view = viewFor(state, seat);
    const decision = view.decisions[0];
    if (!decision) throw new Error("missing decision");
    const menu = buildMenu(view, decision);
    expect(expandPick(menu, "load-bank", {})).toMatchObject({
      ok: true,
      choice: { kind: "harborPurchase", load: { red: 2 } },
    });
    const one = expandPick(menu, "load-bank", { load: { red: 1 } });
    expect(one).toMatchObject({ ok: true, choice: { load: { red: 1 } } });
    if (one.ok) expect(validate(state, decision.id, one.choice)).toEqual({ ok: true });
    for (const load of [{}, { red: 3 }, { blue: 1 }])
      expect(expandPick(menu, "load-bank", { load }).ok).toBe(false);
  });

  it("offers the opening moves of a turn, each legal, with ids from the grammar", () => {
    const { state, seat } = firstTurn();
    const view = viewFor(state, seat);
    const decision = view.decisions[0];
    if (!decision) throw new Error("no own decision");
    const menu = buildMenu(view, decision);
    const ids = menu.options.map((o) => o.id);
    expect(ids).toContain("end");
    expect(ids.some((id) => id.startsWith("produce"))).toBe(true);
    expect(ids.some((id) => id.startsWith("factory-"))).toBe(true);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9+-]+$|^[a-z]+-[A-Z0-9]+[a-z-]*$/i);
    expect(menu.fallback).toEqual({ kind: "endTurn" });
    for (const o of menu.options) {
      const e = o.expand({});
      expect(e.ok).toBe(true);
      if (e.ok) expect(validate(state, decision.id, e.choice)).toEqual({ ok: true });
    }
  });

  it("produce prices: a single price moves every factory container; bad prices are refused", () => {
    const { state, seat } = firstTurn();
    const view = viewFor(state, seat);
    const decision = view.decisions[0];
    if (!decision) throw new Error("no own decision");
    const menu = buildMenu(view, decision);
    const produce = menu.options.find((o) => o.id.startsWith("produce"));
    if (!produce) throw new Error("no produce");
    const at3 = expandPick(menu, produce.id, { price: 3 });
    expect(at3.ok).toBe(true);
    if (at3.ok && at3.choice.kind === "produce") {
      const lots = at3.choice.factoryLots;
      expect(lots[2] && Object.values(lots[2]).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
      expect(
        [lots[0], lots[1], lots[3]].every((l) => l && Object.values(l).every((n) => n === 0)),
      ).toBe(true);
    }
    expect(expandPick(menu, produce.id, { price: 9 })).toMatchObject({ ok: false });
    expect(expandPick(menu, produce.id, { prices: { purple: 2 } })).toMatchObject({ ok: false });
    expect(expandPick(menu, "nope", {})).toMatchObject({
      ok: false,
      reason: expect.stringContaining("choose one of"),
    });
  });

  it("bids take loans automatically above cash and refuse amounts out of range", () => {
    // Play until some seat has a delivery bid open.
    let state = createGame({ players: 3, length: "short", seed: 8 });
    const play = autoplayer(8);
    for (let i = 0; i < 5000 && !state.openDecisions.some((d) => d.kind === "deliveryBid"); i++) {
      const d = state.openDecisions[0];
      if (!d) break;
      state = resolve(state, d.id, play(state, d), "player").state;
    }
    const bid = state.openDecisions.find((d) => d.kind === "deliveryBid");
    if (!bid) throw new Error("no delivery bid reached");
    const view = viewFor(state, bid.player);
    const own = view.decisions.find((d) => d.id === bid.id);
    if (own?.kind !== "deliveryBid") throw new Error("no own bid");
    const menu = buildMenu(view, own);
    const cash = own.moves.cash;
    const max = own.moves.maxAmount;
    const high = expandPick(menu, "bid", { amount: max });
    expect(high.ok).toBe(true);
    if (high.ok) {
      expect(validate(state, bid.id, high.choice)).toEqual({ ok: true });
      if (max > cash) expect(high.choice).toMatchObject({ loans: expect.any(Number) });
    }
    expect(expandPick(menu, "bid", { amount: max + 1 })).toMatchObject({ ok: false });
    expect(expandPick(menu, "bid", { amount: "$3" })).toMatchObject({ ok: true });
    expect(expandPick(menu, "pass", {})).toMatchObject({
      ok: true,
      choice: { kind: "deliveryBid", amount: 0 },
    });
  });

  it("is lenient with what small models send: prices as a JSON string, <option>-<colour> aliases", () => {
    const { state, seat } = firstTurn();
    const view = viewFor(state, seat);
    const decision = view.decisions[0];
    if (!decision) throw new Error("no own decision");
    const menu = buildMenu(view, decision);
    const produce = menu.options.find((o) => o.id.startsWith("produce"));
    if (!produce) throw new Error("no produce");
    expect(expandPick(menu, produce.id, { prices: '{"red": 3}' })).toMatchObject({ ok: true });
    expect(expandPick(menu, `"${produce.id}"`, {})).toMatchObject({ ok: true });
    expect(expandPick(menu, produce.id, { prices: 3 })).toMatchObject({ ok: true });
    expect(expandPick(menu, produce.id, { prices: "$2,$2" })).toMatchObject({ ok: true });
    expect(expandPick(menu, produce.id, { prices: "2,3" })).toMatchObject({ ok: false });
    let seen: unknown;
    const fake = {
      ...menu,
      options: [
        {
          id: "buy-P2",
          text: "",
          params: "count, color",
          expand: (p: Record<string, unknown>) => {
            seen = p;
            return { ok: true as const, choice: { kind: "endTurn" as const } };
          },
        },
      ],
    };
    expect(expandPick(fake, "buy-P2-blue", { count: 1 })).toMatchObject({ ok: true });
    expect(seen).toEqual({ count: 1, color: "blue" });
    expect(expandPick(fake, "buy-P3-blue", {})).toMatchObject({ ok: false });
  });

  it("take on a single-colour option must not name other colours", () => {
    let state = createGame({ players: 3, length: "short", seed: 8 });
    const play = autoplayer(8);
    for (let i = 0; i < 3000; i++) {
      const d = state.openDecisions[0];
      if (!d) break;
      const view = viewFor(state, d.player);
      const own = view.decisions.find((x) => x.id === d.id);
      if (own) {
        const menu = buildMenu(view, own);
        const single = menu.options.find((o) => /^buy-P\d+-[a-z]+$/.test(o.id));
        if (single) {
          const color = single.id.split("-")[2] ?? "";
          const other = ["red", "yellow", "green", "blue", "white"].find((c) => c !== color) ?? "";
          expect(expandPick(menu, single.id, { take: { [other]: 1 } })).toMatchObject({
            ok: false,
            reason: expect.stringContaining(`buys ${color} only`),
          });
          const same = expandPick(menu, single.id, { take: { [color]: 1 } });
          expect(same.ok).toBe(true);
          if (same.ok) expect(validate(state, d.id, same.choice)).toEqual({ ok: true });
          return;
        }
      }
      state = resolve(state, d.id, play(state, d), "player").state;
    }
    throw new Error("no single-colour purchase option reached");
  });

  it("intParam parses, clamps and explains", () => {
    expect(intParam({}, "n", 1, 3, 2)).toBe(2);
    expect(intParam({ n: "3" }, "n", 1, 3, 2)).toBe(3);
    expect(typeof intParam({ n: 2.5 }, "n", 1, 3, 2)).toBe("string");
    expect(typeof intParam({ n: 4 }, "n", 1, 3, 2)).toBe("string");
  });
});

describe("prompt rendering", () => {
  it("is compact, starts with the decision id, lists every option, and never shows others' secrets", () => {
    const { state, seat } = firstTurn();
    const view = viewFor(state, seat);
    const decision = view.decisions[0];
    if (!decision) throw new Error("no own decision");
    const menu = buildMenu(view, decision);
    const text = decisionPrompt({ view, menu, secondsLeft: 42, recentEvents: [] });
    expect(decisionIdOf(text)).toBe(decision.id);
    for (const o of menu.options) expect(text).toContain(`- ${o.id}:`);
    expect(text).toContain("Answer within 42s");
    expect(text.length).toBeLessThan(4000);
    // Only the viewer's own cash appears.
    const others = state.players.filter((p) => p.id !== seat);
    for (const p of others) expect(text).not.toContain(`P${p.id} cash`);
    const system = systemPrompt(view.you.scoringCard);
    expect(system).toContain(`${view.you.scoringCard.ten} $10`);
    expect(system.length).toBeLessThan(4000);
  });
  it("says that a sealed round closes at a fixed time, and when", () => {
    expect(
      systemPrompt(
        viewFor(createGame({ players: 3, length: "short", seed: 1 }), 0).you.scoringCard,
      ),
    ).toContain("closes at a fixed time");
    // Seat 0 sails to Container Island with cargo: a delivery auction opens.
    let state = createGame({ players: 3, length: "short", seed: 3 });
    const seller = state.turn.activePlayer;
    const p = state.players[seller];
    if (!p) throw new Error("no seller");
    p.ship = { location: "ocean", cargo: { red: 1, yellow: 0, green: 0, blue: 0, white: 0 } };
    state.supply.containers.red -= 1;
    const turn = state.openDecisions[0];
    if (!turn) throw new Error("no turn");
    state = resolve(state, turn.id, { kind: "sail", to: "island" }, "player").state;
    const bidder = (seller + 1) % 3;
    const at = "2026-11-18T12:00:00.000Z";
    const view = viewFor(state, bidder, (id) => (id === state.delivery?.closeDecision ? at : null));
    const decision = view.decisions[0];
    if (!decision) throw new Error("no bid");
    const text = decisionPrompt({
      view,
      menu: buildMenu(view, decision),
      secondsLeft: 9,
      recentEvents: [],
    });
    expect(text).toContain(`this sealed round closes at ${at}`);
  });

  it("says why the game ended", () => {
    const scores = { players: [], ranking: [], winners: [] };
    const finished = (reason: "supplyExhausted" | "deadEconomy") =>
      eventText(
        { seq: 1, at: "", type: "gameFinished", reason, scores, visibility: { to: "all" } },
        0,
      );
    expect(finished("supplyExhausted")).toBe("the game is over: the supply ran out");
    expect(finished("deadEconomy")).toContain("no one could act any more");
    const idle = eventText(
      {
        seq: 1,
        at: "",
        type: "gameFinished",
        reason: "idleSeats",
        idle: [2],
        scores,
        visibility: { to: "all" },
      },
      0,
    );
    expect(idle).toBe(
      "the game is over: P2 stopped taking turns, and no one else could act any more",
    );
  });
});

describe("HTTP client against the stub", () => {
  async function stub(): Promise<StubServer> {
    const s = new StubServer({
      config: { players: 3, length: "short", seed: 3 },
      agentSeats: [0, 1, 2],
      deadlineMs: 60_000,
    });
    await s.start();
    stubs.push(s);
    return s;
  }

  it("reads state and events, and maps every submit status", async () => {
    const s = await stub();
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const api = createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" });
    const other = createHttpApi({ baseUrl: s.url, token: s.tokens[(owner + 1) % 3] ?? "" });
    const st = await api.state();
    expect(st.you).toBe(owner);
    const d = st.decisions[0];
    if (!d) throw new Error("no decision");
    expect(typeof d.deadline).toBe("string");
    expect(await other.submit(d.id, { kind: "endTurn" })).toEqual({ status: "not_owner" });
    expect(await api.submit(d.id, { kind: "takeLoan", count: 9 })).toMatchObject({
      status: "rejected",
    });
    expect(await api.submit(d.id, { kind: "endTurn" })).toMatchObject({ status: "accepted" });
    expect(await api.submit(d.id, { kind: "build", building: "warehouse" })).toMatchObject({
      status: "already_resolved",
      resolution: { by: "player", choice: { kind: "endTurn" } },
    });
    expect(await api.submit(99_999, { kind: "endTurn" })).toEqual({ status: "not_owner" });
    const ev = await api.events(0, 0);
    expect(ev.events.length).toBeGreaterThan(0);
    expect(ev.seq).toBeGreaterThan(0);
  });

  it("follows docs/API.md: own high-water marks, paged events, a too-large body is a rejection", async () => {
    const s = await stub();
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const api = createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" });
    const st = await api.state();
    expect(st.seq).toBe(0); // createGame emits no events
    const d = st.decisions[0];
    if (!d) throw new Error("no decision");
    const huge = { kind: "endTurn", pad: "x".repeat(70 * 1024) } as unknown as Parameters<
      typeof api.submit
    >[1];
    expect(await api.submit(d.id, huge)).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("413"),
    });
    const accepted = await api.submit(d.id, { kind: "endTurn" });
    expect(accepted.status).toBe("accepted");
    const page = await api.events(0, 0);
    expect(page.more).toBe(false);
    expect(accepted.status === "accepted" && accepted.seq).toBe(page.seq);
    expect(page.events.at(-1)?.seq).toBe(page.seq);
  });

  it("a refused token is fatal; a dead server is transient", async () => {
    const s = await stub();
    await expect(createHttpApi({ baseUrl: s.url, token: "wrong" }).state()).rejects.toBeInstanceOf(
      FatalApiError,
    );
    const url = s.url;
    await s.stop();
    stubs = [];
    await expect(
      createHttpApi({ baseUrl: url, token: "x", timeoutMs: 500 }).state(),
    ).rejects.toBeInstanceOf(TransientError);
  });
});

class TestBrain implements DecisionBrain {
  asked: number[] = [];
  aborted: number[] = [];
  constructor(
    private readonly behave: (
      id: number,
      timeoutMs: number,
      signal: AbortSignal,
    ) => Promise<RunOutcome>,
  ) {}
  ask(
    decisionId: number,
    _attempt: number,
    _content: string,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<RunOutcome> {
    this.asked.push(decisionId);
    return this.behave(decisionId, timeoutMs, signal);
  }
  async abortDecision(id: number): Promise<void> {
    this.aborted.push(id);
  }
  async mappedDecisions(): Promise<number[]> {
    return [];
  }
  resume(): void {}
}

describe("fallback and deadline logic", () => {
  async function stubFor(options: Partial<StubOptions> = {}): Promise<StubServer> {
    const s = new StubServer({
      config: { players: 3, length: "short", seed: 3 },
      agentSeats: [0, 1, 2],
      deadlineMs: 60_000,
      ...options,
    });
    await s.start();
    stubs.push(s);
    return s;
  }

  async function runUntil(loop: AgentLoop, done: () => boolean): Promise<"finished" | "stopped"> {
    const controller = new AbortController();
    const run = loop.run(controller.signal);
    const end = Date.now() + 10_000;
    while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    return run;
  }

  it("a deadline already past: the agent submits the default without asking the model", async () => {
    const s = await stubFor({ deadlineMs: 2_500 });
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const id = s.state.openDecisions[0]?.id ?? 0;
    await new Promise((r) => setTimeout(r, 1_600)); // under 1 s left, after the Date-header slack
    const loop = new AgentLoop(
      createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" }),
      silentLogger,
      DEFAULT_SETTINGS,
    );
    const brain = new TestBrain(async () => ({ status: "done" }));
    loop.attach(brain);
    await runUntil(loop, () => loop.records.length >= 1);
    expect(brain.asked).toEqual([]);
    expect(s.resolutions.get(id)).toMatchObject({ by: "player", choice: { kind: "endTurn" } });
    expect(loop.records[0]).toMatchObject({ decisionId: id, by: "fallback", attempts: 0 });
  });

  it("a deadline shorter than twice the margin: the margin shrinks to half the time left (warned once)", async () => {
    const s = await stubFor({ deadlineMs: 4_000 }); // margin 10 s
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const id = s.state.openDecisions[0]?.id ?? 0;
    const lines: string[] = [];
    const loop = new AgentLoop(
      createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" }),
      createLogger({ level: "warn", name: "t", secrets: [], write: (l) => lines.push(l) }),
      { ...DEFAULT_SETTINGS, maxAttempts: 1 },
    );
    const timeouts: number[] = [];
    const brain = new TestBrain(async (_d, t) => {
      timeouts.push(t);
      return { status: "unanswered", reason: "model_error" };
    });
    loop.attach(brain);
    await runUntil(loop, () => loop.records.length >= 2);
    expect(brain.asked[0]).toBe(id);
    // About half of the ~3-4 s left (the Date header has 1 s resolution).
    expect(timeouts[0]).toBeGreaterThan(1_000);
    expect(timeouts[0]).toBeLessThan(2_100);
    expect(loop.records[0]).toMatchObject({ decisionId: id, by: "fallback", attempts: 1 });
    expect(lines.filter((l) => l.includes("safety margin"))).toHaveLength(1);
  });

  for (const skew of [120_000, -120_000]) {
    it(`time left comes from the server's clock (server ${skew > 0 ? "ahead" : "behind"} by 120 s)`, async () => {
      const s = await stubFor({ deadlineMs: 30_000, clockOffsetMs: skew });
      const owner = s.state.openDecisions[0]?.player ?? 0;
      const id = s.state.openDecisions[0]?.id ?? 0;
      const loop = new AgentLoop(
        createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" }),
        silentLogger,
        { ...DEFAULT_SETTINGS, maxAttempts: 1 },
      );
      let timeout = 0;
      const brain = new TestBrain(async (_d, t) => {
        timeout = t;
        return { status: "unanswered", reason: "model_error" };
      });
      loop.attach(brain);
      await runUntil(loop, () => loop.records.length >= 1);
      // The model was asked, with about deadline - margin = 20 s to think, whatever the skew.
      expect(brain.asked).toEqual([id]);
      expect(timeout).toBeGreaterThan(17_000);
      expect(timeout).toBeLessThan(20_500);
    });
  }

  it("after N runs without a move the agent falls back; each run is a separate attempt", async () => {
    const s = await stubFor();
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const id = s.state.openDecisions[0]?.id ?? 0;
    const loop = new AgentLoop(
      createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" }),
      silentLogger,
      { ...DEFAULT_SETTINGS, maxAttempts: 3 },
    );
    const brain = new TestBrain(async () => ({ status: "unanswered", reason: "model_error" }));
    loop.attach(brain);
    await runUntil(loop, () => s.resolutions.has(id) && loop.records.length > 0);
    expect(brain.asked.filter((x) => x === id)).toHaveLength(3);
    expect(loop.records.find((r) => r.decisionId === id)).toMatchObject({
      by: "fallback",
      attempts: 3,
    });
  });

  it("a decision the server resolved meanwhile is dropped without a POST", async () => {
    const s = await stubFor();
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const id = s.state.openDecisions[0]?.id ?? 0;
    const loop = new AgentLoop(
      createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" }),
      silentLogger,
      DEFAULT_SETTINGS,
    );
    loop.attach(
      new TestBrain(async (d) => {
        s.timeout(d);
        return { status: "done" };
      }),
    );
    await runUntil(loop, () => loop.records.length > 0);
    expect(loop.records[0]).toMatchObject({ decisionId: id, by: "elsewhere" });
    expect(s.submissions).toEqual([]);
    // The tool path re-reads too: choose() on a resolved decision posts nothing.
    expect(await loop.choose(id, "end", {}, new AbortController().signal)).toMatchObject({
      terminate: true,
    });
    expect(s.submissions).toEqual([]);
  });

  it("a decision resolved while the model thinks stops the wait at once (the state is watched)", async () => {
    const s = await stubFor();
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const id = s.state.openDecisions[0]?.id ?? 0;
    const loop = new AgentLoop(
      createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" }),
      silentLogger,
      { ...DEFAULT_SETTINGS, watchMs: 100 },
    );
    const brain = new TestBrain(
      (_d, _t, signal) =>
        new Promise<RunOutcome>((_resolve, reject) => {
          // A model that never answers; only the abort ends the wait.
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    loop.attach(brain);
    setTimeout(() => s.timeout(id), 300);
    const started = Date.now();
    await runUntil(loop, () => loop.records.length > 0);
    expect(loop.records[0]).toMatchObject({ decisionId: id, by: "elsewhere" });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(brain.aborted).toContain(id);
    expect(s.submissions).toEqual([]);
  });

  it("a fallback the server refuses is left to the server's deadline and the agent moves on", async () => {
    let refused = -1;
    const s = await stubFor({
      deadlineMs: 1_500,
      forceReject: (decisionId) => {
        if (refused === -1) refused = decisionId;
        return decisionId === refused;
      },
    });
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const loop = new AgentLoop(
      createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" }),
      silentLogger,
      { ...DEFAULT_SETTINGS, marginMs: 10_000 }, // always falls back at once
    );
    loop.attach(new TestBrain(async () => ({ status: "done" })));
    await runUntil(loop, () => loop.records.length >= 2);
    // The refused decision timed out on the server; the agent went on to its next decision.
    expect(s.resolutions.get(refused)).toMatchObject({ by: "timeout" });
    expect(loop.records.length).toBeGreaterThanOrEqual(2);
    expect(loop.records.some((r) => r.decisionId !== refused && r.by === "fallback")).toBe(true);
  });

  it("server trouble while posting the fallback never crashes the loop: it retries", async () => {
    const s = await stubFor({ deadlineMs: 3_000 });
    const owner = s.state.openDecisions[0]?.player ?? 0;
    const real = createHttpApi({ baseUrl: s.url, token: s.tokens[owner] ?? "" });
    let posts = 0;
    const api: ApiClient = {
      state: (signal) => real.state(signal),
      events: (after, waitMs, signal) => real.events(after, waitMs, signal),
      submit: async () => {
        posts += 1;
        throw new TransientError("connection reset");
      },
    };
    const loop = new AgentLoop(api, silentLogger, {
      ...DEFAULT_SETTINGS,
      marginMs: 2_500,
      maxAttempts: 1,
    });
    loop.attach(new TestBrain(async () => ({ status: "unanswered", reason: "model_error" })));
    const controller = new AbortController();
    const run = loop.run(controller.signal);
    await new Promise((r) => setTimeout(r, 8_000));
    controller.abort();
    await expect(run).resolves.toBe("stopped");
    expect(posts).toBeGreaterThan(1);
  }, 15_000);
});

describe("logs and configuration", () => {
  it("redacts the token and the key wherever they appear", () => {
    const lines: string[] = [];
    const log = createLogger({
      level: "debug",
      name: "t",
      secrets: ["tok-secret-123", "sk-or-v1-abcdef"],
      write: (l) => lines.push(l),
    });
    log.info("x tok-secret-123", {
      header: "Bearer tok-secret-123",
      nested: { k: "sk-or-v1-abcdef" },
      error: new Error("sk-or-v1-abcdef"),
    });
    const text = lines.join("");
    expect(text).not.toContain("tok-secret-123");
    expect(text).not.toContain("sk-or-v1-abcdef");
    expect(redact("key sk-or-v1-zzzz", [])).toBe("key [redacted]");
  });

  it("reads env and flags; refuses to run a real model without a key", () => {
    const env = {
      CONTAINER_SERVER_URL: "http://x",
      CONTAINER_PLAYER_TOKEN: "t",
      CONTAINER_AGENT_DB: "/tmp/a.sqlite",
    };
    expect(() => loadConfig(env, [])).toThrow(ConfigError);
    const faux = loadConfig({ ...env, CONTAINER_AGENT_FAUX: "1" }, ["--margin-ms", "2000"]);
    expect(faux.faux).toBe(true);
    expect(faux.settings.marginMs).toBe(2000);
    expect(faux.modelId).toBe(DEFAULT_MODEL);
    const real = loadConfig({ ...env, OPENROUTER_API_KEY: "k" }, [
      "--model=other/model",
      "--log-level",
      "debug",
    ]);
    expect(real).toMatchObject({ faux: false, modelId: "other/model", logLevel: "debug" });
    expect(() =>
      loadConfig({ ...env, CONTAINER_AGENT_FAUX: "1", CONTAINER_AGENT_TEST_DIE_AT: "nowhere" }, []),
    ).toThrow(ConfigError);
  });
});
