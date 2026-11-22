// Idle seats (R-RULE-37, decided by the owner 2026-11-21): a seat that has missed its latest
// IDLE_AFTER_MISSED_TURNS turns (every decision of each resolved by a timeout) counts as stranded,
// so a dead economy of every other seat ends the game. The missed-turn count comes from who
// resolved each decision (`resolve`'s `by`), so it is part of the replayed state.

import { describe, expect, it } from "vitest";
import {
  type Choice,
  checkInvariants,
  defaultChoice,
  findViolations,
  type GameEvent,
  type GameState,
  gameEndReason,
  IDLE_AFTER_MISSED_TURNS,
  idleSeatFacts,
  idleSeats,
  isDeadEconomy,
  MAX_LOANS,
  type ResolvedBy,
  resolve,
  viewFor,
} from "../src/index.js";
import {
  cashBid,
  dead,
  eventTypes,
  factory,
  giveCargo,
  giveFactoryLots,
  giveHarborLots,
  giveHolding,
  harbor,
  player,
  setCash,
  setLoans,
  structuredCloneJson,
} from "./fixtures.js";

/**
 * Every seat but `idle` is stranded ($0, 2 loans, empty boards); `idle` keeps $20, no loans and
 * its factory container.
 */
function stuckBut(idle: number): GameState {
  const state = dead();
  giveFactoryLots(state, idle, factory({ 1: { red: 1 } }));
  setCash(state, idle, 20);
  setLoans(state, idle, 0);
  checkInvariants(state);
  return state;
}

interface Played {
  state: GameState;
  events: GameEvent[];
}

/**
 * Resolves the first open decision with its default choice, as the server does: by `timeout` when
 * its owner is in `away`, else by the player itself (a pass, a $0 bid). Checks the invariants.
 */
function step(state: GameState, away: readonly number[]): Played {
  const [d] = state.openDecisions;
  if (!d) throw new Error("no open decision");
  const by: ResolvedBy = away.includes(d.player) ? "timeout" : "player";
  const result = resolve(state, d.id, defaultChoice(state, d.id), by);
  checkInvariants(result.state);
  return result;
}

/** Plays whole turns (`turns` turnEnded events) as `step` does; stops early if the game ends. */
function playTurns(state: GameState, away: readonly number[], turns: number): Played {
  let s = state;
  const events: GameEvent[] = [];
  for (let ended = 0; ended < turns && s.phase === "playing"; ) {
    const r = step(s, away);
    s = r.state;
    events.push(...r.events);
    ended += r.events.filter((e) => e.type === "turnEnded").length;
  }
  return { state: s, events };
}

function finished(events: GameEvent[]): Extract<GameEvent, { type: "gameFinished" }> {
  const last = events.at(-1);
  if (last?.type !== "gameFinished") throw new Error(`no gameFinished: ${eventTypes(events)}`);
  return last;
}

describe("the missed-turn count (R-RULE-37)", () => {
  it("counts a turn whose every decision timed out, and only such a turn", () => {
    expect(IDLE_AFTER_MISSED_TURNS).toBe(2);
    // Seat 2's turn is the third: it times out; seats 0 and 1 pass themselves.
    const { state } = playTurns(stuckBut(2), [2], 3);
    expect(state.liveness.missedTurns).toEqual([0, 0, 1]);
    expect(idleSeats(state)).toEqual([]);
  });

  it("does not count a turn in which the seat resolved something itself", () => {
    // Seat 0 takes a loan (a free action) itself, then its turn times out.
    const state = stuckBut(0);
    const loan = resolve(state, 0, { kind: "takeLoan", count: 1 }, "player").state;
    const [d] = loan.openDecisions;
    if (!d) throw new Error("no turn decision");
    const after = resolve(loan, d.id, defaultChoice(loan, d.id), "timeout").state;
    expect(after.liveness.missedTurns[0]).toBe(0);
  });

  it("is reset by any decision the seat resolves itself, out of its turn too", () => {
    // Seat 0 delivers its last container; seat 2, which missed its last turn, bids itself.
    const state = stuckBut(2);
    giveFactoryLots(state, 2, factory());
    giveCargo(state, 0, { blue: 1 });
    player(state, 0).ship.location = "ocean";
    state.liveness.missedTurns = [0, 1, 1];
    checkInvariants(state);
    let s = resolve(state, 0, { kind: "sail", to: "island" }, "player").state;
    const bids = s.openDecisions.filter((d) => d.kind === "deliveryBid");
    expect(bids.map((d) => d.player).sort()).toEqual([1, 2]);
    for (const d of bids) {
      // Seat 1's bid times out; seat 2 bids $0 itself.
      s = resolve(
        s,
        d.id,
        { kind: "deliveryBid", amount: 0 },
        d.player === 2 ? "player" : "timeout",
      ).state;
    }
    expect(s.liveness.missedTurns).toEqual([0, 1, 0]);
    // The round's close is the server's: by "player" or not, it shows no seat is alive.
    const close = s.openDecisions.find((d) => d.kind === "roundClose");
    if (!close) throw new Error("no roundClose");
    s = resolve(s, close.id, { kind: "roundClose" }, "player").state;
    expect(s.liveness.missedTurns).toEqual([0, 1, 0]);
  });

  it("rejects an unknown resolver", () => {
    const state = stuckBut(2);
    expect(() => resolve(state, 0, { kind: "endTurn" }, "server" as ResolvedBy)).toThrow(
      /unknown resolver/,
    );
  });

  it("is never in a view", () => {
    const { state } = playTurns(stuckBut(2), [2], 3);
    for (const p of state.players) {
      expect(JSON.stringify(viewFor(state, p.id))).not.toMatch(/missedTurns|liveness/);
    }
  });
});

