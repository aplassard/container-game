// Call Bank action (pg. 12-14), once per turn: start a Bank auction or outbid its holder.
//
// - A container lot takes the cash bid tile, a cash lot the container bid tile (pg. 12, R-RULE-8i).
// - Start: an auction token in the supply and the auction limit (pg. 14, R-BANK-3): with 3-4
//   players no other active auction, with 5 players none of the same lot kind. The opening bid
//   is at least $1 or 1 container (R-RULE-8a). Empty lots may be auctioned (R-RULE-8c).
// - Outbid: at least $1 / 1 container more than the holder's bid (pg. 12-13; only the number of
//   containers counts), never your own bid (R-RULE-8b). The holder's bid goes back at once:
//   cash to hand; containers to the lots they came from, reserve tokens removed, and then the
//   holder's `returnPlacement` decision (pg. 13, R-RULE-8f, R-PROTO-7/8; bank-auctions.ts).
// - Not in a turn in which the player won a Bank auction or triggered the game end (pg. 12, 18;
//   R-RULE-7a).
// - A cash bid moves cash from hand to the tile (R-BANK-2); a container bid moves containers
//   from the factory and/or harbor districts to the tile, by origin lot, leaving a reserve token
//   per container in its origin lot (pg. 12-13).

import { playerAt } from "../board.js";
import { sumCounts, sumLots } from "../counts.js";
import { tileContainerCount } from "../invariants.js";
import { cloneJson, removeFromLots } from "../lots.js";
import { COLORS, FACTORY_LOT_PRICES, HARBOR_LOT_PRICES, SETUP_TABLE } from "../rules.js";
import type {
  BankAuction,
  BankLotIndex,
  CallBankChoice,
  ColorCounts,
  GameEventBody,
  GameState,
  PlayerId,
  PlayerState,
  TileContainers,
} from "../types.js";

export type AuctionLotKind = BankAuction["lotKind"];

const LOT_NAMES = ["I", "II", "III"] as const;

function describeLot(kind: AuctionLotKind, lot: BankLotIndex): string {
  return `${kind} lot ${LOT_NAMES[lot]}`;
}

/** The active auction on a lot, or null. */
export function auctionOn(
  state: GameState,
  kind: AuctionLotKind,
  lot: BankLotIndex,
): BankAuction | null {
  return state.bank.auctions.find((a) => a.lotKind === kind && a.lot === lot) ?? null;
}

/** The size of a bid: dollars, or the number of containers (their colours do not matter, pg. 13). */
export function bidSize(auction: BankAuction): number {
  return auction.lotKind === "container" ? auction.cash : tileContainerCount(auction.containers);
}

/** The smallest legal bid on a lot: $1 / 1 container to open (R-RULE-8a), else 1 more (pg. 12-13). */
export function minimumBid(state: GameState, kind: AuctionLotKind, lot: BankLotIndex): number {
  const auction = auctionOn(state, kind, lot);
  return auction ? bidSize(auction) + 1 : 1;
}

/**
 * Why the player may not take Call Bank at all this turn, or null: the turn restrictions (pg. 12,
 * 18; R-RULE-7a). The once-per-turn limit is separate (`checkOncePerTurn`) so that an attempt to
 * raise your own bid gets the more specific reason.
 */
export function checkCallBankTurn(state: GameState): string | null {
  if (state.turn.wonBankAuction) {
    return "you cannot Call Bank in a turn in which you won a Bank auction (pg. 12)";
  }
  if (state.turn.gameEndTriggered) {
    return "you cannot Call Bank in the turn in which you trigger the end of the game (pg. 12, 18; R-RULE-7a)";
  }
  return null;
}

function checkOncePerTurn(state: GameState): string | null {
  return state.turn.calledBank
    ? "you have already called the Bank this turn (Call Bank is once per turn, pg. 7, 14)"
    : null;
}

