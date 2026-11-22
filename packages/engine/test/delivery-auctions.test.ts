// Delivery auctions (pg. 15-16), rule by rule: Sail to Container Island, sealed bids, reveal,
// the runoff, the seller's decision, settlement and the end of the seller's turn. Every rejection
// goes through the strict path (expectRejected: checkMove, validate, resolve, state unchanged).

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type ColorCounts,
  checkInvariants,
  createGame,
  type DecisionKind,
  type DeliveryAuctionState,
  defaultChoice,
  deliveryBidMoves,
  findViolations,
  type GameEvent,
  type GameState,
  legalMoves,
  MAX_BID_AMOUNT,
  resolve,
  runoffBidMoves,
  sellerMoves,
  totalCash,
  validate,
  viewFor,
} from "../src/index.js";
import {
  cashBid,
  containerBid,
  counts,
  deepFreeze,
  eventTypes,
  expectRejected,
  fixture,
  giveCargo,
  play,
  player,
  setCash,
  setLoans,
  setSupply,
  structuredCloneJson,
} from "./fixtures.js";
import { sealedRoundLeaks } from "./sealed.js";

const ISLAND = { kind: "sail", to: "island" } as const;

/**
 * An N-player game in `seller`'s actions step, its ship in the ocean with `cargo`, every player
 * with $20 and no loans. Its only open decision is the seller's turn move.
 */
function atOcean(
  players: 3 | 4 | 5 = 3,
  seller = 0,
  cargo: Partial<ColorCounts> = { white: 2 },
): GameState {
  const state = players === 3 ? fixture() : createGame({ players, length: "standard", seed: 11 });
  state.turn.activePlayer = seller;
  state.turn.step = "actions";
  state.openDecisions = [{ id: state.nextDecisionId, kind: "turn", player: seller }];
  state.nextDecisionId += 1;
  for (const p of state.players) setCash(state, p.id, 20);
  player(state, seller).ship.location = "ocean";
  giveCargo(state, seller, cargo);
  checkInvariants(state);
  return state;
}

function auction(state: GameState): DeliveryAuctionState {
  if (!state.delivery) throw new Error("no delivery auction");
  return state.delivery;
}

function idOf(state: GameState, kind: DecisionKind, owner: number): number {
  const decision = state.openDecisions.find((d) => d.kind === kind && d.player === owner);
  if (!decision) throw new Error(`no open ${kind} decision for player ${owner}`);
  return decision.id;
}

/** Resolves `owner`'s open decision of `kind`; the choice must be legal. Checks invariants. */
function act(
  state: GameState,
  kind: DecisionKind,
  owner: number,
  choice: unknown,
): { state: GameState; events: GameEvent[] } {
  const id = idOf(state, kind, owner);
  const verdict = validate(state, id, choice);
  if (!verdict.ok) throw new Error(`expected a legal choice, got: ${verdict.reason}`);
  const result = resolve(deepFreeze(structuredCloneJson(state)), id, choice, "player");
  checkInvariants(result.state);
  return result;
}

const loansOf = (loans: number) => (loans > 0 ? { loans } : {});

function bid(state: GameState, bidder: number, amount: number, loans = 0) {
  return act(state, "deliveryBid", bidder, { kind: "deliveryBid", amount, ...loansOf(loans) });
}

function runoff(state: GameState, bidder: number, amount: number, loans = 0) {
  return act(state, "runoffBid", bidder, { kind: "runoffBid", amount, ...loansOf(loans) });
}

function decide(state: GameState, choice: unknown) {
  return act(state, "sellerDecision", auction(state).seller, choice);
}

/**
 * The open sealed round's fixed close (R-AUC-7), as the server resolves it at the round's close
 * time: its default, once no bid of the round is open.
 */
function close(state: GameState): { state: GameState; events: GameEvent[] } {
  const id = auction(state).closeDecision;
  if (id === null) throw new Error("no open sealed round");
  return act(state, "roundClose", auction(state).seller, defaultChoice(state, id));
}

/** Closes the open sealed round if none of its bids is open. */
function closeIfDone(state: GameState): GameState {
  const open = state.openDecisions.some((d) => d.kind === "deliveryBid" || d.kind === "runoffBid");
  return open || state.delivery?.closeDecision == null ? state : close(state).state;
}

/** Initial bids by bidder, resolved in the given order; the round then closes once all are in. */
function bids(state: GameState, amounts: [number, number][]): GameState {
  return closeIfDone(amounts.reduce((s, [p, a]) => bid(s, p, a).state, state));
}

function runoffs(state: GameState, amounts: [number, number][]): GameState {
  return closeIfDone(amounts.reduce((s, [p, a]) => runoff(s, p, a).state, state));
}

const sailed = (state: GameState): GameState => play(state, ISLAND).state;

function rejectFor(
  state: GameState,
  kind: DecisionKind,
  owner: number,
  choice: unknown,
  reason: string | RegExp,
): void {
  expectRejected(state, choice, reason, idOf(state, kind, owner));
}