describe("an idle seat counts as stranded (R-RULE-37)", () => {
  it("ends the game when an idle seat with cash is the only one who could act", () => {
    // Round 1: seat 2 misses its turn. Round 2: it misses again, and the game ends at that
    // turn's end, before seat 0's interest.
    const { state, events } = playTurns(stuckBut(2), [2], 6);
    expect(state.phase).toBe("finished");
    expect(eventTypes(events).slice(-3)).toEqual(["decisionResolved", "turnEnded", "gameFinished"]);
    const end = finished(events);
    expect(end.reason).toBe("idleSeats");
    expect(end.idle).toEqual([2]);
    expect(end.visibility).toEqual({ to: "all" });
    // Scored normally: the idle seat keeps its $20 and its factory container.
    const idle = end.scores.players[2];
    expect(idle?.cash).toBe(20);
    expect(idle?.leftovers.factory.count).toBe(1);
    expect(gameEndReason(state)).toBe("idleSeats");
    const view = viewFor(state, 0);
    expect(view.phase === "finished" && view.endReason).toBe("idleSeats");
    expect(isDeadEconomy(stuckBut(2))).toBe(false);
  });

  it("does not end the game after one missed turn", () => {
    const { state, events } = playTurns(stuckBut(2), [2], 5);
    expect(state.phase).toBe("playing");
    expect(eventTypes(events)).not.toContain("gameFinished");
    expect(state.liveness.missedTurns[2]).toBe(1);
  });

  it("counts again from 0 when the seat comes back", () => {
    // Seat 2 misses a turn, plays the next itself (a pass), then misses again: 1, 0, 1.
    let s = playTurns(stuckBut(2), [2], 3).state;
    s = playTurns(s, [], 3).state;
    expect(s.liveness.missedTurns[2]).toBe(0);
    s = playTurns(s, [2], 3).state;
    expect(s.phase).toBe("playing");
    expect(s.liveness.missedTurns[2]).toBe(1);
    // One more missed turn, and it is idle: the game ends.
    const last = playTurns(s, [2], 3);
    expect(last.state.phase).toBe("finished");
    expect(finished(last.events).reason).toBe("idleSeats");
  });

  it("ends the game when the human is away and the agents are stranded", () => {
    // Seat 0 (the human, with a deadline) has $20 and misses its turns; seats 1 and 2 pass.
    const { state, events } = playTurns(stuckBut(0), [0], 4);
    expect(state.phase).toBe("finished");
    expect(finished(events).idle).toEqual([0]);
    expect(eventTypes(events).filter((e) => e === "turnStarted")).toHaveLength(3);
  });

  it("does not end a game in which every seat is idle", () => {
    // The fixture: every seat has $20. Nobody plays for 5 rounds; the game goes on.
    const state = stuckBut(2);
    for (const p of state.players) {
      setCash(state, p.id, 20);
      setLoans(state, p.id, 0);
    }
    const { state: after, events } = playTurns(state, [0, 1, 2], 15);
    expect(after.phase).toBe("playing");
    expect(eventTypes(events)).not.toContain("gameFinished");
    expect(idleSeats(after)).toEqual([0, 1, 2]);
    expect(idleSeatFacts(after)).toBe(false);
  });

  it("leaves an all-idle dead economy to R-RULE-36", () => {
    const { state, events } = playTurns(dead(), [0, 1, 2], 1);
    // Every seat is stranded: the dead economy ends it at the first boundary, idle or not.
    expect(state.phase).toBe("finished");
    expect(finished(events).reason).toBe("deadEconomy");
    expect(finished(events).idle).toBeUndefined();
  });

  it("checks at a turn start too, and ignores what the idle seat has on its own boards", () => {
    // Seat 2 is idle already, with goods everywhere; seat 1 still has $1 until its interest.
    const state = stuckBut(2);
    giveFactoryLots(state, 2, factory({ 0: { red: 1 }, 3: { blue: 1 } }));
    giveHarborLots(state, 2, harbor({ 4: { yellow: 1 } }));
    giveCargo(state, 2, { white: 2 });
    giveHolding(state, 2, { green: 1 });
    setCash(state, 1, 1);
    state.liveness.missedTurns = [0, 0, IDLE_AFTER_MISSED_TURNS];
    checkInvariants(state);
    expect(isDeadEconomy(state)).toBe(false);
    const { state: after, events } = step(state, [2]);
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
    expect(finished(events).idle).toEqual([2]);
  });

  it("does not end the game while a Bank auction is active, even the idle seat's", () => {
    const state = stuckBut(2);
    cashBid(state, 2, 0, 1);
    state.liveness.missedTurns = [0, 0, IDLE_AFTER_MISSED_TURNS];
    checkInvariants(state);
    expect(idleSeatFacts(state)).toBe(false);
    const { state: after } = step(state, [2]);
    expect(after.phase).toBe("playing");
  });

  it("does not end the game while a seat still playing can act", () => {
    for (const change of [
      (s: GameState) => setCash(s, 1, 1),
      (s: GameState) => setLoans(s, 0, MAX_LOANS - 1),
      (s: GameState) => giveHolding(s, 1, { red: 1 }),
    ]) {
      const state = stuckBut(2);
      change(state);
      state.liveness.missedTurns = [0, 0, IDLE_AFTER_MISSED_TURNS];
      expect(idleSeatFacts(state)).toBe(false);
    }
  });
});

