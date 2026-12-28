import { botChoice, Rng } from "@container/bots";
import { expect, it, vi } from "vitest";
import { type ExhibitionTurn, LocalClient } from "../src/local/local-client.js";
import { lineup, players } from "../src/tournament/roster.js";

it("draws three different original entries and keeps standings and effort order distinct", () => {
  expect(players.length).toBe(18);
  expect(new Set(players.map((p) => p.sha)).size).toBe(18);
  expect(lineup("strongest").map((p) => p.rank)).toEqual([1, 2, 3]);
  expect(lineup("family").map((p) => p.rank)).toEqual([1, 4, 6]);
  expect(lineup("opus").map((p) => p.rank)).toEqual([2, 1, 3]);
  expect(lineup("astra").map((p) => p.rank)).toEqual([7, 5, 4]);
  expect(lineup("random", () => 0.999).map((p) => p.rank)).toEqual([18, 17, 16]);
  expect(lineup("elite", () => 0.999).map((p) => p.rank)).toEqual([6, 5, 4]);
});

it("sends per-seat views and incremental public events through a sealed auction", async () => {
  vi.useFakeTimers();
  const observations: ExhibitionTurn[] = [];
  const onFailure = vi.fn();
  const opponents = [1, 2, 3].map((i) => ({
    name: `Guest ${i}`,
    close: vi.fn(),
    decide: async (turn: ExhibitionTurn) => {
      observations.push(turn);
      return botChoice(turn.view, turn.decision, new Rng(turn.randomSeed));
    },
  }));
  const client = new LocalClient({
    seed: 9,
    players: 4,
    exhibition: { opponents, onFailure },
    botDelayMs: 10,
    bidWindowMs: 5000,
  });
  try {
    let sealed = false;
    for (let i = 0; i < 300 && !sealed; i++) {
      const s = await client.getState();
      const decision = s.decisions[0];
      if (decision)
        await client.submit(decision.id, botChoice(s.view, decision, new Rng(decision.id)));
      await vi.advanceTimersByTimeAsync(10);
      const bids = observations.filter((t) => t.decision.kind === "deliveryBid");
      if (bids.length) {
        expect(bids.length).toBeGreaterThanOrEqual(2);
        expect(new Set(bids.map((t) => t.view.you.player)).size).toBe(bids.length);
        for (const b of bids) expect(b.history.at(-1)).toEqual(bids[0]?.history.at(-1));
        sealed = true;
      }
    }
    expect(sealed).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
    for (const { view, history, decision } of observations) {
      expect(view.decisions).toContainEqual(decision);
      for (const p of view.players) {
        expect(p).not.toHaveProperty("cash");
        expect(p).not.toHaveProperty("scoringCard");
      }
      for (const e of history) {
        expect(e.visibility.to).toBe("all");
        expect(e).not.toHaveProperty("at");
        expect(e).not.toHaveProperty("seq");
      }
    }
  } finally {
    client.close();
    vi.useRealTimers();
  }
  for (const seat of opponents) expect(seat.close).toHaveBeenCalledOnce();
});

it("stops on an illegal move without silently replacing the guest", async () => {
  vi.useFakeTimers();
  const onFailure = vi.fn();
  const opponents = [1, 2, 3].map((i) => ({
    name: `Guest ${i}`,
    close: vi.fn(),
    decide: async () => ({ kind: "roundClose" as const }),
  }));
  const client = new LocalClient({ seed: 5, players: 4, exhibition: { opponents, onFailure } });
  try {
    const decision = (await client.getState()).decisions[0];
    if (decision) await client.submit(decision.id, { kind: "endTurn" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(onFailure).toHaveBeenCalledOnce();
    for (const seat of opponents) expect(seat.close).toHaveBeenCalledOnce();
  } finally {
    client.close();
    vi.useRealTimers();
  }
});
