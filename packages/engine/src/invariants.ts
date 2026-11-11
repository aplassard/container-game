// State invariants: money and container conservation, storage limits, buildings, auctions and the
// structural rules for open decisions. `findViolations` lists every broken invariant;
// `checkInvariants` throws if there is any.

import { sumCounts, sumLots } from "./counts.js";
import {
  ACTIONS_PER_TURN,
  COLORS,
  MAX_FACTORIES,
  MAX_LOANS,
  MAX_WAREHOUSES,
  SETUP_TABLE,
  SHIP_CAPACITY,
  STORAGE_PER_FACTORY,
  STORAGE_PER_WAREHOUSE,
} from "./rules.js";
import type { Color, ColorCounts, GameState, PlayerState, TileContainers } from "./types.js";

export type InvariantName =
  | "players"
  | "integers"
  | "cashConservation"
  | "containerConservation"
  | "buildingConservation"
  | "nonNegative"
  | "storageLimit"
  | "reserveTokens"
  | "ship"
  | "buildings"
  | "loans"
  | "bankAuctions"
  | "deliveryAuction"
  | "turn"
  | "decisions";

export interface Violation {
  invariant: InvariantName;
  message: string;
}

export class InvariantViolation extends Error {
  readonly violations: readonly Violation[];

  constructor(violations: readonly Violation[]) {
    super(
      `game state invariants violated:\n${violations
        .map((v) => `  [${v.invariant}] ${v.message}`)
        .join("\n")}`,
    );
    this.name = "InvariantViolation";
    this.violations = violations;
  }
}

/**
 * All cash in the game: hands, bid-tile cash, delivery escrow, Bank cash lots and the supply
 * ledger. The supply is a signed ledger that starts at 0 (see `Supply.cash`), so this is always 0.
 */
export function totalCash(state: GameState): number {
  const hands = state.players.reduce((sum, p) => sum + p.cash, 0);
  const tiles = state.bank.auctions.reduce(
    (sum, a) => sum + (a.lotKind === "container" ? a.cash : 0),
    0,
  );
  const escrow = state.delivery?.bidders.reduce((sum, b) => sum + b.escrow, 0) ?? 0;
  const bankLots = state.bank.cashLots.reduce((sum, lot) => sum + lot, 0);
  return hands + tiles + escrow + bankLots + state.supply.cash;
}

/** Containers on a bid tile, of one colour or (omitted) of every colour. */
export function tileContainerCount(tile: TileContainers, color?: Color): number {
  return sumLots(tile.factory, color) + sumLots(tile.harbor, color);
}

/** Every container of `color`, wherever it is: supply, boards, ships, Bank lots and bid tiles. */
export function totalContainers(state: GameState, color: Color): number {
  const onBoards = state.players.reduce(
    (sum, p) =>
      sum +
      sumLots(p.factoryLots, color) +
      sumLots(p.harborLots, color) +
      p.ship.cargo[color] +
      p.holdingArea[color] +
      p.scoringArea[color],
    0,
  );
  const onTiles = state.bank.auctions.reduce(
    (sum, a) => sum + (a.lotKind === "cash" ? tileContainerCount(a.containers, color) : 0),
    0,
  );
  return (
    state.supply.containers[color] + onBoards + onTiles + sumLots(state.bank.containerLots, color)
  );
}

export function factoryStorageLimit(player: PlayerState): number {
  return STORAGE_PER_FACTORY * player.factories.length;
}

export function harborStorageLimit(player: PlayerState): number {
  return STORAGE_PER_WAREHOUSE * player.warehouses;
}

export function checkInvariants(state: GameState): void {
  const violations = findViolations(state);
  if (violations.length > 0) throw new InvariantViolation(violations);
}

export function findViolations(state: GameState): Violation[] {
  const violations: Violation[] = [];
  const fail = (invariant: InvariantName, message: string): void => {
    violations.push({ invariant, message });
  };
  if (state.players.length !== state.config.players || state.players.some((p, i) => p.id !== i)) {
    fail("players", `expected ${state.config.players} players with ids equal to their seats`);
  }
  checkIntegers(state, "state", fail);
  checkConservation(state, fail);
  checkNonNegative(state, fail);
  for (const player of state.players) checkPlayer(state, player, fail);
  checkBankAuctions(state, fail);
  checkDelivery(state, fail);
  checkTurn(state, fail);
  checkDecisions(state, fail);
  return violations;
}

type Fail = (invariant: InvariantName, message: string) => void;

