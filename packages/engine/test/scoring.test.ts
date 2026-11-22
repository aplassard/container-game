// Final scoring, rule by rule (pg. 18-19, R-RULE-14), with the pg. 19 scoring example reproduced
// exactly. States are hand-built finished games that keep every invariant.

import { describe, expect, it } from "vitest";
import {
  type Color,
  type ColorCounts,
  checkInvariants,
  createGame,
  defaultChoice,
  finalScores,
  type GameState,
  IllegalMoveError,
  type PlayerCount,
  type PlayerScore,
  resolve,
  SCORING_CARDS,
  type ScoringCardId,
  scoreIsland,
  scoringCard,
  validate,
} from "../src/index.js";
import {
  cashBid,
  counts,
  deepFreeze,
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
  setBuildings,
  setCash,
  setLoans,
  setSupply,
  structuredCloneJson,
} from "./fixtures.js";

/**
 * A finished game with `players` players: every board location empty, $0 in every hand, no loans,
 * and player i holding scoring card `cards[i]` (default: card i + 1).
 */
function finished(players: PlayerCount = 3, cards?: ScoringCardId[]): GameState {
  const state = createGame({ players, length: "extended", seed: 5 });
  state.phase = "finished";
  state.turn.gameEndTriggered = true;
  state.openDecisions = [];
  for (const p of state.players) {
    giveFactoryLots(state, p.id, factory());
    setCash(state, p.id, 0);
    p.scoringCard = cards?.[p.id] ?? ((p.id + 1) as ScoringCardId);
  }
  checkInvariants(state);
  return state;
}

function scoreOf(state: GameState, id: number): PlayerScore {
  const s = finalScores(state).players[id];
  if (!s) throw new Error(`no score for ${id}`);
  return s;
}

/** The island score of `area` under card `id`, as {colour: count scored} plus the totals. */
function island(id: ScoringCardId, area: Partial<ColorCounts>) {
  return scoreIsland(scoringCard(id), counts(area));
}

describe("scoring cards (RULINGS Rules data, R-RULE-31)", () => {
  // Rows: $10, two-value, $6, $4, $2. Cards are rotations of white, green, red, blue, yellow.
  const table: Record<ScoringCardId, Color[]> = {
    1: ["white", "green", "red", "blue", "yellow"],
    2: ["green", "red", "blue", "yellow", "white"],
    3: ["blue", "yellow", "white", "green", "red"],
    4: ["red", "blue", "yellow", "white", "green"],
    5: ["yellow", "white", "green", "red", "blue"],
  };

  for (const id of [1, 2, 3, 4, 5] as const) {
    const [ten, two, six, four, low] = table[id] as [Color, Color, Color, Color, Color];

    it(`card ${id}: rows ${table[id].join(", ")} with all five colours`, () => {
      const card = scoringCard(id);
      expect([card.ten, card.twoValue, card.six, card.four, card.two]).toEqual(table[id]);
      // The $2 colour is the most common and is discarded; all five colours were collected.
      const s = island(id, { [ten]: 1, [two]: 2, [six]: 1, [four]: 1, [low]: 4 });
      expect(s.allColors).toBe(true);
      expect(s.discard).toEqual({
        color: low,
        count: 4,
        tied: [low],
        reason: "mostCommon",
        automatic: false,
      });
      expect(s.rows).toEqual([
        { row: "ten", color: ten, count: 1, value: 10, total: 10 },
        { row: "twoValue", color: two, count: 2, value: 10, total: 20 },
        { row: "six", color: six, count: 1, value: 6, total: 6 },
        { row: "four", color: four, count: 1, value: 4, total: 4 },
        { row: "two", color: low, count: 0, value: 2, total: 0 },
      ]);
      expect(s.total).toBe(40);
    });

    it(`card ${id}: two-value colour at $5 with four colours`, () => {
      const s = island(id, { [ten]: 1, [two]: 2, [four]: 1, [low]: 4 });
      expect(s.allColors).toBe(false);
      expect(s.rows.map((r) => [r.color, r.count, r.value])).toEqual([
        [ten, 1, 10],
        [two, 2, 5],
        [six, 0, 6],
        [four, 1, 4],
        [low, 0, 2],
      ]);
      expect(s.total).toBe(10 + 10 + 4);
    });
  }

  it("has exactly the five cards", () => {
    expect(SCORING_CARDS.map((c) => c.id)).toEqual([1, 2, 3, 4, 5]);
    expect(() => scoringCard(6)).toThrow("no scoring card 6");
  });
});

