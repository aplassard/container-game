// What the active player can do with an open turn decision: which moves are available and the
// parameters needed to build a legal choice. Consistent with validate(): a choice built from these
// options (and any arrangement of the resulting district contents) is accepted.
//
// Call Bank lists each lot that can be started or outbid with its minimum bid; the out-of-turn
// Bank decisions have their own helpers (returnPlacementMoves, bankPlacementMoves), and so have
// the delivery auction decisions (deliveryBidMoves, runoffBidMoves, sellerMoves).
//
// Loans: a move that pays is offered when it is affordable with the loans the player may still
// take (R-RULE-23, R-AUC-6). Fixed-cost moves say how many loans they need (`loansNeeded`); a
// purchase of price p needs `loansNeededFor(cash, p)` loans, up to `loans.available`, and its
// offers are filtered by `budget` (cash plus every available loan). The choice carries the loans
// in its `loans` field (an anchor purchase in `purchase.loans`).

import { buildableFactoryColors, nextFactoryCost, nextWarehouseCost } from "./actions/build.js";
import {
  auctionOn,
  biddableContainers,
  bidSize,
  checkCallBankTurn,
  checkCanStart,
  minimumBid,
} from "./actions/call-bank.js";
import { produceOptions } from "./actions/produce.js";
import { dockedAt } from "./actions/purchase.js";
import { checkDeliver } from "./actions/sail.js";
import { paymentLots } from "./bank.js";
import {
  bankPlacementContainers,
  defaultBankPlacement,
  defaultReturnPlacement,
} from "./bank-auctions.js";
import { factorySpace, harborSpace, playerAt, playerOnRight, shipSpace } from "./board.js";
import { sumCounts } from "./counts.js";
import {
  checkAcceptWinner,
  checkBuyout,
  defaultDeliveryBid,
  defaultRunoffBid,
  defaultSellerChoice,
  maxSealedAmount,
  turnOrderAfter,
  winningTotal,
} from "./delivery.js";
import { loansAvailable, loansNeededFor, repayableLoans } from "./loans.js";
import { cloneJson } from "./lots.js";
import {
  ACTIONS_PER_TURN,
  FACTORY_LOT_PRICES,
  HARBOR_LOT_PRICES,
  LOAN_AMOUNT,
  UNION_WAGE,
} from "./rules.js";
import { defaultSeizure, seizureChoices } from "./seizure.js";
import type {
  BankLotIndex,
  BankPlacementChoice,
  Color,
  ColorCounts,
  DeliveryBidChoice,
  District,
  FactoryLots,
  GameState,
  HarborLots,
  PlayerId,
  PlayerState,
  ReturnPlacementChoice,
  RunoffBidChoice,
  SeizureChoice,
  SeizureLocation,
  SellerChoice,
  TileContainers,
} from "./types.js";

/** One non-empty lot of an opponent's district. */
export interface LotOffer {
  /** Lot index into the district's lots. */
  lot: number;
  price: number;
  containers: ColorCounts;
}

export interface SellerOffer {
  player: PlayerId;
  /** The non-empty lots, cheapest first. */
  lots: LotOffer[];
}

export interface LoanMoves {
  /** Loans outstanding (public, R-RULE-13). */
  outstanding: number;
  /** How many more may be taken now, as a free action or with a payment (pg. 16). */
  available: number;
  /** Cash per loan, taken from the supply; repaying pays the same back (pg. 16-17). */
  amount: number;
}

/**
 * A Bank lot the player may Call Bank on now: start an auction there (`holder` null) or outbid its
 * holder. Offered only when the minimum bid is affordable: cash within `budget`, or that many
 * containers in the factory and harbor districts.
 */