/** Every number anywhere in the state is a safe integer (cash, counts, ids, PRNG state). */
function checkIntegers(value: unknown, path: string, fail: Fail): void {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) fail("integers", `${path} is ${value}, not a safe integer`);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => {
      checkIntegers(item, `${path}[${i}]`, fail);
    });
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) checkIntegers(item, `${path}.${key}`, fail);
  }
}

function checkConservation(state: GameState, fail: Fail): void {
  const counts = SETUP_TABLE[state.config.players];
  const cash = totalCash(state);
  if (cash !== 0) fail("cashConservation", `total cash is ${cash}, expected 0`);

  const perColor = counts.containersPerColor[state.config.length];
  for (const color of COLORS) {
    const total = totalContainers(state, color);
    if (total !== perColor) {
      fail(
        "containerConservation",
        `${total} ${color} containers in the game, expected ${perColor}`,
      );
    }
    const factories =
      state.supply.factories[color] +
      state.players.filter((p) => p.factories.includes(color)).length;
    if (factories !== counts.factoriesPerColor) {
      fail(
        "buildingConservation",
        `${factories} ${color} factories in the game, expected ${counts.factoriesPerColor}`,
      );
    }
  }
  const warehouses = state.players.reduce((sum, p) => sum + p.warehouses, state.supply.warehouses);
  if (warehouses !== counts.warehouses) {
    fail(
      "buildingConservation",
      `${warehouses} warehouses in the game, expected ${counts.warehouses}`,
    );
  }
  const tokens = state.bank.auctionTokens + state.bank.auctions.length;
  if (tokens !== counts.auctionTokens) {
    fail(
      "buildingConservation",
      `${tokens} auction tokens in the game, expected ${counts.auctionTokens}`,
    );
  }
}

function checkNonNegative(state: GameState, fail: Fail): void {
  const counts = (path: string, c: ColorCounts): void => {
    for (const color of COLORS) {
      if (c[color] < 0) fail("nonNegative", `${path}.${color} is ${c[color]}`);
    }
  };
  const lots = (path: string, ls: readonly ColorCounts[]): void => {
    ls.forEach((lot, i) => {
      counts(`${path}[${i}]`, lot);
    });
  };
  const number = (path: string, n: number): void => {
    if (n < 0) fail("nonNegative", `${path} is ${n}`);
  };

  counts("supply.containers", state.supply.containers);
  counts("supply.factories", state.supply.factories);
  number("supply.warehouses", state.supply.warehouses);
  lots("bank.containerLots", state.bank.containerLots);
  state.bank.cashLots.forEach((lot, i) => {
    number(`bank.cashLots[${i}]`, lot);
  });
  number("bank.auctionTokens", state.bank.auctionTokens);
  for (const p of state.players) {
    const at = `players[${p.id}]`;
    number(`${at}.cash`, p.cash);
    number(`${at}.loans`, p.loans);
    lots(`${at}.factoryLots`, p.factoryLots);
    lots(`${at}.harborLots`, p.harborLots);
    p.reserveTokens.factory.forEach((n, i) => {
      number(`${at}.reserveTokens.factory[${i}]`, n);
    });
    p.reserveTokens.harbor.forEach((n, i) => {
      number(`${at}.reserveTokens.harbor[${i}]`, n);
    });
    counts(`${at}.ship.cargo`, p.ship.cargo);
    counts(`${at}.holdingArea`, p.holdingArea);
    counts(`${at}.scoringArea`, p.scoringArea);
  }
  for (const a of state.bank.auctions) {
    if (a.lotKind === "cash") {
      lots(`auction(cash ${a.lot}).factory`, a.containers.factory);
      lots(`auction(cash ${a.lot}).harbor`, a.containers.harbor);
    }
  }
  for (const b of state.delivery?.bidders ?? []) {
    number(`delivery bidder ${b.player} escrow`, b.escrow);
    if (b.bid !== null) number(`delivery bidder ${b.player} bid`, b.bid);
    if (b.runoffBid !== null) number(`delivery bidder ${b.player} runoff bid`, b.runoffBid);
  }
}

function isPlayer(state: GameState, id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < state.players.length;
}

