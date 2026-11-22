// Full-game property tests (specs/README.md obligation 12): random games from createGame to
// "finished", for every player count and game length, with and without loans and with timeouts
// (defaultChoice, by "timeout") mixed in, and with one seat that only ever times out from some
// step on (an agent left down). Every game finishes within the step cap: by the supply running
// out (pg. 18) or by a dead economy (R-RULE-36), counting idle seats as stranded (R-RULE-37), and
// the annotations count each. At every step: every invariant (money and per-colour container
// conservation, storage limits, ...), purity of resolve, exactly-once resolution and strictly
// increasing decision ids. At the end: well-formed final scores and a deterministic replay.
//
// FC_NUM_RUNS sets the number of random games of the property (default 120) and FC_SEED its
// fast-check seed (default fixed, so CI is reproducible); e.g.
//   FC_NUM_RUNS=1000 FC_SEED=$RANDOM npm test -w packages/engine -- full-games

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Choice,
  COLORS,
  type Color,
  checkInvariants,
  createGame,
  defaultChoice,
  END_GAME_LOAN_COST,
  finalScores,
  GAME_LENGTHS,
  type GameConfig,
  type GameEvent,
  type GameLength,
  type GameState,
  gameEndReason,
  IDLE_AFTER_MISSED_TURNS,
  IllegalMoveError,
  MAX_LOANS,
  PLAYER_COUNTS,
  type PlayerCount,
  type ResolvedBy,
  resolve,
  type Scores,
  sumCounts,
  sumLots,
  totalContainers,
  validate,
} from "../src/index.js";
import { seedArb } from "./arbitraries.js";
import { Rng, randomChoice, stalled, timeoutCandidates } from "./driver.js";

/** The engine's tsconfig has no Node types; tests only read two environment variables. */
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;

function envInt(name: string, fallback: number): number {
  const raw = env?.[name];
  const n = raw === undefined || raw === "" ? Number.NaN : Number(raw);
  return Number.isSafeInteger(n) ? n : fallback;
}

const NUM_RUNS = envInt("FC_NUM_RUNS", 120);
const FC_SEED = envInt("FC_SEED", 20261114);
/** Random games of the property with a seat left down (FC_DEAD_RUNS, default 60). */
const DEAD_RUNS = envInt("FC_DEAD_RUNS", 60);
/** About 60 ms per game on a laptop; the timeout leaves several times that. */
const PROPERTY_TIMEOUT_MS = Math.max(120_000, NUM_RUNS * 300);

/** Step caps by length: generous, several times the mean game (see the annotations). */
const STEP_CAP: Record<GameLength, number> = { short: 1500, standard: 2000, extended: 2500 };
/**
 * The step cap of a game with a seat left down: the normal one, or 4 times it in the no-loans
 * mode. There the dead seat's cash is out of the economy and the others, who borrow only in a
 * stall (driver.ts), trade on in $0 deliveries for a long while. Over 2000 such games (FC_SEED=11)
 * the longest took 1335 steps with loans (extended) and 5048 without (extended; standard 4363,
 * short 1464).
 */
function deadStepCap(config: GameConfig, behaviour: Behaviour): number {
  return STEP_CAP[config.length] * (behaviour.loans ? 1 : 4);
}

/** How a random game is played: who borrows, and how often a decision times out. */
interface Behaviour {
  loans: boolean;
  /** Percent of steps resolved by `defaultChoice` (a missed deadline), not a random choice. */
  timeoutPercent: number;
  /**
   * A seat (taken modulo the player count) whose every decision times out from step `from` on,
   * as an agent left down does; null for none.
   */
  dead: { seat: number; from: number } | null;
}

