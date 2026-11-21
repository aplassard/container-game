// Delivery auctions (pg. 15-16): opened by sailing to Container Island with cargo (pg. 11, 15;
// R-RULE-4, R-RULE-27), run as decisions (R-AUC-1..8), and settled by the seller's decision.
//
//   bidding         one sealed `deliveryBid` per opponent, all open at once (R-RULE-28, R-PROTO-7),
//                   and the round's `roundClose`; each accepted amount moves from hand into
//                   escrow at once (R-AUC-1).
//   reveal          when the round's `roundClose` is resolved, at the round's fixed close time,
//                   never earlier, even with every bid in (R-AUC-7, owner decision 2026-11-18;
//                   R-AUC-8): a single highest bid goes to the seller decision; a tie for highest
//                   (all $0 included, R-RULE-5a) opens the one runoff among exactly the tied
//                   bidders (pg. 16, R-RULE-5c).
//   runoff          one sealed `runoffBid` per tied bidder, escrowed on acceptance, and the
//                   runoff's own `roundClose`; at its close the runoff is revealed and the highest
//                   totals are the finalists.
//   sellerDecision  accept (naming the winner when finalists are still tied, pg. 16) or buy out.
//   settlement      accept: the winner's escrow (its total) to the seller plus an equal subsidy
//                   from the supply, the cargo to the winner's scoring area (pg. 15-16,
//                   R-RULE-5j); buyout: the seller pays the winning total into the Bank cash lots
//                   (pg. 14, 16; R-BANK-1) and keeps the cargo. Every other escrow goes back to
//                   its bidder's hand (R-AUC-1). The seller's turn then ends at once (R-RULE-6).
//
// Bids are sealed, and so is who has bid (R-AUC-7, owner decisions 2026-11-18): every event of a
// bid or runoff bid is private to the bidder (`decisionResolved`, `bidPlaced` /
// `runoffBidPlaced`, `bidEscrowed`), except the loans taken with it: those are public at once,
// like every loan card (pg. 16, R-RULE-13, owner decision 2026-11-18). A round closes at a fixed
// time, not on its last bid, so not even a bidder learns from the close whether the others had
// bid. Amounts become public only in the reveal events, emitted when the round closes.
//
// Games saved before the fixed close (`GameState.closeOnLastBid`, set by the server's replay) open
// auctions without `roundClose`; their rounds close in the resolution of their last bid.
//
// Every function here works on a draft the caller owns, except the read-only checks, which the
// move helpers in legal.ts share with validate and resolve.

import { payCashToBank } from "./bank.js";
import { nextPlayer, playerAt } from "./board.js";
import { emptyCounts, sumCounts } from "./counts.js";
import { afterLoans, checkTakeLoans, loansAvailable, takeLoans } from "./loans.js";
import { addCounts, cloneJson } from "./lots.js";
import { LOAN_AMOUNT } from "./rules.js";
import type {
  DeliveryAuctionState,
  DeliveryBidChoice,
  DeliveryBidDecision,
  DeliveryBidder,
  GameEvent,
  GameEventBody,
  GameState,
  PlayerId,
  PlayerState,
  RoundCloseDecision,
  RunoffBidChoice,
  RunoffBidDecision,
  SellerChoice,
  SellerDecision,
} from "./types.js";

function publicEvent(body: GameEventBody): GameEvent {
  return { ...body, visibility: { to: "all" } };
}

function privateEvent(body: GameEventBody, player: PlayerId): GameEvent {
  return { ...body, visibility: { to: "player", player } };
}

/** The other players in turn order after `seller` (pg. 6 clockwise). */
export function turnOrderAfter(state: GameState, seller: PlayerId): PlayerId[] {
  const order: PlayerId[] = [];
  for (let p = nextPlayer(state, seller); p !== seller; p = nextPlayer(state, p)) order.push(p);
  return order;
}

/** `ids` sorted into turn order after `seller`. */
function inTurnOrder(state: GameState, seller: PlayerId, ids: readonly PlayerId[]): PlayerId[] {
  return turnOrderAfter(state, seller).filter((p) => ids.includes(p));
}

