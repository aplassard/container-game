import { describe, expect, it } from "vitest";
import type { GameResult, SeatResult } from "../src/run-game.js";
import { bradleyTerry, quantile, summarize } from "../src/stats.js";

function seat(
  seatNo: number,
  contestant: string,
  total: number,
  rank: number,
  win = 0,
): SeatResult {
  return {
    seat: seatNo,
    contestant,
    kind: contestant === "bot" ? "scripted" : "model",
    score: { total, rank, cash: total, island: 0, leftovers: 0, loans: 0, allColors: false },
    win,
    serverTimeouts: 0,
    decisions:
      contestant === "bot"
        ? null
        : {
            total: 10,
            asked: 8,
            byModel: 7,
            firstTry: 6,
            fallback: 1,
            elsewhere: 0,
            invalidPicks: 2,
            ms: [100, 200, 300, 400, 500, 600, 700, 800],
            options: {},
          },
    usage:
      contestant === "bot"
        ? null
        : { input: 8000, output: 400, reasoning: 0, cacheRead: 0, cost: 0.01 },
    warnings: 0,
    error: null,
  };
}

/** A 3-seat game from (contestant, score) pairs; ranks and wins derived. */
function game(key: string, seed: number, players: [string, number][]): GameResult {
  const best = Math.max(...players.map(([, t]) => t));
  const winners = players.filter(([, t]) => t === best).length;
  return {
    key,
    suite: "t",
    table: 0,
    seed,
    rotation: 0,
    players: players.length,
    length: "short",
    status: "finished",
    startedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 1,
    seats: players.map(([c, t], i) =>
      seat(i, c, t, 1 + players.filter(([, u]) => u > t).length, t === best ? 1 / winners : 0),
    ),
    ranking: [],
  };
}

describe("bradleyTerry", () => {
  it("ranks a stronger contestant higher, centred on 1000, finite when unbeaten", () => {
    const pairs = [
      ...Array.from({ length: 8 }, () => ({ a: "x", b: "y", aScore: 1 })),
      ...Array.from({ length: 2 }, () => ({ a: "x", b: "y", aScore: 0 })),
    ];
    const r = bradleyTerry(["x", "y"], pairs);
    expect((r.get("x") ?? 0) - (r.get("y") ?? 0)).toBeGreaterThan(150);
    expect(((r.get("x") ?? 0) + (r.get("y") ?? 0)) / 2).toBeCloseTo(1000, 6);
    const unbeaten = bradleyTerry(["x", "y"], pairs.slice(0, 8));
    expect(Number.isFinite(unbeaten.get("x"))).toBe(true);
    // Equal records, equal ratings.
    const even = bradleyTerry(
      ["x", "y"],
      [pairs[0], pairs[9]].filter((p) => p !== undefined),
    );
    expect(even.get("x")).toBeCloseTo(1000, 6);
  });

  it("is transitive through a shared opponent (a gauntlet)", () => {
    const pairs = [
      ...Array.from({ length: 9 }, () => ({ a: "strong", b: "bot", aScore: 1 })),
      { a: "strong", b: "bot", aScore: 0 },
      ...Array.from({ length: 5 }, () => ({ a: "weak", b: "bot", aScore: 1 })),
      ...Array.from({ length: 5 }, () => ({ a: "weak", b: "bot", aScore: 0 })),
    ];
    const r = bradleyTerry(["strong", "weak", "bot"], pairs);
    expect(r.get("strong")).toBeGreaterThan(r.get("weak") ?? 0);
    // An even record against the bot: close to it (the prior shrinks the one with fewer games,
    // here "weak", a little more toward the average).
    expect(Math.abs((r.get("weak") ?? 0) - (r.get("bot") ?? 0))).toBeLessThan(25);
    expect(r.get("weak")).toBeGreaterThanOrEqual(r.get("bot") ?? 0);
  });
});

describe("summarize", () => {
  const games = [
    game("g1", 1, [
      ["a", 30],
      ["b", 20],
      ["bot", 10],
    ]),
    game("g2", 1, [
      ["b", 25],
      ["bot", 15],
      ["a", 35],
    ]),
    game("g3", 2, [
      ["a", 20],
      ["b", 20],
      ["bot", 5],
    ]),
    game("g4", 3, [
      ["a", 40],
      ["b", 10],
      ["bot", 12],
    ]),
  ];

  it("averages scores, margins and wins (shared wins split), and orders by rating", () => {
    const s = summarize("t", games, { resamples: 200 });
    expect(s.games).toEqual({ finished: 4, unfinished: 0, deals: 3 });
    expect(s.contestants.map((c) => c.id)).toEqual(["a", "b", "bot"]);
    const a = s.contestants[0];
    expect(a?.score.mean).toBeCloseTo((30 + 35 + 20 + 40) / 4, 6);
    expect(a?.winRate.mean).toBeCloseTo((1 + 1 + 0.5 + 1) / 4, 6);
    // Margin over the mean of the other two seats.
    expect(a?.margin.mean).toBeCloseTo((15 + 15 + 7.5 + 29) / 4, 6);
    expect(a?.score.lo).toBeLessThanOrEqual(a?.score.mean ?? 0);
    expect(a?.score.hi).toBeGreaterThanOrEqual(a?.score.mean ?? 0);
    expect(s.headToHead.a?.b).toEqual({ rate: (1 + 1 + 0.5 + 1) / 4, n: 4 });
    expect(s.headToHead.b?.a?.rate).toBeCloseTo(0.125, 6);
    expect(s.seatMeans).toHaveLength(3);
    expect(s.totalCost).toBeCloseTo(0.01 * 8, 9);
  });

  it("reports the agent process figures, none for scripted seats", () => {
    const s = summarize("t", games, { resamples: 0 });
    const a = s.contestants.find((c) => c.id === "a");
    expect(a?.process?.firstTryRate).toBeCloseTo(6 / 8, 9);
    expect(a?.process?.fallbackRate).toBeCloseTo(1 / 8, 9);
    expect(a?.process?.tokensPerDecision.input).toBe(1000);
    expect(a?.process?.costPerGame).toBeCloseTo(0.01, 9);
    expect(s.contestants.find((c) => c.id === "bot")?.process).toBeNull();
  });

  it("leaves unfinished games out of the scores but counts what they cost", () => {
    const cut: GameResult = {
      ...game("g5", 4, [
        ["a", 0],
        ["b", 0],
        ["bot", 0],
      ]),
      status: "timeout",
    };
    const s = summarize("t", [...games, cut], { resamples: 0 });
    expect(s.games).toEqual({ finished: 4, unfinished: 1, deals: 3 });
    const a = s.contestants.find((c) => c.id === "a");
    expect(a?.games).toBe(4);
    expect(a?.process?.costTotal).toBeCloseTo(0.05, 9);
  });

  it("is reproducible, and gives no interval from a single deal", () => {
    expect(summarize("t", games, { resamples: 100 })).toEqual(
      summarize("t", games, { resamples: 100 }),
    );
    const one = summarize("t", games.slice(0, 2));
    expect(one.bootstrap.resamples).toBe(0);
    expect(one.contestants[0]?.score.lo).toBe(one.contestants[0]?.score.mean);
  });

  it("quantile interpolates", () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([], 0.5)).toBe(0);
  });
});
