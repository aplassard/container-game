// The pay-the-Bank distribution (pg. 14, R-BANK-1, R-RULE-8g), tested directly.

import { describe, expect, it } from "vitest";
import { payCashToBank, payContainersToBank } from "../src/bank.js";
import { type BankAuction, type OffShoreBank, paymentLots } from "../src/index.js";
import { counts } from "./fixtures.js";
import { tileOf } from "./helpers.js";

function bank(auctions: BankAuction[] = []): OffShoreBank {
  return {
    containerLots: [counts(), counts(), counts()],
    cashLots: [1, 2, 3],
    auctionTokens: 2 - auctions.length,
    auctions,
  };
}

/** A token on cash lot `lot` (the container bid tile is on it). */
function onCashLot(lot: 0 | 1 | 2): BankAuction {
  const containers = tileOf();
  containers.factory[0].red = 1;
  return { lotKind: "cash", lot, holder: 1, containers };
}

/** A token on container lot `lot` (the cash bid tile is on it). */
function onContainerLot(lot: 0 | 1 | 2): BankAuction {
  return { lotKind: "container", lot, holder: 2, cash: 1 };
}

describe("paymentLots", () => {
  it("goes one unit at a time from lot I, wrapping after lot III (pg. 14 a, b)", () => {
    expect(paymentLots(bank(), "cash", 0)).toEqual([]);
    expect(paymentLots(bank(), "cash", 5)).toEqual([0, 1, 2, 0, 1]);
    expect(paymentLots(bank(), "container", 4)).toEqual([0, 1, 2, 0]);
  });

  it("skips a lot of the paid kind holding an auction token, whichever lot it is (pg. 14 c)", () => {
    expect(paymentLots(bank([onCashLot(0)]), "cash", 4)).toEqual([1, 2, 1, 2]);
    expect(paymentLots(bank([onCashLot(1)]), "cash", 4)).toEqual([0, 2, 0, 2]);
    expect(paymentLots(bank([onCashLot(2)]), "cash", 4)).toEqual([0, 1, 0, 1]);
    expect(paymentLots(bank([onContainerLot(0)]), "container", 3)).toEqual([1, 2, 1]);
    expect(paymentLots(bank([onContainerLot(1)]), "container", 3)).toEqual([0, 2, 0]);
    expect(paymentLots(bank([onContainerLot(2)]), "container", 3)).toEqual([0, 1, 0]);
  });

  it("ignores tokens on lots of the other kind (5 players: one auction per kind)", () => {
    const both = bank([onCashLot(0), onContainerLot(1)]);
    expect(paymentLots(both, "cash", 3)).toEqual([1, 2, 1]);
    expect(paymentLots(both, "container", 3)).toEqual([0, 2, 0]);
    expect(paymentLots(bank([onContainerLot(0)]), "cash", 3)).toEqual([0, 1, 2]);
  });

  it("asserts that a lot is open (impossible with at most one auction per kind)", () => {
    const blocked = bank([onCashLot(0), onCashLot(1), onCashLot(2)]);
    expect(() => paymentLots(blocked, "cash", 1)).toThrow(/every Bank cash lot/);
  });
});

describe("payCashToBank", () => {
  it("adds the payment to the cash lots and reports the dollars per lot", () => {
    const b = bank();
    expect(payCashToBank(b, 4)).toEqual([2, 1, 1]);
    expect(b.cashLots).toEqual([3, 3, 4]);
  });

  it("is the rulebook's pg. 17 example: $2 with a token on lot II goes to lots I and III", () => {
    const b = bank([onCashLot(1)]);
    expect(payCashToBank(b, 2)).toEqual([1, 0, 1]);
    expect(b.cashLots).toEqual([2, 2, 4]);
  });

  it("starts every payment again at lot I (R-RULE-8g)", () => {
    const b = bank();
    payCashToBank(b, 1);
    expect(payCashToBank(b, 1)).toEqual([1, 0, 0]);
  });
});

describe("payContainersToBank", () => {
  it("places the containers in payment order, skipping a token lot", () => {
    const b = bank([onContainerLot(0)]);
    expect(payContainersToBank(b, ["blue", "red", "blue"])).toEqual([
      { color: "blue", lot: 1 },
      { color: "red", lot: 2 },
      { color: "blue", lot: 1 },
    ]);
    expect(b.containerLots).toEqual([counts(), counts({ blue: 2 }), counts({ red: 1 })]);
  });
});
