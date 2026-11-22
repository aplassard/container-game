// Player views over whole random games (R-RULE-13, specs/README.md obligations 8 and 16).
//
// The games are played from views only: each step, the random player that owns a decision picks
// its choice from its own `viewFor` output (its decisions' moves and its board), never from the
// state. That the games reach "finished" shows the view is enough for a client (agent or UI).
//
// At every step, for every seat p:
// - viewFor is pure and plain JSON; p's decisions are exactly the open decisions p owns, the rest
//   are in `waitingFor`; every decision's timeout default validates;
// - non-interference: a twin state that differs only in other players' secrets (cash in hand,
//   scoring card, unrevealed delivery and runoff bids with their escrow) and in the seed and the
//   PRNG state gives p exactly the same view; changing p's own cash, card or unrevealed bid does
//   change it (so the check is not vacuous); another player's cash set to a sentinel never
//   appears in p's view before the game is finished (and does after);
// - the events of the step that p may see (eventsFor) are public or p's own, never carry the seed
//   or PRNG state, and never another bidder's amount before its round is revealed;
// - sealed status (R-AUC-7, owner decision 2026-11-18): a bid or runoff bid that leaves its round
//   open changes nothing for any other seat, the seller included, but the loans taken with it,
//   which are public at once (pg. 16, R-RULE-13, owner decision 2026-11-18): the same view before
//   and after up to the bidder's loan count, and no event but the public `loanTaken`;
//   `waitingFor` keeps listing every other bidder of an open round.

import { describe, expect, it } from "vitest";
import {
  type Choice,
  createGame,
  type DeliveryAuctionState,
  defaultChoice,
  eventsFor,
  finalScores,
  GAME_LENGTHS,
  type GameConfig,
  type GameEvent,
  type GameState,
  gameEndReason,
  PLAYER_COUNTS,
  type PlayerView,
  resolve,
  type ScoringCardId,
  validate,
  viewFor,
  visibleTo,
} from "../src/index.js";
import { chooseFor, Rng, type Seat } from "./driver.js";
import { sealedRoundLeaks } from "./sealed.js";

