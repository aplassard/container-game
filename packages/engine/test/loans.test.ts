// Requesting and repaying loans (pg. 16-17, R-RULE-12e/12f), and loans riding along with the
// moves that pay (R-AUC-6, R-RULE-23).

import { describe, expect, it } from "vitest";
import { type GameState, legalMoves, totalCash, validate } from "../src/index.js";
import {
  counts,
  eventTypes,
  expectRejected,
  factory,
  fixture,
  giveHarborLots,
  harbor,
  openId,
  play,
  playAll,
  player,
  setCash,
  setLoans,
} from "./fixtures.js";

const WAREHOUSE = { kind: "build", building: "warehouse" } as const;
const REPRICE = { kind: "reprice", district: "harbor", lots: harbor() } as const;

/** Player 0's fixture turn with `cash` in hand and `loans` outstanding. */
function withCash(cash: number, loans = 0): GameState {
  const state = fixture();
  setCash(state, 0, cash);
  setLoans(state, 0, loans);
  return state;
}

describe("takeLoan (free action, pg. 16)", () => {
  it("takes $10 per loan from the supply, uses no action and keeps the turn open", () => {
    const state = withCash(3);
    const supply = state.supply.cash;
    const { state: after, events } = play(state, { kind: "takeLoan", count: 1 });
    expect(player(after, 0).cash).toBe(13);
    expect(player(after, 0).loans).toBe(1);
    expect(after.supply.cash).toBe(supply - 10);
    expect(after.turn.actionsUsed).toBe(0);
    expect(totalCash(after)).toBe(0);
    expect(eventTypes(events)).toEqual(["decisionResolved", "loanTaken", "decisionOpened"]);
    expect(events[1]).toEqual({
      type: "loanTaken",
      player: 0,
      count: 1,
      forced: false,
      visibility: { to: "all" },
    });
    expect(after.openDecisions).toEqual([{ id: 1, kind: "turn", player: 0 }]);
  });

  it("takes 2 at once with no loans outstanding, and is legal after both actions", () => {
    const two = play(withCash(0), { kind: "takeLoan", count: 2 }).state;
    expect([player(two, 0).loans, player(two, 0).cash]).toEqual([2, 20]);
    const done = playAll(withCash(20), [WAREHOUSE, REPRICE]);
    expect(done.turn.actionsUsed).toBe(2);
    expect(player(play(done, { kind: "takeLoan", count: 1 }).state, 0).loans).toBe(1);
  });

  it("rejects more than 2 outstanding (pg. 16)", () => {
    expectRejected(withCash(0, 1), { kind: "takeLoan", count: 2 }, "you may take at most 1 more");
    expectRejected(withCash(0, 2), { kind: "takeLoan", count: 1 }, "maximum of 2 loans");
    expectRejected(withCash(0), { kind: "takeLoan", count: 3 }, "you may take at most 2 more");
  });

  it("rejects malformed counts", () => {
    const state = withCash(0);
    expectRejected(state, { kind: "takeLoan", count: 0 }, "choice.count must be at least 1");
    expectRejected(state, { kind: "takeLoan" }, "choice.count is missing");
    expectRejected(state, { kind: "takeLoan", count: 1.5 }, "whole number");
    expectRejected(state, { kind: "takeLoan", count: 1, loans: 1 }, 'unexpected field "loans"');
  });
});

describe("repayLoan (free action, pg. 17)", () => {
  it("pays $10 per loan from hand to the supply and uses no action", () => {
    const state = withCash(25, 2);
    const supply = state.supply.cash;
    const { state: after, events } = play(state, { kind: "repayLoan", count: 2 });
    expect([player(after, 0).cash, player(after, 0).loans]).toEqual([5, 0]);
    expect(after.supply.cash).toBe(supply + 20);
    expect(after.turn.actionsUsed).toBe(0);
    expect(events[1]).toEqual({
      type: "loanRepaid",
      player: 0,
      count: 2,
      visibility: { to: "all" },
    });
  });

  it("may borrow again immediately after repaying (pg. 17)", () => {
    const after = playAll(withCash(10, 2), [
      { kind: "repayLoan", count: 1 },
      { kind: "takeLoan", count: 1 },
    ]);
    expect([player(after, 0).cash, player(after, 0).loans]).toEqual([10, 2]);
  });

  it("rejects repaying loans not held, or without the cash in hand", () => {
    expectRejected(
      withCash(30, 1),
      { kind: "repayLoan", count: 2 },
      "you have 1 loan(s) outstanding, you are repaying 2",
    );
    expectRejected(withCash(30), { kind: "repayLoan", count: 1 }, "you have 0 loan(s) outstanding");
    expectRejected(
      withCash(9, 1),
      { kind: "repayLoan", count: 1 },
      "repaying 1 loan(s) costs $10 from your hand and you have $9",
    );
    expectRejected(withCash(30, 1), { kind: "repayLoan", count: 0 }, "must be at least 1");
  });
});