describe("Sail to Container Island (pg. 11, 15)", () => {
  it("opens the auction of all the cargo, one sealed bid decision per opponent, no turn move", () => {
    const state = atOcean();
    const { state: after, events } = play(state, ISLAND);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "sailed",
      "deliveryStarted",
      "decisionOpened",
      "decisionOpened",
      "decisionOpened",
    ]);
    expect(events.every((e) => e.visibility.to === "all")).toBe(true);
    expect(events[2]).toEqual({
      type: "deliveryStarted",
      seller: 0,
      cargo: counts({ white: 2 }),
      bidders: [1, 2],
      visibility: { to: "all" },
    });
    expect(after.delivery).toEqual({
      seller: 0,
      phase: "bidding",
      bidders: after.openDecisions.slice(0, 2).map((d) => ({
        player: d.player,
        bidDecision: d.id,
        bid: null,
        bidLoans: 0,
        runoffDecision: null,
        runoffBid: null,
        runoffLoans: 0,
        escrow: 0,
      })),
      runoffBidders: [],
      finalists: [],
      closeDecision: after.openDecisions[2]?.id,
    });
    // All bids open at once; the seller has nothing to decide (R-PROTO-7), only the round's
    // fixed close, issued after the bids (R-AUC-7).
    expect(after.openDecisions.map((d) => [d.kind, d.player])).toEqual([
      ["deliveryBid", 1],
      ["deliveryBid", 2],
      ["roundClose", 0],
    ]);
    expect(after.turn.actionsUsed).toBe(1);
    expect(player(after, 0).ship).toEqual({ location: "island", cargo: counts({ white: 2 }) });
  });

  it("issues the bid decisions in turn order after the seller (4 players, seller 2)", () => {
    const after = sailed(atOcean(4, 2));
    expect(auction(after).bidders.map((b) => b.player)).toEqual([3, 0, 1]);
    expect(after.openDecisions.map((d) => d.player)).toEqual([3, 0, 1, 2]);
    const ids = after.openDecisions.map((d) => d.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  it("opens 4 sealed bids at once with 5 players", () => {
    const after = sailed(atOcean(5));
    expect(after.openDecisions.map((d) => [d.kind, d.player])).toEqual([
      ["deliveryBid", 1],
      ["deliveryBid", 2],
      ["deliveryBid", 3],
      ["deliveryBid", 4],
      ["roundClose", 0],
    ]);
  });

  it("rejects an empty ship (R-RULE-4) and is not offered then", () => {
    const state = atOcean(3, 0, {});
    expectRejected(state, ISLAND, "your ship is empty");
    expect(legalMoves(state, state.openDecisions[0]?.id ?? -1)?.sail?.island).toBe(false);
    expect(legalMoves(atOcean(), atOcean().openDecisions[0]?.id ?? -1)?.sail?.island).toBe(true);
  });

  it("rejects sailing there from a harbor or the Bank: through the ocean first (pg. 11)", () => {
    for (const location of [{ harbor: 1 }, "bank"] as const) {
      const state = atOcean();
      player(state, 0).ship.location = location;
      expectRejected(state, ISLAND, "sail to the ocean first");
      expect(legalMoves(state, state.openDecisions[0]?.id ?? -1)?.sail?.island).toBe(false);
    }
  });

  it("rejects it with no action left", () => {
    const state = atOcean();
    state.turn.actionsUsed = 2;
    expectRejected(state, ISLAND, "you have taken your 2 actions");
  });

  it("is legal after a Call Bank earlier in the turn (R-RULE-6), the tile cash unavailable", () => {
    const state = atOcean();
    cashBid(state, 0, 0, 5);
    state.turn.calledBank = true;
    state.turn.actionsUsed = 1;
    checkInvariants(state);
    expect(validate(state, state.openDecisions[0]?.id, ISLAND)).toEqual({ ok: true });
  });
});

describe("sealed bids (pg. 15, R-AUC-1, R-AUC-6)", () => {
  it("moves an accepted bid from hand to escrow at once and tells only the bidder the amount", () => {
    const { state, events } = bid(sailed(atOcean()), 1, 7);
    expect(player(state, 1).cash).toBe(13);
    expect(auction(state).bidders[0]).toMatchObject({
      player: 1,
      bid: 7,
      bidLoans: 0,
      runoffBid: null,
      escrow: 7,
    });
    // Every event is the bidder's own: the others cannot tell it has bid (R-AUC-7).
    expect(events.every((e) => e.visibility.to === "player" && e.visibility.player === 1)).toBe(
      true,
    );
    expect(events.slice(1)).toEqual([
      { type: "bidPlaced", player: 1, visibility: { to: "player", player: 1 } },
      {
        type: "bidEscrowed",
        player: 1,
        round: "initial",
        amount: 7,
        visibility: { to: "player", player: 1 },
      },
    ]);
    expect(sealedRoundLeaks(events, 1)).toEqual([]);
    // The round stays open for player 2; nothing is revealed.
    expect(state.openDecisions.map((d) => [d.kind, d.player])).toEqual([
      ["deliveryBid", 2],
      ["roundClose", 0],
    ]);
    expect(auction(state).phase).toBe("bidding");
    expect(totalCash(state)).toBe(0);
  });

  it("accepts a $0 bid (R-RULE-5a)", () => {
    const { state } = bid(sailed(atOcean()), 2, 0);
    expect(auction(state).bidders[1]).toMatchObject({
      player: 2,
      bid: 0,
      runoffBid: null,
      escrow: 0,
    });
  });

  it("rejects a bid above the cash in hand, taking no loan", () => {
    const state = sailed(atOcean());
    rejectFor(
      state,
      "deliveryBid",
      1,
      { kind: "deliveryBid", amount: 21 },
      "more than the $20 in your hand",
    );
    rejectFor(
      state,
      "deliveryBid",
      1,
      { kind: "deliveryBid", amount: 31, loans: 1 },
      "more than the $30 in your hand (including the $10 from the 1 loan(s) in this choice)",
    );
    rejectFor(state, "deliveryBid", 1, { kind: "deliveryBid", amount: 41, loans: 2 }, "$40");
  });

  it("takes loans before the bid, even on another player's turn (pg. 16 example)", () => {
    const { state, events } = bid(sailed(atOcean()), 1, 25, 1);
    expect(player(state, 1)).toMatchObject({ cash: 5, loans: 1 });
    expect(auction(state).bidders[0]?.escrow).toBe(25);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "loanTaken",
      "bidPlaced",
      "bidEscrowed",
    ]);
    // The loan is public at once, like every loan card (pg. 16, R-RULE-13; owner decision
    // 2026-11-18); the bid and whether it was made stay the bidder's own.
    expect(events[1]).toEqual({
      type: "loanTaken",
      player: 1,
      count: 1,
      forced: false,
      visibility: { to: "all" },
    });
    expect(events.filter((e) => e.visibility.to === "all")).toEqual([events[1]]);
    expect(auction(state).bidders[0]?.bidLoans).toBe(1);
    expect(sealedRoundLeaks(events, 1)).toEqual([]);
    const two = bid(sailed(atOcean()), 2, 40, 2).state;
    expect(player(two, 2)).toMatchObject({ cash: 0, loans: 2 });
  });

  it("rejects loans beyond the limit of 2 (pg. 16): a bidder at 2 loans cannot borrow", () => {
    const state = sailed(atOcean());
    setLoans(state, 1, 2);
    setLoans(state, 2, 1);
    rejectFor(
      state,
      "deliveryBid",
      1,
      { kind: "deliveryBid", amount: 5, loans: 1 },
      "maximum of 2 loans",
    );
    rejectFor(
      state,
      "deliveryBid",
      2,
      { kind: "deliveryBid", amount: 5, loans: 2 },
      "at most 1 more",
    );
    expect(bid(state, 1, 20).state.players[1]?.cash).toBe(0);
  });

  it("cannot use the cash on a Bank bid tile (pg. 12, R-RULE-5i)", () => {
    const state = atOcean();
    cashBid(state, 1, 0, 5);
    const open = sailed(state);
    rejectFor(
      open,
      "deliveryBid",
      1,
      { kind: "deliveryBid", amount: 16 },
      "the cash on your Bank bid tile cannot be used",
    );
    expect(deliveryBidMoves(open, idOf(open, "deliveryBid", 1), 1)?.maxAmount).toBe(35);
    expect(player(bid(open, 1, 15).state, 1).cash).toBe(0);
  });

  it("applies each bid once: a resolved bid decision is closed", () => {
    const state = sailed(atOcean());
    const id = idOf(state, "deliveryBid", 1);
    const after = bid(state, 1, 3).state;
    expectRejected(after, { kind: "deliveryBid", amount: 3 }, `decision ${id} is not open`, id);
  });

  it("rejects malformed bids with a reason naming the field", () => {
    const state = sailed(atOcean());
    const cases: [unknown, string][] = [
      [{ kind: "deliveryBid", amount: -1 }, "choice.amount must not be negative"],
      [{ kind: "deliveryBid", amount: 1.5 }, "choice.amount must be a whole number"],
      [{ kind: "deliveryBid", amount: "5" }, "choice.amount must be a whole number"],
      [{ kind: "deliveryBid" }, "choice.amount is missing"],
      [{ kind: "deliveryBid", amount: MAX_BID_AMOUNT + 1 }, "choice.amount is too large"],
      [{ kind: "deliveryBid", amount: 1, loans: -1 }, "choice.loans must not be negative"],
      [{ kind: "deliveryBid", amount: 1, winner: 1 }, 'unexpected field "winner"'],
      [{ kind: "runoffBid", amount: 0 }, 'takes a {"kind": "deliveryBid"} choice'],
      [{ kind: "seller", action: "accept" }, 'takes a {"kind": "deliveryBid"} choice'],
      [{ kind: "endTurn" }, 'takes a {"kind": "deliveryBid"} choice'],
      [{ kind: "takeLoan", count: 1 }, 'take loans with the "loans" field of your bid'],
      [{ kind: "repayLoan", count: 1 }, "cannot repay loans during a delivery auction"],
    ];
    for (const [choice, reason] of cases) rejectFor(state, "deliveryBid", 1, choice, reason);
  });
});

