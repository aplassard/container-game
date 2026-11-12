// Bank auctions after the bid (pg. 13-15, 18): the outbid return's re-placement, winning at the
// holder's turn start, and the game-end resolution. Every function works on a draft the caller
// owns and returns the events' bodies; turn.ts and decisions.ts sequence them.
//
// Winning (pg. 14 "Winning a Bank Auction", steps 1-3, in this order):
//   1. Pay Bank: the bid on the tile is paid into the Bank lots of its own kind (a cash bid into
//      the cash lots, a container bid into the container lots, R-RULE-8i), one unit at a time
//      from lot I, skipping every lot of that kind holding an auction token (pg. 14 a-c,
//      R-BANK-1). The won auction's token is still on its lot while paying: it is returned only
//      in step 3. (It never matters for the won lot itself, which is of the other kind, but with
//      5 players the other active auction's lot is skipped.) With containers of several colours
//      the winner decides which goes into which lot (pg. 15): a `bankPlacement` decision.
//   2. Collect winnings: cash to the hand, containers to the holding area (pg. 14).
//   3. Clean up: the auction token and bid tile go back to the supply, and the winner's reserve
//      tokens are removed (pg. 14).
// At turn start this is step 2, after interest (pg. 6, 15; R-RULE-8e), so winnings never pay this
// turn's interest. It applies to each auction the active player holds (with 5 players at most
// one, R-RULE-8e). At game end every active auction is won at once, in turn order from the active
// player (pg. 18, R-RULE-15, R-BANK-4).

import { payCashToBank, payContainersToBank } from "./bank.js";
import { playerAt } from "./board.js";
import { countsOf, emptyCounts, sumCounts } from "./counts.js";
import { tileContainerCount } from "./invariants.js";
import { cloneJson, countsEqual, describeCounts, lotTotals } from "./lots.js";
import { COLORS } from "./rules.js";
import type {
  BankAuction,
  BankPlacementChoice,
  BankPlacementDecision,
  Color,
  ColorCounts,
  GameEventBody,
  GameState,
  PlayerId,
  ReturnPlacementChoice,
  ReturnPlacementDecision,
  TileContainers,
} from "./types.js";

// --- the outbid return (pg. 13, R-RULE-8f, R-RULE-33, R-PROTO-8) -------------------------------

/**
 * Whether the outbid player has a real choice: more than one possible outcome, where an outcome
 * is the arrangement of their districts after the re-placement (R-PROTO-8). Each returned
 * container may go to any lot of its origin district, and every district has at least 4 lots, so
 * as soon as one container came back there are several outcomes. A container bid is at least 1
 * container (R-RULE-8a), so an outbid on the container bid tile always opens the decision.
 */
export function returnPlacementHasChoice(returned: TileContainers): boolean {
  return tileContainerCount(returned) > 0;
}

/**
 * Opens the outbid player's `returnPlacement` decision, after the containers are already back in
 * their origin lots (R-PROTO-7: the active player's next turn decision waits for it).
 */
export function openReturnPlacement(
  draft: GameState,
  player: PlayerId,
  returned: TileContainers,
): GameEventBody[] {
  if (!returnPlacementHasChoice(returned)) return [];
  const decision: ReturnPlacementDecision = {
    id: draft.nextDecisionId,
    kind: "returnPlacement",
    player,
    returned: cloneJson(returned),
  };
  draft.nextDecisionId += 1;
  draft.openDecisions.push(decision);
  return [{ type: "decisionOpened", decision: cloneJson(decision) }];
}

/**
 * Why `choice` is not a legal re-placement, or null: per district, exactly the returned
 * containers (by colour), in any lots of that district (pg. 13). Containers that were not on the
 * tile stay where they are: this is not a Reprice (R-RULE-8f, R-RULE-33).
 */
export function checkReturnPlacement(
  decision: ReturnPlacementDecision,
  choice: ReturnPlacementChoice,
): string | null {
  for (const district of ["factory", "harbor"] as const) {
    const expected = lotTotals(decision.returned[district]);
    const got = lotTotals(choice.placement[district]);
    if (!countsEqual(expected, got)) {
      return `placement.${district} must hold exactly the containers returned to your ${district} district (${describeCounts(expected)}), got ${describeCounts(got)} (pg. 13)`;
    }
  }
  return null;
}