describe("the pg. 19 final scoring example", () => {
  /** Orange = card 1, purple = card 2, blue = card 3 (as in the image). */
  function example(): GameState {
    const state = finished(3, [1, 2, 3]);
    // Orange: discards the 4 blue ($4), keeps 4 white ($10) and 1 red ($6); 4 containers on the
    // ship; $8 in hand; 1 loan.
    giveScoring(state, 0, { blue: 4, white: 4, red: 1 });
    giveCargo(state, 0, { red: 2, yellow: 2 });
    setCash(state, 0, 8);
    setLoans(state, 0, 1);
    // Purple: discards both green ($10), keeps 1 red (two-value, $5: not all colours); 3
    // containers in the harbor; $51 in hand.
    giveScoring(state, 1, { green: 2, red: 1 });
    setBuildings(state, 1, ["green"], 3);
    giveHarborLots(state, 1, harbor({ 0: { blue: 1 }, 3: { white: 2 } }));
    setCash(state, 1, 51);
    // Blue: 1 of each colour plus a second white; discards the 2 white ($6); yellow (two-value)
    // is worth $10; 3 containers won at the game end in the holding area; $36 in hand.
    giveScoring(state, 2, { white: 2, red: 1, blue: 1, yellow: 1, green: 1 });
    giveHolding(state, 2, { green: 1, red: 2 });
    setCash(state, 2, 36);
    checkInvariants(state);
    return state;
  }

  it("reproduces every line of the three score sheets", () => {
    const scores = finalScores(example());
    const sheet = scores.players.map((p) => ({
      cash: p.cash,
      island: p.island.total,
      leftovers: p.leftovers.total,
      loans: p.loans.total,
      total: p.total,
    }));
    expect(sheet).toEqual([
      { cash: 8, island: 46, leftovers: 12, loans: -11, total: 55 },
      { cash: 51, island: 5, leftovers: 6, loans: 0, total: 62 },
      { cash: 36, island: 26, leftovers: 9, loans: 0, total: 71 },
    ]);
    expect(scores.winners).toEqual([2]);
    expect(scores.ranking).toEqual([2, 1, 0]);
    expect(scores.players.map((p) => p.rank)).toEqual([3, 2, 1]);
  });

  it("explains each discard as the example does", () => {
    const [orange, purple, blue] = finalScores(example()).players;
    // "Orange has a tie for most common color ... They discard their $4 blue containers and keep
    // their $10 white ones."
    expect(orange?.island.discard).toEqual({
      color: "blue",
      count: 4,
      tied: ["blue", "white"],
      reason: "lowestValue",
      automatic: true,
    });
    // "have to discard both $10 green containers"
    expect(purple?.island.discard).toMatchObject({
      color: "green",
      count: 2,
      reason: "mostCommon",
    });
    expect(purple?.island.allColors).toBe(false);
    expect(purple?.island.rows[1]).toEqual({
      row: "twoValue",
      color: "red",
      count: 1,
      value: 5,
      total: 5,
    });
    // "Blue has 1 container of each color, so their yellow container is worth $10."
    expect(blue?.island.discard).toMatchObject({ color: "white", count: 2, reason: "mostCommon" });
    expect(blue?.island.allColors).toBe(true);
    expect(blue?.island.rows[1]).toMatchObject({ color: "yellow", count: 1, value: 10 });
    expect(blue?.leftovers.holdingArea).toEqual({ count: 3, value: 3, total: 9 });
    expect(orange?.leftovers.ship).toEqual({ count: 4, value: 3, total: 12 });
    expect(purple?.leftovers.harbor).toEqual({ count: 3, value: 2, total: 6 });
    expect(orange?.loans).toEqual({ count: 1, perLoan: 11, total: -11 });
  });
});