export function deliveryOf(state: GameState): DeliveryAuctionState {
  if (!state.delivery) throw new Error("no delivery auction is in progress");
  return state.delivery;
}

function bidderOf(delivery: DeliveryAuctionState, player: PlayerId): DeliveryBidder {
  const bidder = delivery.bidders.find((b) => b.player === player);
  if (!bidder) throw new Error(`player ${player} is not a bidder in this delivery auction`);
  return bidder;
}

/** A bidder's total: initial bid plus runoff bid (pg. 16). */
export function totalOf(bidder: DeliveryBidder): number {
  return (bidder.bid ?? 0) + (bidder.runoffBid ?? 0);
}

/** The bidders with the highest `value`, in the bidders' (turn) order. */
function top(bidders: readonly DeliveryBidder[], value: (b: DeliveryBidder) => number): PlayerId[] {
  const best = Math.max(...bidders.map(value));
  return bidders.filter((b) => value(b) === best).map((b) => b.player);
}

/** The winning total, once the finalists are known: what accepting earns and buying out costs. */
export function winningTotal(delivery: DeliveryAuctionState): number {
  const [first] = delivery.finalists;
  if (first === undefined) throw new Error("the finalists are not known yet");
  return totalOf(bidderOf(delivery, first));
}

// --- the shared rules ----------------------------------------------------------------------------

/**
 * The most `player` may bid or add now: cash in hand plus every loan still available (pg. 15
 * "cash from their hand", pg. 16 loans even during delivery auctions; R-AUC-6). Cash on a Bank
 * bid tile is not in hand, so it never counts (pg. 12, R-RULE-5i).
 */
export function maxSealedAmount(player: PlayerState): number {
  return player.cash + loansAvailable(player) * LOAN_AMOUNT;
}

/**
 * Why `player` may not commit `amount` (an initial or runoff bid) after taking `loans` loans in
 * the same choice, or null: the loan limit first, then the hand after the loans (R-AUC-1, R-AUC-6,
 * R-RULE-5g). A runoff bid is checked against what is left in the hand after the initial bid's
 * escrow (R-AUC-1).
 */
export function checkSealedAmount(
  state: GameState,
  player: PlayerState,
  amount: number,
  loans: number,
  what: "bid" | "runoff bid",
): string | null {
  const loanProblem = checkTakeLoans(player, loans);
  if (loanProblem) return `loans: ${loanProblem}`;
  const cash = afterLoans(player, loans).cash;
  if (amount <= cash) return null;
  // The reason states the submitter's cash in hand, which is secret (R-RULE-13): the server
  // checks ownership before legality (R-PROTO-2, specs/README.md obligation 2), so only the
  // owner of the decision ever sees it.
  const fromLoans =
    loans > 0
      ? ` (including the $${loans * LOAN_AMOUNT} from the ${loans} loan(s) in this choice)`
      : "";
  const onTile = state.bank.auctions.some(
    (a) => a.lotKind === "container" && a.holder === player.id,
  )
    ? "; the cash on your Bank bid tile cannot be used (pg. 12)"
    : "";
  const loansHint =
    loansAvailable(player) > loans ? `; you may add loans to this choice (pg. 16)` : "";
  return `your ${what} of $${amount} is more than the $${cash} in your hand${fromLoans}${onTile}${loansHint}`;
}

/**
 * Why the seller may not accept naming `winner`, or null: with finalists still tied after the
 * runoff the seller must name one of them (pg. 16 "the player delivering containers chooses");
 * a named winner must be a finalist.
 */
export function checkAcceptWinner(
  delivery: DeliveryAuctionState,
  winner: PlayerId | undefined,
): string | null {
  const { finalists } = delivery;
  if (winner === undefined) {
    if (finalists.length <= 1) return null;
    return `players ${finalists.join(", ")} are still tied at $${winningTotal(delivery)} after the runoff: name the winner with "winner" (pg. 16)`;
  }
  if (finalists.includes(winner)) return null;
  return `player ${winner} did not make the highest bid: the winner must be ${finalists.length > 1 ? "one of players " : "player "}${finalists.join(", ")} (pg. 15-16)`;
}