export type CallBankLot =
  | {
      /** A container lot: bid cash (with `loans`, up to `budget`) on the cash bid tile (pg. 12). */
      lotKind: "container";
      lot: BankLotIndex;
      holder: PlayerId | null;
      currentBid: number | null;
      /** At least $1 to open (R-RULE-8a), else $1 more than the holder (pg. 12). */
      minBid: number;
      /** Loans needed for the minimum bid. */
      loansNeeded: number;
      /** What winning the lot collects (public board contents). */
      containers: ColorCounts;
    }
  | {
      /** A cash lot: bid containers from the factory/harbor districts on the container bid tile. */
      lotKind: "cash";
      lot: BankLotIndex;
      holder: PlayerId | null;
      currentBid: number | null;
      /** At least 1 container to open (R-RULE-8a), else 1 more than the holder (pg. 13). */
      minBid: number;
      cash: number;
    };

export interface CallBankMoves {
  lots: CallBankLot[];
  /** Containers that may be bid, by origin district and lot (pg. 12); `count` in total. */
  biddable: { factory: FactoryLots; harbor: HarborLots; count: number };
}

export interface TurnMoves {
  decisionId: number;
  player: PlayerId;
  actionsLeft: number;
  /** Cash in hand: every payment comes from it (R-RULE-23). */
  cash: number;
  /** Cash in hand plus every loan still available: the most any payment can be. */
  budget: number;
  loans: LoanMoves;
  /** Free action `takeLoan`, `count` 1..max; null at the loan limit. */
  takeLoan: { max: number } | null;
  /** Free action `repayLoan`, `count` 1..max: loans held and payable from hand; null if none. */
  repayLoan: { max: number } | null;
  /** Always available (R-RULE-25). */
  endTurn: true;
  build: {
    factory: { cost: number; colors: Color[]; loansNeeded: number } | null;
    warehouse: { cost: number; loansNeeded: number } | null;
  };
  /** `sets` lists every colour set that may be produced; each has `count` colours. */
  produce: {
    wage: number;
    wageTo: PlayerId;
    count: number;
    sets: Color[][];
    factorySpace: number;
    loansNeeded: number;
  } | null;
  /** Opponents with at least 1 container affordable within `budget`; buy up to `harborSpace`. */
  factoryPurchase: { harborSpace: number; sellers: SellerOffer[] } | null;
  /** The harbor the ship is docked at, if it has a container within `budget` and the ship has room. */
  harborPurchase: { seller: SellerOffer; shipSpace: number } | null;
  /** Harbor Purchase at the Bank costs one action and no cash (v9 pg. 10). */
  bankLoad: BankLoad | null;
  /** Reprice may be taken on either district, even an empty one (a no-op). */
  reprice: District[];
  sail: {
    ocean: boolean;
    /** Opponents' harbors reachable from the ocean, with what an anchor purchase could buy. */
    harbors: SellerOffer[];
    /** The Bank, reachable from the ocean: load up to `maxLoad` of `holdingArea`. */
    bank: BankLoad | null;
    /**
     * Container Island, reachable from the ocean with cargo (R-RULE-4): opens the delivery
     * auction of all the cargo, after which the turn ends (pg. 11, 15).
     */
    island: boolean;
    /** Free ship capacity for an anchor purchase or load. */
    shipSpace: number;
  } | null;
  /** Call Bank (once per turn, pg. 12-14); null when it cannot be taken or nothing is affordable. */
  callBank: CallBankMoves | null;
}

interface BankLoad {
  holdingArea: ColorCounts;
  maxLoad: number;
}

function bankLoad(player: PlayerState): BankLoad {
  return {
    holdingArea: cloneJson(player.holdingArea),
    maxLoad: Math.min(shipSpace(player), sumCounts(player.holdingArea)),
  };
}

function offer(
  player: PlayerState,
  lots: readonly ColorCounts[],
  prices: readonly number[],
): SellerOffer {
  const offers: LotOffer[] = [];
  lots.forEach((containers, lot) => {
    if (sumCounts(containers) > 0) {
      offers.push({ lot, price: prices[lot] ?? 0, containers: cloneJson(containers) });
    }
  });
  return { player: player.id, lots: offers };
}

function cheapest(seller: SellerOffer): number {
  return Math.min(...seller.lots.map((l) => l.price));
}

function affordable(seller: SellerOffer, budget: number): boolean {
  return seller.lots.length > 0 && cheapest(seller) <= budget;
}

