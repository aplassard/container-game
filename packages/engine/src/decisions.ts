// The decision loop: the engine is a pure state machine over decisions (R-PROTO-1). Clients see
// the open decisions, submit a choice for one, and the engine validates it and resolves it into
// a new state plus the events that describe what happened.

import { applyBuild, checkBuild } from "./actions/build.js";
import { applyCallBank, checkCallBank } from "./actions/call-bank.js";
import { applyProduce, checkProduce } from "./actions/produce.js";
import {
  applyBankLoad,
  applyFactoryPurchase,
  applyHarborPurchase,
  checkFactoryPurchase,
  checkHarborPurchase,
  dockedAt,
} from "./actions/purchase.js";
import { applyReprice, checkReprice } from "./actions/reprice.js";
import { applySail, checkSail } from "./actions/sail.js";
import {
  applyBankPlacement,
  applyReturnPlacement,
  checkBankPlacement,
  checkReturnPlacement,
  defaultBankPlacement,
  defaultReturnPlacement,
  openReturnPlacement,
} from "./bank-auctions.js";
import { playerAt } from "./board.js";
import {
  applyDeliveryBid,
  applyRoundClose,
  applyRunoffBid,
  applySellerChoice,
  checkDeliveryBid,
  checkRoundClose,
  checkRunoffBid,
  checkSellerChoice,
  defaultDeliveryBid,
  defaultRunoffBid,
  defaultSellerChoice,
} from "./delivery.js";
import { afterLoans, checkRepayLoans, checkTakeLoans, repayLoans, takeLoans } from "./loans.js";
import { cloneJson } from "./lots.js";
import {
  type Parsed,
  parseBankPlacementChoice,
  parseDeliveryBidChoice,
  parseReturnPlacementChoice,
  parseRoundCloseChoice,
  parseRunoffBidChoice,
  parseSeizureChoice,
  parseSellerChoice,
  parseTurnChoice,
} from "./parse.js";
import { ACTIONS_PER_TURN, LOAN_AMOUNT } from "./rules.js";
import { applySeizure, checkSeizureChoice, defaultSeizure } from "./seizure.js";
import { endGame, endTurn, openTurnDecision, publicEvent, resumeTurnStart } from "./turn.js";
import type {
  BankPlacementChoice,
  BankPlacementDecision,
  Choice,
  ChoiceByDecisionKind,
  Decision,
  DeliveryBidChoice,
  DeliveryBidDecision,
  GameEvent,
  GameEventBody,
  GameState,
  PlayerState,
  ResolvedBy,
  ReturnPlacementChoice,
  ReturnPlacementDecision,
  RoundCloseChoice,
  RoundCloseDecision,
  RunoffBidChoice,
  RunoffBidDecision,
  SeizureChoice,
  SeizureDecision,
  SellerChoice,
  SellerDecision,
  TurnChoice,
  TurnDecision,
} from "./types.js";
import { decisionIdProblem, describe, snapshot } from "./untrusted.js";

export type Validation = { ok: true } | { ok: false; reason: string };

export interface Resolution {
  state: GameState;
  events: GameEvent[];
}

/**
 * `resolve` or `defaultChoice` was given a decision that is not open or a choice that `validate`
 * rejects. `decisionId` is the id only when it was a well-formed one, else null; the message is
 * the (bounded) reason.
 */
export class IllegalMoveError extends Error {
  readonly decisionId: number | null;
  readonly reason: string;

  constructor(decisionId: unknown, reason: string) {
    super(reason);
    this.name = "IllegalMoveError";
    this.decisionId = decisionIdProblem(decisionId) === null ? (decisionId as number) : null;
    this.reason = reason;
  }
}

export function openDecisions(state: GameState): Decision[] {
  return cloneJson(state.openDecisions);
}

/** Choice kinds that resolve decisions other than `turn`. */
const OTHER_CHOICE_KINDS: Record<string, keyof ChoiceByDecisionKind> = {
  deliveryBid: "deliveryBid",
  runoffBid: "runoffBid",
  seller: "sellerDecision",
  roundClose: "roundClose",
  returnPlacement: "returnPlacement",
  seizure: "seizure",
  bankPlacement: "bankPlacement",
};

/** The regular actions: each uses 1 of the turn's 2 actions (pg. 6-7). */
const ACTION_KINDS: readonly TurnChoice["kind"][] = [
  "build",
  "produce",
  "factoryPurchase",
  "harborPurchase",
  "sail",
  "reprice",
  "callBank",
];