/**
 * Why the seller may not buy out after taking `loans` loans in the same choice, or null: the
 * buyout costs the winning total (pg. 16, R-RULE-5d/5j) and is legal only if the hand after the
 * loans covers it (R-AUC-5, R-RULE-5f).
 */
export function checkBuyout(
  delivery: DeliveryAuctionState,
  seller: PlayerState,
  loans: number,
): string | null {
  const loanProblem = checkTakeLoans(seller, loans);
  if (loanProblem) return `loans: ${loanProblem}`;
  const price = winningTotal(delivery);
  const cash = afterLoans(seller, loans).cash;
  if (price <= cash) return null;
  // Contains the seller's secret cash: only the owner sees it (R-PROTO-2, obligation 2).
  const fromLoans =
    loans > 0
      ? ` (including the $${loans * LOAN_AMOUNT} from the ${loans} loan(s) in this choice)`
      : "";
  return `buying out costs the winning bid of $${price} and you have $${cash} in your hand${fromLoans} (pg. 16, R-AUC-5)`;
}

/**
 * Why the auction is not in `phase`, or null. Unreachable for an open decision in a valid state
 * (checkInvariants ties the open decisions to the phase); kept so a check never throws.
 */
function phaseProblem(
  state: GameState,
  phase: DeliveryAuctionState["phase"],
  what: string,
): string | null {
  const delivery = state.delivery;
  if (!delivery) return "no delivery auction is in progress";
  return delivery.phase === phase ? null : `the delivery auction is not taking ${what} now`;
}

export function checkDeliveryBid(
  state: GameState,
  decision: DeliveryBidDecision,
  choice: DeliveryBidChoice,
): string | null {
  const problem = phaseProblem(state, "bidding", "bids");
  if (problem) return problem;
  const player = playerAt(state, decision.player);
  return checkSealedAmount(state, player, choice.amount, choice.loans ?? 0, "bid");
}

export function checkRunoffBid(
  state: GameState,
  decision: RunoffBidDecision,
  choice: RunoffBidChoice,
): string | null {
  const problem = phaseProblem(state, "runoff", "runoff bids");
  if (problem) return problem;
  const player = playerAt(state, decision.player);
  return checkSealedAmount(state, player, choice.amount, choice.loans ?? 0, "runoff bid");
}

export function checkSellerChoice(
  state: GameState,
  decision: SellerDecision,
  choice: SellerChoice,
): string | null {
  const problem = phaseProblem(state, "sellerDecision", "the seller's decision");
  if (problem) return problem;
  const delivery = deliveryOf(state);
  const seller = playerAt(state, decision.player);
  if (choice.action === "buyout") return checkBuyout(delivery, seller, choice.loans ?? 0);
  // Loans may come with an accept too (R-AUC-6): the same loan-limit check as everywhere.
  const loanProblem = checkTakeLoans(seller, choice.loans ?? 0);
  if (loanProblem) return `loans: ${loanProblem}`;
  return checkAcceptWinner(delivery, choice.winner);
}

// --- timeout defaults (R-AUC-2..4) ---------------------------------------------------------------

/** A missed bid is $0 with no loan (R-AUC-2). */
export function defaultDeliveryBid(): DeliveryBidChoice {
  return { kind: "deliveryBid", amount: 0 };
}

/** A missed runoff bid adds $0 with no loan (R-AUC-3). */
export function defaultRunoffBid(): RunoffBidChoice {
  return { kind: "runoffBid", amount: 0 };
}

/**
 * A missed seller decision accepts; a tie that survived the runoff goes to the tied bidder
 * earliest in turn order after the seller (R-AUC-4). No loan.
 */
export function defaultSellerChoice(state: GameState): SellerChoice {
  const delivery = deliveryOf(state);
  if (delivery.finalists.length <= 1) return { kind: "seller", action: "accept" };
  const [winner] = inTurnOrder(state, delivery.seller, delivery.finalists);
  if (winner === undefined) throw new Error("no finalist");
  return { kind: "seller", action: "accept", winner };
}

