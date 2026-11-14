import { describe, expect, it } from "vitest";
import { type GameState, MAX_LOANS } from "../src/index.js";
import { deadEconomy, deadForNonBorrowingDriver } from "./dead-economy.js";
import {
  cashBid,
  factory,
  fixture,
  giveCargo,
  giveFactoryLots,
  giveScoring,
  setCash,
} from "./fixtures.js";

/** Every player broke, at 2 loans, with empty boards; no auction is active. */
function dead(): GameState {
  const state = fixture();
  for (const p of state.players) {
    giveFactoryLots(state, p.id, factory());
    setCash(state, p.id, 0);
    p.loans = MAX_LOANS;
  }
  return state;
}

describe("the dead economy predicate (R-RULE-36)", () => {
  it("accepts the dead state, scoring-area containers included", () => {
    const state = dead();
    expect(deadEconomy(state)).toBe(true);
    expect(deadForNonBorrowingDriver(state)).toBe(true);
    giveScoring(state, 1, { red: 2 });
    expect(deadEconomy(state)).toBe(true);
  });

  it("rejects near-dead states", () => {
    const withAuction = dead();
    setCash(withAuction, 0, 1);
    cashBid(withAuction, 0, 0, 1);
    expect(deadEconomy(withAuction)).toBe(false);
    expect(deadForNonBorrowingDriver(withAuction)).toBe(false);

    const canBorrow = dead();
    const p1 = canBorrow.players[1];
    if (p1) p1.loans = MAX_LOANS - 1;
    expect(deadEconomy(canBorrow)).toBe(false);
    expect(deadForNonBorrowingDriver(canBorrow)).toBe(true);

    const oneDollar = dead();
    setCash(oneDollar, 2, 1);
    expect(deadEconomy(oneDollar)).toBe(false);
    expect(deadForNonBorrowingDriver(oneDollar)).toBe(false);

    const container = dead();
    giveCargo(container, 0, { blue: 1 });
    expect(deadEconomy(container)).toBe(false);
    expect(deadForNonBorrowingDriver(container)).toBe(false);

    const delivering = dead();
    delivering.delivery = {
      seller: 0,
      phase: "bidding",
      bidders: [],
      runoffBidders: [],
      finalists: [],
    };
    expect(deadEconomy(delivering)).toBe(false);

    const ending = dead();
    ending.phase = "ending";
    expect(deadEconomy(ending)).toBe(false);
  });
});
