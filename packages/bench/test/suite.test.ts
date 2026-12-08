import { DEFAULT_PRICES, RECOMMENDED_DEADLINES } from "@container/agent";
import { describe, expect, it } from "vitest";
import { combinations, parseSuite, SuiteError, schedule } from "../src/suite.js";

const base = {
  players: 3,
  contestants: [
    { id: "a", model: "vendor/model-a" },
    { id: "b", model: "vendor/model-b", reasoning: "low" },
    { id: "bot", kind: "scripted" },
  ],
  tables: [["a", "b", "bot"]],
  seeds: [1, 2],
};

describe("parseSuite", () => {
  it("fills in the defaults: model kind, OpenRouter, the reasoning level's limits, short games", () => {
    const s = parseSuite(base);
    expect(s.length).toBe("short");
    expect(s.rotate).toBe(true);
    const [a, b] = s.contestants;
    expect(a).toMatchObject({ kind: "model", baseUrl: "https://openrouter.ai/api/v1" });
    expect(a).toMatchObject({ reasoning: "off", maxTokens: 256 });
    expect(b).toMatchObject({ reasoning: "low", maxTokens: 8000 });
    // Unknown prices are zero (the provider's billed cost is used); the default model's are known.
    expect(a?.kind === "model" && a.prices).toEqual({ input: 0, output: 0, cacheRead: 0 });
    const d = parseSuite({
      ...base,
      contestants: [{ id: "d", model: "deepseek/deepseek-v4.1-flash-1017" }],
      tables: [["d", "d", "d"]],
    });
    expect(d.contestants[0]?.kind === "model" && d.contestants[0].prices).toEqual(DEFAULT_PRICES);
  });

  it("times the games for the slowest reasoning level present", () => {
    const s = parseSuite(base);
    expect(s.deadlineMs).toBe(RECOMMENDED_DEADLINES.low.agentMs);
    expect(s.bidWindowMs).toBe(RECOMMENDED_DEADLINES.low.bidWindowMs);
    const off = parseSuite({
      ...base,
      contestants: base.contestants.slice(0, 1).concat(base.contestants[2] ?? []),
      tables: [["a", "a", "bot"]],
    });
    expect(off.deadlineMs).toBe(90_000);
    expect(off.bidWindowMs).toBe(30_000);
  });

  it("refuses what would not work, naming the field", () => {
    const bad = (patch: Record<string, unknown>, message: RegExp): void => {
      expect(() => parseSuite({ ...base, ...patch })).toThrow(SuiteError);
      expect(() => parseSuite({ ...base, ...patch })).toThrow(message);
    };
    bad({ players: 6 }, /players/);
    bad({ tables: [["a", "b"]] }, /tables\[0\] must list 3/);
    bad({ tables: [["a", "b", "zz"]] }, /tables\[0\]\[2\]/);
    bad({ seeds: [1, 1] }, /distinct/);
    bad({ deadlineMs: 5_000 }, /deadlineMs .* marginMs/);
    bad({ colour: "red" }, /unknown field "colour"/);
    bad(
      {
        contestants: [
          { id: "a", model: "m" },
          { id: "a", kind: "faux" },
        ],
      },
      /used twice/,
    );
    bad({ contestants: [{ id: "a b", kind: "faux" }] }, /id must be/);
    bad(
      {
        contestants: [{ id: "x", model: "m", baseUrl: "http://127.0.0.1:9/v1", reasoning: "low" }],
      },
      /need OpenRouter/,
    );
  });

  it("builds gauntlet and round-robin tables", () => {
    const g = parseSuite({ ...base, tables: { gauntlet: "bot" } });
    expect(g.tables).toEqual([
      ["a", "bot", "bot"],
      ["b", "bot", "bot"],
    ]);
    const r = parseSuite({
      ...base,
      contestants: [...base.contestants, { id: "c", kind: "faux" }],
      tables: { roundRobin: true, exclude: ["bot"] },
    });
    expect(r.tables).toEqual([["a", "b", "c"]]);
    expect(combinations([1, 2, 3, 4], 2)).toHaveLength(6);
  });

  it("accepts seeds as { count, start }", () => {
    expect(parseSuite({ ...base, seeds: { count: 3, start: 10 } }).seeds).toEqual([10, 11, 12]);
  });
});

describe("schedule", () => {
  it("puts every contestant in every seat once per deal, deal by deal, with stable keys", () => {
    const s = parseSuite(base);
    const games = schedule(s);
    expect(games).toHaveLength(2 * 3);
    expect(games.map((g) => g.key)).toEqual([
      "t0-s1-r0",
      "t0-s1-r1",
      "t0-s1-r2",
      "t0-s2-r0",
      "t0-s2-r1",
      "t0-s2-r2",
    ]);
    for (const seed of s.seeds) {
      const deal = games.filter((g) => g.seed === seed);
      for (let seat = 0; seat < 3; seat++) {
        expect(new Set(deal.map((g) => g.seats[seat]))).toEqual(new Set(["a", "b", "bot"]));
      }
    }
    expect(schedule(parseSuite({ ...base, rotate: false }))).toHaveLength(2);
  });
});

