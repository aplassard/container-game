import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nextUint32, randomInt, seedPrng, shuffle } from "../src/index.js";
import { seedArb } from "./arbitraries.js";

describe("prng", () => {
  it("matches reference mulberry32 output for seed 42", () => {
    let state = seedPrng(42);
    const values: number[] = [];
    for (let i = 0; i < 4; i++) {
      const drawn = nextUint32(state);
      values.push(drawn.value);
      state = drawn.state;
    }
    expect(values).toEqual([2581720956, 1925393290, 3661312704, 2876485805]);
  });

  it("reduces any safe integer seed to 32 bits and rejects others", () => {
    expect(seedPrng(0)).toBe(0);
    expect(seedPrng(-1)).toBe(2 ** 32 - 1);
    expect(seedPrng(2 ** 32 + 5)).toBe(5);
    expect(() => seedPrng(1.5)).toThrow(RangeError);
    expect(() => seedPrng(Number.NaN)).toThrow(RangeError);
  });

  it("draws integers in [0, bound)", () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 1, max: 1000 }), (seed, bound) => {
        const { value } = randomInt(seedPrng(seed), bound);
        expect(Number.isInteger(value) && value >= 0 && value < bound).toBe(true);
      }),
    );
  });

  it("covers every value of a small bound", () => {
    let state = seedPrng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const drawn = randomInt(state, 5);
      seen.add(drawn.value);
      state = drawn.state;
    }
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it("shuffles into a permutation without changing the input", () => {
    fc.assert(
      fc.property(seedArb, fc.array(fc.integer()), (seed, items) => {
        const before = [...items];
        const { value } = shuffle(seedPrng(seed), items);
        expect(items).toEqual(before);
        expect([...value].sort()).toEqual([...items].sort());
      }),
    );
  });

  it("draws every ordering of a 3-element shuffle equally often", () => {
    const counts = new Map<string, number>();
    let state = seedPrng(2026);
    const draws = 30_000;
    for (let i = 0; i < draws; i++) {
      const drawn = shuffle(state, ["a", "b", "c"]);
      state = drawn.state;
      const key = drawn.value.join("");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect([...counts.keys()].sort()).toEqual(["abc", "acb", "bac", "bca", "cab", "cba"]);
    // Expected 5000 each, standard deviation about 65; a biased shuffle is off by hundreds.
    for (const count of counts.values()) expect(Math.abs(count - draws / 6)).toBeLessThan(300);
  });

  it("is uniform for a bound that needs rejection sampling", () => {
    // 2^32 mod 3*2^30 = 2^30, so plain modulo would put half the draws below 2^30, not a third.
    const bound = 3 * 2 ** 30;
    let state = seedPrng(99);
    let low = 0;
    const draws = 6000;
    for (let i = 0; i < draws; i++) {
      const drawn = randomInt(state, bound);
      state = drawn.state;
      expect(drawn.value).toBeLessThan(bound);
      if (drawn.value < 2 ** 30) low += 1;
    }
    expect(Math.abs(low / draws - 1 / 3)).toBeLessThan(0.03);
  });
});