/**
 * Why a new auction cannot start on a lot of `kind` now, or null (pg. 14, R-BANK-3, R-RULE-8h):
 * an auction token must be in the supply; with 3-4 players no auction may be active, with 5
 * players none on a lot of the same kind (there is one bid tile per kind).
 */
export function checkCanStart(state: GameState, kind: AuctionLotKind): string | null {
  const active = state.bank.auctions;
  const maxActive = SETUP_TABLE[state.config.players].auctionTokens;
  if (state.config.players < 5 && active.length >= maxActive) {
    const [current] = active;
    const where = current ? ` (on ${describeLot(current.lotKind, current.lot)})` : "";
    return `the Bank already has an active auction${where}: with 3-4 players only 1 auction may be active at a time, so you can only outbid there (pg. 14)`;
  }
  const sameKind = active.find((a) => a.lotKind === kind);
  if (sameKind) {
    return `there is already an active auction on ${describeLot(sameKind.lotKind, sameKind.lot)}: with 5 players at most 1 cash-lot and 1 container-lot auction may be active, so you can only outbid there (pg. 14)`;
  }
  // Unreachable while the invariants hold (tokens in the supply + active auctions = the setup
  // count, and the two checks above already cap the active auctions); kept as a guard.
  if (state.bank.auctionTokens < 1) return "there is no auction token left in the supply (pg. 12)";
  return null;
}

/** Why the player cannot bid `containers` from its districts, or null (pg. 12). */
function checkContainerSource(player: PlayerState, containers: TileContainers): string | null {
  const districts = [
    ["factory", player.factoryLots, containers.factory, FACTORY_LOT_PRICES],
    ["harbor", player.harborLots, containers.harbor, HARBOR_LOT_PRICES],
  ] as const;
  for (const [district, lots, bid, prices] of districts) {
    for (const [i, lot] of bid.entries()) {
      for (const color of COLORS) {
        const has = lots[i]?.[color] ?? 0;
        if (lot[color] > has) {
          return `your ${district} $${prices[i]} lot has ${has} ${color}, you are bidding ${lot[color]} (only containers in your factory and harbor districts can be bid, pg. 12)`;
        }
      }
    }
  }
  return null;
}

/**
 * The rules check for a well-formed Call Bank of the active player, seen after the loans in the
 * choice are taken (`player` is `afterLoans`).
 */
export function checkCallBank(
  state: GameState,
  player: PlayerState,
  choice: CallBankChoice,
): string | null {
  const turnProblem = checkCallBankTurn(state);
  if (turnProblem) return turnProblem;
  const where = describeLot(choice.lotKind, choice.lot);
  const auction = auctionOn(state, choice.lotKind, choice.lot);
  if (auction?.holder === player.id) {
    return `you already have the highest bid on ${where}: you can only outbid an opponent (pg. 12, R-RULE-8b)`;
  }
  const onceProblem = checkOncePerTurn(state);
  if (onceProblem) return onceProblem;
  if (!auction) {
    const startProblem = checkCanStart(state, choice.lotKind);
    if (startProblem) return startProblem;
  }
  const min = minimumBid(state, choice.lotKind, choice.lot);
  const raise = auction
    ? `at least ${choice.lotKind === "container" ? "$1" : "1 container"} more than player ${auction.holder}'s ${bidSize(auction)} (pg. ${choice.lotKind === "container" ? 12 : 13})`
    : "the opening bid must be at least 1 (R-RULE-8a)";
  if (choice.lotKind === "container") {
    if (choice.cash < min) {
      return `bid at least $${min} on ${where}: ${raise}; you bid $${choice.cash}`;
    }
    if (choice.cash > player.cash) {
      return `your bid of $${choice.cash} is more than the $${player.cash} in your hand (cash on a bid tile comes from your hand, pg. 12)`;
    }
    return null;
  }
  const count = tileContainerCount(choice.containers);
  if (count < min) {
    return `bid at least ${min} container(s) on ${where}: ${raise}; you bid ${count}`;
  }
  return checkContainerSource(player, choice.containers);
}