/** Cash in hand plus every loan the player may still take. */
function budgetOf(player: PlayerState): number {
  return player.cash + loansAvailable(player) * LOAN_AMOUNT;
}

/** A fixed cost the player can meet, with the loans it needs, or null. */
function payable(player: PlayerState, cost: number): { loansNeeded: number } | null {
  return cost <= budgetOf(player) ? { loansNeeded: loansNeededFor(player.cash, cost) } : null;
}

/** The moves for the open turn decision `decisionId`, or null if it is not an open turn decision. */
export function legalMoves(state: GameState, decisionId: number): TurnMoves | null {
  const decision = state.openDecisions.find((d) => d.id === decisionId);
  if (decision?.kind !== "turn") return null;
  const player = playerAt(state, decision.player);
  const actionsLeft = Math.max(0, ACTIONS_PER_TURN - state.turn.actionsUsed);
  const available = loansAvailable(player);
  const repayable = repayableLoans(player);
  const base = {
    decisionId,
    player: player.id,
    actionsLeft,
    cash: player.cash,
    budget: budgetOf(player),
    loans: { outstanding: player.loans, available, amount: LOAN_AMOUNT },
    takeLoan: available > 0 ? { max: available } : null,
    repayLoan: repayable > 0 ? { max: repayable } : null,
    endTurn: true as const,
  };
  if (actionsLeft === 0) {
    const none = { build: { factory: null, warehouse: null }, reprice: [] };
    return {
      ...base,
      ...none,
      produce: null,
      factoryPurchase: null,
      harborPurchase: null,
      bankLoad: null,
      sail: null,
      callBank: null,
    };
  }
  const docked = player.ship.location === "bank" ? bankLoad(player) : null;
  return {
    ...base,
    build: buildMoves(state, player),
    produce: produceMoves(state, player),
    factoryPurchase: factoryPurchaseMoves(state, player),
    harborPurchase: harborPurchaseMoves(state, player),
    bankLoad: docked?.maxLoad ? docked : null,
    reprice: ["factory", "harbor"],
    sail: sailMoves(state, player),
    callBank: callBankMoves(state, player),
  };
}

/**
 * The lots Call Bank can bid on now, built from the same rule functions as checkCallBank: the turn
 * restrictions, once per turn, never your own bid, the auction limits and the minimum bid.
 */
function callBankMoves(state: GameState, player: PlayerState): TurnMoves["callBank"] {
  if (checkCallBankTurn(state) || state.turn.calledBank) return null;
  const count = biddableContainers(player);
  const budget = budgetOf(player);
  const lots: CallBankLot[] = [];
  for (const lot of [0, 1, 2] as const) {
    for (const lotKind of ["container", "cash"] as const) {
      const auction = auctionOn(state, lotKind, lot);
      if (auction ? auction.holder === player.id : checkCanStart(state, lotKind)) continue;
      const minBid = minimumBid(state, lotKind, lot);
      const holder = auction?.holder ?? null;
      const currentBid = auction ? bidSize(auction) : null;
      if (lotKind === "container" && minBid <= budget) {
        lots.push({
          lotKind,
          lot,
          holder,
          currentBid,
          minBid,
          loansNeeded: loansNeededFor(player.cash, minBid),
          containers: cloneJson(state.bank.containerLots[lot]),
        });
      } else if (lotKind === "cash" && minBid <= count) {
        lots.push({ lotKind, lot, holder, currentBid, minBid, cash: state.bank.cashLots[lot] });
      }
    }
  }
  if (lots.length === 0) return null;
  return {
    lots,
    biddable: {
      factory: cloneJson(player.factoryLots),
      harbor: cloneJson(player.harborLots),
      count,
    },
  };
}