interface PlayedGame {
  state: GameState;
  steps: number;
  log: { decisionId: number; choice: Choice; by: ResolvedBy }[];
  events: GameEvent[];
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/**
 * Plays one game with the random driver, resolving a random open decision each step (or its
 * timeout default), and checks every step.
 */
function playChecked(
  config: GameConfig,
  driverSeed: number,
  behaviour: Behaviour,
  cap = STEP_CAP[config.length],
): PlayedGame {
  const rng = new Rng(driverSeed, { loans: behaviour.loans });
  let state = createGame(config);
  checkInvariants(state);
  const initialContainers = COLORS.map((c) => totalContainers(state, c));
  const log: PlayedGame["log"] = [];
  const events: GameEvent[] = [];
  const resolved = new Set<number>();
  let maxId = Math.max(-1, ...state.openDecisions.map((d) => d.id));
  const deadSeat = behaviour.dead && behaviour.dead.seat % config.players;
  while (state.phase !== "finished" && log.length < cap) {
    const picked = randomChoice(state, rng);
    let { decisionId } = picked;
    let choice: Choice = picked.choice;
    let by: ResolvedBy = "player";
    if (rng.int(100) < behaviour.timeoutPercent) {
      // A missed deadline: the server applies the default of some open decision (R-PROTO-3).
      decisionId = rng.pick(timeoutCandidates(state)).id;
      choice = defaultChoice(state, decisionId);
      by = "timeout";
    }
    const owner = state.openDecisions.find((d) => d.id === decisionId);
    if (
      deadSeat !== null &&
      behaviour.dead &&
      log.length >= behaviour.dead.from &&
      owner?.player === deadSeat
    ) {
      // The dead seat never answers: its decision waits for its deadline.
      choice = defaultChoice(state, decisionId);
      by = "timeout";
    }
    // A sealed round's close is always the server's, at the round's close time (R-AUC-7).
    if (owner?.kind === "roundClose") by = "timeout";
    const where = `step ${log.length} decision ${decisionId} ${JSON.stringify(choice)}`;
    assert(!resolved.has(decisionId), `${where}: a resolved id is open again`);
    const verdict = validate(state, decisionId, choice);
    assert(verdict.ok, `${where}: rejected: ${verdict.ok ? "" : verdict.reason}`);
    // Pure: the input state is unchanged.
    const snapshot = JSON.stringify(state);
    const result = resolve(state, decisionId, choice, by);
    assert(JSON.stringify(state) === snapshot, `${where}: resolve mutated its input`);
    const after = result.state;
    checkInvariants(after);
    for (const [i, c] of COLORS.entries()) {
      assert(
        totalContainers(after, c) === initialContainers[i],
        `${where}: ${c} containers not conserved`,
      );
    }
    // Exactly once: the resolved decision can never be resolved again.
    resolved.add(decisionId);
    assert(!validate(after, decisionId, choice).ok, `${where}: resolved twice`);
    assert(
      !validate(after, decisionId, { kind: "endTurn" }).ok,
      `${where}: resolved id accepts another choice`,
    );
    // Ids strictly increase: every new decision has an id above every earlier one (R-PROTO-1).
    for (const e of result.events) {
      if (e.type !== "decisionOpened") continue;
      assert(e.decision.id > maxId, `${where}: id ${e.decision.id} not above ${maxId}`);
      maxId = e.decision.id;
    }
    for (const d of after.openDecisions) {
      assert(!resolved.has(d.id), `${where}: resolved id ${d.id} reopened`);
    }
    log.push({ decisionId, choice, by });
    events.push(...result.events);
    state = after;
  }
  return { state, steps: log.length, log, events };
}

/** Every structural promise of the final scores of a finished game (pg. 18-19, R-RULE-14). */
function checkScores(state: GameState, scores: Scores): void {
  assert(state.bank.auctions.length === 0 && state.delivery === null, "something still escrowed");
  // Money: hands + supply ledger + Bank cash lots is the conserved total (0, see Supply.cash).
  const hands = state.players.reduce((n, p) => n + p.cash, 0);
  const bankLots = state.bank.cashLots.reduce((n, x) => n + x, 0);
  assert(hands + state.supply.cash + bankLots === 0, "cash not conserved at the end");
  assert(scores.players.length === state.players.length, "one score per player");
  for (const [seat, s] of scores.players.entries()) {
    const p = state.players[seat];
    assert(p !== undefined && s.player === seat, `score ${seat} out of order`);
    const at = `player ${seat}`;
    assert(s.card.id === p.scoringCard, `${at}: wrong card`);
    assert(s.cash === p.cash, `${at}: wrong cash`);
    // Island: the discard is a most common colour; every other colour is scored by its row.
    const area = p.scoringArea;
    assert(JSON.stringify(s.island.containers) === JSON.stringify(area), `${at}: area`);
    const most = Math.max(...COLORS.map((c) => area[c]));
    const { discard } = s.island;
    if (most === 0) assert(discard === null, `${at}: discard from an empty area`);
    else {
      assert(discard !== null && area[discard.color] === most, `${at}: not the most common`);
      assert(discard.count === most, `${at}: discard count`);
      const tied = COLORS.filter((c) => area[c] === most);
      assert(JSON.stringify(discard.tied) === JSON.stringify(tied), `${at}: tied colours`);
      if (tied.includes(s.card.twoValue)) assert(discard.color === s.card.twoValue, `${at}: 2v`);
    }
    assert(s.island.allColors === COLORS.every((c) => area[c] > 0), `${at}: allColors`);
    const seen = new Set<Color>();
    for (const r of s.island.rows) {
      seen.add(r.color);
      assert(r.color === s.card[r.row], `${at}: row ${r.row} colour`);
      const expected = discard?.color === r.color ? 0 : area[r.color];
      assert(r.count === expected, `${at}: row ${r.row} count`);
      assert(r.total === r.count * r.value, `${at}: row ${r.row} total`);
    }
    assert(seen.size === 5, `${at}: rows are not the five colours`);
    const rowsTotal = s.island.rows.reduce((n, r) => n + r.total, 0);
    assert(s.island.total === rowsTotal, `${at}: island total`);
    // Leftovers and loans.
    const { ship, holdingArea, harbor, factory } = s.leftovers;
    assert(ship.count === sumCounts(p.ship.cargo), `${at}: ship count`);
    assert(holdingArea.count === sumCounts(p.holdingArea), `${at}: holding count`);
    assert(harbor.count === sumLots(p.harborLots), `${at}: harbor count`);
    assert(factory.count === sumLots(p.factoryLots), `${at}: factory count`);
    for (const l of [ship, holdingArea, harbor, factory]) {
      assert(l.total === l.count * l.value, `${at}: leftover line total`);
    }
    const leftovers = ship.total + holdingArea.total + harbor.total + factory.total;
    assert(s.leftovers.total === leftovers, `${at}: leftovers total`);
    assert(
      s.loans.count === p.loans && s.loans.total === -END_GAME_LOAN_COST * p.loans,
      `${at}: loans`,
    );
    assert(
      s.total === s.cash + s.island.total + s.leftovers.total + s.loans.total,
      `${at}: total is not the sum of its breakdown`,
    );
    assert(s.factoryContainers === factory.count, `${at}: factory containers`);
  }
  // Ranking: by total, then factory containers; equal on both share a rank (pg. 18 step 5).
  const key = (id: number) => {
    const s = scores.players[id];
    return s ? [s.total, s.factoryContainers] : [Number.NaN, Number.NaN];
  };
  for (const s of scores.players) {
    const better = scores.players.filter((o) => {
      const [t, f] = key(o.player) as [number, number];
      return t > s.total || (t === s.total && f > s.factoryContainers);
    }).length;
    assert(s.rank === better + 1, `player ${s.player}: rank ${s.rank}, expected ${better + 1}`);
  }
  const ranks = scores.ranking.map((id) => scores.players[id]?.rank ?? 0);
  assert(
    JSON.stringify(ranks) === JSON.stringify([...ranks].sort((a, b) => a - b)),
    "ranking out of order",
  );
  assert(new Set(scores.ranking).size === state.players.length, "ranking is not a permutation");
  const winners = scores.players.filter((s) => s.rank === 1).map((s) => s.player);
  assert(
    winners.length > 0 && JSON.stringify(winners) === JSON.stringify(scores.winners),
    "winners",
  );
}

/** Replays the log from the same config: identical state, events and scores. */
function checkReplay(config: GameConfig, game: PlayedGame): void {
  let state = createGame(config);
  const events: GameEvent[] = [];
  for (const { decisionId, choice, by } of game.log) {
    const result = resolve(state, decisionId, choice, by);
    events.push(...result.events);
    state = result.state;
  }
  assert(JSON.stringify(state) === JSON.stringify(game.state), "replay: different state");
  assert(JSON.stringify(events) === JSON.stringify(game.events), "replay: different events");
  if (state.phase === "finished") {
    assert(
      JSON.stringify(finalScores(state)) === JSON.stringify(finalScores(game.state)),
      "replay: different scores",
    );
  }
}

/** Every check at the end of a finished game; returns the scores. */
function checkFinished(game: PlayedGame): Scores {
  const { state } = game;
  assert(state.openDecisions.length === 0, "finished with open decisions");
  const scores = finalScores(state);
  checkScores(state, scores);
  // The last event announces the end with exactly these scores, so the log alone can show them.
  const last = game.events.at(-1);
  assert(last?.type === "gameFinished", "the last event is not gameFinished");
  assert(last.reason === gameEndReason(state), "gameFinished gives the wrong reason");
  // Ended by the trigger after the supply ran out of 2 colours (pg. 18), or by a dead economy
  // (R-RULE-36): no auction, every hand empty, every player at the loan limit, no container on a
  // board outside the scoring areas; or the same of every seat but the idle ones, which missed
  // their latest turns (R-RULE-37), at least one seat not idle. checkInvariants checks the same;
  // this is independent of it.
  if (last.reason === "supplyExhausted") {
    assert(COLORS.filter((c) => state.supply.containers[c] === 0).length >= 2, "supply not out");
    assert(last.idle === undefined, "idle seats in an end by the supply");
  } else {
    const idle = last.reason === "idleSeats" ? (last.idle ?? []) : [];
    if (last.reason === "idleSeats") {
      assert(idle.length > 0 && idle.length < state.players.length, "idle seats: none or all");
    } else assert(last.idle === undefined, "idle seats in a dead economy");
    for (const p of state.players) {
      const missed = state.liveness.missedTurns[p.id] ?? 0;
      if (idle.includes(p.id)) {
        assert(missed >= IDLE_AFTER_MISSED_TURNS, `player ${p.id}: idle after ${missed} missed`);
        continue;
      }
      if (last.reason === "idleSeats") {
        assert(missed < IDLE_AFTER_MISSED_TURNS, `player ${p.id}: idle but not listed`);
      }
      const boards =
        sumLots(p.factoryLots) +
        sumLots(p.harborLots) +
        sumCounts(p.ship.cargo) +
        sumCounts(p.holdingArea);
      assert(p.cash === 0 && p.loans === MAX_LOANS && boards === 0, `player ${p.id}: not dead`);
    }
  }
  assert(JSON.stringify(last.scores) === JSON.stringify(scores), "gameFinished scores differ");
  assert(last.visibility.to === "all", "gameFinished is not public");
  assert(game.events.filter((e) => e.type === "gameFinished").length === 1, "finished twice");
  // Scoring reads the state: still every invariant, and finalScores does not change it.
  const snapshot = JSON.stringify(state);
  finalScores(state);
  assert(JSON.stringify(state) === snapshot, "finalScores mutated the state");
  checkInvariants(state);
  // Nothing more can happen: every decision id ever issued is rejected, and so are garbage ids.
  for (let id = -1; id <= state.nextDecisionId; id++) {
    assert(!validate(state, id, { kind: "endTurn" }).ok, `finished: id ${id} accepted`);
    let threw = false;
    try {
      defaultChoice(state, id);
    } catch (e) {
      threw = e instanceof IllegalMoveError;
    }
    assert(threw, `finished: defaultChoice(${id}) did not throw IllegalMoveError`);
  }
  return scores;
}

interface Tally {
  games: number;
  /** Ended by the supply running out (pg. 18). */
  supply: number;
  /** Ended by a dead economy (R-RULE-36). */
  dead: number;
  /** Ended by a dead economy of the seats still playing (R-RULE-37). */
  idle: number;
  steps: number;
  maxSteps: number;
  sharedVictories: number;
}

function newTally(): Tally {
  return { games: 0, supply: 0, dead: 0, idle: 0, steps: 0, maxSteps: 0, sharedVictories: 0 };
}

/** Every game must finish within the step cap, for either reason. */
function record(tally: Tally, game: PlayedGame, scores: Scores | null): void {
  tally.games += 1;
  if (!scores) {
    const stuck = stalled(game.state) ? " (stalled: every hand and board empty)" : "";
    throw new Error(`unfinished after ${game.steps} steps${stuck}`);
  }
  const reason = gameEndReason(game.state);
  if (reason === "deadEconomy") tally.dead += 1;
  else if (reason === "idleSeats") tally.idle += 1;
  else tally.supply += 1;
  tally.steps += game.steps;
  tally.maxSteps = Math.max(tally.maxSteps, game.steps);
  if (scores.winners.length > 1) tally.sharedVictories += 1;
}

function finishedOf(t: Tally): number {
  return t.supply + t.dead + t.idle;
}

function summary(tallies: Record<string, Tally>): string {
  return Object.entries(tallies)
    .map(
      ([k, t]) =>
        `${k}: ${finishedOf(t)}/${t.games} finished (${t.dead} by a dead economy, ${t.idle} with idle seats), mean ${t.games ? Math.round(t.steps / t.games) : "-"} steps, max ${t.maxSteps}`,
    )
    .join("; ");
}

const behaviourArb: fc.Arbitrary<Behaviour> = fc.record({
  loans: fc.boolean(),
  timeoutPercent: fc.constantFrom(0, 0, 5, 20),
  dead: fc.constant(null),
});

/** One seat left down, from the start or from a later step (its first moves were its own). */
const deadSeatArb: fc.Arbitrary<Behaviour> = fc.record({
  loans: fc.boolean(),
  timeoutPercent: fc.constantFrom(0, 0, 5),
  dead: fc.record({ seat: fc.nat(4), from: fc.constantFrom(0, 0, 10, 100) }),
});

const configArb: fc.Arbitrary<GameConfig> = fc.record({
  players: fc.constantFrom(...PLAYER_COUNTS),
  length: fc.constantFrom(...GAME_LENGTHS),
  seed: seedArb,
});

describe("full random games", () => {
  it(
    `play to the end keeping every invariant, with well-formed, deterministic scores (${NUM_RUNS} games)`,
    async ({ annotate }) => {
      const tallies: Record<string, Tally> = {};
      const started = Date.now();
      fc.assert(
        fc.property(configArb, seedArb, behaviourArb, (config, driverSeed, behaviour) => {
          const game = playChecked(config, driverSeed, behaviour);
          const scores = game.state.phase === "finished" ? checkFinished(game) : null;
          checkReplay(config, game);
          const key = `${config.length}${behaviour.loans ? "" : " no loans"}`;
          tallies[key] ??= newTally();
          record(tallies[key], game, scores);
        }),
        { numRuns: NUM_RUNS, seed: FC_SEED },
      );
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      await annotate(`${NUM_RUNS} games in ${seconds} s (fc seed ${FC_SEED}): ${summary(tallies)}`);
      const all = Object.values(tallies);
      const games = all.reduce((n, t) => n + t.games, 0);
      const finished = all.reduce((n, t) => n + finishedOf(t), 0);
      expect(games).toBe(NUM_RUNS);
      // Every game finished (record throws otherwise); dead economies are rare (R-RULE-36).
      expect(finished).toBe(games);
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    `finish with a seat left down, within a step cap (${DEAD_RUNS} games)`,
    async ({ annotate }) => {
      const tallies: Record<string, Tally> = {};
      fc.assert(
        fc.property(configArb, seedArb, deadSeatArb, (config, driverSeed, behaviour) => {
          const game = playChecked(config, driverSeed, behaviour, deadStepCap(config, behaviour));
          const scores = game.state.phase === "finished" ? checkFinished(game) : null;
          checkReplay(config, game);
          const key = `${config.length}${behaviour.loans ? "" : " no loans"}`;
          tallies[key] ??= newTally();
          record(tallies[key], game, scores);
        }),
        { numRuns: DEAD_RUNS, seed: FC_SEED },
      );
      await annotate(`${DEAD_RUNS} games with a seat left down: ${summary(tallies)}`);
      const all = Object.values(tallies);
      expect(all.reduce((n, t) => n + t.games, 0)).toBe(DEAD_RUNS);
      expect(all.reduce((n, t) => n + finishedOf(t), 0)).toBe(DEAD_RUNS);
    },
    Math.max(120_000, DEAD_RUNS * 300),
  );

  it("finish for every player count, length and behaviour (fixed seeds)", async ({ annotate }) => {
    const tallies: Record<string, Tally> = {};
    const behaviours: Behaviour[] = [
      { loans: true, timeoutPercent: 0, dead: null },
      { loans: false, timeoutPercent: 0, dead: null },
      { loans: true, timeoutPercent: 20, dead: null },
      { loans: true, timeoutPercent: 0, dead: { seat: 1, from: 0 } },
    ];
    for (const players of PLAYER_COUNTS) {
      for (const length of GAME_LENGTHS) {
        for (const [b, behaviour] of behaviours.entries()) {
          const config = { players: players as PlayerCount, length, seed: 7 * players + b };
          const game = playChecked(config, 31 * players + b, behaviour);
          const scores = game.state.phase === "finished" ? checkFinished(game) : null;
          const key = `${players}p ${length}`;
          tallies[key] ??= newTally();
          record(tallies[key], game, scores);
        }
      }
    }
    await annotate(summary(tallies));
    for (const [key, t] of Object.entries(tallies)) expect(finishedOf(t), key).toBe(t.games);
  }, 120_000);
});