describe("the discard (pg. 18 step 1, R-RULE-14)", () => {
  // Card 1: white $10, green two-value, red $6, blue $4, yellow $2.

  it("discards the one most common colour, even the two-value colour", () => {
    const s = island(1, { green: 3, white: 2 });
    expect(s.discard).toMatchObject({ color: "green", count: 3, reason: "mostCommon" });
    expect(s.total).toBe(20);
  });

  it("a tie without the two-value colour discards the lowest card value (automatic choice)", () => {
    expect(island(1, { white: 2, red: 2 }).discard).toEqual({
      color: "red",
      count: 2,
      tied: ["red", "white"],
      reason: "lowestValue",
      automatic: true,
    });
    expect(island(1, { white: 2, yellow: 2 }).discard?.color).toBe("yellow");
    expect(island(1, { red: 1, blue: 1 }).discard?.color).toBe("blue");
    expect(island(1, { white: 3, red: 3, blue: 3, yellow: 3 }).discard?.color).toBe("yellow");
    expect(island(1, { white: 3, red: 3, blue: 3, yellow: 3 }).total).toBe(30 + 18 + 12);
  });

  it("the lowest value maximises the score among the tied colours", () => {
    // White $10, red $6 and blue $4 tied at 2; green $5 (no yellow). Discarding white would score
    // 0 + 5 + 12 + 8 = 25, red 20 + 5 + 0 + 8 = 33; blue gives the most.
    const s = island(1, { white: 2, red: 2, blue: 2, green: 1 });
    expect(s.discard?.color).toBe("blue");
    expect(s.total).toBe(20 + 5 + 12);
  });

  it("a tie that includes the two-value colour must discard it", () => {
    // Against the $2 colour, which would be cheaper to lose.
    const s = island(1, { green: 2, yellow: 2 });
    expect(s.discard).toEqual({
      color: "green",
      count: 2,
      tied: ["yellow", "green"],
      reason: "twoValueTied",
      automatic: false,
    });
    expect(s.total).toBe(4);
    // Three-way.
    expect(island(1, { green: 2, white: 2, red: 2, blue: 1 }).discard?.color).toBe("green");
  });

  it("five colours tied at one each: the two-value colour goes, all five still counted", () => {
    const s = island(1, { red: 1, yellow: 1, green: 1, blue: 1, white: 1 });
    expect(s.allColors).toBe(true);
    expect(s.discard).toMatchObject({ color: "green", count: 1, reason: "twoValueTied" });
    expect(s.discard?.tied).toEqual(["red", "yellow", "green", "blue", "white"]);
    expect(s.total).toBe(10 + 6 + 4 + 2);
  });

  it("the two-value check counts the discarded colour (evaluated before the discard)", () => {
    // Yellow is the only yellow source and is discarded; green is still worth $10.
    const s = island(1, { white: 1, green: 2, red: 1, blue: 1, yellow: 3 });
    expect(s.discard?.color).toBe("yellow");
    expect(s.allColors).toBe(true);
    expect(s.rows[1]).toEqual({ row: "twoValue", color: "green", count: 2, value: 10, total: 20 });
    expect(s.total).toBe(10 + 20 + 6 + 4);
  });

  it("a single container is discarded and scores nothing", () => {
    const s = island(3, { blue: 1 });
    expect(s.discard).toMatchObject({ color: "blue", count: 1, reason: "mostCommon" });
    expect(s.total).toBe(0);
  });

  it("an empty scoring area discards nothing and scores $0", () => {
    const s = island(2, {});
    expect(s.discard).toBeNull();
    expect(s.allColors).toBe(false);
    expect(s.rows.every((r) => r.count === 0 && r.total === 0)).toBe(true);
    expect(s.total).toBe(0);
  });
});