describe("reveal and winner (pg. 15-16, R-AUC-8)", () => {
  it("the last bid closes nothing: the round stays open until its fixed close (R-AUC-7)", () => {
    const first = bid(sailed(atOcean()), 2, 4).state;
    const { state, events } = bid(first, 1, 7);
    expect(eventTypes(events)).toEqual(["decisionResolved", "bidPlaced", "bidEscrowed"]);
    expect(sealedRoundLeaks(events, 1)).toEqual([]);
    expect(auction(state).phase).toBe("bidding");
    expect(state.openDecisions.map((d) => [d.kind, d.player])).toEqual([["roundClose", 0]]);
    // Only the bidders' own events differ from a round in which no one bid yet.
    expect(validate(state, auction(state).closeDecision, { kind: "roundClose" })).toEqual({
      ok: true,
    });
  });

  it("a round's close needs every bid in, and takes only its default", () => {
    const first = bid(sailed(atOcean()), 2, 4).state;
    const id = auction(first).closeDecision;
    expectRejected(first, { kind: "roundClose" }, "a bid of this round is still open", id ?? -1);
    expectRejected(
      bid(first, 1, 0).state,
      { kind: "roundClose", now: true },
      'unexpected field "now"',
      id ?? -1,
    );
    expect(defaultChoice(first, id)).toEqual({ kind: "roundClose" });
  });

  it("a single highest bid: the close reveals every bid and opens the seller decision", () => {
    const first = bid(bid(sailed(atOcean()), 2, 4).state, 1, 7).state;
    const { state, events } = close(first);
    expect(eventTypes(events)).toEqual(["decisionResolved", "bidsRevealed", "decisionOpened"]);
    expect(events.every((e) => e.visibility.to === "all")).toBe(true);
    expect(events[1]).toMatchObject({
      type: "bidsRevealed",
      seller: 0,
      bids: [
        { player: 1, amount: 7, loans: 0 },
        { player: 2, amount: 4, loans: 0 },
      ],
      visibility: { to: "all" },
    });
    expect(auction(state)).toMatchObject({
      phase: "sellerDecision",
      runoffBidders: [],
      finalists: [1],
    });
    expect(state.openDecisions.map((d) => [d.kind, d.player])).toEqual([["sellerDecision", 0]]);
    // Escrow stays until settlement (R-AUC-1).
    expect(auction(state).bidders.map((b) => b.escrow)).toEqual([7, 4]);
  });

  it("a tie for the highest bid opens a runoff among exactly the tied bidders (4 players)", () => {
    const state = sailed(atOcean(4));
    const { state: after, events } = close(
      bid(
        bids(state, [
          [1, 5],
          [2, 3],
        ]),
        3,
        5,
      ).state,
    );
    expect(eventTypes(events).slice(1)).toEqual([
      "bidsRevealed",
      "runoffStarted",
      "decisionOpened",
      "decisionOpened",
      "decisionOpened",
    ]);
    expect(events[2]).toMatchObject({ type: "runoffStarted", players: [1, 3] });
    expect(auction(after)).toMatchObject({ phase: "runoff", runoffBidders: [1, 3], finalists: [] });
    // The runoff has its own fixed close (R-AUC-7).
    expect(after.openDecisions.map((d) => [d.kind, d.player])).toEqual([
      ["runoffBid", 1],
      ["runoffBid", 3],
      ["roundClose", 0],
    ]);
    expect(auction(after).closeDecision).toBe(after.openDecisions[2]?.id);
  });

  it("all $0 bids tie: everyone runs off (R-RULE-5a)", () => {
    const after = bids(sailed(atOcean()), [
      [1, 0],
      [2, 0],
    ]);
    expect(auction(after)).toMatchObject({ phase: "runoff", runoffBidders: [1, 2] });
  });

  it("only the top of a 3-way tie runs off (5 players)", () => {
    const after = bids(sailed(atOcean(5)), [
      [4, 1],
      [1, 4],
      [3, 2],
      [2, 4],
    ]);
    expect(auction(after).runoffBidders).toEqual([1, 2]);
    expect(after.openDecisions.map((d) => d.player)).toEqual([1, 2, 0]);
  });

  it("orders the runoff bidders and their decisions in turn order after the seller", () => {
    const after = bids(sailed(atOcean(4, 2)), [
      [1, 5],
      [0, 1],
      [3, 5],
    ]);
    expect(auction(after).runoffBidders).toEqual([3, 1]);
    expect(after.openDecisions.map((d) => d.player)).toEqual([3, 1, 2]);
  });
});

