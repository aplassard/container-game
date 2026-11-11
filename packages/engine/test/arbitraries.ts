import fc from "fast-check";
import { GAME_LENGTHS, type GameConfig, PLAYER_COUNTS } from "../src/index.js";

export const seedArb = fc.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER });

export const configArb: fc.Arbitrary<GameConfig> = fc.record({
  players: fc.constantFrom(...PLAYER_COUNTS),
  length: fc.constantFrom(...GAME_LENGTHS),
  seed: seedArb,
});

/** Every player count x game length. */
export const ALL_SHAPES = PLAYER_COUNTS.flatMap((players) =>
  GAME_LENGTHS.map((length) => ({ players, length })),
);