/** Moves the returned containers from their origin lots to the chosen lots. */
export function applyReturnPlacement(
  draft: GameState,
  decision: ReturnPlacementDecision,
  choice: ReturnPlacementChoice,
): GameEventBody[] {
  const player = playerAt(draft, decision.player);
  const move = (
    lots: ColorCounts[],
    from: readonly ColorCounts[],
    to: readonly ColorCounts[],
  ): void => {
    lots.forEach((lot, i) => {
      for (const color of COLORS) {
        lot[color] += (to[i]?.[color] ?? 0) - (from[i]?.[color] ?? 0);
        if (lot[color] < 0) throw new Error("re-placing a container that is not there");
      }
    });
  };
  move(player.factoryLots, decision.returned.factory, choice.placement.factory);
  move(player.harborLots, decision.returned.harbor, choice.placement.harbor);
  return [
    { type: "returnPlaced", player: decision.player, placement: cloneJson(choice.placement) },
  ];
}

/** The timeout default: every container stays in the lot it came from (R-PROTO-8, R-RULE-29). */
export function defaultReturnPlacement(decision: ReturnPlacementDecision): ReturnPlacementChoice {
  return { kind: "returnPlacement", placement: cloneJson(decision.returned) };
}

// --- winning (pg. 14-15) ------------------------------------------------------------------------

/** The colours of the containers on a container bid tile. */
export function tileColors(containers: TileContainers): Color[] {
  const totals = lotTotals([...containers.factory, ...containers.harbor]);
  return COLORS.flatMap((color) => Array.from({ length: totals[color] }, () => color));
}

/**
 * Whether paying a container bid into the Bank gives the winner a real choice (R-PROTO-8): an
 * outcome is the colours each container lot receives. With at least 2 containers they reach at
 * least 2 lots (2 or 3 lots are open, R-BANK-1); then two colours in different lots can be
 * swapped for a different outcome exactly when there are at least 2 distinct colours. With 1
 * container, or containers of a single colour, there is one outcome.
 */
export function bankPlacementHasChoice(containers: TileContainers): boolean {
  const colors = tileColors(containers);
  return colors.length >= 2 && new Set(colors).size >= 2;
}

/** The timeout default: pay in the fixed colour order (R-PROTO-8, R-RULE-29). */
export function defaultBankPlacement(state: GameState, player: PlayerId): BankPlacementChoice {
  return {
    kind: "bankPlacement",
    paymentOrder: tileColors(containerTileOf(state, player).containers),
  };
}

type CashLotAuction = Extract<BankAuction, { lotKind: "cash" }>;

/** The container bid tile `player` holds (the one a `bankPlacement` decision pays). */
export function containerTileOf(state: GameState, player: PlayerId): CashLotAuction {
  const auction = state.bank.auctions.find(
    (a): a is CashLotAuction => a.lotKind === "cash" && a.holder === player,
  );
  if (!auction) throw new Error(`player ${player} holds no container bid tile`);
  return auction;
}

/** Why `choice` is not a legal payment order for the holder's container bid, or null. */
export function checkBankPlacement(
  state: GameState,
  decision: BankPlacementDecision,
  choice: BankPlacementChoice,
): string | null {
  const colors = tileColors(containerTileOf(state, decision.player).containers);
  if (!countsEqual(countsOf(colors), countsOf(choice.paymentOrder))) {
    return `paymentOrder must list the colours of the containers on your bid tile once each (${colors.join(", ")}), got [${choice.paymentOrder.join(", ")}]`;
  }
  return null;
}

/**
 * Wins `auction` for its holder: pay the Bank, collect, clean up (pg. 14 steps 1-3, in that
 * order). `paymentOrder` orders a container bid's colours (pg. 15). At turn start the turn records
 * the win: no Call Bank in it (pg. 12).
 */