describe("the runoff (pg. 16, R-RULE-5c)", () => {
  const tied = (): GameState =>
    bids(sailed(atOcean()), [
      [1, 15],
      [2, 15],
    ]);

  it("is validated against what is left in the hand and escrowed on acceptance", () => {
    const state = tied();
    rejectFor(
      state,
      "runoffBid",
      1,
      { kind: "runoffBid", amount: 6 },
      "runoff bid of $6 is more than the $5 in your hand",
    );
    const { state: after, events } = runoff(state, 1, 5);
    expect(auction(after).bidders[0]).toMatchObject({
      player: 1,
      bid: 15,
      runoffBid: 5,
      runoffLoans: 0,
      escrow: 20,
    });
    expect(auction(after).bidders.map((b) => b.runoffDecision)).toEqual(
      state.openDecisions.filter((d) => d.kind === "runoffBid").map((d) => d.id),
    );
    expect(player(after, 1).cash).toBe(0);
    expect(events.slice(1)).toEqual([
      { type: "runoffBidPlaced", player: 1, visibility: { to: "player", player: 1 } },
      {
        type: "bidEscrowed",
        player: 1,
        round: "runoff",
        amount: 5,
        visibility: { to: "player", player: 1 },
      },
    ]);
    expect(sealedRoundLeaks(events, 1)).toEqual([]);
  });

  it("takes loans first; the runoff's close reveals totals and opens the seller decision", () => {
    const { state: last, events: bidEvents } = runoff(runoff(tied(), 1, 5).state, 2, 12, 1);
    expect(player(last, 2)).toMatchObject({ cash: 3, loans: 1 });
    expect(eventTypes(bidEvents)).toEqual([
      "decisionResolved",
      "loanTaken",
      "runoffBidPlaced",
      "bidEscrowed",
    ]);
    expect(sealedRoundLeaks(bidEvents, 2)).toEqual([]);
    const { state, events } = close(last);
    expect(eventTypes(events)).toEqual(["decisionResolved", "runoffRevealed", "decisionOpened"]);
    expect(events[1]).toMatchObject({
      bids: [
        { player: 1, amount: 5, loans: 0, total: 20 },
        { player: 2, amount: 12, loans: 1, total: 27 },
      ],
    });
    expect(auction(state)).toMatchObject({ phase: "sellerDecision", finalists: [2] });
  });

  it("happens once: a tie that survives goes to the seller, not to a second runoff", () => {
    const after = runoffs(tied(), [
      [1, 2],
      [2, 2],
    ]);
    expect(auction(after)).toMatchObject({ phase: "sellerDecision", finalists: [1, 2] });
    expect(after.openDecisions.map((d) => d.kind)).toEqual(["sellerDecision"]);
  });

  it("rejects malformed runoff bids", () => {
    const state = tied();
    rejectFor(
      state,
      "runoffBid",
      1,
      { kind: "deliveryBid", amount: 0 },
      'takes a {"kind": "runoffBid"} choice',
    );
    rejectFor(state, "runoffBid", 1, { kind: "runoffBid", amount: -2 }, "must not be negative");
    rejectFor(state, "runoffBid", 1, { kind: "runoffBid", amount: 0, loans: 3 }, "at most 2 more");
  });
});

describe("the seller accepts (pg. 15-16, Government Subsidy)", () => {
  const decided = (): GameState =>
    bids(sailed(atOcean()), [
      [1, 7],
      [2, 4],
    ]);

  it("gets the winning bid plus an equal subsidy; cargo to the winner; losers refunded; turn ends", () => {
    const state = decided();
    const supply = state.supply.cash;
    const { state: after, events } = decide(state, { kind: "seller", action: "accept" });
    expect(player(after, 0).cash).toBe(34);
    expect(player(after, 1).cash).toBe(13);
    expect(player(after, 2).cash).toBe(20);
    expect(after.supply.cash).toBe(supply - 7);
    // "you earn double the amount the highest bidder pays" (pg. 16).
    expect(player(after, 0).cash - 20).toBe(2 * (20 - player(after, 1).cash));
    expect(player(after, 1).scoringArea).toEqual(counts({ white: 2 }));
    expect(player(after, 0).ship).toEqual({ location: "island", cargo: counts() });
    expect(after.delivery).toBeNull();
    expect(events[1]).toEqual({
      type: "deliverySettled",
      action: "accept",
      seller: 0,
      winner: 1,
      price: 7,
      subsidy: 7,
      containers: counts({ white: 2 }),
      to: 1,
      refunds: [{ player: 2, amount: 4 }],
      visibility: { to: "all" },
    });
    expect(events[2]).toMatchObject({ type: "turnEnded", player: 0, actionsUsed: 1 });
    expect(events[3]).toMatchObject({ type: "turnStarted", player: 1 });
    expect(after.turn.activePlayer).toBe(1);
    expect(after.openDecisions.every((d) => d.player === 1)).toBe(true);
  });

  it("after a runoff, the winner pays the total and the subsidy equals it (R-RULE-5j)", () => {
    const state = runoffs(
      bids(sailed(atOcean()), [
        [1, 5],
        [2, 5],
      ]),
      [
        [1, 3],
        [2, 0],
      ],
    );
    const { state: after, events } = decide(state, { kind: "seller", action: "accept" });
    expect(events[1]).toMatchObject({
      winner: 1,
      price: 8,
      subsidy: 8,
      refunds: [{ player: 2, amount: 5 }],
    });
    expect(player(after, 0).cash).toBe(36);
    expect(player(after, 1).cash).toBe(12);
    expect(player(after, 2).cash).toBe(20);
  });

  it("names the winner among finalists still tied after the runoff (pg. 16)", () => {
    const state = runoffs(
      bids(sailed(atOcean()), [
        [1, 4],
        [2, 4],
      ]),
      [
        [1, 2],
        [2, 2],
      ],
    );
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept" },
      "players 1, 2 are still tied at $6 after the runoff: name the winner",
    );
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept", winner: 0 },
      "player 0 did not make the highest bid: the winner must be one of players 1, 2",
    );
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept", winner: 7 },
      "player 7 did not make the highest bid",
    );
    const { state: after, events } = decide(state, { kind: "seller", action: "accept", winner: 2 });
    expect(events[1]).toMatchObject({ winner: 2, price: 6, refunds: [{ player: 1, amount: 6 }] });
    expect(player(after, 2).scoringArea).toEqual(counts({ white: 2 }));
    expect(player(after, 1).cash).toBe(20);
  });

  it("may take loans with an accept, before settlement (pg. 16, R-AUC-6)", () => {
    for (const loans of [1, 2]) {
      const state = decided();
      const supply = state.supply.cash;
      const { state: after, events } = decide(state, { kind: "seller", action: "accept", loans });
      expect(eventTypes(events).slice(0, 3)).toEqual([
        "decisionResolved",
        "loanTaken",
        "deliverySettled",
      ]);
      expect(events[1]).toEqual({
        type: "loanTaken",
        player: 0,
        count: loans,
        forced: false,
        visibility: { to: "all" },
      });
      expect(player(after, 0)).toMatchObject({ cash: 20 + 10 * loans + 14, loans });
      expect(after.supply.cash).toBe(supply - 10 * loans - 7);
    }
    // With a tie the winner is still required, loans or not.
    const tied = runoffs(
      bids(sailed(atOcean()), [
        [1, 4],
        [2, 4],
      ]),
      [
        [1, 2],
        [2, 2],
      ],
    );
    rejectFor(
      tied,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept", loans: 1 },
      "name the winner",
    );
    const { state: named } = decide(tied, {
      kind: "seller",
      action: "accept",
      winner: 2,
      loans: 1,
    });
    expect(player(named, 0).loans).toBe(1);
  });

  it("rejects loans on an accept beyond the limit of 2, state unchanged", () => {
    const state = decided();
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept", loans: 3 },
      "at most 2 more",
    );
    setLoans(state, 0, 2);
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept", loans: 1 },
      "maximum of 2 loans",
    );
    // The timeout default still takes no loan.
    expect(defaultChoice(state, idOf(state, "sellerDecision", 0))).toEqual({
      kind: "seller",
      action: "accept",
    });
  });

  it("accepts naming the single finalist, and rejects naming a loser", () => {
    const state = decided();
    expect(
      validate(state, idOf(state, "sellerDecision", 0), {
        kind: "seller",
        action: "accept",
        winner: 1,
      }),
    ).toEqual({ ok: true });
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept", winner: 2 },
      "the winner must be player 1",
    );
  });

  it("with 4 players, a bidder outside a 2-way runoff cannot be named", () => {
    const state = runoffs(
      bids(sailed(atOcean(4)), [
        [1, 5],
        [2, 5],
        [3, 2],
      ]),
      [
        [1, 1],
        [2, 1],
      ],
    );
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "accept", winner: 3 },
      "did not make the highest bid",
    );
    const { events } = decide(state, { kind: "seller", action: "accept", winner: 2 });
    expect(events[1]).toMatchObject({
      winner: 2,
      price: 6,
      refunds: [
        { player: 1, amount: 6 },
        { player: 3, amount: 2 },
      ],
    });
  });
});