function buildMoves(state: GameState, player: PlayerState): TurnMoves["build"] {
  const factoryCost = nextFactoryCost(player);
  const colors = buildableFactoryColors(state, player);
  const warehouseCost = nextWarehouseCost(player);
  const factoryPay = factoryCost === null ? null : payable(player, factoryCost);
  const warehousePay = warehouseCost === null ? null : payable(player, warehouseCost);
  return {
    factory:
      factoryCost !== null && factoryPay && colors.length > 0
        ? { cost: factoryCost, colors, ...factoryPay }
        : null,
    warehouse:
      warehouseCost !== null && warehousePay && state.supply.warehouses > 0
        ? { cost: warehouseCost, ...warehousePay }
        : null,
  };
}

function produceMoves(state: GameState, player: PlayerState): TurnMoves["produce"] {
  const wage = payable(player, UNION_WAGE);
  if (state.turn.produced || !wage) return null;
  const options = produceOptions(state, player);
  if (options.sets.length === 0) return null;
  return {
    wage: UNION_WAGE,
    wageTo: playerOnRight(state, player.id),
    count: options.count,
    sets: options.sets,
    factorySpace: Math.max(0, factorySpace(player)),
    ...wage,
  };
}

function factoryPurchaseMoves(state: GameState, player: PlayerState): TurnMoves["factoryPurchase"] {
  const space = harborSpace(player);
  if (space < 1) return null;
  const sellers = state.players
    .filter((p) => p.id !== player.id)
    .map((p) => offer(p, p.factoryLots, FACTORY_LOT_PRICES))
    .filter((s) => affordable(s, budgetOf(player)));
  return sellers.length > 0 ? { harborSpace: space, sellers } : null;
}

function harborPurchaseMoves(state: GameState, player: PlayerState): TurnMoves["harborPurchase"] {
  const at = dockedAt(player);
  const space = shipSpace(player);
  if (at === null || space < 1) return null;
  const owner = playerAt(state, at);
  const seller = offer(owner, owner.harborLots, HARBOR_LOT_PRICES);
  return affordable(seller, budgetOf(player)) ? { seller, shipSpace: space } : null;
}

function sailMoves(state: GameState, player: PlayerState): TurnMoves["sail"] {
  const space = shipSpace(player);
  if (player.ship.location !== "ocean") {
    return { ocean: true, harbors: [], bank: null, island: false, shipSpace: space };
  }
  const harbors = state.players
    .filter((p) => p.id !== player.id)
    .map((p) => offer(p, p.harborLots, HARBOR_LOT_PRICES));
  return {
    ocean: false,
    harbors,
    bank: bankLoad(player),
    island: checkDeliver(player) === null,
    shipSpace: space,
  };
}

export interface SeizureMoves {
  decisionId: number;
  /** The player on the defaulter's right, who decides (pg. 17, R-RULE-1). */
  player: PlayerId;
  defaulter: PlayerId;
  /** Where each seized container comes from, in order (pg. 17). */
  locations: SeizureLocation[];
  /** Every legal choice. */
  choices: SeizureChoice[];
  /** What a timeout applies (R-PROTO-8). */
  default: SeizureChoice;
}

/** The legal choices for the open seizure decision `decisionId`, or null if it is not one. */
export function seizureMoves(state: GameState, decisionId: number): SeizureMoves | null {
  const decision = state.openDecisions.find((d) => d.id === decisionId);
  if (decision?.kind !== "seizure") return null;
  return {
    decisionId,
    player: decision.player,
    defaulter: decision.defaulter,
    locations: [...decision.locations],
    choices: seizureChoices(state, decision),
    default: defaultSeizure(state, decision),
  };
}

export interface ReturnPlacementMoves {
  decisionId: number;
  /** The outbid player (pg. 13). */
  player: PlayerId;
  /**
   * The containers that came back, by origin district and lot; they are already in those lots.
   * Any placement with the same colours per district is legal.
   */
  returned: TileContainers;
  /** What a timeout applies: leave them where they are (R-PROTO-8). */
  default: ReturnPlacementChoice;
}

/** The parameters of the open returnPlacement decision `decisionId`, or null if it is not one. */
export function returnPlacementMoves(
  state: GameState,
  decisionId: number,
): ReturnPlacementMoves | null {
  const decision = state.openDecisions.find((d) => d.id === decisionId);
  if (decision?.kind !== "returnPlacement") return null;
  return {
    decisionId,
    player: decision.player,
    returned: cloneJson(decision.returned),
    default: defaultReturnPlacement(decision),
  };
}

