import { describe, expect, it } from "vitest";
import type { GameResult, SeatResult } from "../src/run-game.js";
import {
  bradleyTerry,
  quantile,
  type Summary,
  summarize,
  type Table,
  winStrengths,
} from "../src/stats.js";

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
    expect(400 * Math.log10((r.get("x") ?? 1) / (r.get("y") ?? 1))).toBeGreaterThan(150);
    // Strengths have geometric mean 1.
    expect((r.get("x") ?? 0) * (r.get("y") ?? 0)).toBeCloseTo(1, 9);
    const unbeaten = bradleyTerry(["x", "y"], pairs.slice(0, 8));
    expect(Number.isFinite(unbeaten.get("x"))).toBe(true);
    // Equal records, equal ratings.
    const even = bradleyTerry(
      ["x", "y"],
      [pairs[0], pairs[9]].filter((p) => p !== undefined),
    );
    expect(even.get("x")).toBeCloseTo(1, 6);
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
    expect(Math.abs(400 * Math.log10((r.get("weak") ?? 1) / (r.get("bot") ?? 1)))).toBeLessThan(25);
    expect(r.get("weak")).toBeGreaterThanOrEqual(r.get("bot") ?? 0);
  });
});

describe("winStrengths", () => {
  const t = (...seats: [string, number][]): Table => ({
    seats: seats.map(([id, win]) => ({ id, win })),
  });

  it("rates a win over strong opponents above a win over weak ones", () => {
    const tables: Table[] = [
      // "strong" beats "weak1" and "weak2" again and again.
      ...Array.from({ length: 6 }, () => t(["strong", 1], ["weak1", 0], ["weak2", 0])),
      // x and y each win 2 of 4 games: x against strong, y against the weak.
      ...Array.from({ length: 2 }, () => t(["x", 1], ["strong", 0], ["weak1", 0])),
      ...Array.from({ length: 2 }, () => t(["x", 0], ["strong", 1], ["weak1", 0])),
      ...Array.from({ length: 2 }, () => t(["y", 1], ["weak1", 0], ["weak2", 0])),
      ...Array.from({ length: 2 }, () => t(["y", 0], ["weak1", 1], ["weak2", 0])),
    ];
    const s = winStrengths(["strong", "weak1", "weak2", "x", "y"], tables);
    expect(s.get("x")).toBeGreaterThan(s.get("y") ?? 0);
    expect(s.get("strong")).toBeGreaterThan(s.get("weak1") ?? 0);
    // Geometric mean 1.
    const logs = [...s.values()].map(Math.log);
    expect(logs.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 9);
  });

  it("counts a contestant in several seats in each (a gauntlet): 1 win in 4 seats is even", () => {
    const tables = [
      t(["a", 1], ["bot", 0], ["bot", 0], ["bot", 0]),
      ...Array.from({ length: 3 }, () => t(["a", 0], ["bot", 1], ["bot", 0], ["bot", 0])),
    ];
    const s = winStrengths(["a", "bot"], tables);
    expect(s.get("a")).toBeCloseTo(1, 6);
    expect(s.get("bot")).toBeCloseTo(1, 6);
  });

  it("splits a shared win and stays finite for the unbeaten", () => {
    const s = winStrengths(["a", "b"], [t(["a", 0.5], ["b", 0.5])]);
    expect(s.get("a")).toBeCloseTo(s.get("b") ?? 0, 9);
    const unbeaten = winStrengths(
      ["a", "b"],
      Array.from({ length: 5 }, () => t(["a", 1], ["b", 0])),
    );
    expect(Number.isFinite(unbeaten.get("a"))).toBe(true);
  });
});