describe("leftovers, loans, cash and the total (pg. 18 steps 3-4)", () => {
  it("values leftovers by location regardless of colour", () => {
    const state = finished();
    giveCargo(state, 0, { white: 1, red: 1 });
    giveHolding(state, 0, { blue: 3 });
    setBuildings(state, 0, ["red", "blue", "green"], 4);
    giveHarborLots(state, 0, harbor({ 0: { green: 1 }, 4: { yellow: 3 } }));
    giveFactoryLots(state, 0, factory({ 0: { red: 2 }, 3: { white: 3 } }));
    checkInvariants(state);
    const s = scoreOf(state, 0);
    expect(s.leftovers).toEqual({
      ship: { count: 2, value: 3, total: 6 },
      holdingArea: { count: 3, value: 3, total: 9 },
      harbor: { count: 4, value: 2, total: 8 },
      factory: { count: 5, value: 0, total: 0 },
      total: 23,
    });
    expect(s.factoryContainers).toBe(5);
    expect(s.total).toBe(23);
  });

  it("charges $11 per outstanding loan", () => {
    const state = finished();
    setCash(state, 0, 30);
    setLoans(state, 1, 1);
    setCash(state, 1, 30);
    setLoans(state, 2, 2);
    setCash(state, 2, 30);
    const totals = finalScores(state).players.map((p) => [p.loans.total, p.total]);
    expect(totals).toEqual([
      [0, 30],
      [-11, 19],
      [-22, 8],
    ]);
  });

  it("allows negative totals", () => {
    const state = finished();
    setLoans(state, 0, 2);
    setBuildings(state, 0, ["red", "blue"]);
    giveFactoryLots(state, 0, factory({ 1: { red: 4 } }));
    checkInvariants(state);
    const s = scoreOf(state, 0);
    expect(s.total).toBe(-22);
    expect(finalScores(state).ranking.at(-1)).toBe(0);
  });

  it("every total is the sum of its breakdown", () => {
    const state = finished();
    giveScoring(state, 1, { red: 2, white: 1, blue: 5 });
    giveCargo(state, 1, { green: 1 });
    giveHarborLots(state, 1, harbor({ 2: { blue: 1 } }));
    setCash(state, 1, 17);
    setLoans(state, 1, 1);
    const s = scoreOf(state, 1);
    // Card 2: green $10, red two-value ($5, no green/yellow), blue $6 (discarded), yellow $4, white $2.
    expect(s.island.total).toBe(s.island.rows.reduce((n, r) => n + r.total, 0));
    expect(s.island.total).toBe(2 * 5 + 2);
    expect(s.leftovers.total).toBe(3 + 2);
    expect(s.total).toBe(17 + 12 + 5 - 11);
  });
});

describe("the winner (pg. 18 step 5)", () => {
  for (const players of [3, 4, 5] as const) {
    it(`ranks ${players} players by total`, () => {
      const state = finished(players);
      for (const p of state.players) setCash(state, p.id, 10 * p.id + 1);
      const scores = finalScores(state);
      expect(scores.players.map((p) => p.player)).toEqual(state.players.map((p) => p.id));
      const totals = scores.ranking.map((id) => scores.players[id]?.total ?? Number.NaN);
      expect(totals).toEqual([...totals].sort((a, b) => b - a));
      expect(scores.ranking).toEqual(state.players.map((p) => p.id).reverse());
      expect(scores.players.map((p) => p.rank)).toEqual(state.players.map((p) => players - p.id));
      expect(scores.winners).toHaveLength(1);
      expect(scores.players.map((p) => p.card.id).sort()).toEqual(
        state.players.map((p) => p.scoringCard).sort(),
      );
    });
  }

  it("breaks a tie on total by the most containers in the factory district", () => {
    const state = finished(4);
    for (const id of [0, 1, 2, 3]) setCash(state, id, 20);
    giveFactoryLots(state, 1, factory({ 0: { red: 1 } }));
    giveFactoryLots(state, 2, factory({ 3: { blue: 2 } }));
    setCash(state, 3, 25);
    const scores = finalScores(state);
    expect(scores.winners).toEqual([3]);
    expect(scores.ranking).toEqual([3, 2, 1, 0]);
    expect(scores.players.map((p) => p.rank)).toEqual([4, 3, 2, 1]);
  });

  it("factory containers decide only between tied totals", () => {
    const state = finished(3);
    setCash(state, 0, 21);
    setCash(state, 1, 20);
    setBuildings(state, 1, ["red", "blue", "green"]);
    giveFactoryLots(state, 1, factory({ 0: { red: 5 } }));
    checkInvariants(state);
    expect(finalScores(state).winners).toEqual([0]);
  });

  it("a tie on total and factory containers is a shared victory", () => {
    const state = finished(5);
    for (const id of [0, 1, 2, 3, 4]) setCash(state, id, 5);
    setCash(state, 1, 30);
    setCash(state, 3, 30);
    giveFactoryLots(state, 1, factory({ 2: { red: 1 } }));
    giveFactoryLots(state, 3, factory({ 0: { white: 1 } }));
    const scores = finalScores(state);
    expect(scores.winners).toEqual([1, 3]);
    expect(scores.players.map((p) => p.rank)).toEqual([3, 1, 3, 1, 3]);
    expect(scores.ranking).toEqual([1, 3, 0, 2, 4]);
  });

  it("everyone tied with nothing is a shared victory for all", () => {
    const scores = finalScores(finished(3));
    expect(scores.winners).toEqual([0, 1, 2]);
    expect(scores.players.every((p) => p.total === 0 && p.rank === 1)).toBe(true);
  });
});