describe("idle seats and replays (R-RULE-37)", () => {
  /** A game where seat 2 never plays, as a resolution log with who resolved each decision. */
  function deadSeatLog(): {
    log: { id: number; choice: Choice; by: ResolvedBy }[];
    end: GameState;
  } {
    let s = stuckBut(2);
    const log: { id: number; choice: Choice; by: ResolvedBy }[] = [];
    while (s.phase === "playing") {
      const [d] = s.openDecisions;
      if (!d) throw new Error("no open decision");
      const by: ResolvedBy = d.player === 2 ? "timeout" : "player";
      const choice = defaultChoice(s, d.id);
      log.push({ id: d.id, choice, by });
      s = resolve(s, d.id, choice, by).state;
    }
    return { log, end: s };
  }

  it("replays to the same state from the same log, and differs without who resolved what", () => {
    const { log, end } = deadSeatLog();
    let s = stuckBut(2);
    for (const r of log) s = resolve(s, r.id, r.choice, r.by).state;
    expect(JSON.stringify(s)).toBe(JSON.stringify(end));
    // The same choices, all by the players themselves: nobody is idle, and the game plays on.
    let all = stuckBut(2);
    for (const r of log) all = resolve(all, r.id, r.choice, "player").state;
    expect(all.phase).toBe("playing");
  });

  it("plays on, as older builds did, while the server replays under idleSeatsPlayOn", () => {
    const { log } = deadSeatLog();
    let s = stuckBut(2);
    s.idleSeatsPlayOn = true;
    for (const r of log) s = resolve(s, r.id, r.choice, r.by).state;
    expect(s.phase).toBe("playing");
    expect(idleSeats(s)).toEqual([]);
    // Later resolutions of the old game still apply; once the flag is gone, the next turn
    // boundary ends the game.
    s = playTurns(s, [2], 3).state;
    expect(s.phase).toBe("playing");
    delete s.idleSeatsPlayOn;
    const next = playTurns(s, [2], 1);
    expect(next.state.phase).toBe("finished");
    expect(finished(next.events).reason).toBe("idleSeats");
  });

  it("refuses a finished state whose idle-seat facts do not hold", () => {
    const { end } = deadSeatLog();
    expect(findViolations(end)).toEqual([]);
    const broken = structuredCloneJson(end);
    broken.liveness.missedTurns[2] = 0;
    expect(findViolations(broken).map((v) => v.invariant)).toContain("gameEnd");
    const tooMany = structuredCloneJson(end);
    tooMany.liveness.missedTurns.push(0);
    expect(findViolations(tooMany).map((v) => v.invariant)).toContain("turn");
  });
});