describe("random league", () => {
  const pool = {
    players: 4,
    contestants: ["m1", "m2", "m3", "m4", "m5"].map((id) => ({ id, model: `vendor/${id}` })),
    games: 50,
  };

  it("parses: every set of `players` contestants by default, and no seeds or rotation", () => {
    const s = parseSuite(pool);
    expect(s.games).toBe(50);
    expect(s.scheduleSeed).toBeNull();
    expect(s.seeds).toEqual([]);
    expect(s.tables).toHaveLength(5); // C(5, 4)
    expect(() => parseSuite({ ...pool, seeds: [1] })).toThrow(/cannot be combined/);
    expect(() => parseSuite({ ...pool, rotate: true })).toThrow(/cannot be combined/);
    expect(() => parseSuite({ ...base, scheduleSeed: 3 })).toThrow(/only applies/);
    expect(() => schedule(parseSuite(pool))).toThrow(/scheduleSeed/);
  });

  it("keeps appearances, seats and pairings even, each game on its own random deal", () => {
    const games = schedule(parseSuite({ ...pool, scheduleSeed: 42 }));
    expect(games.map((g) => g.key).slice(0, 3)).toEqual(["g1", "g2", "g3"]);
    const played = new Map<string, number>();
    const seats = new Map<string, number[]>();
    const met = new Map<string, number>();
    for (const g of games) {
      expect(new Set(g.seats).size).toBe(4);
      expect(g.rotation).toBeNull();
      g.seats.forEach((id, seat) => {
        played.set(id, (played.get(id) ?? 0) + 1);
        const held = seats.get(id) ?? [0, 0, 0, 0];
        held[seat] = (held[seat] ?? 0) + 1;
        seats.set(id, held);
      });
      for (const a of g.seats)
        for (const b of g.seats) if (a < b) met.set(`${a}|${b}`, (met.get(`${a}|${b}`) ?? 0) + 1);
    }
    // 50 games x 4 seats over 5 contestants: 40 each.
    expect([...played.values()]).toEqual([40, 40, 40, 40, 40]);
    for (const held of seats.values()) {
      expect(Math.max(...held) - Math.min(...held)).toBeLessThanOrEqual(1);
    }
    // Every pair of the 5 meets; each pair sits out together only when one of them sits out.
    expect(met.size).toBe(10);
    const meetings = [...met.values()];
    expect(Math.max(...meetings) - Math.min(...meetings)).toBeLessThanOrEqual(2);
    expect(new Set(games.map((g) => g.seed)).size).toBe(50);
  });

  it("is reproducible from its seed, and a longer league starts with the same games", () => {
    const fifty = schedule(parseSuite({ ...pool, scheduleSeed: 7 }));
    expect(schedule(parseSuite({ ...pool, scheduleSeed: 7 }))).toEqual(fifty);
    expect(schedule(parseSuite({ ...pool, games: 80, scheduleSeed: 7 })).slice(0, 50)).toEqual(
      fifty,
    );
    expect(schedule(parseSuite({ ...pool, scheduleSeed: 8 }))).not.toEqual(fifty);
  });

  it("withdraws a contestant: its finished games stay, no other game seats it", () => {
    const full = schedule(parseSuite({ ...pool, scheduleSeed: 7 }));
    // Finished games scattered through the league, as concurrency leaves them.
    const done = new Map(
      full.filter((_, i) => i < 10 || i % 7 === 0).map((g) => [g.key, g] as const),
    );
    // Nothing withdrawn: the finished games change nothing.
    expect(schedule(parseSuite({ ...pool, scheduleSeed: 7 }), done)).toEqual(full);

    const s = parseSuite({ ...pool, scheduleSeed: 7, withdrawn: ["m5"] });
    const games = schedule(s, done);
    expect(games).toHaveLength(50);
    for (const g of games) {
      const before = done.get(g.key);
      if (before) expect(g).toEqual(before);
      else expect(g.seats).not.toContain("m5");
    }
    expect(() => parseSuite({ ...pool, withdrawn: ["nobody"] })).toThrow(/withdrawn/);
    expect(() => parseSuite({ ...pool, withdrawn: ["m1", "m2"] })).toThrow(/no table/);
  });

  it("draws from given tables too (a gauntlet), seating the challenger evenly", () => {
    const s = parseSuite({
      players: 3,
      contestants: [
        { id: "a", kind: "faux" },
        { id: "b", kind: "faux" },
        { id: "bot", kind: "scripted" },
      ],
      tables: { gauntlet: "bot" },
      games: 12,
      scheduleSeed: 1,
    });
    const games = schedule(s);
    for (const id of ["a", "b"]) {
      const mine = games.filter((g) => g.seats.includes(id));
      expect(mine).toHaveLength(6);
      expect(new Set(mine.map((g) => g.seats.indexOf(id)))).toEqual(new Set([0, 1, 2]));
    }
  });
});