describe("the seller buys out (pg. 16, R-AUC-5, R-RULE-5d-f)", () => {
  const decided = (): GameState =>
    bids(sailed(atOcean()), [
      [1, 7],
      [2, 4],
    ]);

  it("pays the winning bid into the Bank cash lots from lot I and keeps the cargo; all refunded", () => {
    const state = decided();
    const [l1, l2, l3] = state.bank.cashLots;
    const supply = state.supply.cash;
    const { state: after, events } = decide(state, { kind: "seller", action: "buyout" });
    expect(player(after, 0).cash).toBe(13);
    expect(player(after, 1).cash).toBe(20);
    expect(player(after, 2).cash).toBe(20);
    expect(after.bank.cashLots).toEqual([l1 + 3, l2 + 2, l3 + 2]);
    expect(after.supply.cash).toBe(supply);
    expect(player(after, 0).scoringArea).toEqual(counts({ white: 2 }));
    expect(player(after, 1).scoringArea).toEqual(counts());
    expect(events[1]).toEqual({
      type: "deliverySettled",
      action: "buyout",
      seller: 0,
      price: 7,
      paid: [3, 2, 2],
      containers: counts({ white: 2 }),
      to: 0,
      refunds: [
        { player: 1, amount: 7 },
        { player: 2, amount: 4 },
      ],
      visibility: { to: "all" },
    });
    expect(events[2]).toMatchObject({ type: "turnEnded", player: 0 });
  });

  it("skips a Bank cash lot holding an auction token (R-BANK-1)", () => {
    const state = atOcean();
    containerBid(state, 2, 0, "blue");
    const { events } = decide(
      bids(sailed(state), [
        [1, 7],
        [2, 4],
      ]),
      { kind: "seller", action: "buyout" },
    );
    expect(events[1]).toMatchObject({ action: "buyout", paid: [0, 4, 3] });
  });

  it("is legal only if the seller can pay, with loans taken first in the same choice", () => {
    const base = atOcean();
    setCash(base, 0, 3);
    const state = bids(sailed(base), [
      [1, 7],
      [2, 4],
    ]);
    const id = idOf(state, "sellerDecision", 0);
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "buyout" },
      "buying out costs the winning bid of $7 and you have $3 in your hand",
    );
    expect(sellerMoves(state, id, 0)?.buyout).toEqual({ price: 7, loansNeeded: 1 });
    const { state: after, events } = decide(state, { kind: "seller", action: "buyout", loans: 1 });
    expect(player(after, 0)).toMatchObject({ cash: 6, loans: 1 });
    expect(eventTypes(events).slice(0, 3)).toEqual([
      "decisionResolved",
      "loanTaken",
      "deliverySettled",
    ]);
    setLoans(state, 0, 2);
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "buyout", loans: 1 },
      "maximum of 2 loans",
    );
    expect(sellerMoves(state, id, 0)?.buyout).toBeNull();
  });

  it("is unavailable when even every loan does not cover the price", () => {
    const base = atOcean();
    setCash(base, 0, 3);
    setCash(base, 1, 30);
    const state = bids(sailed(base), [
      [1, 30],
      [2, 4],
    ]);
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "buyout", loans: 2 },
      "you have $23 in your hand (including the $20 from the 2 loan(s)",
    );
    expect(sellerMoves(state, idOf(state, "sellerDecision", 0), 0)?.buyout).toBeNull();
  });

  it("cannot use the seller's own Bank bid tile cash", () => {
    const base = atOcean();
    cashBid(base, 0, 0, 5);
    base.turn.calledBank = true;
    base.turn.actionsUsed = 1;
    const state = bids(sailed(base), [
      [1, 16],
      [2, 4],
    ]);
    expect(player(state, 0).cash).toBe(15);
    rejectFor(
      state,
      "sellerDecision",
      0,
      { kind: "seller", action: "buyout" },
      "costs the winning bid of $16 and you have $15",
    );
    expect(sellerMoves(state, idOf(state, "sellerDecision", 0), 0)?.buyout).toEqual({
      price: 16,
      loansNeeded: 1,
    });
  });

  it("costs $0 after all-$0 bids and runoff: the Bank gets nothing, the seller keeps the cargo (R-RULE-5e)", () => {
    const state = runoffs(
      bids(sailed(atOcean()), [
        [1, 0],
        [2, 0],
      ]),
      [
        [1, 0],
        [2, 0],
      ],
    );
    expect(auction(state).finalists).toEqual([1, 2]);
    const lots = [...state.bank.cashLots];
    const { state: after, events } = decide(state, { kind: "seller", action: "buyout" });
    expect(events[1]).toMatchObject({ action: "buyout", price: 0, paid: [0, 0, 0], refunds: [] });
    expect(after.bank.cashLots).toEqual(lots);
    expect(player(after, 0).scoringArea).toEqual(counts({ white: 2 }));
  });

  it("returns every tied bidder's bid when a surviving tie is bought out (pg. 16)", () => {
    const state = runoffs(
      bids(sailed(atOcean()), [
        [1, 4],
        [2, 4],
      ]),
      [
        [1, 2],
        [2, 2],
      ],
    );
    const { events } = decide(state, { kind: "seller", action: "buyout" });
    expect(events[1]).toMatchObject({
      price: 6,
      refunds: [
        { player: 1, amount: 6 },
        { player: 2, amount: 6 },
      ],
    });
  });

  it("rejects malformed seller choices", () => {
    const state = decided();
    const cases: [unknown, string][] = [
      [{ kind: "seller", action: "accept", loans: -1 }, "choice.loans must not be negative"],
      [{ kind: "seller", action: "accept", loans: 0.5 }, "choice.loans must be a whole number"],
      [{ kind: "seller", action: "accept", loans: "1" }, "choice.loans must be a whole number"],
      [{ kind: "seller", action: "accept", loans: 1e9 }, "choice.loans is too large"],
      [{ kind: "seller", action: "accept", amount: 1 }, 'unexpected field "amount"'],
      [{ kind: "seller", action: "buyout", winner: 1 }, 'unexpected field "winner"'],
      [{ kind: "seller", action: "pass" }, 'choice.action must be "accept"'],
      [{ kind: "seller" }, "choice.action is missing"],
      [{ kind: "seller", action: "accept", winner: -1 }, "choice.winner must not be negative"],
      [{ kind: "seller", action: "accept", winner: null }, "choice.winner must be a whole number"],
      [{ kind: "deliveryBid", amount: 0 }, 'takes a {"kind": "seller"} choice'],
      [{ kind: "endTurn" }, 'takes a {"kind": "seller"} choice'],
      [{ kind: "takeLoan", count: 1 }, 'take loans with the "loans" field of a buyout'],
      [{ kind: "repayLoan", count: 1 }, "cannot repay loans during a delivery auction"],
    ];
    for (const [choice, reason] of cases) rejectFor(state, "sellerDecision", 0, choice, reason);
  });
});