export function winAuction(
  draft: GameState,
  auction: BankAuction,
  paymentOrder: readonly Color[],
  atGameEnd: boolean,
): GameEventBody[] {
  const winner = playerAt(draft, auction.holder);
  const { bank } = draft;
  let event: GameEventBody;
  if (auction.lotKind === "container") {
    // 1. Pay: the cash on the tile into the cash lots, the auction's token still on its lot.
    const paid = payCashToBank(bank, auction.cash);
    // 2. Collect: the container lot's containers to the holding area (R-RULE-9).
    const won = cloneJson(bank.containerLots[auction.lot]);
    for (const color of COLORS) winner.holdingArea[color] += won[color];
    bank.containerLots[auction.lot] = emptyCounts();
    event = {
      type: "auctionWon",
      player: winner.id,
      lotKind: "container",
      lot: auction.lot,
      bid: auction.cash,
      paid,
      won,
      atGameEnd,
    };
  } else {
    // 1. Pay: the containers on the tile into the container lots, in the winner's order.
    const paid = payContainersToBank(bank, paymentOrder);
    // 2. Collect: the cash lot's cash to the hand.
    const won = bank.cashLots[auction.lot];
    winner.cash += won;
    bank.cashLots[auction.lot] = 0;
    // 3. (part) Clean up the reserve tokens: they marked exactly these containers.
    for (const [district, lots] of [
      ["factory", auction.containers.factory],
      ["harbor", auction.containers.harbor],
    ] as const) {
      const tokens = winner.reserveTokens[district];
      lots.forEach((lot, i) => {
        tokens[i] = (tokens[i] ?? 0) - sumCounts(lot);
      });
    }
    event = {
      type: "auctionWon",
      player: winner.id,
      lotKind: "cash",
      lot: auction.lot,
      bid: cloneJson(auction.containers),
      paid,
      won,
      atGameEnd,
    };
  }
  // 3. Clean up: the token and the bid tile go back to the supply.
  bank.auctions = bank.auctions.filter((a) => a !== auction);
  bank.auctionTokens += 1;
  if (!atGameEnd) draft.turn.wonBankAuction = true;
  return [event];
}

/**
 * Wins `auction` now if paying it needs no choice; otherwise opens its holder's `bankPlacement`
 * decision and leaves the auction in place until it is resolved. Returns whether it was won.
 */
function winOrAsk(
  draft: GameState,
  auction: BankAuction,
  atGameEnd: boolean,
  events: GameEventBody[],
): boolean {
  if (auction.lotKind === "cash" && bankPlacementHasChoice(auction.containers)) {
    const decision: BankPlacementDecision = {
      id: draft.nextDecisionId,
      kind: "bankPlacement",
      player: auction.holder,
    };
    draft.nextDecisionId += 1;
    draft.openDecisions.push(decision);
    events.push({ type: "decisionOpened", decision: cloneJson(decision) });
    return false;
  }
  const order = auction.lotKind === "cash" ? tileColors(auction.containers) : [];
  events.push(...winAuction(draft, auction, order, atGameEnd));
  return true;
}

/**
 * Turn step 2 (pg. 6, 14; R-RULE-8e, R-RULE-34): the active player wins each auction whose bid
 * tile they hold. Stops at a `bankPlacement` decision; resolving it applies that win and runs
 * this step again for any other tile (none can exist, R-RULE-8e).
 */
export function winBankAuctions(draft: GameState): GameEventBody[] {
  const events: GameEventBody[] = [];
  const holder = draft.turn.activePlayer;
  for (const auction of draft.bank.auctions.filter((a) => a.holder === holder)) {
    if (!winOrAsk(draft, auction, false, events)) break;
  }
  return events;
}

/**
 * The game-end resolution (pg. 18, R-RULE-15): every active auction is won by its holder, one at
 * a time in turn order starting with the active player (R-BANK-4); each payment skips the lots
 * still holding a token. Stops at a `bankPlacement` decision; resolving it applies that win and
 * runs this again. No interest is charged.
 */
export function resolveAuctionsAtEnd(draft: GameState): GameEventBody[] {
  const events: GameEventBody[] = [];
  const n = draft.players.length;
  const seat = (a: BankAuction): number => (a.holder - draft.turn.activePlayer + n) % n;
  const ordered = [...draft.bank.auctions].sort((a, b) => seat(a) - seat(b));
  for (const auction of ordered) {
    if (!winOrAsk(draft, auction, true, events)) break;
  }
  return events;
}

/** Applies a resolved `bankPlacement`: the owner wins their container bid tile's auction. */
export function applyBankPlacement(
  draft: GameState,
  decision: BankPlacementDecision,
  choice: BankPlacementChoice,
): GameEventBody[] {
  const auction = containerTileOf(draft, decision.player);
  return winAuction(draft, auction, choice.paymentOrder, draft.phase === "ending");
}

/** The containers a `bankPlacement` pays, by colour (for legalMoves and prompts). */
export function bankPlacementContainers(state: GameState, player: PlayerId) {
  return countsOf(tileColors(containerTileOf(state, player).containers));
}