// --- opening, bids and phase changes -------------------------------------------------------------

function openDecision(
  draft: GameState,
  kind: "deliveryBid" | "runoffBid" | "sellerDecision" | "roundClose",
  player: PlayerId,
): Extract<GameEventBody, { type: "decisionOpened" }> {
  const decision = { id: draft.nextDecisionId, kind, player };
  draft.nextDecisionId += 1;
  draft.openDecisions.push(decision);
  return { type: "decisionOpened", decision: cloneJson(decision) };
}

/**
 * Opens the fixed close of the sealed round just opened (R-AUC-7, owner decision 2026-11-18):
 * after the round's bid decisions, so its id is higher and the server resolves it after the
 * round's missed bids, which share its deadline. None in an auction opened under
 * `closeOnLastBid` (games saved before that decision), whose rounds close on their last bid.
 */
function openRoundClose(
  draft: GameState,
  delivery: DeliveryAuctionState,
  legacy: boolean,
): GameEventBody[] {
  if (legacy) return [];
  const opened = openDecision(draft, "roundClose", delivery.seller);
  delivery.closeDecision = opened.decision.id;
  return [opened];
}

/**
 * The seller's ship has arrived at Container Island: the auction of all its cargo begins at once
 * (pg. 15 "you must immediately auction off the containers it is carrying", R-RULE-27). Every
 * opponent gets a sealed bid decision, issued in turn order after the seller (R-RULE-28); the
 * seller has nothing to decide until the bidding closes (R-PROTO-7): it owns only the round's
 * `roundClose`, which no one submits. All events are public.
 */
export function openDeliveryAuction(draft: GameState, seller: PlayerId): GameEventBody[] {
  const cargo = playerAt(draft, seller).ship.cargo;
  if (sumCounts(cargo) === 0) throw new Error("a delivery auction needs cargo (R-RULE-4)");
  const bidders = turnOrderAfter(draft, seller);
  const opened = bidders.map((p) => openDecision(draft, "deliveryBid", p));
  const delivery: DeliveryAuctionState = {
    seller,
    phase: "bidding",
    bidders: opened.map(({ decision }) => ({
      player: decision.player,
      bidDecision: decision.id,
      bid: null,
      bidLoans: 0,
      runoffDecision: null,
      runoffBid: null,
      runoffLoans: 0,
      escrow: 0,
    })),
    runoffBidders: [],
    finalists: [],
    closeDecision: null,
  };
  draft.delivery = delivery;
  const close = openRoundClose(draft, delivery, draft.closeOnLastBid === true);
  return [
    { type: "deliveryStarted", seller, cargo: cloneJson(cargo), bidders },
    ...opened,
    ...close,
  ];
}

/**
 * Applies one accepted sealed amount: loans first, then the amount from hand into escrow
 * (R-AUC-1). The loans are public at once (`loanTaken`, R-RULE-13; owner decision 2026-11-18),
 * even though a loan taken now suggests that the player is bidding. Every other event is private
 * to the bidder: until the round closes the other seats learn neither the amount nor whether the
 * player has bid (R-AUC-7). The loans are also recorded on the bidder, for the reveal event.
 */
function escrowSealed(
  draft: GameState,
  playerId: PlayerId,
  amount: number,
  loans: number,
  round: "initial" | "runoff",
): GameEvent[] {
  const own = (body: GameEventBody): GameEvent => privateEvent(body, playerId);
  const events = takeLoans(draft, playerId, loans, false).map(publicEvent);
  const player = playerAt(draft, playerId);
  const bidder = bidderOf(deliveryOf(draft), playerId);
  if (amount > player.cash) throw new Error(`player ${playerId} cannot cover a $${amount} bid`);
  player.cash -= amount;
  bidder.escrow += amount;
  if (round === "initial") {
    bidder.bid = amount;
    bidder.bidLoans = loans;
  } else {
    bidder.runoffBid = amount;
    bidder.runoffLoans = loans;
  }
  events.push(
    own(
      round === "initial"
        ? { type: "bidPlaced", player: playerId }
        : { type: "runoffBidPlaced", player: playerId },
    ),
    own({ type: "bidEscrowed", player: playerId, round, amount }),
  );
  return events;
}

