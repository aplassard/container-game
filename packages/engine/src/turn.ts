// Turn structure (pg. 6): turn-start steps, then the active player's turn decisions, then the end
// of the turn, which either starts the next player's turn or, after the game-end trigger, ends the
// game (pg. 18, R-RULE-15). Every function here works on a draft the caller owns.

import { nextPlayer } from "./board.js";
import type { GameEvent, GameEventBody, GameState, PlayerId, TurnStep } from "./types.js";

export function publicEvent(body: GameEventBody): GameEvent {
  return { ...body, visibility: { to: "all" } };
}

/** Opens a `turn` decision for the active player with the next fresh id (R-PROTO-1). */
export function openTurnDecision(draft: GameState): GameEvent {
  const decision = {
    id: draft.nextDecisionId,
    kind: "turn" as const,
    player: draft.turn.activePlayer,
  };
  draft.nextDecisionId += 1;
  draft.openDecisions.push(decision);
  return publicEvent({ type: "decisionOpened", decision });
}

/**
 * A turn-start step (pg. 6 steps 1-2, R-RULE-8e). Each returns its events. In this version of the
 * engine neither has anything to do: no loan can be taken and no Bank auction can be started, so
 * they only assert that. The loans and Bank auction work replaces their bodies (and lets a step
 * open an out-of-turn decision, R-PROTO-8, before the first turn decision).
 */
interface TurnStartStep {
  step: Exclude<TurnStep, "actions">;
  run: (draft: GameState) => GameEvent[];
}

const TURN_START_STEPS: readonly TurnStartStep[] = [
  { step: "interest", run: payLoanInterest },
  { step: "bankAuctions", run: winBankAuctions },
];

/** Step 1: $1 interest per outstanding loan (pg. 17). */
function payLoanInterest(draft: GameState): GameEvent[] {
  const player = draft.players[draft.turn.activePlayer];
  if (player && player.loans > 0) {
    throw new UnsupportedStateError("loan interest (no loans can exist in this engine version)");
  }
  return [];
}

/** Step 2: win each Bank auction whose bid tile the active player holds (pg. 14). */
function winBankAuctions(draft: GameState): GameEvent[] {
  if (draft.bank.auctions.some((a) => a.holder === draft.turn.activePlayer)) {
    throw new UnsupportedStateError("Bank auctions (none can exist in this engine version)");
  }
  return [];
}

/** A state this engine version cannot reach by resolving decisions; never a player's mistake. */
export class UnsupportedStateError extends Error {
  constructor(what: string) {
    super(`unsupported state: ${what}`);
    this.name = "UnsupportedStateError";
  }
}

/** Starts `player`'s turn: fresh turn state, the turn-start steps in order, then the first move. */
export function startTurn(draft: GameState, player: PlayerId): GameEvent[] {
  draft.turn = {
    activePlayer: player,
    step: "interest",
    actionsUsed: 0,
    produced: false,
    calledBank: false,
    wonBankAuction: false,
    gameEndTriggered: false,
  };
  const events = [publicEvent({ type: "turnStarted", player })];
  for (const { step, run } of TURN_START_STEPS) {
    draft.turn.step = step;
    events.push(...run(draft));
  }
  draft.turn.step = "actions";
  events.push(openTurnDecision(draft));
  return events;
}

/**
 * Ends the active player's turn (R-RULE-25). After the game-end trigger the game ends now: the
 * triggering player has completed their turn (pg. 18, R-RULE-15). Otherwise the next player in
 * turn order starts.
 */
export function endTurn(draft: GameState): GameEvent[] {
  const { activePlayer, actionsUsed, gameEndTriggered } = draft.turn;
  const events = [publicEvent({ type: "turnEnded", player: activePlayer, actionsUsed })];
  if (gameEndTriggered) {
    events.push(...endGame(draft));
  } else {
    events.push(...startTurn(draft, nextPlayer(draft, activePlayer)));
  }
  return events;
}

/**
 * The game-end sequence (pg. 18, R-RULE-15): no further turns and no interest; active Bank
 * auctions go to their holders (in turn order from the active player, R-BANK-4); then final
 * scoring (pg. 18-19). This is the seam where the Bank auction and final scoring work plugs in.
 * With auctions to resolve, the game will pass through phase "ending" while their bankPlacement
 * decisions are open. In this engine version no Bank auction can exist, so the game goes straight
 * from "playing" to "finished"; final scoring is not implemented yet.
 */
export function endGame(draft: GameState): GameEvent[] {
  if (draft.bank.auctions.length > 0) {
    throw new UnsupportedStateError(
      "Bank auctions at game end (none can exist in this engine version)",
    );
  }
  // The resolved turn decision is already closed (resolve), and no other decision is open.
  draft.phase = "finished";
  return [publicEvent({ type: "gameFinished" })];
}
