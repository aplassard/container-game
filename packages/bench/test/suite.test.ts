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