function stillOpen(state: GameState, kind: "deliveryBid" | "runoffBid"): boolean {
  return state.openDecisions.some((d) => d.kind === kind);
}

/** Moves to the seller decision with the bidders of the highest total as finalists. */
function openSellerDecision(draft: GameState, delivery: DeliveryAuctionState): GameEventBody {
  delivery.phase = "sellerDecision";
  delivery.finalists = top(delivery.bidders, totalOf);
  return openDecision(draft, "sellerDecision", delivery.seller);
}

/**
 * Applies a resolved `deliveryBid`: the amount is escrowed, privately. The round stays open until
 * its `roundClose` is resolved, even once every bid is in, so that no seat, the bidders included,
 * can tell from the close who had bid (R-AUC-7, owner decision 2026-11-18). Only in an auction
 * opened under `closeOnLastBid` does the last bid close the round.
 */
export function applyDeliveryBid(
  draft: GameState,
  decision: DeliveryBidDecision,
  choice: DeliveryBidChoice,
): GameEvent[] {
  const events = escrowSealed(draft, decision.player, choice.amount, choice.loans ?? 0, "initial");
  if (stillOpen(draft, "deliveryBid") || deliveryOf(draft).closeDecision !== null) return events;
  return [...events, ...closeBids(draft, true)];
}

/**
 * Applies a resolved `runoffBid`: the amount is escrowed, privately; the runoff closes with its
 * `roundClose` (under `closeOnLastBid`, with its last bid). There is never a second runoff
 * (R-RULE-5c).
 */
export function applyRunoffBid(
  draft: GameState,
  decision: RunoffBidDecision,
  choice: RunoffBidChoice,
): GameEvent[] {
  const events = escrowSealed(draft, decision.player, choice.amount, choice.loans ?? 0, "runoff");
  if (stillOpen(draft, "runoffBid") || deliveryOf(draft).closeDecision !== null) return events;
  return [...events, ...closeRunoff(draft)];
}

/**
 * Why `decision` may not close its sealed round now, or null: every bid of the round must be
 * resolved first. The server resolves the close at the round's close time right after the
 * round's missed bids, which share that deadline, so this only matters while a missed bid's
 * failed timeout waits for its retry.
 */
export function checkRoundClose(state: GameState, decision: RoundCloseDecision): string | null {
  const delivery = state.delivery;
  if (!delivery || delivery.closeDecision !== decision.id) {
    return `decision ${decision.id} does not close the open sealed round`;
  }
  const kind = delivery.phase === "runoff" ? "runoffBid" : "deliveryBid";
  return stillOpen(state, kind) ? "a bid of this round is still open" : null;
}

/**
 * The fixed close of a sealed round (R-AUC-7, owner decision 2026-11-18): reveals the round and
 * opens the next phase, in the same resolution (R-AUC-8).
 */
export function applyRoundClose(draft: GameState): GameEvent[] {
  const delivery = deliveryOf(draft);
  delivery.closeDecision = null;
  return delivery.phase === "runoff" ? closeRunoff(draft) : closeBids(draft, false);
}

/**
 * Closes the bidding round: reveals every bid and opens the next phase: the runoff among the
 * bidders tied for the highest bid (with its own `roundClose`, unless the auction is `legacy`,
 * opened under `closeOnLastBid`), or the seller decision.
 */
function closeBids(draft: GameState, legacy: boolean): GameEvent[] {
  const delivery = deliveryOf(draft);
  const bids = delivery.bidders.map((b) => ({
    player: b.player,
    amount: b.bid ?? 0,
    loans: b.bidLoans,
  }));
  const events: GameEventBody[] = [{ type: "bidsRevealed", seller: delivery.seller, bids }];
  const tied = top(delivery.bidders, (b) => b.bid ?? 0);
  if (tied.length < 2) {
    events.push(openSellerDecision(draft, delivery));
    return events.map(publicEvent);
  }
  // A tie for the highest bid, $0 included: the one runoff (pg. 16, R-RULE-5a, R-RULE-5c).
  delivery.phase = "runoff";
  delivery.runoffBidders = tied;
  events.push({ type: "runoffStarted", seller: delivery.seller, players: [...tied] });
  for (const p of tied) {
    const opened = openDecision(draft, "runoffBid", p);
    bidderOf(delivery, p).runoffDecision = opened.decision.id;
    events.push(opened);
  }
  events.push(...openRoundClose(draft, delivery, legacy));
  return events.map(publicEvent);
}

