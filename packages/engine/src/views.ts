// Per-player views (R-RULE-13, specs/README.md obligations 8 and 16): what one seat may know,
// built field by field from the public parts of the state plus that seat's own secrets. The server
// serves `viewFor(state, seat)` to each seat, and `eventsFor(events, seat)` filters the event log.
//
// Secret, never in another seat's view or events:
// - cash in hand (`PlayerState.cash`) and the scoring card, until the game is finished (pg. 18);
// - a delivery bidder's sealed bid until the bidding phase closes, its runoff bid until the runoff
//   closes, and its escrow (= bid + runoff bid) until both are revealed (R-AUC-7);
// - while a sealed round (the bids, or the runoff) is open, whether another bidder has made its
//   bid in it, and the loans it took with that bid (R-AUC-7, owner decision 2026-11-18): every
//   other seat, the seller and the other bidders included, sees exactly the same view whether,
//   when and how another bidder bids or times out, until the round closes, and the round closes
//   at a fixed time (its `roundClose`), not on its last bid. Its open decision stays in
//   `waitingFor`; `hasBid` / `hasRunoffBid` are null; its loan count leaves out the sealed loans;
// - the seed and the PRNG state, always (obligation 16): the seed would also reveal the undealt
//   scoring cards (R-RULE-31).
// The supply's cash ledger is not shown either: the cash supply is unlimited (R-RULE-20), so the
// ledger is no game component, and with the Bank lots and bid tiles it would give the sum of all
// hands at a glance (R-RULE-13).

import { emptyCounts } from "./counts.js";
import { gameEndReason } from "./dead-economy.js";
import { factoryStorageLimit, harborStorageLimit } from "./invariants.js";
import {
  type BankPlacementMoves,
  bankPlacementMoves,
  type DeliveryBidMoves,
  deliveryBidMoves,
  legalMoves,
  type ReturnPlacementMoves,
  type RunoffBidMoves,
  returnPlacementMoves,
  runoffBidMoves,
  type SeizureMoves,
  type SellerMoves,
  seizureMoves,
  sellerMoves,
  type TurnMoves,
} from "./legal.js";
import { cloneJson } from "./lots.js";
import { finalScores, scoringCard } from "./scoring.js";
import type {
  Color,
  ColorCounts,
  Decision,
  DecisionKind,
  DeliveryAuctionState,
  FactoryLots,
  GameConfig,
  GameEndReason,
  GameEvent,
  GameState,
  HarborLots,
  OffShoreBank,
  PlayerId,
  PlayerState,
  ReserveTokens,
  Scores,
  ScoringCard,
  Ship,
  TurnState,
} from "./types.js";

/**
 * A player's public board (R-RULE-13). There is deliberately no `cash` and no `scoringCard`
 * field: those are the viewer's own only (`YouView`), and everyone's once the game is finished
 * (`scores`).
 */
export interface PublicPlayer {
  id: PlayerId;
  /** Factory colours in build order. */
  factories: Color[];
  warehouses: number;
  /** Factory district storage limit (2 per factory); reserve tokens count against it. */
  factoryStorage: number;
  /** Harbor district storage limit (1 per warehouse); reserve tokens count against it. */
  harborStorage: number;
  /** Lot i is priced FACTORY_LOT_PRICES[i]. */
  factoryLots: FactoryLots;
  /** Lot i is priced HARBOR_LOT_PRICES[i]. */
  harborLots: HarborLots;
  reserveTokens: ReserveTokens;
  ship: Ship;
  holdingArea: ColorCounts;
  scoringArea: ColorCounts;
  loans: number;
}

/** The supply's pieces. Its cash ledger is not shown (see the header). */
export interface PublicSupply {
  containers: ColorCounts;
  factories: ColorCounts;
  warehouses: number;
}

