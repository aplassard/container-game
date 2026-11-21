// Game setup, rulebook pg. 2-3. Step numbers below are the rulebook's setup steps.

import {
  countsOf,
  emptyCounts,
  emptyFactoryLots,
  emptyHarborLots,
  uniformCounts,
} from "./counts.js";
import { type Drawn, randomInt, seedPrng, shuffle } from "./prng.js";
import {
  BANK_STARTING_CASH_LOTS,
  COLORS,
  GAME_LENGTHS,
  PLAYER_COUNTS,
  SCORING_CARDS,
  SETUP_TABLE,
  STARTING_CASH,
  STARTING_FACTORY_LOT,
} from "./rules.js";
import type { GameConfig, GameState, PlayerState, PrngState, Supply } from "./types.js";

export function validateConfig(config: GameConfig): void {
  if (!PLAYER_COUNTS.includes(config.players)) {
    throw new RangeError(
      `players must be one of ${PLAYER_COUNTS.join(", ")}, got ${config.players}`,
    );
  }
  if (!GAME_LENGTHS.includes(config.length)) {
    throw new RangeError(`length must be one of ${GAME_LENGTHS.join(", ")}, got ${config.length}`);
  }
  if (!Number.isSafeInteger(config.seed)) {
    throw new RangeError(`seed must be a safe integer, got ${config.seed}`);
  }
}

/**
 * Sets up a game deterministically from `config.seed` and opens the first player's `turn`
 * decision (id 0). The first turn's start steps (interest, Bank auction wins; pg. 6) have nothing
 * to do, because no player has a loan and no Bank auction is active yet, so the turn starts
 * directly at its actions step.
 */
export function createGame(config: GameConfig): GameState {
  validateConfig(config);
  const counts = SETUP_TABLE[config.players];
  let prng: PrngState = seedPrng(config.seed);
  const take = <T>(drawn: Drawn<T>): T => {
    prng = drawn.state;
    return drawn.value;
  };

  // 4: count out the building and container supply. The cash ledger starts at 0 (R-RULE-20).
  const supply: Supply = {
    containers: uniformCounts(counts.containersPerColor[config.length]),
    factories: uniformCounts(counts.factoriesPerColor),
    warehouses: counts.warehouses,
    cash: 0,
  };

  // 5: 1 container of each colour; 2 at random to lot I, 1 to lot II, 2 back to the supply.
  const bankDraw = take(shuffle(prng, COLORS));
  const lotI = countsOf(bankDraw.slice(0, 2));
  const lotII = countsOf(bankDraw.slice(2, 3));
  for (const color of bankDraw.slice(0, 3)) supply.containers[color] -= 1;

  // 6: Bank cash lots $1 / $2 / $3, from the supply.
  const [cashI, cashII, cashIII] = BANK_STARTING_CASH_LOTS;
  supply.cash -= cashI + cashII + cashIII;

  // 10: one factory of each colour, dealt at random (all different); the rest stay in the supply.
  const factoryColors = take(shuffle(prng, COLORS)).slice(0, config.players);
  // 13: shuffle the scoring cards and deal 1 per player; the rest stay hidden and unused.
  const cards = take(shuffle(prng, SCORING_CARDS)).slice(0, config.players);

  const players = factoryColors.map((color, seat): PlayerState => {
    const card = cards[seat];
    if (!card) throw new Error("fewer scoring cards than players");
    supply.warehouses -= 1; // 9
    supply.factories[color] -= 1; // 10
    supply.containers[color] -= 1; // 11
    supply.cash -= STARTING_CASH; // 12
    const factoryLots = emptyFactoryLots();
    factoryLots[STARTING_FACTORY_LOT][color] = 1; // 11: the $2 factory lot
    return {
      id: seat,
      cash: STARTING_CASH,
      scoringCard: card.id,
      factories: [color],
      warehouses: 1,
      factoryLots,
      harborLots: emptyHarborLots(),
      reserveTokens: { factory: [0, 0, 0, 0], harbor: [0, 0, 0, 0, 0] },
      ship: { location: "ocean", cargo: emptyCounts() }, // 8, R-RULE-19
      holdingArea: emptyCounts(),
      scoringArea: emptyCounts(),
      loans: 0,
    };
  });

  // 14: random first player (R-RULE-18).
  const firstPlayer = take(randomInt(prng, config.players));

  return {
    config: { ...config },
    phase: "playing",
    players,
    firstPlayer,
    supply,
    bank: {
      containerLots: [lotI, lotII, emptyCounts()],
      cashLots: [cashI, cashII, cashIII],
      auctionTokens: counts.auctionTokens, // 2
      auctions: [],
    },
    turn: {
      activePlayer: firstPlayer,
      step: "actions",
      actionsUsed: 0,
      produced: false,
      calledBank: false,
      wonBankAuction: false,
      gameEndTriggered: false,
    },
    delivery: null,
    liveness: { missedTurns: players.map(() => 0), activeResolved: false },
    openDecisions: [{ id: 0, kind: "turn", player: firstPlayer }],
    nextDecisionId: 1,
    prng,
  };
}
