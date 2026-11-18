// The dead economy (R-RULE-36, decided by the owner 2026-11-18): when no player can ever again act
// toward the game end, the game ends at once and is scored normally. The predicate, where the
// engine checks it (every turn boundary), and near-dead states that must play on.

import { describe, expect, it } from "vitest";
import {
  defaultChoice,
  finalScores,
  type GameEvent,
  type GameState,
  isDeadEconomy,
  legalMoves,
  MAX_LOANS,
  resolve,
  viewFor,
} from "../src/index.js";
import {
  cashBid,
  containerBid,
  eventTypes,
  factory,
  fixture,
  giveCargo,
  giveFactoryLots,
  giveHarborLots,
  giveHolding,
  giveScoring,
  harbor,
  play,
  player,
  setCash,
  setLoans,
  structuredCloneJson,
} from "./fixtures.js";

/** Player 0's turn: every player broke, at 2 loans, with empty boards; no auction is active. */
export function dead(): GameState {
  const state = fixture();
  for (const p of state.players) {
    giveFactoryLots(state, p.id, factory());
    setCash(state, p.id, 0);
    setLoans(state, p.id, MAX_LOANS);
  }
  return state;
}

/**
 * Every near-dead variation of `dead()`: one thing that keeps the economy alive. None is on player
 * 1's boards, which its own interest at the next turn start would seize.
 */
const NEAR_DEAD: [name: string, change: (s: GameState) => void][] = [
  ["a player with $1", (s) => setCash(s, 2, 1)],
  ["a player below the loan limit", (s) => setLoans(s, 1, MAX_LOANS - 1)],
  ["a container on a ship", (s) => giveCargo(s, 0, { blue: 1 })],
  ["a container in a holding area", (s) => giveHolding(s, 2, { white: 1 })],
  ["a container in a factory district", (s) => giveFactoryLots(s, 2, factory({ 3: { red: 1 } }))],
  ["a container in a harbor district", (s) => giveHarborLots(s, 0, harbor({ 4: { yellow: 1 } }))],
  [
    "a held cash bid tile",
    (s) => {
      setCash(s, 1, 1);
      cashBid(s, 1, 0, 1);
    },
  ],
  [
    "a held container bid tile",
    (s) => {
      giveFactoryLots(s, 2, factory({ 1: { blue: 1 } }));
      containerBid(s, 2, 1, "blue");
    },
  ],
];

function gameFinished(events: GameEvent[]): Extract<GameEvent, { type: "gameFinished" }> {
  const last = events.at(-1);
  if (last?.type !== "gameFinished") throw new Error(`no gameFinished: ${eventTypes(events)}`);
  return last;
}

describe("the dead economy predicate (R-RULE-36)", () => {
  it("accepts the dead state, scoring-area containers included", () => {
    const state = dead();
    expect(isDeadEconomy(state)).toBe(true);
    giveScoring(state, 1, { red: 2 });
    expect(isDeadEconomy(state)).toBe(true);
  });

  it("rejects every near-dead state", () => {
    for (const [name, change] of NEAR_DEAD) {
      const state = dead();
      change(state);
      expect(isDeadEconomy(state), name).toBe(false);
    }
  });

  it("only holds during play", () => {
    const ending = dead();
    ending.phase = "ending";
    expect(isDeadEconomy(ending)).toBe(false);
  });

  it("agrees with the legal-move generator: no player has a move that changes anything", () => {
    const state = dead();
    giveScoring(state, 2, { green: 3 });
    for (const p of state.players) {
      // The same state with `p` at the start of its actions, as if it were its turn.
      const probe = structuredCloneJson(state);
      probe.turn = { ...probe.turn, activePlayer: p.id, actionsUsed: 0 };
      probe.openDecisions = [{ id: probe.nextDecisionId, kind: "turn", player: p.id }];
      const moves = legalMoves(probe, probe.nextDecisionId);
      expect(moves).toMatchObject({
        cash: 0,
        budget: 0,
        takeLoan: null,
        repayLoan: null,
        build: { factory: null, warehouse: null },
        produce: null,
        factoryPurchase: null,
        harborPurchase: null,
        callBank: null,
      });
      const sail = moves?.sail;
      expect(sail?.island).toBe(false);
      expect(sail?.harbors.every((h) => h.lots.length === 0)).toBe(true);
      expect(sail?.bank === null || sail?.bank.maxLoad === 0).toBe(true);
    }
  });
});