describe("loans riding along with a payment (R-AUC-6, R-RULE-23)", () => {
  it("takes the loans first, then pays: Build", () => {
    const state = withCash(3);
    expectRejected(state, WAREHOUSE, "your next warehouse costs $4 and you have $3");
    const { state: after, events } = play(state, { ...WAREHOUSE, loans: 1 });
    expect([player(after, 0).cash, player(after, 0).loans]).toEqual([9, 1]);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "loanTaken",
      "built",
      "decisionOpened",
    ]);
    expect(after.turn.actionsUsed).toBe(1);
  });

  it("accepts loans the payment does not need (a loan is a free action, pg. 16)", () => {
    const after = play(withCash(20), { ...WAREHOUSE, loans: 2 }).state;
    expect([player(after, 0).cash, player(after, 0).loans]).toEqual([36, 2]);
  });

  it("treats loans: 0 as no loans", () => {
    const { events } = play(withCash(20), { ...WAREHOUSE, loans: 0 });
    expect(eventTypes(events)).not.toContain("loanTaken");
  });

  it("rejects loans over the limit, and payments still unaffordable after the loans", () => {
    expectRejected(
      withCash(3, 2),
      { ...WAREHOUSE, loans: 1 },
      "loans: you already have the maximum of 2 loans",
    );
    expectRejected(
      withCash(3, 1),
      { ...WAREHOUSE, loans: 2 },
      "loans: you have 1 loan(s), so you may take at most 1 more",
    );
    expectRejected(
      withCash(1, 1),
      { kind: "build", building: "factory", color: "blue", loans: 0 },
      "your next factory costs $6 and you have $1",
    );
    const poor = withCash(0, 1);
    poor.players[0]?.factories.push("green", "blue");
    poor.supply.factories.green -= 1;
    poor.supply.factories.blue -= 1;
    // Third factory slot: $12, and one loan only brings $10.
    expectRejected(
      poor,
      { kind: "build", building: "factory", color: "white", loans: 1 },
      "your next factory costs $12 and you have $10 (your cash includes the $10 from the 1 loan(s) in this choice)",
    );
  });

  it("pays the union wage with a loan: Produce", () => {
    const state = withCash(0);
    expectRejected(
      state,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) },
      "you cannot pay the $1 union wage",
    );
    const after = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
      loans: 1,
    }).state;
    expect([player(after, 0).cash, player(after, 0).loans, player(after, 2).cash]).toEqual([
      9, 1, 21,
    ]);
  });

  it("pays a Factory Purchase, a Harbor Purchase and an anchor purchase with loans", () => {
    const fp = {
      kind: "factoryPurchase",
      from: 1,
      bought: factory({ 1: { green: 1 } }),
      harborLots: harbor({ 0: { green: 1 } }),
    };
    expectRejected(withCash(1), fp, "these containers cost $2 and you have $1");
    expect(player(play(withCash(1), { ...fp, loans: 1 }).state, 0).cash).toBe(9);

    const docked = withCash(0);
    giveHarborLots(docked, 1, harbor({ 4: { green: 1 } }));
    const anchor = {
      kind: "sail",
      to: { harbor: 1 },
      purchase: { bought: harbor({ 4: { green: 1 } }) },
    };
    player(docked, 0).ship.location = "ocean";
    expectRejected(docked, anchor, "these containers cost $6 and you have $0");
    const anchored = play(docked, { ...anchor, purchase: { ...anchor.purchase, loans: 1 } });
    expect(eventTypes(anchored.events)).toEqual([
      "decisionResolved",
      "loanTaken",
      "sailed",
      "harborPurchased",
      "decisionOpened",
    ]);
    expect(player(anchored.state, 0).cash).toBe(4);

    const hp = { kind: "harborPurchase", bought: harbor({ 4: { green: 1 } }) };
    player(docked, 0).ship.location = { harbor: 1 };
    expectRejected(docked, hp, "these containers cost $6 and you have $0");
    expect(player(play(docked, { ...hp, loans: 1 }).state, 0).ship.cargo).toEqual(
      counts({ green: 1 }),
    );
  });

  it("does not take loans on moves that pay nothing", () => {
    const state = withCash(0);
    expectRejected(state, { ...REPRICE, loans: 1 }, 'unexpected field "loans"');
    player(state, 0).ship.location = { harbor: 1 };
    expectRejected(state, { kind: "sail", to: "ocean", loans: 1 }, 'unexpected field "loans"');
  });

  it("takes the loans of a cash bid before the bid (R-AUC-6, R-RULE-23)", () => {
    const state = withCash(0);
    expectRejected(
      state,
      { kind: "callBank", lotKind: "container", lot: 0, cash: 1 },
      "more than the $0 in your hand",
    );
    expectRejected(
      state,
      { kind: "callBank", lotKind: "container", lot: 0, cash: 11, loans: 1 },
      "(your cash includes the $10 from the 1 loan(s) in this choice)",
    );
    const { state: after, events } = play(state, {
      kind: "callBank",
      lotKind: "container",
      lot: 0,
      cash: 12,
      loans: 2,
    });
    expect(eventTypes(events).slice(1, 3)).toEqual(["loanTaken", "auctionStarted"]);
    expect(player(after, 0).cash).toBe(8);
    expect(player(after, 0).loans).toBe(2);
    expect(after.bank.auctions).toEqual([{ lotKind: "container", lot: 0, holder: 0, cash: 12 }]);
  });
});

