// Seeded PRNG (mulberry32). Its state is one uint32 kept in GameState, and every function is pure
// and returns the next state. Only 32-bit integer operations are used, so results are identical
// on every platform.

import type { PrngState } from "./types.js";

export interface Drawn<T> {
  value: T;
  state: PrngState;
}

const UINT32_RANGE = 2 ** 32;

export function seedPrng(seed: number): PrngState {
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError(`seed must be a safe integer, got ${seed}`);
  }
  return Number(BigInt.asUintN(32, BigInt(seed)));
}

export function nextUint32(state: PrngState): Drawn<number> {
  const next = (state + 0x6d2b79f5) >>> 0;
  let z = next;
  z = Math.imul(z ^ (z >>> 15), z | 1);
  z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
  return { value: (z ^ (z >>> 14)) >>> 0, state: next };
}

/** A uniform integer in [0, bound), by rejection sampling (no modulo bias). */
export function randomInt(state: PrngState, bound: number): Drawn<number> {
  if (!Number.isInteger(bound) || bound < 1 || bound > UINT32_RANGE) {
    throw new RangeError(`bound must be an integer in [1, 2^32], got ${bound}`);
  }
  const limit = UINT32_RANGE - (UINT32_RANGE % bound);
  let drawn = nextUint32(state);
  while (drawn.value >= limit) {
    drawn = nextUint32(drawn.state);
  }
  return { value: drawn.value % bound, state: drawn.state };
}

/** A uniformly shuffled copy (Fisher-Yates); the input is not changed. */
export function shuffle<T>(state: PrngState, items: readonly T[]): Drawn<T[]> {
  const result = [...items];
  let current = state;
  for (let i = result.length - 1; i > 0; i--) {
    const drawn = randomInt(current, i + 1);
    current = drawn.state;
    const j = drawn.value;
    [result[i], result[j]] = [result[j] as T, result[i] as T];
  }
  return { value: result, state: current };
}