/**
 * A checked choice for one open decision. Accepted results carry `kind`, the decision kind, as the
 * single discriminant: switch on it to get the matching decision and choice types. A later
 * decision kind adds one variant here and one case in `resolve`.
 */
export type Checked =
  | { ok: true; kind: "turn"; decision: TurnDecision; choice: TurnChoice }
  | { ok: true; kind: "seizure"; decision: SeizureDecision; choice: SeizureChoice }
  | {
      ok: true;
      kind: "returnPlacement";
      decision: ReturnPlacementDecision;
      choice: ReturnPlacementChoice;
    }
  | {
      ok: true;
      kind: "bankPlacement";
      decision: BankPlacementDecision;
      choice: BankPlacementChoice;
    }
  | { ok: true; kind: "deliveryBid"; decision: DeliveryBidDecision; choice: DeliveryBidChoice }
  | { ok: true; kind: "runoffBid"; decision: RunoffBidDecision; choice: RunoffBidChoice }
  | { ok: true; kind: "sellerDecision"; decision: SellerDecision; choice: SellerChoice }
  | { ok: true; kind: "roundClose"; decision: RoundCloseDecision; choice: RoundCloseChoice }
  | { ok: false; reason: string };

/** The reason `validate` gives when the engine itself fails while checking (a bug, not the player's). */
export const INTERNAL_ERROR = "internal error";

/** The open decision `decisionId` names, or why there is none. Never throws. */
function findOpen(
  state: GameState,
  decisionId: unknown,
): { ok: true; decision: Decision } | { ok: false; reason: string } {
  const problem = decisionIdProblem(decisionId);
  if (problem) return { ok: false, reason: problem };
  const decision = state.openDecisions.find((d) => d.id === decisionId);
  return decision
    ? { ok: true, decision }
    : { ok: false, reason: `decision ${decisionId} is not open` };
}

/**
 * The strict check behind validate and resolve. Never throws for any input, however hostile:
 * the choice is first copied to plain data (snapshot), and everything after works on that copy.
 * An exception from here is an engine bug, which is why the tests use this entry point.
 */
export function checkMove(state: GameState, decisionId: unknown, untrusted: unknown): Checked {
  const found = findOpen(state, decisionId);
  if (!found.ok) return found;
  const { decision } = found;
  const copied = snapshot(untrusted);
  if (!copied.ok) return copied;
  const raw = copied.value;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: "choice must be an object with a kind" };
  }
  const fields = raw as Record<string, unknown>;
  switch (decision.kind) {
    case "turn":
      return checkTurn(state, decision, fields);
    case "seizure":
      return checkSeizure(state, decision, fields);
    case "returnPlacement": {
      const parsed = parseOther(decision, fields, "returnPlacement", parseReturnPlacementChoice);
      if (!parsed.ok) return parsed;
      const problem = checkReturnPlacement(decision, parsed.value);
      return problem
        ? { ok: false, reason: problem }
        : { ok: true, kind: "returnPlacement", decision, choice: parsed.value };
    }
    case "bankPlacement": {
      const parsed = parseOther(decision, fields, "bankPlacement", parseBankPlacementChoice);
      if (!parsed.ok) return parsed;
      const problem = checkBankPlacement(state, decision, parsed.value);
      return problem
        ? { ok: false, reason: problem }
        : { ok: true, kind: "bankPlacement", decision, choice: parsed.value };
    }
    case "deliveryBid": {
      const parsed = parseAuction(decision, fields, "deliveryBid", parseDeliveryBidChoice);
      if (!parsed.ok) return parsed;
      const problem = checkDeliveryBid(state, decision, parsed.value);
      return problem
        ? { ok: false, reason: problem }
        : { ok: true, kind: "deliveryBid", decision, choice: parsed.value };
    }
    case "runoffBid": {
      const parsed = parseAuction(decision, fields, "runoffBid", parseRunoffBidChoice);
      if (!parsed.ok) return parsed;
      const problem = checkRunoffBid(state, decision, parsed.value);
      return problem
        ? { ok: false, reason: problem }
        : { ok: true, kind: "runoffBid", decision, choice: parsed.value };
    }
    case "sellerDecision": {
      const parsed = parseAuction(decision, fields, "seller", parseSellerChoice);
      if (!parsed.ok) return parsed;
      const problem = checkSellerChoice(state, decision, parsed.value);
      return problem
        ? { ok: false, reason: problem }
        : { ok: true, kind: "sellerDecision", decision, choice: parsed.value };
    }
    case "roundClose": {
      const parsed = parseOther(decision, fields, "roundClose", parseRoundCloseChoice);
      if (!parsed.ok) return parsed;
      const problem = checkRoundClose(state, decision);
      return problem
        ? { ok: false, reason: problem }
        : { ok: true, kind: "roundClose", decision, choice: parsed.value };
    }
  }
}