describe("after the auction the seller's turn ends (pg. 11, 15; R-RULE-6, R-RULE-15)", () => {
  it("ends after the second action too, and the next player's turn starts", () => {
    const base = atOcean();
    base.turn.actionsUsed = 1;
    const { state, events } = decide(
      bids(sailed(base), [
        [1, 1],
        [2, 0],
      ]),
      { kind: "seller", action: "accept" },
    );
    expect(events.find((e) => e.type === "turnEnded")).toMatchObject({ player: 0, actionsUsed: 2 });
    expect(state.turn).toMatchObject({ activePlayer: 1, actionsUsed: 0 });
  });

  it("leaves the seller no move: no turn decision during the auction, none after", () => {
    const base = atOcean();
    setLoans(base, 0, 1);
    const turnId = base.openDecisions[0]?.id ?? -1;
    let state = sailed(base);
    expectRejected(
      state,
      { kind: "repayLoan", count: 1 },
      `decision ${turnId} is not open`,
      turnId,
    );
    state = bids(state, [
      [1, 1],
      [2, 0],
    ]);
    state = decide(state, { kind: "seller", action: "accept" }).state;
    expect(state.openDecisions.some((d) => d.player === 0)).toBe(false);
  });

  it("still delivers in the game-end turn, then the Bank auctions resolve and the game ends", () => {
    const base = atOcean();
    setSupply(base, "red", 0);
    setSupply(base, "yellow", 0);
    base.turn.gameEndTriggered = true;
    cashBid(base, 1, 0, 3);
    checkInvariants(base);
    const state = bids(sailed(base), [
      [1, 5],
      [2, 2],
    ]);
    const { state: after, events } = decide(state, { kind: "seller", action: "accept" });
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "deliverySettled",
      "turnEnded",
      "auctionWon",
      "gameFinished",
    ]);
    expect(events[3]).toMatchObject({ player: 1, atGameEnd: true });
    expect(after.phase).toBe("finished");
    expect(player(after, 1).scoringArea).toEqual(counts({ white: 2 }));
    expect(player(after, 0).cash).toBe(30);
  });
});

describe("timeout defaults (R-AUC-2..4) and liveness", () => {
  it("defaults to a $0 bid, a $0 runoff bid and accepting", () => {
    let state = sailed(atOcean());
    expect(defaultChoice(state, idOf(state, "deliveryBid", 1))).toEqual({
      kind: "deliveryBid",
      amount: 0,
    });
    state = bids(state, [
      [1, 3],
      [2, 3],
    ]);
    expect(defaultChoice(state, idOf(state, "runoffBid", 2))).toEqual({
      kind: "runoffBid",
      amount: 0,
    });
    state = runoffs(state, [
      [1, 1],
      [2, 0],
    ]);
    expect(defaultChoice(state, idOf(state, "sellerDecision", 0))).toEqual({
      kind: "seller",
      action: "accept",
    });
  });

  it("gives a surviving tie to the finalist earliest in turn order after the seller, not the lowest seat", () => {
    const state = runoffs(
      bids(sailed(atOcean(4, 2)), [
        [1, 4],
        [0, 1],
        [3, 4],
      ]),
      [
        [1, 0],
        [3, 0],
      ],
    );
    expect(auction(state).finalists).toEqual([3, 1]);
    expect(defaultChoice(state, idOf(state, "sellerDecision", 2))).toEqual({
      kind: "seller",
      action: "accept",
      winner: 3,
    });
  });

  it("settles a whole 5-player auction with every party absent, using only defaultChoice", () => {
    let state = sailed(atOcean(5, 3));
    const cash = state.players.map((p) => p.cash);
    let steps = 0;
    while (state.delivery) {
      expect(state.openDecisions.length).toBeGreaterThan(0);
      const [decision] = state.openDecisions;
      if (!decision) break;
      state = resolve(state, decision.id, defaultChoice(state, decision.id), "player").state;
      checkInvariants(state);
      steps += 1;
    }
    // 4 bids and the close, a 4-way $0 runoff and its close, the seller: the tie goes to
    // player 4 (first after seller 3).
    expect(steps).toBe(11);
    expect(player(state, 4).scoringArea).toEqual(counts({ white: 2 }));
    // Every amount was $0: nobody's cash changed.
    expect(state.players.map((p) => p.cash)).toEqual(cash);
    expect(state.turn.activePlayer).toBe(4);
  });
});