describe("summarize", () => {
  const games = [
    game("g1", 1, [
      ["a", 30],
      ["b", 20],
      ["bot", 10],
    ]),
    game("g2", 2, [
      ["b", 25],
      ["bot", 15],
      ["a", 35],
    ]),
    game("g3", 3, [
      ["a", 20],
      ["b", 20],
      ["bot", 5],
    ]),
    game("g4", 4, [
      ["a", 40],
      ["b", 10],
      ["bot", 12],
    ]),
  ];

  it("ranks by placement: wins (shared ones split), places and head to head", () => {
    const s = summarize("t", games, { resamples: 200 });
    expect(s.players).toBe(3);
    expect(s.games).toEqual({ finished: 4, unfinished: 0, deals: 4 });
    expect(s.contestants.map((c) => c.id)).toEqual(["a", "b", "bot"]);
    const a = s.contestants[0];
    expect(a?.winRate.mean).toBeCloseTo((1 + 1 + 0.5 + 1) / 4, 9);
    expect(a?.meanPlace.mean).toBeCloseTo(1, 9);
    expect(a?.winRating.mean).toBeGreaterThan(1000);
    expect(a?.winVsAverage.mean).toBeGreaterThan(1 / 3);
    expect(a?.winRating.lo).toBeLessThanOrEqual(a?.winRating.mean ?? 0);
    expect(a?.winRating.hi).toBeGreaterThanOrEqual(a?.winRating.mean ?? 0);
    expect(a?.meanScore).toBeCloseTo((30 + 35 + 20 + 40) / 4, 9);
    expect(s.headToHead.a?.b).toEqual({ rate: (1 + 1 + 0.5 + 1) / 4, n: 4 });
    expect(s.headToHead.b?.a?.rate).toBeCloseTo(0.125, 9);
    expect(s.seats).toHaveLength(3);
    expect(s.seats.reduce((sum, x) => sum + x.winRate, 0)).toBeCloseTo(1, 9);
    expect(s.totalCost).toBeCloseTo(0.01 * 8, 9);
  });

  it("ignores how big the scores are: the same finishing orders give the same results", () => {
    // Every game won by a single point, and the same games with everyone over 100 and a wide gap.
    const close = [
      game("c1", 1, [
        ["a", 31],
        ["b", 30],
        ["bot", 29],
      ]),
      game("c2", 2, [
        ["b", 31],
        ["a", 30],
        ["bot", 29],
      ]),
      game("c3", 3, [
        ["a", 31],
        ["bot", 30],
        ["b", 29],
      ]),
    ];
    const blowout = [
      game("c1", 1, [
        ["a", 190],
        ["b", 120],
        ["bot", 101],
      ]),
      game("c2", 2, [
        ["b", 160],
        ["a", 150],
        ["bot", 102],
      ]),
      game("c3", 3, [
        ["a", 200],
        ["bot", 140],
        ["b", 110],
      ]),
    ];
    const strip = (x: Summary) => x.contestants.map(({ meanScore: _m, ...rest }) => rest);
    const one = summarize("t", close, { resamples: 100 });
    const two = summarize("t", blowout, { resamples: 100 });
    expect(strip(two)).toEqual(strip(one));
    expect(two.headToHead).toEqual(one.headToHead);
  });

  it("uses the game's ranks, its tie-break included, not equal totals", () => {
    const tied = game("t1", 1, [
      ["a", 20],
      ["b", 20],
      ["bot", 5],
    ]);
    // The engine broke the tie for b (more factory containers): b alone won.
    const [x, y] = tied.seats;
    if (!x?.score || !y?.score) throw new Error("setup");
    x.score.rank = 2;
    x.win = 0;
    y.win = 1;
    const s = summarize("t", [tied], { resamples: 0 });
    expect(s.headToHead.b?.a).toEqual({ rate: 1, n: 1 });
    expect(s.contestants[0]?.id).toBe("b");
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

  it("leaves unfinished games out of the ranking but counts what they cost", () => {
    const cut: GameResult = {
      ...game("g5", 5, [
        ["a", 0],
        ["b", 0],
        ["bot", 0],
      ]),
      status: "timeout",
    };
    const s = summarize("t", [...games, cut], { resamples: 0 });
    expect(s.games).toEqual({ finished: 4, unfinished: 1, deals: 4 });
    const a = s.contestants.find((c) => c.id === "a");
    expect(a?.games).toBe(4);
    expect(a?.process?.costTotal).toBeCloseTo(0.05, 9);
  });

  it("is reproducible, and gives no interval from a single deal", () => {
    expect(summarize("t", games, { resamples: 100 })).toEqual(
      summarize("t", games, { resamples: 100 }),
    );
    const one = summarize("t", games.slice(0, 1));
    expect(one.bootstrap.resamples).toBe(0);
    expect(one.contestants[0]?.winRating.lo).toBe(one.contestants[0]?.winRating.mean);
  });

  it("quantile interpolates", () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([], 0.5)).toBe(0);
  });
});