function checkPlayer(state: GameState, p: PlayerState, fail: Fail): void {
  const at = `player ${p.id}`;

  const distinct = new Set(p.factories).size === p.factories.length;
  if (p.factories.length < 1 || p.factories.length > MAX_FACTORIES || !distinct) {
    fail(
      "buildings",
      `${at} has factories [${p.factories.join(", ")}]: need 1-${MAX_FACTORIES}, all different`,
    );
  }
  if (p.warehouses < 1 || p.warehouses > MAX_WAREHOUSES) {
    fail("buildings", `${at} has ${p.warehouses} warehouses: need 1-${MAX_WAREHOUSES}`);
  }
  if (p.loans > MAX_LOANS) fail("loans", `${at} has ${p.loans} loans: at most ${MAX_LOANS}`);

  // Storage limits count reserve tokens (pg. 13, R-RULE-3).
  const factoryUsed = sumLots(p.factoryLots) + sum(p.reserveTokens.factory);
  if (factoryUsed > factoryStorageLimit(p)) {
    fail(
      "storageLimit",
      `${at} factory district holds ${factoryUsed} (containers + reserve tokens), limit ${factoryStorageLimit(p)}`,
    );
  }
  const harborUsed = sumLots(p.harborLots) + sum(p.reserveTokens.harbor);
  if (harborUsed > harborStorageLimit(p)) {
    fail(
      "storageLimit",
      `${at} harbor district holds ${harborUsed} (containers + reserve tokens), limit ${harborStorageLimit(p)}`,
    );
  }

  // Reserve tokens mark exactly the player's containers on the container bid tile, lot by lot.
  const tile = state.bank.auctions.find((a) => a.lotKind === "cash" && a.holder === p.id);
  const onTile = tile?.lotKind === "cash" ? tile.containers : null;
  const districts = [
    ["factory", p.reserveTokens.factory, onTile?.factory],
    ["harbor", p.reserveTokens.harbor, onTile?.harbor],
  ] as const;
  for (const [district, tokens, tileLots] of districts) {
    tokens.forEach((count, lot) => {
      const expected = tileLots?.[lot] ? sumCounts(tileLots[lot]) : 0;
      if (count !== expected) {
        fail(
          "reserveTokens",
          `${at} ${district} lot ${lot} has ${count} reserve tokens, ${expected} on the tile`,
        );
      }
    });
  }

  const cargo = sumCounts(p.ship.cargo);
  if (cargo > SHIP_CAPACITY) fail("ship", `${at} ship carries ${cargo}, capacity ${SHIP_CAPACITY}`);
  const location = p.ship.location;
  if (
    typeof location === "object" &&
    (!isPlayer(state, location.harbor) || location.harbor === p.id)
  ) {
    fail(
      "ship",
      `${at} ship is docked at harbor ${location.harbor}: must be an opponent's (pg. 6)`,
    );
  }
}

function sum(values: readonly number[]): number {
  return values.reduce((total, n) => total + n, 0);
}

function checkBankAuctions(state: GameState, fail: Fail): void {
  const { auctions } = state.bank;
  // 3-4 players: one active auction; 5 players: one per lot kind (pg. 14, R-BANK-3).
  const maxActive = SETUP_TABLE[state.config.players].auctionTokens;
  if (auctions.length > maxActive) {
    fail("bankAuctions", `${auctions.length} active Bank auctions, at most ${maxActive}`);
  }
  for (const kind of ["container", "cash"] as const) {
    if (auctions.filter((a) => a.lotKind === kind).length > 1) {
      fail("bankAuctions", `more than one active auction on a ${kind} lot`);
    }
  }
  const holders = auctions.map((a) => a.holder);
  if (new Set(holders).size !== holders.length) {
    fail("bankAuctions", "a player holds both bid tiles (R-RULE-8e)");
  }
  for (const a of auctions) {
    if (!isPlayer(state, a.holder))
      fail("bankAuctions", `bid tile holder ${a.holder} is not a player`);
    // A bid is at least $1 or 1 container (R-RULE-8a); raises only increase it.
    const bid = a.lotKind === "container" ? a.cash : tileContainerCount(a.containers);
    if (bid < 1) fail("bankAuctions", `the bid on ${a.lotKind} lot ${a.lot} is ${bid}, at least 1`);
  }
}

