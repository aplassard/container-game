# Rulings log

These are the rulings the implementation follows where the rulebook (Container,
2024 edition, rulebook v8) is silent or ambiguous, or where a digital,
asynchronous game needs a rule the table never had.

**Page numbers** are printed page numbers. PDF page N is printed page N.

**IDs are stable.** Sections:

| Prefix | Section |
|---|---|
| `R-PROTO-*` | decision / submit protocol (backed by `specs/ActionSubmit.tla`) |
| `R-AUC-*` | delivery auction (backed by `specs/DeliveryAuction.tla`) |
| `R-BANK-*` | Off-Shore Bank auctions, interest, default (backed by `specs/BankAuction.tla`) |
| `R-RULE-*` | game rules from the rulebook audit |

Unused numbers are reserved; new rulings get the next free number in their
section.

**Entry format.** Each entry gives:

- **Question**
- **Rulebook**: a quote and page, or "not in rulebook — digital adaptation"
- **Status** (for the R-RULE entries)
- **Ruling**
- **Rationale**

## Protocol (R-PROTO)

### R-PROTO-1: Every state change is the resolution of a decision
- **Question:** How do clients (LLM agents and the human's browser) change the game?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:**
  - The server issues decisions `{id, player, kind, deadline}`, each to exactly one player.
  - Ids are unique, monotonic and never reused.
  - State changes only by resolving an open decision, in one atomic transaction that appends to the event log.
  - Resolving a turn move issues the next decision.
- **Rationale:** A single authoritative writer, plus ids that name exactly one prompt, are what make deduplication and late-message handling decidable (SPEC_NOTES AS-F1).

### R-PROTO-2: How the server handles a submission `(decisionId, choice)`
- **Question:** What happens with duplicate, late, forged or illegal submissions?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:** The server applies these checks in this order:
  1. Unknown id, or the sender is not `decision.player`: **Rejected**. Nothing is disclosed.
  2. The decision is already resolved (by its player or by timeout): reply with the **stored resolution**. No state change.
  3. The choice is illegal: **Rejected**. The decision stays open.
  4. Otherwise apply it atomically, record `by: player` and the result, and reply **Accepted**.
- **Rationale:**
  - Check 1 is not in the original design. TLC showed that without it, any client can resolve another player's decision (SPEC_NOTES AS-F5).
  - Putting check 1 before check 2 matters: otherwise the stored resolution of a sealed bid is echoed to whoever names its id (DA-F1).
  - Check 2 makes resubmission safe, so the agent's `submit` tool can be replayed.

### R-PROTO-3: Deadlines and who has them
- **Question:** Which decisions time out?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:**
  - Agents always have a deadline.
  - The human may be configured with none.
  - When an open decision's deadline passes, the server resolves it with the default for its kind, with `by: timeout`. The defaults are R-PROTO-4, R-AUC-2, R-AUC-3 and R-AUC-4.
- **Rationale:**
  - Progress must not depend on any client: the game advances even if every agent is dead.
  - TLC confirms that with a no-deadline player, a decision can stay open forever (mutation AS-10). So a human without a deadline can stall the game; that is a configuration choice for the owner.

### R-PROTO-4: Missed turn move = pass
- **Question:** What happens when the active player misses a turn-move deadline?
- **Rulebook:** not in rulebook — digital adaptation. Compare R-RULE-25: a voluntary end of turn is allowed.
- **Ruling:**
  - The decision is recorded as `pass` and the turn ends at once.
  - Remaining actions and free actions are forfeited.
  - Turn-start steps (interest, Bank auction win) are server steps that need no decision, so they have already happened.
- **Rationale:** This is the only default that is always legal and needs no choice from the player.

### R-PROTO-5: The timeout is a compare-and-set
- **Question:** The deadline timer runs apart from request handling. What stops it from resolving a decision that a submission has just resolved?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:** The timeout transaction re-checks, inside the same atomic transaction, that the decision is still open, and does nothing otherwise.
- **Rationale:** TLC found the double resolution in the two-step timer (SPEC_NOTES AS-F6).

### R-PROTO-6: Agent runs are keyed by decision id
- **Question:** How does a restarted agent avoid starting a second model run for the same decision?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:**
  - The agent hands each open decision to its model through Pi Durable with `requestId = decisionId`. A restart that re-reads the view finds the existing submission.
  - The `submit` tool is declared `replay: "safe"`, which is sound only because of R-PROTO-2 check 2.
  - The server never relies on any of this.
- **Rationale:** SPEC_NOTES AS-F4. Server-side safety is checked against arbitrary client behaviour, including a different choice for the same id after a crash.

### R-PROTO-7: Out-of-turn decisions pause the active player
- **Question:** Some decisions belong to a player other than the active one: the outbid player's re-placement of returned containers (R-RULE-8f), and default choices by the player on the right (R-RULE-12c). Can they be open while the active player keeps acting?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:**
  - While such a decision is open, the server does not issue the active player's next turn decision.
  - Each such decision has a deadline and the default given in R-RULE-29.
  - Delivery-auction bids are the one case where several decisions are open at once. They are all part of one auction step, and no turn decision is open alongside them.
- **Rationale:**
  - This keeps R-RULE-22 true: lot prices cannot change between seeing and buying.
  - It also keeps one total order of state changes.
  - Not modelled in TLA+, apart from the concurrent auction decisions in DeliveryAuction.

## Delivery auction (R-AUC)

### R-AUC-1: Sealed bids, digitally
- **Question:** How are face-down bids represented, and what does an accepted bid do?
- **Rulebook:** "Each of your opponents secretly places any amount of cash from their hand facedown in front of themselves" (pg. 15). Bluff cards (pg. 16) are omitted (R-RULE-16).
- **Ruling:**
  - A bid is an integer ≥ 0 resolved through a `bid` decision.
  - When accepted, the amount moves at once from the bidder's hand into escrow. A runoff bid is validated against what is left in the hand.
  - Escrow goes back to the hand at settlement, except an accepted winner's.
  - Other parties see only "has bid / has not bid" until the phase closes (R-AUC-7).
- **Rationale:** Without escrow, a runoff bid can exceed the bidder's cash (SPEC_NOTES DA-F6).

### R-AUC-2: Missed bid = $0
- **Question:** What does an opponent who misses the bid deadline bid?
- **Rulebook:** not in rulebook — digital adaptation. R-RULE-28 says every opponent submits a bid, which may be $0.
- **Ruling:** $0, with no loan.
- **Rationale:** $0 is always legal and commits nothing.

### R-AUC-3: Missed runoff bid = $0 additional
- **Question:** What does a tied bidder who misses the runoff deadline add?
- **Rulebook:** not in rulebook — digital adaptation. pg. 16 allows $0 runoff bids.
- **Ruling:** $0 additional, with no loan. The initial bid stands.
- **Rationale:** As for R-AUC-2.

### R-AUC-4: Missed seller decision = accept; tie → earliest after the seller
- **Question:** What happens when the delivering player misses the seller decision?
- **Rulebook:** not in rulebook — digital adaptation. If still tied after the runoff, "the player delivering containers chooses which tied bidder wins" (pg. 16).
- **Ruling:**
  - The seller accepts the highest bid.
  - If the bidders are still tied after the runoff, the winner is the tied bidder earliest in turn order after the seller.
  - No loan is taken.
- **Rationale:**
  - Accepting is always legal, while a buyout may be unaffordable (R-AUC-5).
  - The turn-order tie-break is deterministic and neutral.
  - Checked as `SellerTimeoutDefault`.

### R-AUC-5: Buyout only if the seller can pay
- **Question:** May the seller buy out for more cash than they have?
- **Rulebook:** "pay an amount equal to the winning bid to the Off-Shore Bank" (pg. 16). The rulebook is silent on affordability. R-RULE-5f makes the same ruling.
- **Ruling:** A buyout is legal only if the seller's cash in hand, plus loans taken within the same seller decision, covers the winning bid (the total, after a runoff).
- **Rationale:** Otherwise the seller's cash goes negative (SPEC_NOTES DA-F4).

### R-AUC-6: Loans inside bid and seller decisions
- **Question:** Loans may be taken "at any time … even during delivery auctions" (pg. 16). How does a client do that?
- **Rulebook:** pg. 16. The example there: "Blue takes a loan before bidding."
- **Ruling:**
  - A bid, runoff-bid or seller decision may include taking k ≥ 0 loans, up to the limit of 2. The loans are applied before the amount is validated.
  - Outside decisions, loans are offered as part of the player's own turn moves, and at every prompt where a payment or bid is pending (R-RULE-29).
  - The model scales this down to at most one loan per decision.
- **Rationale:** A loan changes nothing except cash in hand, and cash only matters when a decision spends it. Folding loans into decisions keeps R-PROTO-1, under which all state changes are decisions.

### R-AUC-7: What each party sees, and when
- **Question:** What may the seller and the other bidders see during the auction?
- **Rulebook:** bids are face down until "All opponents reveal their bids" (pg. 15). The runoff bid is "facedown" until revealed (pg. 16).
- **Ruling:**
  - Every party, the seller included, sees the following:
    - its own amounts, always;
    - whether each other bidder has bid;
    - every initial bid, once the bid phase closes (every bid decision resolved, by submission or timeout);
    - every runoff bid, once the runoff closes.
  - Nothing else about amounts. The seller has no special access.
  - Escrow movements are not public events until the reveal (see R-RULE-13).
  - A stored resolution is echoed only to its owner (R-PROTO-2).
- **Rationale:** Checked as `SealedBids`. Both naive variants leaked: showing running totals during the runoff (DA-F3), and echoing a stored bid to a non-owner (DA-F1).

### R-AUC-8: Phase boundaries
- **Question:** When does the bid phase or the runoff close?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:**
  - A phase closes in the same transaction that resolves its last open decision, whether by submission or timeout. The next decisions are issued in that transaction too: runoff decisions to the tied bidders in turn order after the seller, or the seller decision.
  - There is exactly one runoff (R-RULE-5c).
- **Rationale:** Atomic phase transitions leave no window where a phase is "all bids in" but not yet closed.

## Off-Shore Bank (R-BANK)

### R-BANK-1: Paying the Bank skips token lots, for every payment
- **Question:** Which payments skip the lot with the auction token?
- **Rulebook:** "If there is an auction token on a Bank lot you are paying, skip over it" (pg. 14). "While a Bank lot has an auction token on it, no new cash or containers can be added to it, for any reason" (pg. 15).
- **Ruling:**
  - Every payment skips token lots of its kind: interest, delivery buyout, Bank bid payment, and default seizure.
  - Each payment starts at lot I (R-RULE-8g).
- **Rationale:** The naive distribution put interest into a lot under auction (SPEC_NOTES BA-F1). Checked as `TokenLotFrozen`.

### R-BANK-2: Bid tiles are escrow
- **Question:** What happens to the cash and containers on a bid tile?
- **Rulebook:** "you can't spend any cash you placed on the tile for any purpose (even to pay loan interest)" (pg. 12). Containers on the container bid tile leave reserve tokens that count against storage (pg. 13).
- **Ruling:**
  - Placing a bid moves the cash or containers out of hand or district onto the tile.
  - An outbid returns them.
  - Winning pays the Bank from the tile.
  - Reserve tokens count in storage-limit checks.
  - Tile containers cannot be seized (R-RULE-12d).
- **Rationale:** SPEC_NOTES BA-F2 and BA-F4.

### R-BANK-3: 3–4 players versus 5 players
- **Question:** How many Bank auctions may be active at once?
- **Rulebook:** pg. 14 (see R-RULE-8h).
- **Ruling:**
  - With 3–4 players, one active auction at a time.
  - With 5 players, one cash-lot auction and one container-lot auction.
  - `specs/BankAuction.tla` models only 3–4 players. The 5-player case, where the skip rule matters when a bid payment goes into lots of the other auction's kind, is an implementation test obligation and not model-checked yet.
- **Rationale:** A 5-player game is possible (1 human + 4 agents), so this gap is stated explicitly.

---

## Game rules (R-RULE)

Reserved for the rulebook audit's rulings.
