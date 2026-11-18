import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalClient } from "../src/local/local-client.js";

/** Plays bot moves until the human seat has an open decision. */
async function untilHumanMove(client: LocalClient) {
  for (let i = 0; i < 500; i++) {
    const s = await client.getState();
    if (s.decisions.length > 0) return s;
    if (!client.step()) break;
  }
  throw new Error("the human never got a decision");
}

describe("LocalClient", () => {
  it("serves only the human seat's redacted view", async () => {
    const client = new LocalClient({ seed: 5, players: 4, botDelayMs: 0, human: 2 });
    client.close();
    const s = await client.getState();
    expect(s.you).toBe(2);
    expect(s.view.you.player).toBe(2);
    expect(s.seats.map((x) => x.kind)).toEqual(["agent", "agent", "human", "agent"]);
    const text = JSON.stringify(s);
    expect(text).not.toContain('"seed"');
    expect(text).not.toContain('"prng"');
    for (const p of s.view.players) expect(p).not.toHaveProperty("cash");
  });

  it("numbers events globally and serves only those the seat may see", async () => {
    const client = new LocalClient({ seed: 9, players: 3, botDelayMs: 0, autoplayHuman: true });
    client.close();
    for (let i = 0; i < 400 && client.step(); i++);
    const page = await client.getEvents(0, 0);
    const seqs = page.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(page.seq).toBe(seqs[seqs.length - 1]);
    for (const e of page.events) {
      expect(e.visibility.to === "all" || e.visibility.player === 0).toBe(true);
    }
    // Others' private bid amounts leave gaps in the sequence.
    const escrowed = page.events.filter((e) => e.type === "bidEscrowed");
    for (const e of escrowed) if (e.type === "bidEscrowed") expect(e.player).toBe(0);
  });

  it("long-polls: waits for the next event, or returns empty after waitMs or on abort", async () => {
    const client = new LocalClient({ seed: 1, players: 3, botDelayMs: 0 });
    client.close();
    const s = await untilHumanMove(client);
    const { seq } = await client.getEvents(0, 0);
    const waiting = client.getEvents(seq, 5_000);
    const turn = s.decisions.find((d) => d.kind === "turn");
    expect(turn).toBeDefined();
    if (turn) await client.submit(turn.id, { kind: "endTurn" });
    const page = await waiting;
    expect(page.events.length).toBeGreaterThan(0);
    expect(page.events.every((e) => e.seq > seq)).toBe(true);

    const quiet = await client.getEvents(page.seq + 10_000, 20);
    expect(quiet.events).toEqual([]);
    const controller = new AbortController();
    const aborted = client.getEvents(page.seq + 10_000, 60_000, controller.signal);
    controller.abort();
    expect((await aborted).events).toEqual([]);
  });

  it("rejects an illegal choice with the engine's reason, and hides other decisions", async () => {
    const client = new LocalClient({ seed: 1, players: 3, botDelayMs: 0 });
    client.close();
    const s = await untilHumanMove(client);
    const turn = s.decisions[0];
    expect(turn?.kind).toBe("turn");
    if (!turn) return;
    const bad = await client.submit(turn.id, { kind: "repayLoan", count: 1 });
    expect(bad.status).toBe("rejected");
    if (bad.status === "rejected") expect(bad.reason.length).toBeGreaterThan(5);
    expect(await client.submit(999, { kind: "endTurn" })).toEqual({ status: "not_owner" });
    expect((await client.submit(turn.id, { kind: "endTurn" })).status).toBe("accepted");
    expect(await client.submit(turn.id, { kind: "endTurn" })).toEqual({ status: "not_owner" });
  });

  it("plays the bots on a timer and stops when closed", async () => {
    const client = new LocalClient({ seed: 2, players: 3, botDelayMs: 1, autoplayHuman: true });
    const page = await client.getEvents(0, 0);
    const later = await client.getEvents(page.seq, 2_000);
    expect(later.events.length).toBeGreaterThan(0);
    client.close();
  });
});

describe("LocalClient: a sealed round closes at its fixed time (R-AUC-7)", () => {
  async function biddingFixture(bidWindowMs: number) {
    vi.useFakeTimers();
    const { playUntil } = await import("../src/local/fixtures.js");
    for (const seed of [1, 2, 3, 4]) {
      const c = playUntil(seed, 4, "short", "deliveryBid", 10, 4000, bidWindowMs);
      if (c) return c;
    }
    throw new Error("no delivery auction for the human");
  }
  afterEach(() => vi.useRealTimers());

  it("stays open with every bid in until the window end; the human's bid shares that deadline", async () => {
    const client = await biddingFixture(5_000);
    const before = await client.getState();
    const closesAt = before.view.delivery?.closesAt;
    expect(closesAt).toBeTruthy();
    const mine = before.decisions.find((d) => d.kind === "deliveryBid");
    if (!mine) throw new Error("no bid");
    expect(mine.deadline).toBe(closesAt);
    expect(await client.submit(mine.id, { kind: "deliveryBid", amount: 0 })).toMatchObject({
      status: "accepted",
    });
    // The bots bid on their clock; every bid is in long before the window ends.
    await vi.advanceTimersByTimeAsync(1_000);
    const open = await client.getState();
    expect(open.view.delivery?.phase).toBe("bidding");
    const revealed = async () =>
      (await client.getEvents(0, 0)).events.filter((e) => e.type === "bidsRevealed").length;
    const reveals = await revealed();
    expect(open.view.waitingFor.filter((w) => w.kind === "deliveryBid")).toHaveLength(2);
    expect(client.viewOf(1).delivery?.phase).toBe("bidding");
    await vi.advanceTimersByTimeAsync(4_100);
    expect(await revealed()).toBe(reveals + 1);
    client.close();
  });

  it("gives a human bid missing at the window end its default, $0", async () => {
    const client = await biddingFixture(2_000);
    await vi.advanceTimersByTimeAsync(2_100);
    const page = await client.getEvents(0, 0);
    const mine = page.events.filter((e) => e.type === "bidEscrowed" && e.player === 0);
    expect(mine.at(-1)).toMatchObject({ amount: 0, round: "initial" });
    expect((await client.getState()).view.delivery?.phase).not.toBe("bidding");
    client.close();
  });
});
