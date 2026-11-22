// Turn structure (pg. 6): turn-start steps, then the active player's turn decisions, then the end
// of the turn, which either starts the next player's turn or, after the game-end trigger, ends the
// game (pg. 18, R-RULE-15). Every function here works on a draft the caller owns.

import { resolveAuctionsAtEnd, winBankAuctions } from "./bank-auctions.js";
import { nextPlayer } from "./board.js";
import { gameEndReason, idleSeats, isDeadEconomy } from "./dead-economy.js";
import { payLoanInterest } from "./interest.js";
import { finalScores } from "./scoring.js";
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
 * The turn-start steps, in order (pg. 6 steps 1-2, R-RULE-8e): interest (with forced loans and
 * default), then the Bank auction win. A step may open an out-of-turn decision (R-PROTO-8); the turn
 * then waits in that step (R-PROTO-7) until the decision is resolved and `resumeTurnStart` runs the
 * rest.
 */
interface TurnStartStep {
  step: Exclude<TurnStep, "actions">;
  run: (draft: GameState) => GameEventBody[];
}

const TURN_START_STEPS: readonly TurnStartStep[] = [
  { step: "interest", run: payLoanInterest },
  { step: "bankAuctions", run: winBankAuctions },
];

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
  draft.liveness.activeResolved = false;
  return [publicEvent({ type: "turnStarted", player }), ...runTurnStart(draft, 0)];
}

/** Runs the turn-start steps from index `from`, then opens the first turn move. */
function runTurnStart(draft: GameState, from: number): GameEvent[] {
  const events: GameEvent[] = [];
  for (const { step, run } of TURN_START_STEPS.slice(from)) {
    draft.turn.step = step;
    events.push(...run(draft).map(publicEvent));
    // The step opened an out-of-turn decision: the turn waits for it (R-PROTO-7).
    if (draft.openDecisions.length > 0) return events;
  }
  draft.turn.step = "actions";
  // The turn start (interest, a default, a Bank win) may have left an economy where no one can act
  // any more: the game ends now, before the turn's first move (R-RULE-36, R-RULE-37).
  if (isDeadEconomy(draft)) {
    events.push(...endGame(draft));
    return events;
  }
  events.push(openTurnDecision(draft));
  return events;
}

/**
 * Continues the turn start after the decision that paused the current step is resolved: with the
 * next step, or (`again`) with the current step run once more. A seizure settles the whole
 * interest step; a Bank placement settles one auction of the bankAuctions step, which then looks
 * for any other tile the player holds.
 */
export function resumeTurnStart(draft: GameState, again = false): GameEvent[] {
  const current = TURN_START_STEPS.findIndex((s) => s.step === draft.turn.step);
  if (current < 0) throw new Error(`no turn-start step ${draft.turn.step} to resume`);
  return runTurnStart(draft, again ? current : current + 1);
}

/**
 * Ends the active player's turn (R-RULE-25). A turn in which the player resolved none of its
 * decisions itself was missed: it counts toward the player being idle (R-RULE-37). After the
 * game-end trigger the game ends now: the triggering player has completed their turn (pg. 18,
 * R-RULE-15). So it does in a dead economy, where no one (no one still playing) can act toward
 * that end any more (R-RULE-36, R-RULE-37), before the next turn's interest. Otherwise the next
 * player in turn order starts.
 */
export function endTurn(draft: GameState): GameEvent[] {
  const { activePlayer, actionsUsed, gameEndTriggered } = draft.turn;
  const { liveness } = draft;
  if (!liveness.activeResolved) {
    liveness.missedTurns[activePlayer] = (liveness.missedTurns[activePlayer] ?? 0) + 1;
  }
  const events = [publicEvent({ type: "turnEnded", player: activePlayer, actionsUsed })];
  if (gameEndTriggered || isDeadEconomy(draft)) {
    events.push(...endGame(draft));
  } else {
    events.push(...startTurn(draft, nextPlayer(draft, activePlayer)));
  }
  return events;
}

/**
 * The game-end sequence (pg. 18, R-RULE-15): no further turns and no interest; every active Bank
 * auction goes to its holder, in turn order from the active player (R-BANK-4). While a winner's
 * `bankPlacement` decision is open the game is in phase "ending"; resolving it calls this again.
 * Then the game is "finished" (the terminal phase) and the `gameFinished` event carries why it
 * ended (with the idle seats, for an end that ignored them) and the final scoring (pg. 18-19,
 * R-RULE-14), which reads the finished state without changing it. A dead economy (R-RULE-36,
 * R-RULE-37) has no active auction, so it finishes at once.
 */
export function endGame(draft: GameState): GameEvent[] {
  draft.phase = "ending";
  const events = resolveAuctionsAtEnd(draft).map(publicEvent);
  if (draft.openDecisions.length > 0) return events;
  // Every decision of the sequence is resolved (and the turn decision was closed by resolve).
  draft.phase = "finished";
  const reason = gameEndReason(draft);
  const scores = finalScores(draft);
  const finished: GameEventBody =
    reason === "idleSeats"
      ? { type: "gameFinished", reason, idle: idleSeats(draft), scores }
      : { type: "gameFinished", reason, scores };
  return [...events, publicEvent(finished)];
}