/**
 * Parses the choice of a delivery auction decision. Loans are taken inside the bid or buyout
 * itself (R-AUC-6), and repaying is a free action of one's own turn that the auction forbids
 * (pg. 15, 17; R-RULE-6), so those two kinds get a pointed reason.
 */
function parseAuction<T>(
  decision: Decision,
  fields: Record<string, unknown>,
  kind: string,
  parse: (raw: unknown) => Parsed<T>,
): Parsed<T> {
  if (fields.kind === "takeLoan") {
    const where = kind === "seller" ? "a buyout" : "your bid";
    return {
      ok: false,
      reason: `decision ${decision.id} is a ${decision.kind} decision: take loans with the "loans" field of ${where} (pg. 16, R-AUC-6)`,
    };
  }
  if (fields.kind === "repayLoan") {
    return {
      ok: false,
      reason:
        "you cannot repay loans during a delivery auction: only on your own turn, after paying interest (pg. 15, 17)",
    };
  }
  return parseOther(decision, fields, kind, parse);
}

/** Parses the (snapshotted) choice of a decision that takes exactly one choice kind. */
function parseOther<T>(
  decision: Decision,
  fields: Record<string, unknown>,
  kind: string,
  parse: (raw: unknown) => Parsed<T>,
): Parsed<T> {
  if (fields.kind !== kind) {
    return {
      ok: false,
      reason: `decision ${decision.id} is a ${decision.kind} decision: it takes a {"kind": "${kind}"} choice, got ${describe(fields.kind ?? null)}`,
    };
  }
  return parse(fields);
}

/** A turn decision's choice, already snapshotted to plain data. */
function checkTurn(
  state: GameState,
  decision: TurnDecision,
  fields: Record<string, unknown>,
): Checked {
  const kind = fields.kind;
  if (typeof kind === "string" && Object.hasOwn(OTHER_CHOICE_KINDS, kind)) {
    return {
      ok: false,
      reason: `a ${kind} choice resolves a ${OTHER_CHOICE_KINDS[kind]} decision, but decision ${decision.id} is a turn decision`,
    };
  }
  const parsed = parseTurnChoice(fields);
  if (!parsed.ok) return parsed;
  const problem = checkTurnChoice(state, parsed.value);
  return problem
    ? { ok: false, reason: problem }
    : { ok: true, kind: "turn", decision, choice: parsed.value };
}

/** A seizure decision's choice, already snapshotted to plain data. */
function checkSeizure(
  state: GameState,
  decision: SeizureDecision,
  fields: Record<string, unknown>,
): Checked {
  if (fields.kind === "repayLoan") {
    // Repaying is a free action on your own turn only, after interest (pg. 17, R-RULE-12e).
    return {
      ok: false,
      reason: "you can repay loans only on your own turn, after paying interest (pg. 17)",
    };
  }
  if (fields.kind !== "seizure") {
    return {
      ok: false,
      reason: `decision ${decision.id} is a seizure decision: it takes a {"kind": "seizure"} choice, got ${describe(fields.kind ?? null)}`,
    };
  }
  const parsed = parseSeizureChoice(fields);
  if (!parsed.ok) return parsed;
  const problem = checkSeizureChoice(state, decision, parsed.value);
  return problem
    ? { ok: false, reason: problem }
    : { ok: true, kind: "seizure", decision, choice: parsed.value };
}

/** The loans a turn choice takes before its payment (R-AUC-6, R-RULE-23). */
function loansOf(choice: TurnChoice): number {
  if (choice.kind === "sail") return "purchase" in choice ? (choice.purchase?.loans ?? 0) : 0;
  return "loans" in choice ? (choice.loans ?? 0) : 0;
}

/**
 * The rules check for a well-formed turn choice of the active player. Loans in the choice are
 * checked against the loan limit, then the move is checked as if they were already taken, so
 * validate, resolve and legalMoves share one affordability rule (R-RULE-23, R-AUC-6).
 */
function checkTurnChoice(state: GameState, choice: TurnChoice): string | null {
  const player = playerAt(state, state.turn.activePlayer);
  if (ACTION_KINDS.includes(choice.kind) && state.turn.actionsUsed >= ACTIONS_PER_TURN) {
    return `you have taken your ${ACTIONS_PER_TURN} actions this turn; end your turn (pg. 6)`;
  }
  const loans = loansOf(choice);
  const loanProblem = checkTakeLoans(player, loans);
  if (loanProblem) return `loans: ${loanProblem}`;
  const problem = checkPayingMove(state, afterLoans(player, loans), choice);
  if (problem === null || loans === 0) return problem;
  return `${problem} (your cash includes the $${loans * LOAN_AMOUNT} from the ${loans} loan(s) in this choice)`;
}

