// State invariants: money and container conservation, storage limits, buildings, auctions and the
// structural rules for open decisions. `findViolations` lists every broken invariant;
// `checkInvariants` throws if there is any.

import { sumCounts, sumLots } from "./counts.js";
import { gameEndReason, idleSeatFacts } from "./dead-economy.js";
import {
  ACTIONS_PER_TURN,
  COLORS,
  MAX_FACTORIES,
  MAX_LOANS,
  MAX_WAREHOUSES,
  SEIZURE_ORDER,
  SETUP_TABLE,
  SHIP_CAPACITY,
  STORAGE_PER_FACTORY,
  STORAGE_PER_WAREHOUSE,
} from "./rules.js";
import type {
  Color,
  ColorCounts,
  GameState,
  PlayerState,
  SeizureDecision,
  SeizureLocation,
  TileContainers,
} from "./types.js";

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
  | "decisions"
  | "gameEnd";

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
  checkGameEnd(state, fail);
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
    number(`delivery bidder ${b.player} bid loans`, b.bidLoans);
    number(`delivery bidder ${b.player} runoff loans`, b.runoffLoans);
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
  // WinsAtOwnTurn (specs/BankAuction.tla): a tile is won at its holder's own turn start (pg. 14),
  // so once the actions begin the active player holds none, unless it took one this very turn.
  const { turn } = state;
  if (
    state.phase === "playing" &&
    turn.step === "actions" &&
    !turn.calledBank &&
    auctions.some((a) => a.holder === turn.activePlayer)
  ) {
    fail(
      "bankAuctions",
      `player ${turn.activePlayer} still holds a bid tile in its actions step (pg. 14, R-RULE-34)`,
    );
  }
  // ResolveAtEnd: the game-end sequence leaves no active auction (pg. 18, R-RULE-15).
  if (state.phase === "finished" && auctions.length > 0) {
    fail("bankAuctions", `a finished game has ${auctions.length} active Bank auction(s) (pg. 18)`);
  }
}