/** A delivery bidder as everyone sees it. Escrow is never shown for others. */
export interface DeliveryBidderView {
  player: PlayerId;
  /**
   * Whether it has made its initial bid. For another bidder: null (sealed, not shown) while the
   * bidding round is open, true once it has closed (R-AUC-7). The viewer's own is always shown.
   */
  hasBid: boolean | null;
  /** Null until the bidding phase closes (pg. 15, R-AUC-7). */
  bid: number | null;
  inRunoff: boolean;
  /**
   * Whether it has made its runoff bid. For another runoff bidder: null while the runoff is open,
   * true once it has closed. False for a bidder not (yet) in a runoff.
   */
  hasRunoffBid: boolean | null;
  /** Null until the runoff closes (pg. 16, R-AUC-7). */
  runoffBid: number | null;
}

export interface DeliveryView {
  seller: PlayerId;
  phase: DeliveryAuctionState["phase"];
  /** The containers auctioned: all of the seller's cargo. */
  cargo: ColorCounts;
  /** In turn order after the seller. */
  bidders: DeliveryBidderView[];
  runoffBidders: PlayerId[];
  finalists: PlayerId[];
  /**
   * When the sealed round that is open now (the bids, or the runoff) closes: the deadline of its
   * `roundClose`, the same for every seat, fixed when the round opened (ISO 8601, R-AUC-7). Null
   * outside a sealed round, in a round that closes on its last bid (games saved before
   * 2026-11-18), and in a view built without the server's deadlines.
   */
  closesAt: string | null;
}

/**
 * The deadline of an open decision as the server holds it (ISO 8601), or null. The engine knows no
 * time: whoever serves a view passes this to `viewFor` to fill in `delivery.closesAt`.
 */
export type DeadlineOf = (decisionId: number) => string | null;

/** The viewer's own secrets. */
export interface YouView {
  player: PlayerId;
  /** Cash in hand. */
  cash: number;
  scoringCard: ScoringCard;
  /** The viewer's own sealed bids and escrow while it bids in a delivery auction. */
  delivery: { bid: number | null; runoffBid: number | null; escrow: number } | null;
}

/** One of the viewer's own open decisions, with its legal moves. */
export type OwnDecision =
  | { id: number; kind: "turn"; moves: TurnMoves }
  | { id: number; kind: "deliveryBid"; moves: DeliveryBidMoves }
  | { id: number; kind: "runoffBid"; moves: RunoffBidMoves }
  | { id: number; kind: "sellerDecision"; moves: SellerMoves }
  | { id: number; kind: "returnPlacement"; moves: ReturnPlacementMoves }
  | { id: number; kind: "bankPlacement"; moves: BankPlacementMoves }
  | { id: number; kind: "seizure"; moves: SeizureMoves };

/** Another player's open decision: only that it exists (as its public `decisionOpened` said). */
export interface OtherDecision {
  id: number;
  kind: DecisionKind;
  player: PlayerId;
}

export interface PlayerViewBase {
  /** Without the seed (obligation 16). */
  config: Pick<GameConfig, "players" | "length">;
  firstPlayer: PlayerId;
  turn: TurnState;
  /** By seat, the viewer included. */
  players: PublicPlayer[];
  supply: PublicSupply;
  /** Bank lots and active auctions, bid tiles included (bids on tiles are public, R-RULE-13). */
  bank: OffShoreBank;
  delivery: DeliveryView | null;
  you: YouView;
  /** The viewer's own open decisions. */
  decisions: OwnDecision[];
  /**
   * Every other open decision, by id. While a sealed round is open, every other bidder of that
   * round is listed with its bid decision until the round closes, whether it has bid or not
   * (R-AUC-7): the view never shows who is still deciding.
   */
  waitingFor: OtherDecision[];
}

export type PlayerView =
  | (PlayerViewBase & { phase: "playing" | "ending" })
  /**
   * Finished: the final scores reveal every scoring card and cash total (pg. 18). Scoring moves
   * nothing, so `players[i].scoringArea` still holds the discarded containers; show the discards
   * from `scores.players[i].island.discard` (R-RULE-14). `endReason` says why the game ended
   * (pg. 18, R-RULE-36).
   */
  | (PlayerViewBase & { phase: "finished"; endReason: GameEndReason; scores: Scores });