const SENTINEL = 987_654;

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Throws unless `value` is plain JSON (finite numbers, plain objects, arrays, no undefined). */
function assertPlainJson(value: unknown, path: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    assert(Number.isFinite(value) && !Object.is(value, -0), `${path} is ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      assertPlainJson(v, `${path}[${i}]`);
    });
    return;
  }
  assert(
    typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype,
    `${path} is not plain JSON`,
  );
  for (const [k, v] of Object.entries(value)) assertPlainJson(v, `${path}.${k}`);
}

/** Whether any object anywhere in `value` has one of `keys`. */
function hasKey(value: unknown, keys: readonly string[]): boolean {
  if (Array.isArray(value)) return value.some((v) => hasKey(v, keys));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).some(([k, v]) => keys.includes(k) || hasKey(v, keys));
  }
  return false;
}

/** How often each kind of secret was actually varied, so the checks are known not to be idle. */
interface Coverage {
  steps: number;
  views: number;
  sealedBidVaried: number;
  runoffBidVaried: number;
  ownBidVaried: number;
  /** Sealed bids that left their round open, checked to change nothing for the other seats. */
  sealedSteps: number;
  /** ...of them with loans taken with the bid. */
  sealedLoanSteps: number;
  finishedViews: number;
  endingViews: number;
  /** Own decisions seen in views, by kind. */
  kinds: Record<string, number>;
}

/**
 * Raises the sealed amounts (and escrow) of the bidders not kept, where still unrevealed; returns
 * how many were changed.
 */
function varyBids(
  delivery: DeliveryAuctionState | null,
  keep: (player: number) => boolean,
): { bid: number; runoff: number } {
  const varied = { bid: 0, runoff: 0 };
  if (!delivery) return varied;
  for (const b of delivery.bidders) {
    if (keep(b.player)) continue;
    if (delivery.phase === "bidding" && b.bid !== null) {
      b.bid += 3;
      b.escrow += 3;
      varied.bid += 1;
    }
    if (delivery.phase !== "sellerDecision" && b.runoffBid !== null) {
      b.runoffBid += 3;
      b.escrow += 3;
      varied.runoff += 1;
    }
  }
  return varied;
}

function otherCard(id: ScoringCardId): ScoringCardId {
  return ((id % 5) + 1) as ScoringCardId;
}

/** `state` with every secret of players other than `p` changed, plus the seed and PRNG state. */
function othersTwin(state: GameState, p: number, coverage: Coverage): GameState {
  const twin = clone(state);
  twin.config.seed = twin.config.seed === 1 ? 2 : 1;
  twin.prng = (twin.prng + 1) >>> 0;
  for (const q of twin.players) {
    if (q.id === p) continue;
    q.cash = SENTINEL;
    q.scoringCard = otherCard(q.scoringCard);
  }
  const varied = varyBids(twin.delivery, (player) => player === p);
  coverage.sealedBidVaried += varied.bid;
  coverage.runoffBidVaried += varied.runoff;
  return twin;
}

function viewJson(state: GameState, p: number): string {
  return JSON.stringify(viewFor(state, p));
}

/** A decision as `waitingFor` lists it. */
type Listed = { id: number; kind: string; player: number };

function checkViews(
  state: GameState,
  views: PlayerView[],
  coverage: Coverage,
  where: string,
  sealedRound: readonly Listed[],
) {
  const open = state.openDecisions;
  const owned: number[] = [];
  for (const [p, view] of views.entries()) {
    const at = `${where}, seat ${p}`;
    coverage.views += 1;
    assertPlainJson(view, "view");
    const json = JSON.stringify(view);
    assert(!hasKey(view, ["seed", "prng"]), `${at}: seed or prng in the view`);
    assert(view.you.player === p && view.phase === state.phase, `${at}: wrong viewer or phase`);
    // Own decisions are exactly the open decisions p owns; the rest are waited for.
    const mine = open
      .filter((d) => d.player === p && d.kind !== "roundClose")
      .map((d) => `${d.id}:${d.kind}`);
    // Waited for: the others' open decisions, but a sealed round's decisions as opened (from the
    // public events), resolved or not, until the round closes.
    const sealedKind = (kind: string) => kind === "deliveryBid" || kind === "runoffBid";
    // A sealed round's roundClose is in no view's decisions or waitingFor: no one decides it.
    const decided = open.filter((d) => d.kind !== "roundClose");
    const others = [...decided.filter((d) => !sealedKind(d.kind)), ...sealedRound]
      .filter((d) => d.player !== p)
      .sort((a, b) => a.id - b.id)
      .map((d) => `${d.id}:${d.kind}:${d.player}`);
    assert(
      JSON.stringify(view.decisions.map((d) => `${d.id}:${d.kind}`)) === JSON.stringify(mine),
      `${at}: own decisions ${JSON.stringify(view.decisions.map((d) => d.id))} vs ${mine}`,
    );
    assert(
      JSON.stringify(view.waitingFor.map((d) => `${d.id}:${d.kind}:${d.player}`)) ===
        JSON.stringify(others),
      `${at}: waitingFor`,
    );
    if (state.phase === "ending") coverage.endingViews += 1;
    for (const d of view.decisions) {
      owned.push(d.id);
      coverage.kinds[d.kind] = (coverage.kinds[d.kind] ?? 0) + 1;
      // Every helper's default (a pass for a turn move) is legal.
      const fallback: Choice = d.kind === "turn" ? { kind: "endTurn" } : d.moves.default;
      assert(validate(state, d.id, fallback).ok, `${at}: default of ${d.id} rejected`);
      assert(
        JSON.stringify(defaultChoice(state, d.id)) === JSON.stringify(fallback),
        `${at}: the view's default of ${d.id} is not defaultChoice`,
      );
    }
    // Non-interference: others' secrets, the seed and the PRNG state do not reach p's view.
    if (state.phase === "finished") {
      coverage.finishedViews += 1;
      const twin = clone(state);
      twin.config.seed = twin.config.seed === 1 ? 2 : 1;
      twin.prng = (twin.prng + 1) >>> 0;
      assert(viewJson(twin, p) === json, `${at}: the seed or prng reached a finished view`);
      // At the end every cash total is revealed (pg. 18).
      const other = (p + 1) % state.players.length;
      const reveal = clone(state);
      const q = reveal.players[other];
      if (q) q.cash = SENTINEL;
      assert(viewJson(reveal, p).includes(String(SENTINEL)), `${at}: final cash not revealed`);
    } else {
      const twin = othersTwin(state, p, coverage);
      const twinJson = viewJson(twin, p);
      assert(twinJson === json, `${at}: another player's secret reached the view`);
      assert(!twinJson.includes(String(SENTINEL)), `${at}: another player's cash in the view`);
    }
    // ...while p's own secrets do.
    const own = clone(state);
    const me = own.players[p];
    if (me) {
      me.cash += 1;
      assert(viewJson(own, p) !== json, `${at}: own cash not in the view`);
      me.cash -= 1;
      me.scoringCard = otherCard(me.scoringCard);
      assert(viewJson(own, p) !== json, `${at}: own card not in the view`);
    }
    const ownBid = clone(state);
    const varied = varyBids(ownBid.delivery, (player) => player !== p);
    if (varied.bid + varied.runoff > 0) {
      coverage.ownBidVaried += 1;
      assert(viewJson(ownBid, p) !== json, `${at}: own sealed bid not in the view`);
    }
  }
  // Every open decision but a sealed round's close is in exactly one seat's own list.
  assert(
    JSON.stringify([...owned].sort((a, b) => a - b)) ===
      JSON.stringify(
        open
          .filter((d) => d.kind !== "roundClose")
          .map((d) => d.id)
          .sort((a, b) => a - b),
      ),
    `${where}: own decisions over all seats are not the open decisions`,
  );
}