function checkDelivery(state: GameState, fail: Fail): void {
  const delivery = state.delivery;
  // Arriving with cargo opens the auction at once, and settling it empties the ship (pg. 15,
  // R-RULE-27); nothing loads at the island. So cargo there means an auction is in progress.
  for (const p of state.players) {
    if (p.ship.location === "island" && sumCounts(p.ship.cargo) > 0 && delivery?.seller !== p.id) {
      fail(
        "deliveryAuction",
        `player ${p.id}'s ship has cargo at Container Island outside an auction`,
      );
    }
  }
  if (!delivery) return;
  if (state.phase !== "playing")
    fail("deliveryAuction", `a delivery auction in phase ${state.phase}`);
  const seller = state.players[delivery.seller];
  if (!seller) {
    fail("deliveryAuction", `seller ${delivery.seller} is not a player`);
    return;
  }
  if (delivery.seller !== state.turn.activePlayer) {
    fail("deliveryAuction", `seller ${delivery.seller} is not the active player (pg. 15)`);
  }
  // Sailing to Container Island is a regular action of the actions step (pg. 11).
  if (state.turn.step !== "actions" || state.turn.actionsUsed < 1) {
    fail(
      "deliveryAuction",
      `a delivery auction must follow the seller's Sail action (step ${state.turn.step}, ${state.turn.actionsUsed} actions used)`,
    );
  }
  if (seller.ship.location !== "island" || sumCounts(seller.ship.cargo) === 0) {
    fail("deliveryAuction", "the seller's ship must be at Container Island with cargo (R-RULE-4)");
  }
  const opponents = state.players.map((p) => p.id).filter((id) => id !== delivery.seller);
  const bidderIds = delivery.bidders.map((b) => b.player);
  if (sorted(bidderIds) !== opponents.join()) {
    fail(
      "deliveryAuction",
      `bidders [${bidderIds}] must be every opponent of the seller (R-RULE-28)`,
    );
  }
  for (const b of delivery.bidders) {
    if (b.escrow !== (b.bid ?? 0) + (b.runoffBid ?? 0)) {
      fail(
        "deliveryAuction",
        `bidder ${b.player} escrow ${b.escrow} is not bid + runoff bid (R-AUC-1)`,
      );
    }
    if (b.runoffBid !== null && !delivery.runoffBidders.includes(b.player)) {
      fail("deliveryAuction", `bidder ${b.player} has a runoff bid but was not in the runoff`);
    }
    if (b.runoffDecision !== null && !delivery.runoffBidders.includes(b.player)) {
      fail("deliveryAuction", `bidder ${b.player} has a runoff decision but is not in the runoff`);
    }
    if ((b.bid === null && b.bidLoans !== 0) || (b.runoffBid === null && b.runoffLoans !== 0)) {
      fail("deliveryAuction", `bidder ${b.player} has loans recorded for a bid not yet placed`);
    }
  }

  if (delivery.phase === "bidding") {
    if (delivery.runoffBidders.length > 0 || delivery.finalists.length > 0) {
      fail(
        "deliveryAuction",
        "runoff bidders and finalists are only known after the bid phase closes",
      );
    }
    return;
  }
  const bids = delivery.bidders.map((b) => b.bid);
  if (bids.some((bid) => bid === null)) {
    fail("deliveryAuction", `phase ${delivery.phase} before every bid is made`);
    return;
  }
  const highestBid = Math.max(...bids.map((bid) => bid ?? 0));
  const topTie = delivery.bidders.filter((b) => b.bid === highestBid).map((b) => b.player);
  const runoff = sorted(delivery.runoffBidders);

  if (delivery.phase === "runoff") {
    if (topTie.length < 2 || runoff !== sorted(topTie)) {
      fail(
        "deliveryAuction",
        `runoff bidders [${delivery.runoffBidders}] must be the tie for the highest bid [${topTie}], at least 2 (R-RULE-5c)`,
      );
    }
    if (delivery.finalists.length > 0)
      fail("deliveryAuction", "finalists are set during the runoff");
    return;
  }

  // sellerDecision: a runoff happened exactly when the highest initial bid was tied.
  const expectedRunoff = topTie.length >= 2 ? sorted(topTie) : "";
  if (runoff !== expectedRunoff) {
    fail(
      "deliveryAuction",
      `runoff bidders [${delivery.runoffBidders}] must be [${expectedRunoff}] for highest-bid tie [${topTie}]`,
    );
  }
  if (
    delivery.bidders.some((b) => delivery.runoffBidders.includes(b.player) && b.runoffBid === null)
  ) {
    fail("deliveryAuction", "a runoff bidder has no runoff bid in the seller decision phase");
  }
  const total = (b: (typeof delivery.bidders)[number]): number => (b.bid ?? 0) + (b.runoffBid ?? 0);
  const highestTotal = Math.max(...delivery.bidders.map(total));
  const leaders = delivery.bidders.filter((b) => total(b) === highestTotal).map((b) => b.player);
  if (sorted(delivery.finalists) !== sorted(leaders)) {
    fail(
      "deliveryAuction",
      `finalists [${delivery.finalists}] must be the bidders with the highest total [${leaders}]`,
    );
  }
}

/** A canonical string of a set of player ids, for comparisons. */
function sorted(ids: readonly number[]): string {
  return [...ids].sort((x, y) => x - y).join();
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
  // Produce and Call Bank are actions, so each one taken uses one of the turn's actions.
  const onceActions = Number(turn.produced) + Number(turn.calledBank);
  if (turn.actionsUsed < onceActions) {
    fail(
      "turn",
      `${turn.actionsUsed} actions used, but Produce/Call Bank account for ${onceActions}`,
    );
  }
  if (turn.step !== "actions" && turn.actionsUsed > 0) {
    fail("turn", `actions were taken before the actions step (step ${turn.step})`);
  }
  // Call Bank never shares a turn with a Bank auction win (pg. 12) or the game-end trigger (R-RULE-7a).
  if (turn.calledBank && (turn.gameEndTriggered || turn.wonBankAuction)) {
    fail(
      "turn",
      "Call Bank in a turn that won a Bank auction or triggered the game end (pg. 12, 18)",
    );
  }
  // One missed-turn count per seat (R-RULE-37).
  const { missedTurns } = state.liveness;
  if (missedTurns.length !== state.players.length || missedTurns.some((n) => n < 0)) {
    fail("turn", `missed turns [${missedTurns}] is not one count per seat, each at least 0`);
  }
}

