// Bounded exploration of the dead economy (R-RULE-36) from random near-dead games: every player
// low on cash and at or near the loan limit, with a few containers left on its boards.
//
// - With the rule (the engine as shipped), every such game finishes: by the supply or, once the
//   predicate holds, by a dead economy. So a game whose predicate is false never stalls.
// - Without the rule (`isDeadEconomy` mocked to false inside the engine only), a game whose
//   predicate holds is played on for several full rounds of random legal moves: the predicate
//   keeps holding, and no cash, loan, building or supply changes. Only seizures move
//   scoring-area containers to the Bank container lots (pg. 17), which nobody can bid for. So the
//   predicate is sound: once it holds, no player could ever act toward the game end.
// - The same for idle seats (R-RULE-37): seat 0 is idle, with cash and containers, and every
//   decision of it times out. Without the rule, once every other seat is stranded, nothing changes
//   either, the idle seat's goods included, however the others play.

import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import * as real from "../src/dead-economy.js";
import {
  COLORS,
  type Color,
  checkInvariants,
  createGame,
  defaultChoice,
  emptyCounts,
  type GameConfig,
  type GameEvent,
  type GameState,
  IDLE_AFTER_MISSED_TURNS,
  idleSeatFacts,
  MAX_LOANS,
  type ResolvedBy,
  resolve,
  sumCounts,
} from "../src/index.js";
import { configArb, seedArb } from "./arbitraries.js";
import { Rng, randomChoice } from "./driver.js";
import {
  factory,
  giveCargo,
  giveFactoryLots,
  giveHarborLots,
  giveHolding,
  giveScoring,
  harbor,
  setCash,
  setLoans,
} from "./fixtures.js";

const flags = vi.hoisted(() => ({ endOnDeadEconomy: true }));

// The engine's own check goes through this mock; `real` above is the unmocked module.
vi.mock("../src/dead-economy.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/dead-economy.js")>();
  return {
    ...actual,
    isDeadEconomy: (state: GameState) => flags.endOnDeadEconomy && actual.isDeadEconomy(state),
  };
});

/** The real predicate: `import * as real` resolves to the mock too, so take the original. */
const { isDeadEconomy } =
  await vi.importActual<typeof import("../src/dead-economy.js")>("../src/dead-economy.js");
void real;

interface NearDead {
  config: GameConfig;
  /** Per seat: cash, loans and a few containers. */
  seats: { cash: number; loans: number; colors: Color[]; scoring: Color[] }[];
}

const colorArb = fc.constantFrom(...COLORS);
const nearDeadArb: fc.Arbitrary<NearDead> = configArb.chain((config) =>
  fc.record({
    config: fc.constant(config),
    seats: fc.array(
      fc.record({
        cash: fc.constantFrom(0, 0, 0, 1, 2, 3),
        loans: fc.constantFrom(MAX_LOANS, MAX_LOANS, MAX_LOANS - 1),
        colors: fc.array(colorArb, { maxLength: 3 }),
        scoring: fc.array(colorArb, { maxLength: 4 }),
      }),
      { minLength: config.players, maxLength: config.players },
    ),
  }),
);

function countsOf(colors: readonly Color[]) {
  const counts = emptyCounts();
  for (const c of colors) counts[c] += 1;
  return counts;
}

/**
 * The game's starting state with each seat's cash and loans replaced, and its containers spread
 * over its factory district, harbor district, ship and holding area (one each, in that order),
 * within every storage limit; the rest of its boards is empty.
 */
function nearDead({ config, seats }: NearDead): GameState {
  const state = createGame(config);
  for (const [id, seat] of seats.entries()) {
    const [f, h, s, x] = seat.colors;
    giveFactoryLots(state, id, factory(f ? { 0: { [f]: 1 } } : {}));
    giveHarborLots(state, id, harbor(h ? { 2: { [h]: 1 } } : {}));
    giveCargo(state, id, s ? { [s]: 1 } : {});
    giveHolding(state, id, x ? { [x]: 1 } : {});
    giveScoring(state, id, countsOf(seat.scoring));
    setCash(state, id, seat.cash);
    setLoans(state, id, seat.loans);
  }
  checkInvariants(state);
  return state;
}

/** What a dead economy must never change, whatever is played. */
function frozen(state: GameState): string {
  return JSON.stringify({
    hands: state.players.map((p) => [p.cash, p.loans, p.factories, p.warehouses]),
    supply: state.supply,
    cashLots: state.bank.cashLots,
  });
}

const CAP = 3000;

/** Seat 0's boards, which only seat 0 could change. */
function idleBoards(state: GameState): unknown {
  const p = state.players[0];
  return p && [p.factoryLots, p.harborLots, p.ship, p.holdingArea, p.scoringArea];
}

/** `frozen`, and the idle seat 0's boards too. */
function frozenIdle(state: GameState): string {
  return `${frozen(state)} ${JSON.stringify(idleBoards(state))}`;
}

/** `nearDead(start)` with seat 0 idle: $30, no loans, a container in each of its places. */
function withIdleSeat(start: NearDead): GameState {
  const state = nearDead(start);
  giveFactoryLots(state, 0, factory({ 2: { red: 1 } }));
  giveHarborLots(state, 0, harbor({ 1: { blue: 1 } }));
  giveCargo(state, 0, { white: 1 });
  giveHolding(state, 0, { green: 1 });
  setCash(state, 0, 30);
  setLoans(state, 0, 0);
  state.liveness.missedTurns[0] = IDLE_AFTER_MISSED_TURNS;
  checkInvariants(state);
  return state;
}

