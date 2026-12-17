import { randomInt, seedPrng } from "@container/engine";

/** A small seeded random cursor over the engine's pure PRNG (local opponents). */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seedPrng(seed);
  }

  int(bound: number): number {
    if (bound <= 1) return 0;
    const drawn = randomInt(this.state, bound);
    this.state = drawn.state;
    return drawn.value;
  }

  chance(percent: number): boolean {
    return this.int(100) < percent;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.int(items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  }
}
