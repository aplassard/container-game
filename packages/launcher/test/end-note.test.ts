import { describe, expect, it } from "vitest";
import { endNote } from "../src/launcher.js";

describe("the game finished line", () => {
  it("says why a game ended early, and nothing for the end by the supply", () => {
    expect(endNote("supplyExhausted")).toBe("");
    expect(endNote(undefined)).toBe("");
    expect(endNote("deadEconomy")).toBe(" early: no one could act any more");
    expect(endNote("idleSeats")).toBe(
      " early: a player stopped taking turns, and no one else could act any more",
    );
  });
});