function checkDelivery(state: GameState, fail: Fail): void {
  const delivery = state.delivery;
  if (!delivery) return;
  const seller = state.players[delivery.seller];
  if (!seller) {
    fail("deliveryAuction", `seller ${delivery.seller} is not a player`);
    return;
  }
  if (seller.ship.location !== "island" || sumCounts(seller.ship.cargo) === 0) {
    fail("deliveryAuction", "the seller's ship must be at Container Island with cargo (R-RULE-4)");
  }
  const bidderIds = delivery.bidders.map((b) => b.player).sort((x, y) => x - y);
  const opponents = state.players.map((p) => p.id).filter((id) => id !== delivery.seller);
  if (bidderIds.join() !== opponents.join()) {
    fail(
      "deliveryAuction",
      `bidders [${bidderIds.join()}] must be every opponent of the seller (R-RULE-28)`,
    );
  }
  for (const b of delivery.bidders) {
    if (b.escrow !== (b.bid ?? 0) + (b.runoffBid ?? 0)) {
      fail(
        "deliveryAuction",
        `bidder ${b.player} escrow ${b.escrow} is not bid + runoff bid (R-AUC-1)`,
      );
    }
    if (b.runoffBid !== null && !delivery.finalists.includes(b.player)) {
      fail("deliveryAuction", `bidder ${b.player} has a runoff bid but is not a finalist`);
    }
  }
  if (delivery.phase === "bidding" && delivery.finalists.length > 0) {
    fail("deliveryAuction", "finalists are only known after the bid phase closes");
  }
}

function checkTurn(state: GameState, fail: Fail): void {
  const { turn } = state;
  if (!isPlayer(state, turn.activePlayer)) {
    fail("turn", `active player ${turn.activePlayer} is not a player`);
  }
  if (!isPlayer(state, state.firstPlayer))
    fail("turn", `first player ${state.firstPlayer} is not a player`);
  if (turn.actionsUsed < 0 || turn.actionsUsed > ACTIONS_PER_TURN) {
    fail("turn", `${turn.actionsUsed} actions used this turn, at most ${ACTIONS_PER_TURN}`);
  }
  // R-RULE-7a: Call Bank and the game-end trigger never share a turn; nor do a Bank win and Call Bank.
  if (turn.calledBank && (turn.gameEndTriggered || turn.wonBankAuction)) {
    fail(
      "turn",
      "Call Bank in a turn that won a Bank auction or triggered the game end (pg. 12, 18)",
    );
  }
}

function checkDecisions(state: GameState, fail: Fail): void {
  const open = state.openDecisions;
  const ids = open.map((d) => d.id);
  if (new Set(ids).size !== ids.length)
    fail("decisions", `duplicate open decision ids [${ids.join()}]`);
  for (const d of open) {
    if (d.id < 0 || d.id >= state.nextDecisionId) {
      fail(
        "decisions",
        `decision ${d.id} is outside the issued range 0..${state.nextDecisionId - 1}`,
      );
    }
    if (!isPlayer(state, d.player))
      fail("decisions", `decision ${d.id} owner ${d.player} is not a player`);
  }

  if (state.phase === "finished") {
    if (open.length > 0) fail("decisions", "a finished game has open decisions");
    return;
  }
  // A game in play always waits for someone (R-PROTO-1: state changes only by resolving decisions).
  if (open.length === 0) fail("decisions", "a game in play has no open decision");

  const turnDecisions = open.filter((d) => d.kind === "turn");
  if (turnDecisions.length > 0) {
    // While any other decision is open the active player has no turn decision (R-PROTO-7).
    if (turnDecisions.length !== open.length) {
      fail("decisions", "a turn decision is open alongside other decisions (R-PROTO-7)");
    }
    if (turnDecisions.length > 1) fail("decisions", "more than one open turn decision");
    if (turnDecisions.some((d) => d.player !== state.turn.activePlayer)) {
      fail("decisions", "a turn decision is owned by a player who is not active");
    }
    if (state.turn.step !== "actions")
      fail("decisions", "a turn decision is open before the actions step");
    if (state.delivery) fail("decisions", "a turn decision is open during a delivery auction");
  }

  const delivery = state.delivery;
  for (const d of open) {
    if (d.kind === "deliveryBid") {
      const bidder = delivery?.bidders.find((b) => b.player === d.player);
      if (delivery?.phase !== "bidding" || !bidder || bidder.bid !== null) {
        fail("decisions", `deliveryBid ${d.id} is not for a bidder still to bid in a bid phase`);
      }
    } else if (d.kind === "runoffBid") {
      if (delivery?.phase !== "runoff" || !delivery.finalists.includes(d.player)) {
        fail("decisions", `runoffBid ${d.id} is not for a finalist in a runoff`);
      }
    } else if (d.kind === "sellerDecision") {
      if (delivery?.phase !== "sellerDecision" || delivery.seller !== d.player) {
        fail("decisions", `sellerDecision ${d.id} is not for the seller after the bids`);
      }
    }
  }
}