describe("finalScores and the finished state", () => {
  it("is a pure read: the finished state, discards included, is unchanged", () => {
    const state = finished();
    giveScoring(state, 0, { red: 3, white: 1 });
    const before = structuredCloneJson(state);
    const scores = finalScores(deepFreeze(state));
    expect(state).toEqual(before);
    expect(scores.players[0]?.island.containers).toEqual(counts({ red: 3, white: 1 }));
    checkInvariants(state);
    // Plain JSON.
    expect(structuredCloneJson(scores)).toEqual(scores);
  });

  it("throws unless the game is finished", () => {
    const playing = fixture();
    expect(() => finalScores(playing)).toThrow(/only known once the game is finished.*playing/);
    const ending = finished();
    ending.phase = "ending";
    ending.turn.gameEndTriggered = true;
    expect(() => finalScores(ending)).toThrow(/phase ending/);
  });

  it("throws on a finished state that still has a Bank auction or a delivery", () => {
    const withAuction = finished();
    setCash(withAuction, 0, 5);
    cashBid(withAuction, 0, 1, 3);
    expect(() => finalScores(withAuction)).toThrow(/active Bank auction/);
    const withDelivery = finished();
    withDelivery.delivery = {
      seller: 0,
      phase: "bidding",
      bidders: [],
      runoffBidders: [],
      finalists: [],
      closeDecision: null,
    };
    expect(() => finalScores(withDelivery)).toThrow(/delivery auction/);
  });

  it("the game-end turn emits gameFinished with the final scores", () => {
    const state = fixture();
    setSupply(state, "yellow", 0);
    setSupply(state, "red", 1);
    giveScoring(state, 1, { green: 2, blue: 1 });
    const triggered = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
    }).state;
    const { state: done, events } = play(triggered, { kind: "endTurn" });
    expect(eventTypes(events)).toEqual(["decisionResolved", "turnEnded", "gameFinished"]);
    const last = events.at(-1);
    expect(last?.type === "gameFinished" && last.scores).toEqual(finalScores(done));
    expect(last?.visibility).toEqual({ to: "all" });
    expect(structuredCloneJson(events)).toEqual(events);
    // Player 1 (card from the seed) scored its island; player 0 paid the wage for its produce.
    expect(scoreOf(done, 1).island.containers).toEqual(counts({ green: 2, blue: 1 }));
    expect(player(done, 0).cash).toBe(19);
    checkInvariants(done);
  });

  it("nothing is open and every submission is rejected once finished", () => {
    const state = finished();
    for (const id of [0, 1, state.nextDecisionId - 1, state.nextDecisionId, -1, 1.5, "0", null]) {
      for (const choice of [{ kind: "endTurn" }, { kind: "deliveryBid", amount: 0 }, {}, null]) {
        expect(validate(state, id, choice).ok).toBe(false);
        expect(() => resolve(state, id, choice, "player")).toThrow(IllegalMoveError);
      }
      expect(() => defaultChoice(state, id)).toThrow(IllegalMoveError);
    }
  });
});