/** Closes the runoff: reveals it and opens the seller decision (R-AUC-8). */
function closeRunoff(draft: GameState): GameEvent[] {
  const delivery = deliveryOf(draft);
  const bids = delivery.runoffBidders.map((p) => {
    const b = bidderOf(delivery, p);
    return { player: p, amount: b.runoffBid ?? 0, loans: b.runoffLoans, total: totalOf(b) };
  });
  return [
    publicEvent({ type: "runoffRevealed", seller: delivery.seller, bids }),
    publicEvent(openSellerDecision(draft, delivery)),
  ];
}

// --- settlement ----------------------------------------------------------------------------------

/**
 * Settles the auction with the seller's choice (pg. 15-16) and closes it. The caller ends the
 * seller's turn right after (R-RULE-6). All events are public: every amount was revealed.
 */
export function applySellerChoice(
  draft: GameState,
  decision: SellerDecision,
  choice: SellerChoice,
): GameEvent[] {
  const delivery = deliveryOf(draft);
  const seller = playerAt(draft, decision.player);
  const containers = cloneJson(seller.ship.cargo);
  const price = winningTotal(delivery);
  // Loans first, with either action (R-AUC-6, R-RULE-5f): loan cards are public (R-RULE-13).
  const events: GameEventBody[] = takeLoans(draft, seller.id, choice.loans ?? 0, false);
  let winner: PlayerId | null = null;
  let event: GameEventBody;
  if (choice.action === "accept") {
    const [first] = inTurnOrder(draft, delivery.seller, delivery.finalists);
    winner = choice.winner ?? first ?? null;
    if (winner === null) throw new Error("no winner");
    const won = bidderOf(delivery, winner);
    // The winner pays its total from escrow; the government pays an equal subsidy from the
    // supply (pg. 16 "you earn double the amount the highest bidder pays", R-RULE-5j).
    seller.cash += won.escrow + price;
    draft.supply.cash -= price;
    won.escrow = 0;
    const scoring = playerAt(draft, winner);
    scoring.scoringArea = addCounts(scoring.scoringArea, containers);
    event = {
      type: "deliverySettled",
      action: "accept",
      seller: seller.id,
      winner,
      price,
      subsidy: price,
      containers,
      to: winner,
      refunds: [],
    };
  } else {
    // The winning total into the Bank cash lots from lot I, skipping lots under auction
    // (pg. 14, 16; R-BANK-1). A $0 buyout pays nothing (R-RULE-5e).
    if (price > seller.cash) throw new Error("the seller cannot pay the buyout");
    seller.cash -= price;
    const paid = payCashToBank(draft.bank, price);
    seller.scoringArea = addCounts(seller.scoringArea, containers);
    event = {
      type: "deliverySettled",
      action: "buyout",
      seller: seller.id,
      price,
      paid,
      containers,
      to: seller.id,
      refunds: [],
    };
  }
  // Every other escrow returns to its bidder's hand (pg. 15-16, R-AUC-1).
  for (const b of delivery.bidders) {
    if (b.escrow === 0) continue;
    event.refunds.push({ player: b.player, amount: b.escrow });
    playerAt(draft, b.player).cash += b.escrow;
    b.escrow = 0;
  }
  seller.ship.cargo = emptyCounts();
  // The ship stays at Container Island; it leaves by a later Sail to the ocean (pg. 11, option A:
  // "If your ship is at any island or harbor, move it to the ocean").
  draft.delivery = null;
  events.push(event);
  return events.map(publicEvent);
}