/** The events of one step as each seat sees them. */
function checkEvents(
  before: GameState,
  decisionId: number,
  events: readonly GameEvent[],
  where: string,
) {
  const decision = before.openDecisions.find((d) => d.id === decisionId);
  for (const p of before.players.map((x) => x.id)) {
    const visible = eventsFor(before, events, p);
    assert(
      visible.length === events.filter((e) => visibleTo(e, p)).length,
      `${where}: eventsFor and visibleTo disagree`,
    );
    for (const e of visible) {
      assert(
        e.visibility.to === "all" || e.visibility.player === p,
        `${where}: seat ${p} sees an event private to another`,
      );
      assert(!hasKey(e, ["seed", "prng"]), `${where}: seed or prng in an event`);
      // The game ends after the trigger's turn (pg. 18), or in a dead economy (R-RULE-36).
      assert(
        e.type !== "gameFinished" ||
          before.turn.gameEndTriggered ||
          before.phase === "ending" ||
          e.reason === "deadEconomy",
        `${where}: gameFinished outside the game end`,
      );
    }
    // While a sealed round is open, a seat sees nothing of another bidder's amount.
    if (
      (decision?.kind === "deliveryBid" || decision?.kind === "runoffBid") &&
      decision.player !== p
    ) {
      const leaks = sealedRoundLeaks(visible, decision.player);
      assert(leaks.length === 0, `${where}: seat ${p} saw ${leaks.join("; ")}`);
    }
  }
}

/**
 * Plays one game from views only, checking every step. A third of the seats play as borrowers,
 * chosen from the driver seed (the view has no game seed).
 */