describe("disclosure (R-AUC-7, R-RULE-13)", () => {
  it("no event visible to another party carries a sealed amount before its round closes", () => {
    let state = sailed(atOcean(4));
    const steps: [number, GameEvent[]][] = [];
    const record = (r: { state: GameState; events: GameEvent[] }, p: number): GameState => {
      steps.push([p, r.events]);
      return r.state;
    };
    state = record(bid(state, 1, 9, 1), 1);
    state = record(bid(state, 3, 2), 3);
    state = record(bid(state, 2, 9), 2);
    state = close(state).state;
    state = record(runoff(state, 2, 4), 2);
    state = record(runoff(state, 1, 4, 1), 1);
    state = close(state).state;
    for (const [p, events] of steps) expect(sealedRoundLeaks(events, p)).toEqual([]);
    // The scanner itself catches a public event (even one without an amount: it would show that
    // the player has bid) and a private event to someone else.
    const [, first] = steps[0] ?? [0, []];
    const leaky = first.map((e) =>
      e.type === "bidPlaced" ? { ...e, amount: 9, visibility: { to: "all" as const } } : e,
    ) as GameEvent[];
    expect(sealedRoundLeaks(leaky, 1)).toEqual([
      "public bidPlaced during a sealed round (event.amount = 9)",
    ]);
    const announced = first.map((e) =>
      e.type === "decisionResolved" ? { ...e, visibility: { to: "all" as const } } : e,
    );
    expect(sealedRoundLeaks(announced, 1)).toEqual([
      "public decisionResolved during a sealed round",
    ]);
    const misdirected = first.map((e) =>
      e.type === "bidEscrowed" ? { ...e, visibility: { to: "player" as const, player: 2 } } : e,
    );
    expect(sealedRoundLeaks(misdirected, 1)).toHaveLength(1);
    // The one public event it allows is the bidder's own loan, once: not a second one, not
    // another player's, not a forced one.
    const loan = first.find((e) => e.type === "loanTaken");
    if (loan?.type !== "loanTaken") throw new Error("no loan");
    expect(sealedRoundLeaks([loan, ...first], 1)).toEqual([
      "public loanTaken during a sealed round (event.count = 1)",
    ]);
    expect(sealedRoundLeaks([{ ...loan, player: 2 }], 1)).toHaveLength(1);
    expect(sealedRoundLeaks([{ ...loan, forced: true }], 1)).toHaveLength(1);
    expect(sealedRoundLeaks([{ ...loan, count: 3 }], 1)).toHaveLength(1);
    expect(auction(state).phase).toBe("sellerDecision");
  });

  it("the move helpers of a bidder do not depend on other bidders' sealed bids", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 30 }), fc.integer({ min: 0, max: 2 })), {
          minLength: 3,
          maxLength: 3,
        }),
        (others) => {
          const open = sailed(atOcean(5));
          const id = idOf(open, "deliveryBid", 1);
          const baseline = deliveryBidMoves(open, id, 1);
          let state = open;
          others.forEach(([amount, loans], i) => {
            state = bid(state, i + 2, Math.min(amount, 20 + 10 * loans), loans).state;
          });
          expect(deliveryBidMoves(state, id, 1)).toEqual(baseline);
          // Nor may another player read it.
          expect(deliveryBidMoves(state, id, 2)).toBeNull();
        },
      ),
      { numRuns: 50 },
    );
    // A runoff bidder's helper does not depend on the other runoff bid.
    const tied = bids(sailed(atOcean()), [
      [1, 5],
      [2, 5],
    ]);
    const id = idOf(tied, "runoffBid", 1);
    const before = runoffBidMoves(tied, id, 1);
    expect(before).toMatchObject({ maxAmount: 35, runoffBidders: [1, 2], tiedAt: 5 });
    expect(before?.bids).toEqual([
      { player: 1, bid: 5, runoffBid: null, total: 5 },
      { player: 2, bid: 5, runoffBid: null, total: 5 },
    ]);
    expect(runoffBidMoves(runoff(tied, 2, 15, 1).state, id, 1)).toEqual(before);
  });
});

describe("move helpers", () => {
  it("deliveryBidMoves: own cash, loans and maximum; null for anyone else or a closed decision", () => {
    const state = sailed(atOcean());
    setLoans(state, 1, 1);
    const id = idOf(state, "deliveryBid", 1);
    expect(deliveryBidMoves(state, id, 1)).toEqual({
      decisionId: id,
      player: 1,
      seller: 0,
      cargo: counts({ white: 2 }),
      cash: 20,
      loans: { outstanding: 1, available: 1, amount: 10 },
      maxAmount: 30,
      default: { kind: "deliveryBid", amount: 0 },
    });
    expect(deliveryBidMoves(state, id, 0)).toBeNull();
    expect(deliveryBidMoves(bid(state, 1, 0).state, id, 1)).toBeNull();
    expect(runoffBidMoves(state, id, 1)).toBeNull();
  });

  it("sellerMoves: revealed bids, finalists, price, accept and buyout", () => {
    const state = runoffs(
      bids(sailed(atOcean()), [
        [1, 4],
        [2, 4],
      ]),
      [
        [1, 2],
        [2, 2],
      ],
    );
    const id = idOf(state, "sellerDecision", 0);
    expect(sellerMoves(state, id, 0)).toEqual({
      decisionId: id,
      player: 0,
      cargo: counts({ white: 2 }),
      bids: [
        { player: 1, bid: 4, runoffBid: 2, total: 6 },
        { player: 2, bid: 4, runoffBid: 2, total: 6 },
      ],
      finalists: [1, 2],
      price: 6,
      cash: 20,
      loans: { outstanding: 0, available: 2, amount: 10 },
      accept: { winnerRequired: true, winners: [1, 2] },
      buyout: { price: 6, loansNeeded: 0 },
      default: { kind: "seller", action: "accept", winner: 1 },
    });
    expect(sellerMoves(state, id, 1)).toBeNull();
  });
});

