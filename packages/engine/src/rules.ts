// Rules constants for Container (2024 edition, rulebook v8). Every value cites its source:
// "pg. N" is the printed rulebook page (= PDF page N); R-* ids are entries in docs/RULINGS.md.

import type { Color, GameLength, PlayerCount, ScoringCard, SeizureLocation } from "./types.js";

/** Freezes a rules table and everything in it, so no caller can change the rules at runtime. */
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) frozen(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * The five container (and factory) colours, pg. 1 K/J and pg. 19. This is also the fixed colour
 * order red, yellow, green, blue, white that deterministic defaults use (R-PROTO-8).
 */
export const COLORS: readonly Color[] = frozen(["red", "yellow", "green", "blue", "white"]);

export const PLAYER_COUNTS: readonly PlayerCount[] = frozen([3, 4, 5]);
export const GAME_LENGTHS: readonly GameLength[] = frozen(["short", "standard", "extended"]);

export interface SetupCounts {
  readonly auctionTokens: number;
  readonly warehouses: number;
  readonly factoriesPerColor: number;
  readonly containersPerColor: Readonly<Record<GameLength, number>>;
}

/** Setup table, pg. 2 (#2 auction tokens, #4 building and container supply). */
export const SETUP_TABLE: Readonly<Record<PlayerCount, SetupCounts>> = frozen({
  3: {
    auctionTokens: 1,
    warehouses: 12,
    factoriesPerColor: 2,
    containersPerColor: { short: 9, standard: 11, extended: 12 },
  },
  4: {
    auctionTokens: 1,
    warehouses: 16,
    factoriesPerColor: 3,
    containersPerColor: { short: 11, standard: 14, extended: 16 },
  },
  5: {
    auctionTokens: 2,
    warehouses: 20,
    factoriesPerColor: 4,
    containersPerColor: { short: 13, standard: 17, extended: 20 },
  },
});

/** Factory district lot prices, lot index 0..3 (pg. 4 image; pg. 5 E "your 4 factory lots"). */
export const FACTORY_LOT_PRICES = frozen([1, 2, 3, 4] as const);
/** Harbor district lot prices, lot index 0..4 (pg. 4 image; pg. 5 H "your 5 harbor lots"). */
export const HARBOR_LOT_PRICES = frozen([2, 3, 4, 5, 6] as const);
/** Index of the $2 factory lot, where the starting container goes (pg. 3 #11). */
export const STARTING_FACTORY_LOT = 1;

/** Cost of the n-th factory slot, n = 1..4; the first is FREE (pg. 3 #10, pg. 4, pg. 8; RULINGS Rules data). */
export const FACTORY_BUILD_COSTS = frozen([0, 6, 9, 12] as const);
/** Cost of the n-th warehouse slot, n = 1..5; the first is FREE (pg. 3 #9, pg. 4, pg. 8; RULINGS Rules data). */
export const WAREHOUSE_BUILD_COSTS = frozen([0, 4, 5, 6, 7] as const);
/** At most 4 factories, all different colours (pg. 5 C). */
export const MAX_FACTORIES = FACTORY_BUILD_COSTS.length;
/** At most 5 warehouses (pg. 5 F). */
export const MAX_WAREHOUSES = WAREHOUSE_BUILD_COSTS.length;
/** Union wages: "Pay $1 to the player on your right" (pg. 8), whatever is produced (pg. 9). */
export const UNION_WAGE = 1;

/** Factory district storage limit per factory (pg. 5 E). Reserve tokens count (pg. 13, R-RULE-3). */
export const STORAGE_PER_FACTORY = 2;
/** Harbor district storage limit per warehouse (pg. 5 F). Reserve tokens count (pg. 13). */
export const STORAGE_PER_WAREHOUSE = 1;

/** Ship capacity; "There is no way to increase this limit" (pg. 10). */
export const SHIP_CAPACITY = 5;

/** Starting cash per player, from the supply (pg. 3 #12). */
export const STARTING_CASH = 20;

/** A loan is $10 from the supply (pg. 16); repaying pays $10 to the supply (pg. 17). */
export const LOAN_AMOUNT = 10;
/** At most 2 outstanding loans (pg. 6 G, pg. 16). */
export const MAX_LOANS = 2;
/** $1 interest per outstanding loan at turn start, paid into the Bank cash lots (pg. 17). */
export const LOAN_INTEREST = 1;
/** Each outstanding loan costs $11 at final scoring (pg. 18 step 4). */
export const END_GAME_LOAN_COST = 11;

/** Off-Shore Bank cash lots I/II/III start with $1/$2/$3 (pg. 2 #6). */
export const BANK_STARTING_CASH_LOTS = frozen([1, 2, 3] as const);
/**
 * Bank container lots: draw 1 container of each colour, put 2 at random in lot I and 1 in lot II,
 * return the other 2 to the supply (pg. 2 #5).
 */
export const BANK_STARTING_CONTAINER_LOTS = frozen([2, 1, 0] as const);
export const BANK_LOT_COUNT = 3;

/** Final scoring leftovers, per container (pg. 18 step 3; R-RULE-14). */
export const LEFTOVER_VALUE = frozen({
  ship: 3,
  holdingArea: 3,
  harbor: 2,
  factory: 0,
} as const);

/** Card values per row: $10, the two-value colour $10/$5, $6, $4, $2 (pg. 18). */
export const SCORING_VALUES = frozen({
  ten: 10,
  twoValueFull: 10,
  twoValueReduced: 5,
  six: 6,
  four: 4,
  two: 2,
} as const);

/**
 * The five final scoring cards (RULINGS "Rules data"; cards 1-4 from the pg. 1, 18, 19 images,
 * card 5 inferred and confirmed by the owner, R-RULE-31).
 */
export const SCORING_CARDS: readonly Readonly<ScoringCard>[] = frozen([
  { id: 1, ten: "white", twoValue: "green", six: "red", four: "blue", two: "yellow" },
  { id: 2, ten: "green", twoValue: "red", six: "blue", four: "yellow", two: "white" },
  { id: 3, ten: "blue", twoValue: "yellow", six: "white", four: "green", two: "red" },
  { id: 4, ten: "red", twoValue: "blue", six: "yellow", four: "white", two: "green" },
  { id: 5, ten: "yellow", twoValue: "white", six: "green", four: "red", two: "blue" },
]);

/** Default seizes from the first of these locations that holds a container (pg. 17). */
export const SEIZURE_ORDER: readonly SeizureLocation[] = frozen([
  "scoringArea",
  "ship",
  "holdingArea",
  "harbor",
  "factory",
]);

/** Actions per turn (pg. 6 "Take 2 actions"); fewer is allowed (R-RULE-25). */
export const ACTIONS_PER_TURN = 2;
/** Exactly Produce and Call Bank carry the once-per-turn icon (pg. 7; RULINGS Rules data). */
export const ONCE_PER_TURN_ACTIONS = frozen(["produce", "callBank"] as const);

/** The game ends when the supply has 0 containers in at least 2 colours (pg. 18; R-RULE-7b). */
export const GAME_END_EMPTY_COLORS = 2;

/**
 * A seat is idle once this many of its own turns in a row, its latest ones, were missed: each
 * ended by a timeout with no decision of the turn resolved by the seat itself. The dead-economy
 * end then ignores the seat (R-RULE-37, owner decision 2026-11-21). One missed turn is not enough:
 * an agent that crashes and is restarted can lose one.
 */
export const IDLE_AFTER_MISSED_TURNS = 2;