describe("legalMoves and loans", () => {
  it("reports loans and offers moves affordable with them, with the loans each needs", () => {
    const moves = legalMoves(withCash(0), 0);
    expect(moves?.loans).toEqual({ outstanding: 0, available: 2, amount: 10 });
    expect(moves?.budget).toBe(20);
    expect(moves?.takeLoan).toEqual({ max: 2 });
    expect(moves?.repayLoan).toBeNull();
    expect(moves?.build.factory?.loansNeeded).toBe(1);
    expect(moves?.build.warehouse?.loansNeeded).toBe(1);
    expect(moves?.produce?.loansNeeded).toBe(1);
    expect(moves?.factoryPurchase?.sellers.map((s) => s.player)).toEqual([1, 2]);
  });

  it("offers nothing that pays at the loan limit with no cash", () => {
    const moves = legalMoves(withCash(0, 2), 0);
    expect(moves?.takeLoan).toBeNull();
    expect(moves?.budget).toBe(0);
    expect(moves?.build).toEqual({ factory: null, warehouse: null });
    expect(moves?.produce).toBeNull();
    expect(moves?.factoryPurchase).toBeNull();
  });

  it("offers repaying as many loans as are held and payable from hand", () => {
    expect(legalMoves(withCash(15, 2), 0)?.repayLoan).toEqual({ max: 1 });
    expect(legalMoves(withCash(25, 2), 0)?.repayLoan).toEqual({ max: 2 });
    expect(legalMoves(withCash(25, 1), 0)?.repayLoan).toEqual({ max: 1 });
  });

  it("still offers the free loan moves after both actions", () => {
    const done = playAll(withCash(20, 1), [WAREHOUSE, REPRICE]);
    const moves = legalMoves(done, openId(done));
    expect(moves?.actionsLeft).toBe(0);
    expect(moves?.takeLoan).toEqual({ max: 1 });
    expect(moves?.repayLoan).toEqual({ max: 1 });
    expect(validate(done, openId(done), { kind: "repayLoan", count: 1 })).toEqual({ ok: true });
  });
});