/**
 * How many seizable containers the player has in each default location (pg. 17, R-RULE-12d):
 * containers on the bid tile and reserve tokens are not counted.
 */
export function seizableCounts(p: PlayerState): Record<SeizureLocation, number> {
  return {
    scoringArea: sumCounts(p.scoringArea),
    ship: sumCounts(p.ship.cargo),
    holdingArea: sumCounts(p.holdingArea),
    harbor: sumLots(p.harborLots),
    factory: sumLots(p.factoryLots),
  };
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
  // The game always waits for someone (R-PROTO-1: state changes only by resolving decisions).
  if (open.length === 0) fail("decisions", `a game in phase ${state.phase} has no open decision`);
  if (state.phase === "ending" && open.some((d) => d.kind !== "bankPlacement")) {
    fail("decisions", "only bankPlacement decisions may be open during the game-end sequence");
  }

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
  }

  checkDeliveryDecisions(state, fail);

  // A turn-start step only lasts past the turn start while it waits for its out-of-turn decision
  // (R-PROTO-7, R-PROTO-8): a default's seizure, or a Bank auction win's placement.
  const waitsFor = { interest: "seizure", bankAuctions: "bankPlacement" } as const;
  if (state.phase === "playing" && state.turn.step !== "actions") {
    const kind = waitsFor[state.turn.step];
    if (!open.some((d) => d.kind === kind)) {
      fail(
        "decisions",
        `the turn is paused in the ${state.turn.step} step without a ${kind} decision`,
      );
    }
  }

  const { activePlayer, step } = state.turn;
  for (const d of open) {
    if (d.kind === "bankPlacement") {
      const holdsContainerTile = state.bank.auctions.some(
        (a) => a.lotKind === "cash" && a.holder === d.player,
      );
      const atTurnStart = step === "bankAuctions" && d.player === activePlayer;
      if (!holdsContainerTile || !(state.phase === "ending" || atTurnStart)) {
        fail(
          "decisions",
          `bankPlacement ${d.id}: its owner must hold the container bid tile and be winning it at turn start or game end`,
        );
      }
    } else if (d.kind === "seizure") {
      checkSeizure(state, d, fail);
    } else if (d.kind === "returnPlacement") {
      const owner = state.players[d.player];
      const fits = (have: readonly ColorCounts[], returned: readonly ColorCounts[]): boolean =>
        returned.every((lot, i) => COLORS.every((c) => lot[c] <= (have[i]?.[c] ?? 0)));
      const returned = tileContainerCount(d.returned);
      if (
        !owner ||
        d.player === activePlayer ||
        step !== "actions" ||
        returned === 0 ||
        !fits(owner.factoryLots, d.returned.factory) ||
        !fits(owner.harborLots, d.returned.harbor)
      ) {
        fail(
          "decisions",
          `returnPlacement ${d.id}: must be an opponent of the active player, with the returned containers in its lots (R-RULE-8f)`,
        );
      }
    }
  }
}