function publicPlayer(p: PlayerState, sealedLoans: number): PublicPlayer {
  return {
    id: p.id,
    factories: [...p.factories],
    warehouses: p.warehouses,
    factoryStorage: factoryStorageLimit(p),
    harborStorage: harborStorageLimit(p),
    factoryLots: cloneJson(p.factoryLots),
    harborLots: cloneJson(p.harborLots),
    reserveTokens: cloneJson(p.reserveTokens),
    ship: cloneJson(p.ship),
    holdingArea: { ...p.holdingArea },
    scoringArea: { ...p.scoringArea },
    loans: p.loans - sealedLoans,
  };
}

/**
 * Loans `player` took with a sealed bid of the round that is open now: not shown to the other
 * seats until the round closes (R-AUC-7). The reveal event makes them public.
 */
function sealedLoansOf(state: GameState, player: PlayerId): number {
  const d = state.delivery;
  const b = d?.bidders.find((x) => x.player === player);
  if (!d || !b) return 0;
  if (d.phase === "bidding") return b.bidLoans;
  if (d.phase === "runoff") return b.runoffLoans;
  return 0;
}

/**
 * The delivery auction as `viewer` sees it: amounts only once their round is revealed, and whether
 * another bidder has bid only once its round has closed (R-AUC-7).
 */
function deliveryView(
  state: GameState,
  viewer: PlayerId,
  deadlineOf: DeadlineOf,
): DeliveryView | null {
  const d = state.delivery;
  if (!d) return null;
  const bidsRevealed = d.phase !== "bidding";
  const runoffRevealed = d.phase === "sellerDecision";
  const bidders = d.bidders.map((b): DeliveryBidderView => {
    const mine = b.player === viewer;
    const inRunoff = d.runoffBidders.includes(b.player);
    return {
      player: b.player,
      hasBid: mine || bidsRevealed ? b.bid !== null : null,
      bid: bidsRevealed ? b.bid : null,
      inRunoff,
      hasRunoffBid: mine || runoffRevealed || !inRunoff ? b.runoffBid !== null : null,
      runoffBid: runoffRevealed ? b.runoffBid : null,
    };
  });
  const seller = state.players[d.seller];
  return {
    seller: d.seller,
    phase: d.phase,
    cargo: seller ? { ...seller.ship.cargo } : emptyCounts(),
    bidders,
    runoffBidders: [...d.runoffBidders],
    finalists: [...d.finalists],
    closesAt: d.closeDecision === null ? null : deadlineOf(d.closeDecision),
  };
}

function you(state: GameState, me: PlayerState): YouView {
  const bidder = state.delivery?.bidders.find((b) => b.player === me.id);
  return {
    player: me.id,
    cash: me.cash,
    scoringCard: scoringCard(me.scoringCard),
    delivery: bidder
      ? { bid: bidder.bid, runoffBid: bidder.runoffBid, escrow: bidder.escrow }
      : null,
  };
}

/** The viewer's own open decision with its moves, from the engine's legal-move helpers. */
function ownDecision(state: GameState, d: Decision): OwnDecision {
  const missing = (): never => {
    throw new Error(`no moves for open decision ${d.id} (${d.kind})`);
  };
  switch (d.kind) {
    case "turn":
      return { id: d.id, kind: d.kind, moves: legalMoves(state, d.id) ?? missing() };
    case "deliveryBid":
      return {
        id: d.id,
        kind: d.kind,
        moves: deliveryBidMoves(state, d.id, d.player) ?? missing(),
      };
    case "runoffBid":
      return { id: d.id, kind: d.kind, moves: runoffBidMoves(state, d.id, d.player) ?? missing() };
    case "sellerDecision":
      return { id: d.id, kind: d.kind, moves: sellerMoves(state, d.id, d.player) ?? missing() };
    case "returnPlacement":
      return { id: d.id, kind: d.kind, moves: returnPlacementMoves(state, d.id) ?? missing() };
    case "bankPlacement":
      return { id: d.id, kind: d.kind, moves: bankPlacementMoves(state, d.id) ?? missing() };
    case "seizure":
      return { id: d.id, kind: d.kind, moves: seizureMoves(state, d.id) ?? missing() };
    case "roundClose":
      // Never listed (see `viewFor`): no one submits it.
      return missing();
  }
}