describe("order independence of sealed bids", () => {
  it("every resolution order of the same bids gives the same state (3-5 players)", () => {
    const amount = fc.tuple(fc.integer({ min: 0, max: 6 }), fc.integer({ min: 0, max: 1 }));
    fc.assert(
      fc.property(
        fc.constantFrom(3, 4, 5),
        fc.array(amount, { minLength: 4, maxLength: 4 }),
        fc.array(amount, { minLength: 4, maxLength: 4 }),
        fc.array(fc.nat(), { minLength: 8, maxLength: 8 }),
        (players, initial, extra, order) => {
          const n = players as 3 | 4 | 5;
          const bidders = Array.from({ length: n - 1 }, (_, i) => i + 1);
          // Small bids force ties and runoffs often; loans make the hands differ.
          const choiceOf = ([a, loans]: [number, number]) => ({ amount: a * 3, loans });
          const permute = (ids: number[], offset: number): number[] => {
            const out = [...ids];
            for (let i = out.length - 1; i > 0; i--) {
              const j = (order[(i + offset) % order.length] ?? 0) % (i + 1);
              [out[i], out[j]] = [out[j] as number, out[i] as number];
            }
            return out;
          };
          const run = (shuffle: boolean): GameState => {
            let state = sailed(atOcean(n));
            for (const p of shuffle ? permute(bidders, 0) : bidders) {
              const c = choiceOf(initial[p - 1] ?? [0, 0]);
              state = bid(state, p, c.amount, c.loans).state;
            }
            if (state.delivery?.phase === "runoff") {
              const tied = state.delivery.runoffBidders;
              for (const p of shuffle ? permute(tied, 3) : tied) {
                const c = choiceOf(extra[p - 1] ?? [0, 0]);
                // Within what is left: it depends only on the bidder's own initial bid.
                const most = player(state, p).cash + 10 * c.loans;
                state = runoff(state, p, Math.min(c.amount, most), c.loans).state;
              }
            }
            return state;
          };
          expect(run(true)).toEqual(run(false));
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("no out-of-turn Bank decision alongside a delivery auction", () => {
  // A seizure is opened only in the interest step and a returnPlacement only by a Call Bank
  // turn move; both precede the turn's moves or block them (R-PROTO-7), so the Sail that opens a
  // delivery auction cannot be taken while one is open, and while the auction runs the seller has
  // no turn move to Call Bank with. The auction ends the turn, and the next turn's interest step
  // starts with no auction. checkInvariants rejects any mix; random games assert it every step.
  it("checkInvariants rejects a seizure or returnPlacement open during a delivery auction", () => {
    const state = sailed(atOcean());
    const withSeizure = structuredCloneJson(state);
    withSeizure.openDecisions.push({
      id: withSeizure.nextDecisionId,
      kind: "seizure",
      player: 2,
      defaulter: 0,
      locations: ["ship"],
    });
    withSeizure.nextDecisionId += 1;
    expect(findViolations(withSeizure).map((v) => v.invariant)).toContain("decisions");
    const withReturn = structuredCloneJson(state);
    withReturn.openDecisions.push({
      id: withReturn.nextDecisionId,
      kind: "returnPlacement",
      player: 1,
      returned: {
        factory: [counts(), counts({ green: 1 }), counts(), counts()],
        harbor: [counts(), counts(), counts(), counts(), counts()],
      },
    });
    withReturn.nextDecisionId += 1;
    expect(findViolations(withReturn).map((v) => v.invariant)).toContain("decisions");
  });
});

describe("the fixed close of a sealed round (R-AUC-7, owner decision 2026-11-18)", () => {
  it("is in no view's decisions or waitingFor; its deadline is everyone's closesAt", () => {
    const state = bid(sailed(atOcean()), 1, 3).state;
    const id = auction(state).closeDecision ?? -1;
    const at = "2026-11-18T12:00:00.000Z";
    for (const p of [0, 1, 2]) {
      const view = viewFor(state, p, (d) => (d === id ? at : null));
      expect(view.decisions.map((d) => d.kind)).not.toContain("roundClose");
      expect(view.waitingFor.map((d) => d.kind)).not.toContain("roundClose");
      expect(view.delivery?.closesAt).toBe(at);
      // Without the server's deadlines, no time.
      expect(viewFor(state, p).delivery?.closesAt).toBeNull();
    }
    // The seller has nothing to decide while the bids are sealed (R-PROTO-7).
    expect(viewFor(state, 0).decisions).toEqual([]);
  });

  it("closes after a missed bid's default like after a submitted $0, and the seat views agree", () => {
    const missed = sailed(atOcean());
    const id2 = idOf(missed, "deliveryBid", 2);
    const timedOut = resolve(
      bid(missed, 1, 0).state,
      id2,
      defaultChoice(missed, id2),
      "player",
    ).state;
    const submitted = bids(missed, [
      [1, 0],
      [2, 0],
    ]);
    const closed = close(timedOut).state;
    expect(closed).toEqual(submitted);
  });

  it("opens no close in a game saved before the decision (closeOnLastBid): the last bid closes", () => {
    const legacy = atOcean();
    legacy.closeOnLastBid = true;
    const open = sailed(legacy);
    expect(open.openDecisions.map((d) => d.kind)).toEqual(["deliveryBid", "deliveryBid"]);
    expect(auction(open).closeDecision).toBeNull();
    const { state, events } = bid(bid(open, 1, 5).state, 2, 5);
    expect(eventTypes(events).slice(3)).toEqual([
      "bidsRevealed",
      "runoffStarted",
      "decisionOpened",
      "decisionOpened",
    ]);
    // Its runoff closes on its last bid too.
    expect(state.openDecisions.map((d) => d.kind)).toEqual(["runoffBid", "runoffBid"]);
    const last = runoff(runoff(state, 1, 1).state, 2, 2);
    expect(eventTypes(last.events).slice(3)).toEqual(["runoffRevealed", "decisionOpened"]);
    expect(auction(last.state).finalists).toEqual([2]);
  });

  it("checkInvariants requires the recorded roundClose to be the open one", () => {
    const state = sailed(atOcean());
    const wrong = structuredCloneJson(state);
    auction(wrong).closeDecision = (auction(wrong).closeDecision ?? 0) + 7;
    expect(findViolations(wrong).map((v) => v.invariant)).toContain("decisions");
    const missing = structuredCloneJson(state);
    missing.openDecisions = missing.openDecisions.filter((d) => d.kind !== "roundClose");
    expect(findViolations(missing).map((v) => v.invariant)).toContain("decisions");
  });
});