/** Puts `containers` back into their origin lots and removes their reserve tokens. */
function returnToDistricts(player: PlayerState, containers: TileContainers): void {
  const add = (lots: ColorCounts[], tokens: number[], back: readonly ColorCounts[]): void => {
    back.forEach((lot, i) => {
      const target = lots[i];
      if (!target) throw new Error(`no lot ${i} to return containers to`);
      for (const color of COLORS) target[color] += lot[color];
      tokens[i] = (tokens[i] ?? 0) - sumCounts(lot);
    });
  };
  add(player.factoryLots, player.reserveTokens.factory, containers.factory);
  add(player.harborLots, player.reserveTokens.harbor, containers.harbor);
}

/** Moves `containers` from the player's districts to the tile, leaving reserve tokens (pg. 13). */
function placeOnTile(player: PlayerState, containers: TileContainers): void {
  removeFromLots(player.factoryLots, containers.factory);
  removeFromLots(player.harborLots, containers.harbor);
  containers.factory.forEach((lot, i) => {
    player.reserveTokens.factory[i] = (player.reserveTokens.factory[i] ?? 0) + sumCounts(lot);
  });
  containers.harbor.forEach((lot, i) => {
    player.reserveTokens.harbor[i] = (player.reserveTokens.harbor[i] ?? 0) + sumCounts(lot);
  });
}

/** Gives a bid back to its bidder: cash to hand, containers to their origin lots (pg. 12-13). */
function returnBid(draft: GameState, auction: BankAuction): void {
  const holder = playerAt(draft, auction.holder);
  if (auction.lotKind === "container") holder.cash += auction.cash;
  else returnToDistricts(holder, auction.containers);
}

/** The auction a legal Call Bank leaves on the lot: the bidder's bid on the matching tile. */
function bidOf(id: PlayerId, choice: CallBankChoice): BankAuction {
  return choice.lotKind === "container"
    ? { lotKind: "container", lot: choice.lot, holder: id, cash: choice.cash }
    : { lotKind: "cash", lot: choice.lot, holder: id, containers: cloneJson(choice.containers) };
}

/**
 * Applies a legal Call Bank (the loans in the choice are already taken). Returns the events and,
 * when a container bid was outbid, the returned containers, for the caller to open the outbid
 * player's `returnPlacement` decision.
 */
export function applyCallBank(
  draft: GameState,
  id: PlayerId,
  choice: CallBankChoice,
): { events: GameEventBody[]; returned: { player: PlayerId; containers: TileContainers } | null } {
  const bidder = playerAt(draft, id);
  const auction = bidOf(id, choice);
  const previous = auctionOn(draft, choice.lotKind, choice.lot);
  draft.turn.calledBank = true;
  if (previous) returnBid(draft, previous);
  if (auction.lotKind === "container") bidder.cash -= auction.cash;
  else placeOnTile(bidder, auction.containers);
  if (!previous) {
    draft.bank.auctionTokens -= 1;
    draft.bank.auctions.push(auction);
    return {
      events: [{ type: "auctionStarted", player: id, auction: cloneJson(auction) }],
      returned: null,
    };
  }
  const index = draft.bank.auctions.indexOf(previous);
  draft.bank.auctions[index] = auction;
  const events: GameEventBody[] = [
    { type: "outbid", player: id, auction: cloneJson(auction), previous: cloneJson(previous) },
  ];
  const returned =
    previous.lotKind === "cash"
      ? { player: previous.holder, containers: previous.containers }
      : null;
  return { events, returned };
}

/** Containers the player could bid: everything in its factory and harbor districts (pg. 12). */
export function biddableContainers(player: PlayerState): number {
  return sumLots(player.factoryLots) + sumLots(player.harborLots);
}