export interface BankPlacementMoves {
  decisionId: number;
  /** The auction winner (pg. 15). */
  player: PlayerId;
  /** The containers paid, by colour: `paymentOrder` lists each once. */
  containers: ColorCounts;
  /** The Bank container lot that the i-th container of `paymentOrder` goes to (pg. 14). */
  lots: BankLotIndex[];
  /** What a timeout applies: colour order (R-PROTO-8). */
  default: BankPlacementChoice;
}

/** The parameters of the open bankPlacement decision `decisionId`, or null if it is not one. */
export function bankPlacementMoves(
  state: GameState,
  decisionId: number,
): BankPlacementMoves | null {
  const decision = state.openDecisions.find((d) => d.id === decisionId);
  if (decision?.kind !== "bankPlacement") return null;
  const containers = bankPlacementContainers(state, decision.player);
  return {
    decisionId,
    player: decision.player,
    containers,
    lots: paymentLots(state.bank, "container", sumCounts(containers)),
    default: defaultBankPlacement(state, decision.player),
  };
}

// --- delivery auctions (pg. 15-16) ---------------------------------------------------------------
//
// Each helper takes the perspective of `player` and answers only for that player's own open
// decision (null otherwise). It reads that player's own cash and loans and public information
// only: never another player's cash in hand, and never a bid before its round is revealed
// (R-AUC-7, R-RULE-13). The per-player views are built on them.

/** A revealed initial bid, and the runoff bid once the runoff is revealed (pg. 15-16). */
export interface RevealedBid {
  player: PlayerId;
  bid: number;
  /** null when the bidder was not in the runoff. */
  runoffBid: number | null;
  total: number;
}

export interface SealedBidMoves {
  decisionId: number;
  player: PlayerId;
  seller: PlayerId;
  /** The containers auctioned, all of the seller's cargo (public, R-RULE-27). */
  cargo: ColorCounts;
  /** Cash in hand: a bid comes from it (pg. 15); cash on a Bank bid tile is not in it. */
  cash: number;
  loans: LoanMoves;
  /** Any whole amount 0..maxAmount is legal, with `loansNeededFor(cash, amount)` loans. */
  maxAmount: number;
}

export interface DeliveryBidMoves extends SealedBidMoves {
  /** What a timeout applies: $0, no loan (R-AUC-2). */
  default: DeliveryBidChoice;
}

export interface RunoffBidMoves extends SealedBidMoves {
  /** The runoff bidders, tied at `tiedAt` (pg. 16, R-RULE-5c). */
  runoffBidders: PlayerId[];
  tiedAt: number;
  /** Every initial bid: revealed when the runoff began. */
  bids: RevealedBid[];
  /** What a timeout applies: $0 more, no loan (R-AUC-3). */
  default: RunoffBidChoice;
}

export interface SellerMoves {
  decisionId: number;
  player: PlayerId;
  cargo: ColorCounts;
  /** Every bid, revealed (and every runoff bid, if there was a runoff). */
  bids: RevealedBid[];
  /** The bidders with the highest total; several only if a tie survived the runoff. */
  finalists: PlayerId[];
  /** The winning total: what accepting earns twice over and buying out costs (pg. 16). */
  price: number;
  cash: number;
  /** Loans may be attached to either action (`loans` on the choice), taken before settlement. */
  loans: LoanMoves;
  /** Accept: the seller gets `price` from the winner plus `price` from the supply (pg. 16). */
  accept: {
    /** Whether `winner` must be named: finalists still tied (pg. 16). */
    winnerRequired: boolean;
    /** The legal winners: the finalists. */
    winners: PlayerId[];
  };
  /** Buy out with `loansNeeded` loans (or more); null when unaffordable even with every loan (R-AUC-5). */
  buyout: { price: number; loansNeeded: number } | null;
  /** What a timeout applies: accept; a tie goes to the earliest finalist after the seller (R-AUC-4). */
  default: SellerChoice;
}