describe("a dead economy ends the game at once (R-RULE-36)", () => {
  it("at the end of the turn, before the next interest, with the normal final scoring", () => {
    const state = dead();
    // Player 1's interest would seize these at its turn start; the game ends before that.
    giveScoring(state, 1, { red: 2, blue: 1 });
    const { state: after, events } = play(state, { kind: "endTurn" });
    expect(eventTypes(events)).toEqual(["decisionResolved", "turnEnded", "gameFinished"]);
    expect(after.phase).toBe("finished");
    expect(after.openDecisions).toEqual([]);
    const finished = gameFinished(events);
    expect(finished.reason).toBe("deadEconomy");
    expect(finished.visibility).toEqual({ to: "all" });
    expect(finished.scores).toEqual(finalScores(after));
    expect(player(after, 1).scoringArea).toMatchObject({ red: 2, blue: 1 });
    // Each player owes $22 for its 2 loans; player 1's island scores on top of that.
    for (const s of finished.scores.players) expect(s.loans.total).toBe(-22);
    expect(finished.scores.players[1]?.island.total).toBeGreaterThan(0);
    const view = viewFor(after, 0);
    expect(view.phase === "finished" && view.endReason).toBe("deadEconomy");
  });

  it("at a turn start, when the interest leaves no one able to act", () => {
    // Player 1 still has $1, so the economy is alive until its interest takes it.
    const state = dead();
    setCash(state, 1, 1);
    expect(isDeadEconomy(state)).toBe(false);
    const { state: after, events } = play(state, { kind: "endTurn" });
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "interestPaid",
      "defaulted",
      "interestForgiven",
      "gameFinished",
    ]);
    expect(after.phase).toBe("finished");
    expect(gameFinished(events).reason).toBe("deadEconomy");
    // No turn decision was opened for player 1.
    expect(events.some((e) => e.type === "decisionOpened")).toBe(false);
  });

  it("after a seizure decision at the turn start", () => {
    // Player 1 pays $1 of its $2 interest; the other dollar seizes 1 of its 2 scoring-area
    // containers, chosen by player 0 (on its right). Then nothing is left: the game ends.
    const state = dead();
    setCash(state, 1, 1);
    giveScoring(state, 1, { red: 1, blue: 1 });
    const { state: paused, events: first } = play(state, { kind: "endTurn" });
    expect(eventTypes(first)).not.toContain("gameFinished");
    expect(paused.phase).toBe("playing");
    const [seizure] = paused.openDecisions;
    expect(seizure?.kind).toBe("seizure");
    if (!seizure) return;
    const { state: after, events } = resolve(paused, seizure.id, defaultChoice(paused, seizure.id));
    expect(after.phase).toBe("finished");
    expect(gameFinished(events).reason).toBe("deadEconomy");
  });

  it("after a delivery auction settles: the turn ends, then the game", () => {
    // Player 0's last container is on its ship in the ocean; nobody has money to bid.
    const state = dead();
    giveCargo(state, 0, { blue: 1 });
    player(state, 0).ship.location = "ocean";
    let s = play(state, { kind: "sail", to: "island" }).state;
    expect(s.delivery).not.toBeNull();
    expect(isDeadEconomy(s)).toBe(false);
    let events: GameEvent[] = [];
    while (s.phase === "playing" && s.openDecisions.some((d) => d.kind !== "turn")) {
      const [d] = s.openDecisions;
      if (!d) break;
      ({ state: s, events } = resolve(s, d.id, defaultChoice(s, d.id)));
    }
    expect(s.phase).toBe("finished");
    expect(eventTypes(events)).toContain("deliverySettled");
    expect(gameFinished(events).reason).toBe("deadEconomy");
  });

  it("does not end any near-dead game: the next turn starts", () => {
    for (const [name, change] of NEAR_DEAD) {
      const state = dead();
      change(state);
      const { state: after, events } = play(state, { kind: "endTurn" });
      expect(after.phase, name).toBe("playing");
      expect(eventTypes(events), name).not.toContain("gameFinished");
    }
  });

  it("leaves the end by the supply as it was: its reason is supplyExhausted", () => {
    const state = dead();
    state.turn.gameEndTriggered = true;
    const { state: after, events } = play(state, { kind: "endTurn" });
    expect(after.phase).toBe("finished");
    expect(gameFinished(events).reason).toBe("supplyExhausted");
  });
});
