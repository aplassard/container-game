import { describe, expect, it } from "vitest";
import {
  checkInvariants,
  defaultChoice,
  type GameState,
  IllegalMoveError,
  legalMoves,
  openDecisions,
  resolve,
  validate,
} from "../src/index.js";
import {
  cashBid,
  eventTypes,
  expectRejected,
  factory,
  fixture,
  openId,
  play,
  playAll,
  player,
  setSupply,
} from "./fixtures.js";

const END = { kind: "endTurn" } as const;
const WAREHOUSE = { kind: "build", building: "warehouse" } as const;

describe("turn structure", () => {
  it("ends the turn after 0 actions and starts the next player's turn", () => {
    const state = fixture();
    const { state: next, events } = play(state, END);
    expect(next.turn).toEqual({
      activePlayer: 1,
      step: "actions",
      actionsUsed: 0,
      produced: false,
      calledBank: false,
      wonBankAuction: false,
      gameEndTriggered: false,
    });
    expect(next.openDecisions).toEqual([{ id: 1, kind: "turn", player: 1 }]);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "decisionOpened",
    ]);
    expect(events[1]).toMatchObject({ player: 0, actionsUsed: 0 });
    expect(events[2]).toMatchObject({ player: 1 });
  });

  it("ends the turn after 1 action", () => {
    const next = playAll(fixture(), [WAREHOUSE, END]);
    expect(next.turn.activePlayer).toBe(1);
  });

  it("allows 2 actions, then only End Turn", () => {
    const state = playAll(fixture(), [WAREHOUSE, WAREHOUSE]);
    expect(state.turn.actionsUsed).toBe(2);
    expect(openDecisions(state)).toEqual([{ id: 2, kind: "turn", player: 0 }]);
    expectRejected(state, WAREHOUSE, "you have taken your 2 actions");
    expectRejected(state, { kind: "sail", to: { harbor: 1 } }, "you have taken your 2 actions");
    const moves = legalMoves(state, openId(state));
    expect(moves).toMatchObject({
      actionsLeft: 0,
      endTurn: true,
      produce: null,
      factoryPurchase: null,
      harborPurchase: null,
      sail: null,
      reprice: [],
      build: { factory: null, warehouse: null },
    });
    const next = play(state, END);
    expect(next.state.turn.activePlayer).toBe(1);
    expect(next.events[1]).toMatchObject({ type: "turnEnded", actionsUsed: 2 });
  });

  it("allows the same action twice, except Produce", () => {
    const twice = playAll(fixture(), [
      { kind: "sail", to: { harbor: 1 } },
      { kind: "sail", to: "ocean" },
    ]);
    expect(player(twice, 0).ship.location).toBe("ocean");
  });

  it("resets the turn state for the next player", () => {
    const state = playAll(fixture(), [
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) },
      END,
    ]);
    expect(state.turn.produced).toBe(false);
    expect(state.turn.actionsUsed).toBe(0);
    play(state, { kind: "produce", colors: ["green"], factoryLots: factory({ 1: { green: 2 } }) });
  });

  it("goes round in seat order and wraps", () => {
    const state = fixture();
    state.firstPlayer = 2;
    state.turn.activePlayer = 2;
    state.openDecisions = [{ id: 0, kind: "turn", player: 2 }];
    let s: GameState = state;
    const order: number[] = [];
    for (let i = 0; i < 6; i++) {
      order.push(s.turn.activePlayer);
      s = play(s, END).state;
    }
    expect(order).toEqual([2, 0, 1, 2, 0, 1]);
  });

  it("issues fresh, increasing decision ids", () => {
    const s = playAll(fixture(), [WAREHOUSE, END, END]);
    expect(s.nextDecisionId).toBe(4);
    expect(openId(s)).toBe(3);
    expectRejected(s, END, "decision 2 is not open", 2);
    expectRejected(s, END, "decision 0 is not open", 0);
  });

  it("finishes the game at the end of the turn that triggered it (R-RULE-15)", () => {
    const state = fixture();
    setSupply(state, "yellow", 0);
    setSupply(state, "red", 1);
    const triggered = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
    }).state;
    expect(triggered.phase).toBe("playing");
    // The active player completes their turn: further actions are still allowed.
    const after = play(triggered, WAREHOUSE).state;
    expect(after.phase).toBe("playing");
    expect(after.turn.activePlayer).toBe(0);
    const { state: finished, events } = play(after, END);
    expect(finished.phase).toBe("finished");
    expect(finished.openDecisions).toEqual([]);
    expect(openDecisions(finished)).toEqual([]);
    expect(eventTypes(events)).toEqual(["decisionResolved", "turnEnded", "gameFinished"]);
    checkInvariants(finished);
    expect(validate(finished, 2, END)).toEqual({ ok: false, reason: "decision 2 is not open" });
    expect(() => resolve(finished, 2, END, "player")).toThrow(IllegalMoveError);
    expect(() => defaultChoice(finished, 2)).toThrow(IllegalMoveError);
  });

  it("finishes after a pass (the timeout default) in the triggering turn", () => {
    const state = fixture();
    setSupply(state, "yellow", 0);
    setSupply(state, "red", 1);
    const triggered = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
    }).state;
    const id = openId(triggered);
    const finished = resolve(triggered, id, defaultChoice(triggered, id), "player").state;
    expect(finished.phase).toBe("finished");
  });

  it("wins a held Bank auction at the holder's turn start, after interest (pg. 14)", () => {
    const state = fixture();
    // Player 1 holds the cash bid tile ($1 on container lot I).
    cashBid(state, 1, 0, 1);
    const won = state.bank.containerLots[0];
    const { state: after, events } = play(state, END);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "auctionWon",
      "decisionOpened",
    ]);
    expect(after.bank.auctions).toEqual([]);
    expect(player(after, 1).holdingArea).toEqual(won);
    expect(after.turn.wonBankAuction).toBe(true);
  });
});

describe("defaultChoice", () => {
  it("is End Turn for a turn decision (R-PROTO-4)", () => {
    const state = playAll(fixture(), [WAREHOUSE]);
    expect(defaultChoice(state, openId(state))).toEqual(END);
  });

  it("throws for a decision that is not open", () => {
    expect(() => defaultChoice(fixture(), 7)).toThrow(IllegalMoveError);
    expect(() => defaultChoice(fixture(), "0")).toThrow(IllegalMoveError);
  });
});