function playFromViews(
  config: GameConfig,
  driverSeed: number,
  loans: boolean,
  maxSteps: number,
  coverage: Coverage,
): GameState {
  const rng = new Rng(driverSeed, { loans });
  let state = createGame(config);
  let steps = 0;
  // The decisions of the sealed round open now, as the public `decisionOpened` events told.
  let sealedRound: Listed[] = [];
  for (;;) {
    const where = `game ${JSON.stringify(config)}/${driverSeed} step ${steps}`;
    const snapshot = JSON.stringify(state);
    const views = state.players.map((p) => viewFor(state, p.id));
    assert(JSON.stringify(state) === snapshot, `${where}: viewFor changed the state`);
    checkViews(state, views, coverage, where, sealedRound);
    if (state.phase === "finished" || steps >= maxSteps) return state;
    // The owner of a random open decision chooses from its own view only. With nothing left to
    // decide, a sealed round closes at its fixed time, as the server closes it (R-AUC-7).
    const offers = views.flatMap((view) => view.decisions.map((decision) => ({ view, decision })));
    const close = state.delivery?.closeDecision ?? null;
    if (offers.length === 0 && close !== null) {
      const result = resolve(state, close, { kind: "roundClose" }, "player");
      checkEvents(state, close, result.events, where);
      sealedRound = [];
      for (const e of result.events) {
        if (e.type === "decisionOpened" && e.decision.kind === "runoffBid") {
          sealedRound.push({ ...e.decision });
        }
      }
      state = result.state;
      steps += 1;
      continue;
    }
    const { view, decision } = offers.length > 1 ? rng.pick(offers) : (offers[0] ?? missing());
    const me = view.players[view.you.player] ?? missing();
    const seat: Seat = {
      me,
      borrower: (Math.abs(driverSeed) + view.you.player) % 3 === 0,
      gameEndTriggered: view.turn.gameEndTriggered,
    };
    const choice = chooseFor(decision, seat, rng);
    const verdict = validate(state, decision.id, choice);
    assert(verdict.ok, `${where}: a choice from the view was rejected: ${JSON.stringify(verdict)}`);
    const result = resolve(state, decision.id, choice, "player");
    checkEvents(state, decision.id, result.events, where);
    for (const e of result.events) {
      if (e.type === "bidsRevealed" || e.type === "runoffRevealed") sealedRound = [];
      if (
        e.type === "decisionOpened" &&
        (e.decision.kind === "deliveryBid" || e.decision.kind === "runoffBid")
      ) {
        sealedRound.push({ ...e.decision });
      }
    }
    // Sealed status: every bid, the last of its round included, is invisible to every other seat,
    // the other bidders included, but for its loans, which are public at once (owner decision
    // 2026-11-18): no bid closes its round (R-AUC-7, owner decision 2026-11-18).
    const kind = decision.kind;
    if (kind === "deliveryBid" || kind === "runoffBid") {
      const bidder = view.you.player;
      const loans = "loans" in choice ? (choice.loans ?? 0) : 0;
      coverage.sealedSteps += 1;
      if (loans > 0) coverage.sealedLoanSteps += 1;
      const loanEvents: GameEvent[] =
        loans > 0
          ? [
              {
                type: "loanTaken",
                player: bidder,
                count: loans,
                forced: false,
                visibility: { to: "all" },
              },
            ]
          : [];
      for (const [p, before] of views.entries()) {
        if (p === bidder) continue;
        const expected = clone(before);
        const shown = expected.players[bidder] ?? missing();
        shown.loans += loans;
        assert(
          JSON.stringify(viewFor(result.state, p)) === JSON.stringify(expected),
          `${where}: seat ${p}'s view changed beyond the loans when seat ${bidder} sealed a bid`,
        );
        assert(
          JSON.stringify(eventsFor(result.state, result.events, p)) === JSON.stringify(loanEvents),
          `${where}: seat ${p} saw an event of seat ${bidder}'s sealed bid other than its loans`,
        );
      }
    }
    state = result.state;
    steps += 1;
    coverage.steps += 1;
  }
}

function missing(): never {
  throw new Error("missing");
}

describe("player views over random games", () => {
  it("a client can play whole games from its view only, and no view leaks", async ({
    annotate,
  }) => {
    const coverage: Coverage = {
      steps: 0,
      views: 0,
      sealedBidVaried: 0,
      runoffBidVaried: 0,
      ownBidVaried: 0,
      sealedSteps: 0,
      sealedLoanSteps: 0,
      finishedViews: 0,
      endingViews: 0,
      kinds: {},
    };
    const finished: string[] = [];
    // Every player count and length, with and without loans.
    const games = PLAYER_COUNTS.flatMap((players) =>
      GAME_LENGTHS.flatMap((length) => [true, false].map((loans) => ({ players, length, loans }))),
    );
    for (const [i, { players, length, loans }] of games.entries()) {
      const config: GameConfig = { players, length, seed: 300 + i };
      const state = playFromViews(config, 4000 + i, loans, 2500, coverage);
      if (state.phase === "finished") {
        finished.push(`${players}p ${length}${loans ? "" : " no loans"}`);
        const last = viewFor(state, 0);
        expect(last.phase === "finished" && last.scores).toEqual(finalScores(state));
        expect(last.phase === "finished" && last.endReason).toBe(gameEndReason(state));
      }
    }
    await annotate(`finished: ${finished.join(", ")}; coverage ${JSON.stringify(coverage)}`);
    expect(finished).toHaveLength(games.length);
    expect(coverage.sealedBidVaried).toBeGreaterThan(0);
    expect(coverage.runoffBidVaried).toBeGreaterThan(0);
    expect(coverage.ownBidVaried).toBeGreaterThan(0);
    expect(coverage.sealedSteps).toBeGreaterThan(0);
    expect(coverage.sealedLoanSteps).toBeGreaterThan(0);
    expect(coverage.endingViews).toBeGreaterThan(0);
    expect(Object.keys(coverage.kinds).sort()).toEqual([
      "bankPlacement",
      "deliveryBid",
      "returnPlacement",
      "runoffBid",
      "seizure",
      "sellerDecision",
      "turn",
    ]);
    // One finished view per seat per game.
    expect(coverage.finishedViews).toBe(games.reduce((n, g) => n + g.players, 0));
  }, 120_000);
});