function checkPayingMove(state: GameState, player: PlayerState, choice: TurnChoice): string | null {
  switch (choice.kind) {
    case "build":
      return checkBuild(state, player, choice);
    case "produce":
      return checkProduce(state, player, choice);
    case "factoryPurchase":
      return checkFactoryPurchase(state, player, choice);
    case "harborPurchase":
      return checkHarborPurchase(state, player, choice);
    case "reprice":
      return checkReprice(player, choice);
    case "sail":
      return checkSail(state, player, choice);
    case "takeLoan":
      return checkTakeLoans(player, choice.count);
    case "repayLoan":
      return checkRepayLoans(player, choice.count);
    case "callBank":
      return checkCallBank(state, player, choice);
    case "endTurn":
      return null;
  }
}

/**
 * Whether `choice` may resolve the open decision `decisionId`. Never throws. A hostile choice that
 * throws while it is read is "malformed choice" (untrusted.ts); should checkMove itself throw, that
 * is an engine bug (for example a corrupt state), reported as INTERNAL_ERROR rather than blamed on
 * the player.
 */
export function validate(state: GameState, decisionId: unknown, choice: unknown): Validation {
  try {
    const checked = checkMove(state, decisionId, choice);
    return checked.ok ? { ok: true } : { ok: false, reason: checked.reason };
  } catch {
    return { ok: false, reason: INTERNAL_ERROR };
  }
}

/**
 * Resolves an open decision. Pure: the input state is not changed. Throws IllegalMoveError if
 * `validate` would reject the choice.
 *
 * `by` says who resolved it: the decision's owner (`player`), or the server at its
 * deadline (`timeout`, with `defaultChoice`). It only feeds the seats' liveness (R-RULE-37): a
 * decision a seat resolves itself shows that the seat is still playing. A sealed round's
 * `roundClose` is the server's in either case. The server records `by` in its resolution log, so
 * a replay passes the same and gets the same state.
 */
export function resolve(
  state: GameState,
  decisionId: unknown,
  choice: unknown,
  by: ResolvedBy,
): Resolution {
  const checked = checkMove(state, decisionId, choice);
  if (!checked.ok) throw new IllegalMoveError(decisionId, checked.reason);
  if (by !== "player" && by !== "timeout") throw new Error(`unknown resolver ${String(by)}`);
  const draft = cloneJson(state);
  const { decision } = checked;
  draft.openDecisions = draft.openDecisions.filter((d) => d.id !== decision.id);
  if (by === "player" && decision.kind !== "roundClose") {
    draft.liveness.missedTurns[decision.player] = 0;
    if (decision.player === draft.turn.activePlayer) draft.liveness.activeResolved = true;
  }
  const resolved: GameEventBody = {
    type: "decisionResolved",
    decisionId: decision.id,
    player: decision.player,
  };
  // A sealed bid's resolution is the bidder's own business until its round closes (R-AUC-7).
  const sealed = decision.kind === "deliveryBid" || decision.kind === "runoffBid";
  const events: GameEvent[] = [
    sealed
      ? { ...resolved, visibility: { to: "player", player: decision.player } }
      : publicEvent(resolved),
  ];
  switch (checked.kind) {
    case "seizure":
      events.push(...applySeizure(draft, checked.decision, checked.choice).map(publicEvent));
      // The turn start continues: the next step, then the defaulter's first turn move.
      events.push(...resumeTurnStart(draft));
      break;
    case "returnPlacement":
      events.push(
        ...applyReturnPlacement(draft, checked.decision, checked.choice).map(publicEvent),
      );
      // The active player's turn continues; the Call Bank was already counted (R-PROTO-7).
      events.push(openTurnDecision(draft));
      break;
    case "bankPlacement":
      events.push(...applyBankPlacement(draft, checked.decision, checked.choice).map(publicEvent));
      // Continue the game-end resolution, or the turn's bankAuctions step (then its actions).
      events.push(...(draft.phase === "ending" ? endGame(draft) : resumeTurnStart(draft, true)));
      break;
    // Delivery auction decisions (pg. 15-16). Each bid applies once; a round's `roundClose`
    // reveals it at the round's fixed close time and opens the next phase (R-AUC-7, R-AUC-8).
    case "deliveryBid":
      events.push(...applyDeliveryBid(draft, checked.decision, checked.choice));
      break;
    case "runoffBid":
      events.push(...applyRunoffBid(draft, checked.decision, checked.choice));
      break;
    case "roundClose":
      events.push(...applyRoundClose(draft));
      break;
    case "sellerDecision":
      events.push(...applySellerChoice(draft, checked.decision, checked.choice));
      // The seller's turn ends at once, even with an action left: no further actions or free
      // actions, loan repayment included (pg. 11, 15; R-RULE-6). In the game-end turn the game
      // end follows (R-RULE-15).
      events.push(...endTurn(draft));
      break;
    case "turn":
      events.push(...applyTurnChoice(draft, checked.choice));
      break;
  }
  // Events and state must not share objects with each other or with the caller's choice.
  return { state: draft, events: cloneJson(events) };
}

