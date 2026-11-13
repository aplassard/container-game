// Turn step 1, loan interest (pg. 6 step 1, pg. 17, R-RULE-12a/12b), before anything else in the
// turn (R-RULE-8e). Mirrors `PayInterest` in specs/BankAuction.tla:
// - due = $1 per loan outstanding when the step begins (R-RULE-12b);
// - cash in hand only: cash on a bid tile cannot pay interest (pg. 12, R-BANK-2);
// - short with fewer than 2 loans: the player must take a loan, then pays in full (pg. 17);
// - short at 2 loans: pay what is in hand, default on each unpaid dollar (R-RULE-12a, seizure.ts);
// - what is paid is ONE payment to the Bank cash lots, skipping token lots (pg. 14, 17; R-BANK-1).

import { payCashToBank } from "./bank.js";
import { playerAt } from "./board.js";
import { loansAvailable, loansNeededFor, takeLoans } from "./loans.js";
import { LOAN_INTEREST } from "./rules.js";
import { startDefault } from "./seizure.js";
import type { GameEventBody, GameState } from "./types.js";

/** Runs the interest step for the active player; may open a `seizure` decision. */
export function payLoanInterest(draft: GameState): GameEventBody[] {
  const id = draft.turn.activePlayer;
  const player = playerAt(draft, id);
  const due = player.loans * LOAN_INTEREST;
  if (due === 0) return [];
  // With fewer than 2 loans the due is at most $1, so at most one forced loan (InterestCorrect).
  const forced = Math.min(loansNeededFor(player.cash, due), loansAvailable(player));
  const events = takeLoans(draft, id, forced, true);
  const paid = Math.min(player.cash, due);
  if (paid > 0) {
    player.cash -= paid;
    const lots = payCashToBank(draft.bank, paid);
    events.push({ type: "interestPaid", player: id, amount: paid, lots });
  }
  if (paid < due) events.push(...startDefault(draft, id, due - paid));
  return events;
}