function ownOpenDecision(
  state: GameState,
  decisionId: number,
  player: PlayerId,
  kind: "deliveryBid" | "runoffBid" | "sellerDecision",
): boolean {
  const decision = state.openDecisions.find((d) => d.id === decisionId);
  return decision?.kind === kind && decision.player === player && state.delivery !== null;
}

function loanMoves(player: PlayerState): LoanMoves {
  return { outstanding: player.loans, available: loansAvailable(player), amount: LOAN_AMOUNT };
}

function sealedBidMoves(state: GameState, decisionId: number, player: PlayerId): SealedBidMoves {
  const me = playerAt(state, player);
  const seller = state.delivery?.seller ?? -1;
  return {
    decisionId,
    player,
    seller,
    cargo: cloneJson(playerAt(state, seller).ship.cargo),
    cash: me.cash,
    loans: loanMoves(me),
    maxAmount: maxSealedAmount(me),
  };
}

/** The revealed bids, in turn order after the seller. Call only after the bidding has closed. */
function revealedBids(state: GameState): RevealedBid[] {
  const delivery = state.delivery;
  if (!delivery || delivery.phase === "bidding") throw new Error("the bids are not revealed yet");
  const runoffRevealed = delivery.phase === "sellerDecision";
  return turnOrderAfter(state, delivery.seller).map((p) => {
    const b = delivery.bidders.find((x) => x.player === p);
    if (!b) throw new Error(`no bidder ${p}`);
    const runoffBid = runoffRevealed ? b.runoffBid : null;
    return { player: p, bid: b.bid ?? 0, runoffBid, total: (b.bid ?? 0) + (runoffBid ?? 0) };
  });
}

/** `player`'s own open `deliveryBid` decision `decisionId`, or null. */
export function deliveryBidMoves(
  state: GameState,
  decisionId: number,
  player: PlayerId,
): DeliveryBidMoves | null {
  if (!ownOpenDecision(state, decisionId, player, "deliveryBid")) return null;
  return { ...sealedBidMoves(state, decisionId, player), default: defaultDeliveryBid() };
}

/** `player`'s own open `runoffBid` decision `decisionId`, or null. */
export function runoffBidMoves(
  state: GameState,
  decisionId: number,
  player: PlayerId,
): RunoffBidMoves | null {
  if (!ownOpenDecision(state, decisionId, player, "runoffBid") || !state.delivery) return null;
  const bids = revealedBids(state);
  const runoffBidders = [...state.delivery.runoffBidders];
  const tiedAt = bids.find((b) => b.player === runoffBidders[0])?.bid ?? 0;
  return {
    ...sealedBidMoves(state, decisionId, player),
    runoffBidders,
    tiedAt,
    bids,
    default: defaultRunoffBid(),
  };
}

/** The seller `player`'s own open `sellerDecision` decision `decisionId`, or null. */
export function sellerMoves(
  state: GameState,
  decisionId: number,
  player: PlayerId,
): SellerMoves | null {
  const delivery = state.delivery;
  if (!ownOpenDecision(state, decisionId, player, "sellerDecision") || !delivery) return null;
  const me = playerAt(state, player);
  const price = winningTotal(delivery);
  const loansNeeded = loansNeededFor(me.cash, price);
  return {
    decisionId,
    player,
    cargo: cloneJson(me.ship.cargo),
    bids: revealedBids(state),
    finalists: [...delivery.finalists],
    price,
    cash: me.cash,
    loans: loanMoves(me),
    accept: {
      winnerRequired: checkAcceptWinner(delivery, undefined) !== null,
      winners: delivery.finalists.filter((w) => checkAcceptWinner(delivery, w) === null),
    },
    // The same rule as validate: affordable with the fewest loans that cover the price.
    buyout: checkBuyout(delivery, me, Math.min(loansNeeded, loansAvailable(me)))
      ? null
      : { price, loansNeeded },
    default: defaultSellerChoice(state),
  };
}