function applyTurnChoice(draft: GameState, choice: TurnChoice): GameEvent[] {
  const id = draft.turn.activePlayer;
  switch (choice.kind) {
    case "endTurn":
      return endTurn(draft);
    // Free actions: no action is used (pg. 6, 16-17).
    case "takeLoan":
      return [
        ...takeLoans(draft, id, choice.count, false).map(publicEvent),
        openTurnDecision(draft),
      ];
    case "repayLoan":
      return [...repayLoans(draft, id, choice.count).map(publicEvent), openTurnDecision(draft)];
    default: {
      // Loans in the choice are taken first, then the move pays (R-AUC-6, R-RULE-23).
      const loans = takeLoans(draft, id, loansOf(choice), false);
      const action = applyAction(draft, choice);
      draft.turn.actionsUsed += 1;
      const events = [...loans, ...action].map(publicEvent);
      // An outbid player's returnPlacement decision, or the delivery auction's bid decisions,
      // come first (R-PROTO-7).
      if (draft.openDecisions.length > 0) return events;
      return [...events, openTurnDecision(draft)];
    }
  }
}

function applyAction(draft: GameState, choice: TurnChoice): GameEventBody[] {
  const id = draft.turn.activePlayer;
  switch (choice.kind) {
    case "build":
      return applyBuild(draft, id, choice);
    case "produce":
      return applyProduce(draft, id, choice);
    case "factoryPurchase":
      return applyFactoryPurchase(draft, id, choice);
    case "harborPurchase": {
      const player = playerAt(draft, id);
      if ("load" in choice) return [applyBankLoad(player, choice.load)];
      const seller = dockedAt(player);
      if (seller === null) throw new Error("harbor purchase without a docked ship");
      return applyHarborPurchase(draft, id, seller, choice.bought, false);
    }
    case "reprice":
      return applyReprice(draft, id, choice);
    case "sail":
      return applySail(draft, id, choice);
    case "callBank": {
      const { events, returned } = applyCallBank(draft, id, choice);
      if (returned)
        events.push(...openReturnPlacement(draft, returned.player, returned.containers));
      return events;
    }
    default:
      throw new Error(`${choice.kind} cannot be applied`);
  }
}

/**
 * What a timeout applies (R-PROTO-3). A missed turn move is a pass: the turn ends (R-PROTO-4,
 * R-RULE-25). A missed delivery or runoff bid is $0 with no loan; a missed seller decision
 * accepts with no loan, a surviving tie going to the finalist earliest in turn order after the
 * seller (R-AUC-2..4). A sealed round's `roundClose` has only its default: the round closes
 * (R-AUC-7). A missed seizure choice takes from the cheapest lot, then by colour order,
 * and pays in colour order (R-PROTO-8). A missed re-placement leaves the returned containers in
 * the lots they came from; a missed Bank placement pays in colour order (R-PROTO-8, R-RULE-29).
 */
export function defaultChoice(state: GameState, decisionId: unknown): Choice {
  const found = findOpen(state, decisionId);
  if (!found.ok) throw new IllegalMoveError(decisionId, found.reason);
  const { decision } = found;
  switch (decision.kind) {
    case "turn":
      return { kind: "endTurn" };
    case "seizure":
      return defaultSeizure(state, decision);
    case "returnPlacement":
      return defaultReturnPlacement(decision);
    case "bankPlacement":
      return defaultBankPlacement(state, decision.player);
    case "deliveryBid":
      return defaultDeliveryBid();
    case "runoffBid":
      return defaultRunoffBid();
    case "sellerDecision":
      return defaultSellerChoice(state);
    case "roundClose":
      return { kind: "roundClose" };
  }
}
