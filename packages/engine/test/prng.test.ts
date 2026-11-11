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
});