function checkSeizure(state: GameState, d: SeizureDecision, fail: Fail): void {
  const defaulter = state.players[d.defaulter];
  const n = state.players.length;
  const problems: string[] = [];
  if (!defaulter) {
    fail("decisions", `seizure ${d.id}: defaulter ${d.defaulter} is not a player`);
    return;
  }
  if (d.defaulter !== state.turn.activePlayer || state.turn.step !== "interest") {
    problems.push("the defaulter must be the active player in the interest step");
  }
  // Default happens only at the loan limit (R-RULE-12a), decided by the player on the right (R-RULE-1).
  if (defaulter.loans !== MAX_LOANS) problems.push(`the defaulter has ${defaulter.loans} loans`);
  if (d.player !== (d.defaulter + n - 1) % n)
    problems.push("the owner is not the defaulter's right");
  if (d.locations.length < 1 || d.locations.length > MAX_LOANS) {
    problems.push(`${d.locations.length} containers seized, 1-${MAX_LOANS} allowed`);
  }
  const left = seizableCounts(defaulter);
  for (const location of d.locations) {
    const first = SEIZURE_ORDER.find((l) => left[l] > 0);
    if (location !== first) {
      problems.push(`seizes from ${location}, but pg. 17 order gives ${first ?? "nothing"}`);
      break;
    }
    left[location] -= 1;
  }
  for (const problem of problems) fail("decisions", `seizure ${d.id}: ${problem}`);
}

/**
 * During a delivery auction the open decisions are exactly those of its phase (R-AUC-8): in a
 * sealed round, its unresolved bids and, unless the auction closes on its last bid (games saved
 * before 2026-11-18), the round's `roundClose`, owned by the seller, until the round closes.
 */
function checkDeliveryDecisions(state: GameState, fail: Fail): void {
  const delivery = state.delivery;
  const deliveryKinds: readonly string[] = [
    "deliveryBid",
    "runoffBid",
    "sellerDecision",
    "roundClose",
  ];
  if (!delivery) {
    for (const d of state.openDecisions) {
      if (deliveryKinds.includes(d.kind))
        fail("decisions", `${d.kind} ${d.id} without a delivery auction`);
    }
    return;
  }
  let expected: string[];
  if (delivery.phase === "bidding") {
    expected = delivery.bidders
      .filter((b) => b.bid === null)
      .map((b) => `deliveryBid:${b.player}:${b.bidDecision}`);
  } else if (delivery.phase === "runoff") {
    expected = delivery.bidders
      .filter((b) => delivery.runoffBidders.includes(b.player) && b.runoffBid === null)
      .map((b) => `runoffBid:${b.player}:${b.runoffDecision}`);
  } else {
    expected = [`sellerDecision:${delivery.seller}`];
    if (delivery.closeDecision !== null) {
      fail("decisions", "a roundClose is recorded after the sealed rounds closed");
    }
  }
  if (delivery.phase !== "sellerDecision" && delivery.closeDecision !== null) {
    expected.push(`roundClose:${delivery.seller}:${delivery.closeDecision}`);
  }
  // A bidder's recorded decision id is its open decision's id (the views list it, R-AUC-7), and
  // the recorded roundClose is the open one.
  const actual = state.openDecisions.map((d) =>
    d.kind === "deliveryBid" || d.kind === "runoffBid" || d.kind === "roundClose"
      ? `${d.kind}:${d.player}:${d.id}`
      : `${d.kind}:${d.player}`,
  );
  if ([...actual].sort().join() !== [...expected].sort().join()) {
    fail(
      "decisions",
      `in the ${delivery.phase} phase the open decisions must be [${expected}], not [${actual}]`,
    );
  }
}

/**
 * A game ends only for one of its reasons: the game-end trigger (pg. 18), or a dead economy
 * (R-RULE-36), or one whose seats still playing are all stranded (R-RULE-37); the facts of either
 * of the last two then still hold, since the game end and scoring move nothing.
 */
function checkGameEnd(state: GameState, fail: Fail): void {
  if (state.phase === "playing") return;
  if (gameEndReason(state) === "idleSeats" && !idleSeatFacts(state)) {
    fail(
      "gameEnd",
      `a game in phase ${state.phase} without the game-end trigger is not a dead economy (pg. 18, R-RULE-36, R-RULE-37)`,
    );
  }
}
