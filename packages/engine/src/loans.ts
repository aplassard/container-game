// Bank loans (pg. 16-17): requesting and repaying, and the loans that ride along with a payment.
// A loan is $10 from the supply (not the Bank board) and a loan card; at most 2 outstanding; 2 may
// be taken at once by a player with none (pg. 16, R-RULE-12f). Repaying pays $10 from hand to the
// supply, as a free action on the player's own turn after interest (pg. 17, R-RULE-12e).
//
// Every payment is made from cash in hand (R-RULE-23); a choice that pays may carry `loans`, taken
// before the payment is checked (R-AUC-6). `afterLoans` is how the payment checks see the player
// then, so validate, resolve and legalMoves share one affordability rule per move.

import { playerAt } from "./board.js";
import { LOAN_AMOUNT, MAX_LOANS } from "./rules.js";
import type { GameEventBody, GameState, PlayerId, PlayerState } from "./types.js";

/** How many more loans the player may take now. */
export function loansAvailable(player: PlayerState): number {
  return Math.max(0, MAX_LOANS - player.loans);
}

/** The fewest loans that make `cost` affordable from `cash` (may exceed what is available). */
export function loansNeededFor(cash: number, cost: number): number {
  return cost <= cash ? 0 : Math.ceil((cost - cash) / LOAN_AMOUNT);
}

/** The player as a payment check sees them once `loans` loans are taken first. */
export function afterLoans(player: PlayerState, loans: number): PlayerState {
  if (loans === 0) return player;
  return { ...player, cash: player.cash + loans * LOAN_AMOUNT, loans: player.loans + loans };
}

/** Why the player may not take `count` more loans now, or null. */
export function checkTakeLoans(player: PlayerState, count: number): string | null {
  const available = loansAvailable(player);
  if (count <= available) return null;
  if (available === 0) {
    return `you already have the maximum of ${MAX_LOANS} loans; repay one before taking another (pg. 16)`;
  }
  return `you have ${player.loans} loan(s), so you may take at most ${available} more: at most ${MAX_LOANS} may be outstanding (pg. 16)`;
}

/** Takes `count` loans for player `id`: $10 each from the supply. */
export function takeLoans(
  draft: GameState,
  id: PlayerId,
  count: number,
  forced: boolean,
): GameEventBody[] {
  if (count === 0) return [];
  const player = playerAt(draft, id);
  if (checkTakeLoans(player, count)) throw new Error(`player ${id} cannot take ${count} loans`);
  player.loans += count;
  player.cash += count * LOAN_AMOUNT;
  draft.supply.cash -= count * LOAN_AMOUNT;
  return [{ type: "loanTaken", player: id, count, forced }];
}

/** How many loans the player could repay now from cash in hand. */
export function repayableLoans(player: PlayerState): number {
  return Math.min(player.loans, Math.floor(player.cash / LOAN_AMOUNT));
}

/** Why the player may not repay `count` loans now, or null. Repaying is a turn move only (pg. 17). */
export function checkRepayLoans(player: PlayerState, count: number): string | null {
  if (count > player.loans) {
    return `you have ${player.loans} loan(s) outstanding, you are repaying ${count}`;
  }
  const cost = count * LOAN_AMOUNT;
  if (cost > player.cash) {
    return `repaying ${count} loan(s) costs $${cost} from your hand and you have $${player.cash} (pg. 17)`;
  }
  return null;
}

export function repayLoans(draft: GameState, id: PlayerId, count: number): GameEventBody[] {
  const player = playerAt(draft, id);
  if (checkRepayLoans(player, count)) throw new Error(`player ${id} cannot repay ${count} loans`);
  player.loans -= count;
  player.cash -= count * LOAN_AMOUNT;
  draft.supply.cash += count * LOAN_AMOUNT;
  return [{ type: "loanRepaid", player: id, count }];
}