/** Whether `d` is for a player to decide: everything but a sealed round's fixed close. */
function decidable(d: Decision): boolean {
  return d.kind !== "roundClose";
}

/**
 * What seat `player` may know (R-RULE-13): every public board, the Bank and its auctions, the
 * supply's pieces, the turn, the delivery auction with only revealed amounts, its own cash,
 * scoring card and sealed bids, its own open decisions with their legal moves, and who else is
 * being waited for. Once the game is finished it also carries the final scores, which reveal every
 * card and cash total (pg. 18). Never the seed or the PRNG state. Pure; plain JSON.
 *
 * A sealed round's `roundClose` is in neither `decisions` nor `waitingFor`: no one decides it.
 * Its deadline, from `deadlineOf` (the server's), is `delivery.closesAt`.
 */
export function viewFor(
  state: GameState,
  player: PlayerId,
  deadlineOf: DeadlineOf = () => null,
): PlayerView {
  const me = seat(state, player);
  const base: PlayerViewBase = {
    config: { players: state.config.players, length: state.config.length },
    firstPlayer: state.firstPlayer,
    turn: { ...state.turn },
    players: state.players.map((p) =>
      publicPlayer(p, p.id === player ? 0 : sealedLoansOf(state, p.id)),
    ),
    supply: {
      containers: { ...state.supply.containers },
      factories: { ...state.supply.factories },
      warehouses: state.supply.warehouses,
    },
    bank: cloneJson(state.bank),
    delivery: deliveryView(state, player, deadlineOf),
    you: you(state, me),
    decisions: state.openDecisions
      .filter((d) => d.player === player && decidable(d))
      .map((d) => ownDecision(state, d)),
    waitingFor: waitingFor(state, player),
  };
  if (state.phase === "finished") {
    return {
      ...base,
      phase: "finished",
      endReason: gameEndReason(state),
      scores: finalScores(state),
    };
  }
  return { ...base, phase: state.phase };
}

/**
 * The other seats' open decisions, by id. Ids, kinds and owners are public: every one was
 * announced by a public `decisionOpened` event. A sealed round's decisions are listed for every
 * other bidder of the round until it closes, resolved or not: their resolution is the bidder's own
 * business until then (R-AUC-7).
 */
function waitingFor(state: GameState, viewer: PlayerId): OtherDecision[] {
  const out: OtherDecision[] = state.openDecisions
    .filter(
      (d) =>
        d.player !== viewer && decidable(d) && d.kind !== "deliveryBid" && d.kind !== "runoffBid",
    )
    .map((d) => ({ id: d.id, kind: d.kind, player: d.player }));
  const d = state.delivery;
  for (const b of d?.bidders ?? []) {
    if (b.player === viewer) continue;
    if (d?.phase === "bidding")
      out.push({ id: b.bidDecision, kind: "deliveryBid", player: b.player });
    if (d?.phase === "runoff" && b.runoffDecision !== null) {
      out.push({ id: b.runoffDecision, kind: "runoffBid", player: b.player });
    }
  }
  return out.sort((a, b) => a.id - b.id);
}

/**
 * The player at seat `player`. Throws for anything that is not a seat of this game (a string
 * "0", a fraction, NaN, out of range, ...): a view or event list for a bad seat must never
 * silently fall back to another seat's secrets or to public data only.
 */
function seat(state: GameState, player: PlayerId): PlayerState {
  const me = Number.isInteger(player) ? state.players[player] : undefined;
  if (!me || me.id !== player) throw new Error(`no player ${String(player)} in this game`);
  return me;
}

/**
 * Whether `player` may see `event`: public events and events private to that player. Total: any
 * value that is not the event's private recipient sees public events only, so validate the seat
 * first (`eventsFor` does).
 */
export function visibleTo(event: GameEvent, player: PlayerId): boolean {
  return event.visibility.to === "all" || event.visibility.player === player;
}

/** The events seat `player` of `state`'s game may see, in order (obligation 8). Throws for a bad seat. */
export function eventsFor(
  state: GameState,
  events: readonly GameEvent[],
  player: PlayerId,
): GameEvent[] {
  seat(state, player);
  return events.filter((e) => visibleTo(e, player));
}