describe("dead economy exploration (R-RULE-36, R-RULE-37)", () => {
  it("with the rule, every near-dead game finishes, by the supply or a dead economy", async ({
    annotate,
  }) => {
    flags.endOnDeadEconomy = true;
    const reasons = { supplyExhausted: 0, deadEconomy: 0, idleSeats: 0 };
    fc.assert(
      fc.property(nearDeadArb, seedArb, (start, driverSeed) => {
        const rng = new Rng(driverSeed);
        let state = nearDead(start);
        let last: GameEvent | undefined;
        for (let step = 0; step < CAP && state.phase !== "finished"; step++) {
          // A game in play is never dead at a turn's actions: the engine ended it at the boundary.
          const { decisionId, choice } = randomChoice(state, rng);
          const result = resolve(state, decisionId, choice, "player");
          state = result.state;
          last = result.events.at(-1) ?? last;
        }
        expect(state.phase).toBe("finished");
        if (last?.type !== "gameFinished") throw new Error("the last event is not gameFinished");
        reasons[last.reason] += 1;
      }),
      { numRuns: 60, seed: 20261118 },
    );
    await annotate(`60 near-dead games: ${JSON.stringify(reasons)}`);
    expect(reasons.deadEconomy).toBeGreaterThan(0);
  }, 60_000);

  it("without the rule, a dead economy changes nothing for several full rounds", async ({
    annotate,
  }) => {
    flags.endOnDeadEconomy = false;
    const seen = { games: 0, dead: 0, steps: 0, seizedFromScoring: 0, sails: 0 };
    try {
      fc.assert(
        fc.property(nearDeadArb, seedArb, (start, driverSeed) => {
          seen.games += 1;
          const rng = new Rng(driverSeed);
          let state = nearDead(start);
          let snapshot: string | null = null;
          let turnsLeft = 0;
          for (let step = 0; step < CAP && state.phase !== "finished"; step++) {
            if (snapshot === null && isDeadEconomy(state)) {
              // Dead: from here on, explore 4 full rounds of random legal moves.
              snapshot = frozen(state);
              turnsLeft = 4 * state.players.length;
              seen.dead += 1;
            }
            const scoring = state.players.map((p) => sumCounts(p.scoringArea));
            const { decisionId, choice } = randomChoice(state, rng);
            const result = resolve(state, decisionId, choice, "player");
            state = result.state;
            if (snapshot === null) continue;
            seen.steps += 1;
            checkInvariants(state);
            expect(isDeadEconomy(state)).toBe(true);
            expect(frozen(state)).toBe(snapshot);
            // Scoring areas only lose containers, to a seizure.
            for (const [i, p] of state.players.entries()) {
              const before = scoring[i] ?? 0;
              expect(sumCounts(p.scoringArea)).toBeLessThanOrEqual(before);
              seen.seizedFromScoring += before - sumCounts(p.scoringArea);
            }
            for (const e of result.events) {
              if (e.type === "sailed") seen.sails += 1;
              if (e.type === "turnStarted") turnsLeft -= 1;
            }
            if (turnsLeft <= 0) return;
          }
          // Not dead within the cap: it finished by the supply.
          if (snapshot === null) expect(state.phase).toBe("finished");
        }),
        { numRuns: 60, seed: 20261118 },
      );
    } finally {
      flags.endOnDeadEconomy = true;
    }
    await annotate(`explored after the predicate held: ${JSON.stringify(seen)}`);
    // The exploration really ran, through seizures and moves that are still legal.
    expect(seen.dead).toBeGreaterThan(10);
    expect(seen.seizedFromScoring).toBeGreaterThan(0);
    expect(seen.sails).toBeGreaterThan(0);
  }, 60_000);

  it("without the rule, an idle seat's economy changes nothing for several full rounds", async ({
    annotate,
  }) => {
    flags.endOnDeadEconomy = false;
    const seen = { games: 0, dead: 0, steps: 0, idleTimeouts: 0 };
    try {
      fc.assert(
        fc.property(nearDeadArb, seedArb, (start, driverSeed) => {
          seen.games += 1;
          const rng = new Rng(driverSeed);
          let state = withIdleSeat(start);
          let snapshot: string | null = null;
          let turnsLeft = 0;
          for (let step = 0; step < CAP && state.phase !== "finished"; step++) {
            if (snapshot === null && idleSeatFacts(state)) {
              snapshot = frozenIdle(state);
              turnsLeft = 4 * state.players.length;
              seen.dead += 1;
            }
            const picked = randomChoice(state, rng);
            const owner = state.openDecisions.find((d) => d.id === picked.decisionId);
            // Seat 0 never answers: its decisions take their timeout default.
            const idle = owner?.player === 0 || owner?.kind === "roundClose";
            const choice = idle ? defaultChoice(state, picked.decisionId) : picked.choice;
            const by: ResolvedBy = idle ? "timeout" : "player";
            const result = resolve(state, picked.decisionId, choice, by);
            state = result.state;
            if (snapshot === null) continue;
            seen.steps += 1;
            if (owner?.player === 0) seen.idleTimeouts += 1;
            checkInvariants(state);
            expect(idleSeatFacts(state)).toBe(true);
            expect(frozenIdle(state)).toBe(snapshot);
            turnsLeft -= result.events.filter((e) => e.type === "turnStarted").length;
            if (turnsLeft <= 0) return;
          }
          if (snapshot === null) expect(state.phase).toBe("finished");
        }),
        { numRuns: 60, seed: 20261121 },
      );
    } finally {
      flags.endOnDeadEconomy = true;
    }
    await annotate(`explored after the idle-seat predicate held: ${JSON.stringify(seen)}`);
    expect(seen.dead).toBeGreaterThan(10);
    expect(seen.idleTimeouts).toBeGreaterThan(0);
  }, 60_000);
});
