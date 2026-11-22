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

## Owner decisions

The repo owner decided these on 2026-11-11, except where an entry gives
another date.

- **R-RULE-7a: Produce that would end the game after a Call Bank.**
  Decided by owner, 2026-11-11. A Produce that would trigger the game end is
  illegal in a turn in which the player has already taken Call Bank. The two
  never happen in the same turn, in either order. `specs/BankAuction.tla`
  models this: `TriggerEnd` requires `~called`, and `CanCallBank` requires
  `~ending`.
- **R-RULE-13: hidden cash versus a public transaction log.**
  Decided by owner, 2026-11-11. Cash-in-hand totals are hidden from other
  players. The public event log of public transactions is kept.
- **Final scoring card 5** (Yellow $10, White $10/$5, Green $6, Red $4,
  Blue $2). Decided by owner, 2026-11-11: confirmed correct. See
  [Rules data](#rules-data).
- **R-PROTO-3: deadlines for the human.** Decided by owner, 2026-11-11.
  - Agents always have a deadline.
  - By default the human has no deadline: the game waits for its human.
  - Optionally, a human deadline can be configured. It applies the same
    defaults: a missed turn move is a pass, a missed bid or runoff bid is $0,
    and a missed seller decision accepts.
  - **Consequence:** liveness is proved under server-only fairness when
    every player has a deadline. When the human has none, liveness also
    assumes that the human eventually acts. Without that, the game can wait
    forever. TLC confirms this in `ActionSubmit_nodeadline.cfg`, which
    `scripts/tlc.sh` requires to fail its liveness check. Safety holds either
    way.
- **R-AUC-7: who has bid is sealed too.** Decided by owner, 2026-11-18.
  During a delivery auction's sealed bidding, and during its runoff, the
  other seats (the seller included) do not see whether a player has
  already bid, until the round closes. A seat still sees its own bid and
  its own status. After the round closes (the reveal), everything is as
  before. See R-AUC-7 for what this means in the views, the events and
  the server.
- **R-AUC-7: loans taken with a sealed bid are public at once.** Decided by
  owner, 2026-11-18: "Loans taken with a sealed bid should not stay hidden
  until the reveal." A loan taken with a bid or runoff bid is public as
  soon as it is taken (a public `loanTaken` event, and the player's public
  loan count), as at the table, where the loan card goes next to the
  player's board at once (pg. 16). The owner accepts that a loan during a
  round can suggest that the player is bidding. This rejects the derived
  ruling of the decision above, which had delayed such a loan until the
  reveal. Everything else of the bid stays sealed until the round closes.
- **R-AUC-7, R-AUC-8: a sealed round closes at a fixed time.** Decided by
  owner, 2026-11-18: "A bidder should not be able to infer someone hasn't
  bid yet." A sealed round (the bids, or the runoff) no longer closes when
  its last bid is in. It closes only at its bid window end, the same time
  for all its bidders, fixed when the round opens and shown to everyone;
  never earlier, even when every bid is in. A bid may be made (once) at any
  time before; a bidder with no bid at the close bids $0 (R-AUC-2, R-AUC-3).
  - **The human's bid window.** This holds when the human bids too: in a
    sealed round the human's bid has the same window as every bidder's,
    with a visible countdown, because a round that waited for the human
    would tell the others, after the window, that the human had not bid.
    The human's turns and other decisions keep their configured deadline
    (none by default, R-PROTO-3).
  - The window's length is a setting (`deadlines.bidWindowMs`, launcher
    `--bid-window-ms`); by default the agent deadline, at most 60 s.
- **R-RULE-36: a dead economy that cannot reach the game end.** Decided by
  owner, 2026-11-18. When no player can ever again act toward the game end
  (every hand empty, every player at the loan limit, no container on any
  board outside the scoring areas, no Bank or delivery auction), the game
  ends at once and is scored normally. Only that state ends the game: a
  stalled game that someone could still restart plays on. Extended to idle
  seats by R-RULE-37.
- **R-RULE-37: a dead seat counts as stuck.** Decided by owner, 2026-11-21:
  "A dead seat counts as stuck. A seat that has missed every turn since
  some point counts as having no possible move, so the dead-economy rule
  ends the game and scores it." This extends R-RULE-36 ("end it and
  score"). A seat that missed its last 2 turns is idle; when every seat that
  is not idle is stranded as in R-RULE-36, the game ends at once and is
  scored. See R-RULE-37 for the threshold, the edge cases and old games.

There are no open owner decisions.

---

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
- **Ruling:** Decided by owner, 2026-11-11 (see [Owner decisions](#owner-decisions)).
  - Agents always have a deadline.
  - By default the human has none. A human deadline can be configured.
  - Exception: a sealed round's bids, the human's included, close with the round at its bid window end (owner decision 2026-11-18, R-AUC-7, R-AUC-8).
  - When an open decision's deadline passes, the server resolves it with the default for its kind, with `by: timeout`. The defaults are R-PROTO-4, R-PROTO-8, R-AUC-2, R-AUC-3, R-AUC-4 and R-RULE-29.
- **Rationale:**
  - Progress must not depend on any agent: the game advances even if every agent is dead.
  - With a human who has no deadline, the game can only wait for that human. This is a pause, not a stuck protocol: every other decision still times out.
  - TLC shows the decision can then stay open forever (`ActionSubmit_nodeadline.cfg`; mutation AS-10).

### R-PROTO-4: Missed turn move = pass
- **Question:** What happens when the active player misses a turn-move deadline?
- **Rulebook:** not in rulebook — digital adaptation. Compare R-RULE-25: a voluntary end of turn is allowed.
- **Ruling:**
  - The decision is recorded as `pass` and the turn ends at once.
  - Remaining actions and free actions are forfeited.
  - A turn in which the player resolved no decision itself counts as missed: two in a row make the seat idle for the game end (R-RULE-37).
  - The turn-start steps (interest, then the Bank auction win) come before the first turn move, so they have already happened. They are server steps. Where one of them needs a choice, it is a separate decision with its own owner and default (R-PROTO-8), resolved before the first turn move is issued.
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

### R-PROTO-8: Choices inside server steps
- **Question:** Some server steps involve a player's choice. Default seizure (R-RULE-12c: the player on the right picks the container within a location and the colour for each lot), Bank payments in containers (R-RULE-8g: the Bank auction winner picks which container goes into which lot), and the outbid return (R-RULE-8f). Are these decisions, who owns them, and what is each one's default?
- **Rulebook:** pg. 13, 15, 17 (who chooses). Timeouts: not in rulebook — digital adaptation.
- **Ruling:** Each is a decision (R-PROTO-1), issued when the choice is real, that is, when more than one outcome is possible. The active player's next turn decision waits for it (R-PROTO-7).
  - An outcome is what the choice changes: which containers leave which lots, and which colour goes into which Bank lot. Example: a default that seizes both of two red containers, one from each of two harbor lots, has one outcome; it is applied at once, with no decision.
  - Outbid return: the outcome is the arrangement of the outbid player's districts. Every district has 4 or 5 lots and a container bid holds at least 1 container (R-RULE-8a), so an outbid on the container bid tile always opens the decision.
  - Bank payment in containers: the outcome is the colours each container lot receives. It is a real choice exactly when at least 2 containers of at least 2 colours are paid; a single container, or containers of one colour, are paid at once.

  | Decision | Owner | Timeout default |
  |---|---|---|
  | Which container the Bank seizes within a location, and which colour goes to each container lot (default) | the player on the defaulter's right (R-RULE-1) | in the harbor and factory districts, take the container from the lowest-priced lot, breaking ties by the fixed colour order red, yellow, green, blue, white. In the scoring area, ship and holding area there are no lot prices, so the colour order alone decides. Place colours into lots in payment order (R-RULE-8g), by the same colour order. In the scoring area this choice can change the defaulter's final score; it is only a timeout default, and the player on the right is prompted first |
  | Which container goes into which container lot when a Bank auction won with containers is paid | the auction winner | place in payment order, by the same fixed colour order |
  | Where returned containers go after an outbid (R-RULE-8f) | the outbid player | back to the lots they came from (the reserve-token positions) |

- **Rationale:**
  - Colour choices never change counts. The specs model counts only, and every invariant holds whichever choice is made.
  - The defaults are deterministic, so a replay of the event log reproduces them.

## Delivery auction (R-AUC)

### R-AUC-1: Sealed bids, digitally
- **Question:** How are face-down bids represented, and what does an accepted bid do?
- **Rulebook:** "Each of your opponents secretly places any amount of cash from their hand facedown in front of themselves" (pg. 15). Bluff cards (pg. 16) are omitted (R-RULE-16).
- **Ruling:**
  - A bid is an integer ≥ 0 resolved through a `bid` decision.
  - When accepted, the amount moves at once from the bidder's hand into escrow. A runoff bid is validated against what is left in the hand.
  - Escrow goes back to the hand at settlement, except an accepted winner's.
  - Other parties see nothing of a bid until the phase closes, not even whether it was made, apart from the loans taken with it, which are public at once (R-AUC-7).
- **Rationale:** Without escrow, a runoff bid can exceed the bidder's cash (SPEC_NOTES DA-F6).
- **Note (timing of the return):** the rulebook has the losers return their bids at the reveal ("Everyone except the highest bidder returns their bid to their hand", pg. 15, step 2). Returning them at settlement instead changes nothing a player can do: a bidder who is not tied for the highest bid has no decision before settlement, and the tied bidders keep their bids for the runoff ("Without returning their initial bid", pg. 16). The amounts are public from the reveal on (R-AUC-7).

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
  - For the seller this holds for either action, accept or buyout: the loans are taken before settlement. The timeout default (R-AUC-4) takes none.
  - Outside decisions, loans are offered as part of the player's own turn moves, and at every prompt where a payment or bid is pending (R-RULE-29).
  - The model scales this down to at most one loan per decision.
- **Rationale:** A loan changes nothing except cash in hand, and cash only matters when a decision spends it. Folding loans into decisions keeps R-PROTO-1, under which all state changes are decisions.

### R-AUC-7: What each party sees, and when
- **Question:** What may the seller and the other bidders see during the auction?
- **Rulebook:** bids are face down until "All opponents reveal their bids" (pg. 15). The runoff bid is "facedown" until revealed (pg. 16).
- **Ruling:**
  - Every party, the seller included, sees the following:
    - its own amounts and its own status (whether it has bid), always;
    - every initial bid, and that every bidder has bid, once the bid phase closes (at its fixed close, R-AUC-8);
    - every runoff bid, once the runoff closes;
    - when the open round closes (its bid window end), from the moment it opens.
  - Nothing else about amounts. The seller has no special access.
  - **Who has bid is sealed too** (owner decision, 2026-11-18). Until a round closes, nothing another party can observe changes when a bidder bids in it or times out:
    - views: another bidder's `hasBid` (in the runoff, `hasRunoffBid`) is `null`, "not shown", rather than true or false; its decision of the round stays in `waitingFor` until the round closes, resolved or not. So `waitingFor` lists every other bidder of an open round: it never shows who is still deciding;
    - events: every event of a bid or runoff bid (`decisionResolved`, `bidPlaced` / `runoffBidPlaced`, `bidEscrowed`) is private to the bidder, except its `loanTaken`; no bid closes its round;
    - loans (owner decision, 2026-11-18): a loan taken with a bid or runoff bid is public at once, like every loan (R-RULE-13): its `loanTaken` event is public and the bidder's public loan count includes it immediately. At the table the loan card goes next to the player's board as soon as it is taken (pg. 16), and the example there has a player take a loan before bidding. In the digital game a loan during an auction can only be taken together with a bid or runoff bid (R-AUC-6), so a loan during an open round shows the others that the player has bid; the owner accepts this, with what follows from it (below, "What a loan shows"). The reveal events still name the loans taken with each bid (`bidsRevealed` / `runoffRevealed` carry each bid's `loans`). An earlier derived ruling delayed such a loan until the reveal; the owner rejected it;
    - the server: each seat's events are numbered in its own sequence (1, 2, 3, ... over the events it may see), so another seat's private events never move a seat's `seq` or leave gaps it could count; deadlines that pass at the same moment (a round's bids and its close share one deadline) fire in one batch, waking each seat once; a submission for another seat's decision is `not_owner` whether it is open or resolved (R-PROTO-2).
  - **Not even the round's close tells who had bid** (owner decision, 2026-11-18): a round closes only at its fixed time, its bid window end, set when it opens and the same for everyone (R-AUC-8). Before the decision, a round closed on its last bid, so a bidder whose bid left the round open knew that another had not bid yet, and the bidder whose bid closed it knew it was the last; that known limit is gone. Now every seat, the other bidders included, observes the same until and at the close whether, when and how (a bid or a timeout) a bidder bids, apart from what a loan shows (below):
    - the bidders' own replies say only that their bid was accepted; the round stays open;
    - at the close, the bids still open time out ($0) and the round is revealed, in one batch of the server's deadline machinery, waking each seat once.
  - The human is a bidder like the others: its bid has the round's window, so the round never waits for it (see [Owner decisions](#owner-decisions)).
  - What a loan shows (accepted consequences of the owner's decision on loans, 2026-11-18). A bid or runoff bid taken with a loan is not sealed in these respects, for every party, the seller included:
    - that the player has bid, and when: its public `loanTaken` comes at the moment of the bid; so, between bidders who both borrowed, the order of their bids. Never that the borrower was the last, nor that another bidder has not bid: no bid closes its round;
    - a range for the amount: cash is derivable from the public log (R-RULE-13, rationale), and the clients we ship (the web client and the agent) take the fewest loans that cover the bid. So a bid with 1 loan is, by inference, between the bidder's cash + $1 and cash + $10, and one with 2 loans between cash + $11 and cash + $20. This is an inference, not a certainty: validation accepts more loans than needed (a $0 bid with a loan is legal).
    - The amount itself, and everything about a bid taken without a loan, stay sealed until the round closes.
  - Escrow movements are not public events until the reveal (see R-RULE-13).
  - A stored resolution is echoed only to its owner (R-PROTO-2).
  - Whether a bid or runoff bid was resolved by timeout (`by: timeout`) is hidden from everyone but its owner: a timed-out bid is known to be $0 (R-AUC-2), so revealing the timeout would reveal the amount. A timeout and a $0 bid look the same to the others, before and after the reveal.
- **Rationale:** Checked by TLC as `SealedBids` (`SealedAmounts` and `SealedStatus`), and as `FixedClose` and `CloseNeverWaits`: a round never closes in a bid's step and its close never waits for the bids (the model has no time; that the close time is fixed and independent of the bids is checked by the server's non-interference test). The naive variants leaked: showing running totals during the runoff (DA-F3), echoing a stored bid to a non-owner (DA-F1), showing who has bid (DA-F8), and closing a round on its last bid (DA-F10). Showing a loan taken with a bid at once (DA-F9) also shows that the bidder has bid; the owner accepts that (2026-11-18), so `SealedStatus` does not compare loan counts and `LoansPublic` requires them shown at once. Event counts, sequence numbers and wake-ups are outside the specs; the server's non-interference property test (`packages/server/test/sealed.test.ts`) compares everything a seat observes over the API, the other bidders included, up to and including the close, in runs that differ only in another bidder's bid, after taking out exactly that bidder's public loans.

### R-AUC-8: Phase boundaries
- **Question:** When does the bid phase or the runoff close?
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:**
  - A sealed round (the bids, or the runoff) closes at a fixed time, its bid window end (owner decision 2026-11-18, R-AUC-7): `deadlines.bidWindowMs` after it opened, by default the agent deadline, at most 60 s. It never closes earlier, not even with every bid in. The round has a `roundClose` decision, owned by the seller but never submitted (while the round is open, a submission for it is rejected the same way whatever the bids; once closed, it is echoed as `already_resolved`, `by: timeout`); every bid decision of the round, the human's included, and the `roundClose` have the window end as their deadline. At that time the server times out the bids still open ($0, R-AUC-2, R-AUC-3), then resolves the `roundClose`, all in one batch.
  - The round closes in the transaction that resolves its `roundClose`. The next decisions are issued in that transaction too: runoff decisions to the tied bidders in turn order after the seller, with the runoff's own `roundClose`, or the seller decision.
  - After a restart the window end is read back from the decision table; a window that ended while the server was down closes at boot.
  - Games saved before this decision finish the auction they were in under the old rule (a round closed in the transaction of its last bid); every auction opened after the reopening closes at a fixed time.
  - The bid decisions are issued in the transaction of the Sail to Container Island, one per opponent, in turn order after the seller. Their order of resolution never matters: each bid only moves its own bidder's cash into escrow.
  - There is exactly one runoff (R-RULE-5c).
- **Rationale:** A close at a fixed time tells no one who had bid (DA-F10). Atomic transitions leave no window where a round is "closed" but its next phase not yet open. The window end is one deadline for the whole round: the server fires due deadlines in (deadline, id) order, so the bids always time out before their round's close, whatever order the clock fires tied timers in.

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
- **Rulebook:** "you can't spend any cash you placed on the tile for any purpose (even to pay loan interest; …)" (pg. 12). Containers on the container bid tile leave reserve tokens that count against storage (pg. 13).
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
  - `specs/BankAuction.tla` models both rules (`AuctionLimits`). `BankAuction_5p.cfg` checks two tokens on the board, so every Bank payment has to skip a token lot of its kind.
- **Rationale:** A 5-player game is possible (1 human + 4 agents).

### R-BANK-4: Game end with two active auctions
- **Question:** With 5 players, two Bank auctions may be active when the game ends, and both "immediately" go to their high bidders (pg. 18). In which order? Each lot under a token is frozen and every payment skips it, so both winners receive the same in either order; only the leftover contents of the other Bank lots differ, and those do not affect scoring.
- **Rulebook:** not in rulebook — digital adaptation.
- **Ruling:**
  - The auctions resolve one at a time, in turn order starting with the active player (who triggered the end).
  - Each payment skips any lot that still carries a token.
- **Rationale:** A fixed order keeps the event log reproducible. The model resolves the auctions in any order (`ResolveAtEnd`), and every invariant holds for every order.

---

## Game rules (R-RULE)

These rulings come from the rulebook audit. Pages are printed pages.

### R-RULE-1: "Player on your right"
- **Question:** Who receives union wages, and who makes default decisions, given that turns go clockwise?
- **Rulebook:** "Pay $1 to the player on your right" (pg. 8); "the player to your right decides" (pg. 17); "Players take turns clockwise" (pg. 6).
- **Status:** Settled by the rulebook (table geometry).
- **Ruling:** The previous player in turn order: seat (i − 1) mod N.
- **Rationale:** With clockwise play, the player on your right is the one who played just before you.

### R-RULE-2: Produce that yields zero, or a short supply
- **Question:** Is Produce legal if it would produce 0 containers? Is the $1 still paid? What if the supply is out of one of your colours?
- **Rulebook:** "Union wages always cost $1, no matter how many containers you produce." "You must produce as many containers as you are able to, up to your factory storage limit" (pg. 9).
- **Status:** Ambiguous for the zero case; settled for a short supply.
- **Ruling:**
  - Produce with n = 0 is legal if the player can pay the $1. The wage is paid and the factory reprice (step 3) still happens.
  - A colour with no containers left in the supply produces nothing. The other factories produce normally.
- **Rationale:** "No matter how many" includes zero. A zero Produce is just a costlier Reprice that uses up the once-per-turn Produce, so it gives no advantage.

### R-RULE-3: The exact production constraint
- **Question:** What constraint does the engine enforce?
- **Rulebook:** pg. 9 (above) and pg. 13: reserve tokens count toward the limit.
- **Status:** Settled by the rulebook.
- **Ruling:**
  - n = min(limit − stored − reserve tokens in the factory district, number of owned colours with supply ≥ 1).
  - The player picks exactly n distinct owned colours that are available.
  - Fewer than n is illegal. If n equals the number of available colours, the choice is forced.
- **Rationale:** This is the direct reading. The pg. 13 example (limit 6, 4 containers + 1 token, "can only produce 1 more") confirms that tokens count.

### R-RULE-4: Sailing to Container Island with an empty ship
- **Question:** May a player sail to Container Island with an empty ship?
- **Rulebook:** "you must immediately auction off the containers it is carrying" (pg. 15). The rulebook says nothing about an empty ship.
- **Status:** Silent.
- **Ruling:** Illegal. The engine does not offer this move.
- **Rationale:** An auction of nothing is meaningless, and the move has no legitimate use.

### R-RULE-5: Delivery auction edge cases
- **5a. All bids are $0.**
  - **Rulebook:** opponents bid "any amount"; "You can choose to play only $0 cards" (pg. 16). The Classic variant's "must bid at least $1" (pg. 20) implies that $0 is legal in the standard game.
  - **Status:** Settled.
  - **Ruling:** $0 is valid. If all bids are $0, everyone ties and a runoff follows.
- **5b. Exactly one bid above $0.** Settled: that bidder wins. A game always has at least 2 opponents.
- **5c. Ties and the runoff.**
  - **Rulebook:** pg. 16.
  - **Status:** Settled.
  - **Ruling:**
    - Only the tied players take part in the runoff.
    - Runoff bids may be $0.
    - There is exactly one runoff.
    - If the totals are still tied, the delivering player picks the winner among them. There is no second runoff.
- **5d. What the seller may choose, and when.**
  - **Status:** Settled, with a small ambiguity about timing.
  - **Ruling:**
    - After the winner is known, the seller chooses to accept or buy out.
    - If a tie survives the runoff, the seller either picks a winner and accepts, or buys out without picking anyone ("all tied bidders return their bids", pg. 16).
    - The buyout price is the tied total.
  - **Note:** the spec's seller choice carries a `winner` field even for a buyout. It is irrelevant there, because every finalist has the same total. The engine's buyout choice has no `winner`; its accept choice requires one only while finalists are tied, and accepts one naming the single finalist. Either choice may carry loans (R-AUC-6).
- **5e. Buyout for $0.** Settled by arithmetic: allowed. The Bank receives nothing and the seller keeps the containers.
- **5f. Seller takes a loan to fund a buyout.**
  - **Rulebook:** loans "at any time during the game… (even during delivery auctions)" (pg. 16). The free-action ban applies only "after the auction ends" (pg. 15).
  - **Status:** Settled.
  - **Ruling:** Allowed, before paying. If the seller cannot pay even after taking every loan available, buyout is not available. This agrees with R-AUC-5 and R-AUC-6.
- **5g. Bidders take loans before bidding or before the runoff.**
  - **Rulebook:** "Red starts a delivery auction. Blue takes a loan before bidding" (pg. 16).
  - **Status:** Settled.
  - **Ruling:** Allowed (R-AUC-6).
- **5h. Runoff bid of $0.** Settled: allowed.
- **5i. Cash on the cash bid tile.**
  - **Rulebook:** "can't spend any cash you placed on the tile for any purpose" (pg. 12).
  - **Status:** Settled.
  - **Ruling:** That cash cannot be used for delivery bids or anything else. Hidden cash in hand excludes it (R-BANK-2).
- **5j. Price and subsidy after a runoff.**
  - **Rulebook:** "Collect the highest bid plus an equal amount" (pg. 15).
  - **Status:** Settled.
  - **Ruling:** The winner pays the total (initial + runoff bid). The subsidy equals that total.

### R-RULE-6: End of turn after a delivery auction
- **Question:** Is anything allowed after a delivery auction? Is an earlier Call Bank in the same turn fine?
- **Rulebook:** "your turns ends immediately. You may not take another action or use any free actions after the auction ends (including repaying Bank loans; …)" (pg. 15); "your turn ends immediately, even if you have not taken 2 actions" (pg. 11).
- **Status:** Settled.
- **Ruling:**
  - Nothing more is allowed after the auction: no actions, no free actions, no loan repayment.
  - The ship stays at Container Island; it can leave only by a Sail to the ocean on a later turn (pg. 11, option A: "If your ship is at any island or harbor, move it to the ocean").
  - Loans may be requested during the auction, to bid or to fund a buyout, but not after it.
  - An earlier Call Bank, or a Bank auction won at turn start, does not restrict delivery.
- **Rationale:** Direct reading.

### R-RULE-7: Call Bank and the game-end trigger
- **7a. Produce after Call Bank.**
  - **Question:** A player has already called the Bank this turn. Is a Produce that would trigger the game end legal?
  - **Rulebook:** "You can't take a Call Bank action in the same turn that you … end the game" (pg. 12). "You can't use a Call Bank action during the same turn that you trigger the end of the game (either to start a new auction or bid in an active auction)" (pg. 18).
  - **Status:** Ambiguous. **Decided by owner, 2026-11-11.**
  - **Ruling:** The two events never happen in the same turn, in either order.
    - After a Call Bank this turn, a Produce whose mandatory output would empty a second colour of the supply is illegal.
    - If the player has a choice of colours (over the storage limit), they must choose a set that does not trigger the end, if one exists. Produce is legal only if such a set exists.
    - The engine pre-computes this.
  - **Rationale:** The rule exists to stop the game-ending player from placing an unanswerable Bank bid. A bid placed earlier in the same turn is just as unanswerable.
- **7b. What triggers the end.** Settled (pg. 18): the supply has 0 containers in at least 2 colours.
- **7c. Which actions can trigger it.**
  - **Status:** Settled by analysis.
  - **Ruling:** Only Produce, during play. Every other move goes board to board, and the supply only gains containers at setup and in final-scoring discards. The engine checks the trigger after every Produce, and may also check after any supply change.

### R-RULE-8: Bank auction details
- **8a. Minimum opening bid.**
  - **Rulebook:** only the raise rule is stated: "at least $1 more" / "at least 1 more container" (pg. 12–13).
  - **Status:** Silent.
  - **Ruling:** The opening bid is at least $1, or at least 1 container. This is modelled as `BidsWellFormed`.
  - **Rationale:** Offering nothing is not a bid. Free lots would break the Bank's economic role ("helps prevent the economy from stalling", pg. 20).
- **8b. Outbidding yourself.** Settled: not allowed ("outbid the opponent who currently has the highest bid", pg. 12). It cannot arise anyway, because the holder wins at the start of their next turn.
- **8c. Starting an auction on an empty lot.**
  - **Status:** Silent.
  - **Ruling:** Allowed. The engine may warn the player.
  - **Rationale:** Do not invent a prohibition.
- **8d. Can lot contents change during an auction?**
  - **Status:** Settled.
  - **Ruling:** No (pg. 15). Only winning a lot removes its contents. This is modelled as `TokenLotFrozen`.
- **8e. Turn-start order for the winner.**
  - **Status:** Settled.
  - **Ruling:**
    1. Interest, with default if needed.
    2. For each auction you hold: pay the Bank, collect, clean up.
    3. Actions.
  - Winnings cannot pay this turn's interest (pg. 15).
  - With 5 players, a player can never hold two tiles at once.
- **8f. Container bids.**
  - **Status:** Settled, apart from a digital adaptation.
  - **Ruling:**
    - Only containers from the factory and/or harbor districts may be bid (pg. 12).
    - Each bid container leaves a reserve token in its origin district, and the token counts against that district's limit (pg. 13).
    - Containers on the tile cannot be bought, sold or rearranged.
    - When outbid, the containers return to their origin districts and their owner places them in any lots there: a free out-of-turn reprice of the returned containers only (pg. 13).
    - Digital: the outbid player is prompted at once (R-PROTO-7). On timeout, the containers go back to the lots they came from, which the engine recorded as the reserve-token positions.
    - Reserve tokens are unlimited. They are only a reminder.
- **8g. Distribution order.**
  - **Status:** Settled.
  - **Ruling:**
    - Each payment starts again at lot I (pg. 14 a; the pg. 17 example). There is no carry-over between payments.
    - Skip any lot with a token.
    - The Bank auction winner chooses which container goes into which lot (pg. 15). In a default, the player on the right chooses (pg. 17).
- **8h. How many auctions.**
  - **Status:** Settled.
  - **Ruling:** With 3–4 players, at most one active auction at a time, and any number over the game. With 5 players, at most one active cash auction and one active container auction (pg. 14).
- **8i. Which tile goes with which lot.**
  - **Status:** Settled.
  - **Ruling:**
    - A container lot takes the cash bid tile; a cash lot takes the container bid tile (pg. 12).
    - A cash bid is paid into the cash lots and a container bid into the container lots.

### R-RULE-9: Holding area and loading at the Bank
- **Question:** Does the holding area have a capacity? When can containers be loaded from it?
- **Rulebook:** no capacity is given (pg. 6, 14). "When you move to the Off-Shore Bank, you may load any number of containers from your holding area onto your ship, for free" (pg. 11).
- **Status:** Silent on capacity; ambiguous on loading later.
- **Ruling:**
  - The holding area is unlimited.
  - Loading happens only as the anchor action on arrival by Sail, up to free ship capacity. Loading fewer than all is allowed.
  - There is no regular action to load while already docked.
  - Containers won while the ship is already at the Bank cannot be loaded until the ship sails out and back.
  - Anchor actions are taken right on arrival, before the next action.
- **Rationale:** The action list (pg. 7) has no load action. The pg. 10 TIP gives a second route only for Harbor Purchase.

### R-RULE-10: Harbor and Factory Purchase scope
- **Status:** Settled.
- **Ruling:**
  - Harbor Purchase can be a regular action while docked at an opponent's harbor (pg. 10 TIP), including one you arrived at earlier this turn.
  - Factory Purchase: any number of containers from one opponent, limited by your harbor limit including reserve tokens, with no discards (pg. 9).
  - You can never buy from yourself.
  - A ship never enters its owner's harbor (pg. 6).
  - Several ships may share a harbor (pg. 4, 10 images).
- **Rationale:** Direct reading.

### R-RULE-11: Repricing scope
- **Status:** Settled.
- **Ruling:**
  - Reprice rearranges one district (pg. 10).
  - Produce step 3 may rearrange the whole factory district (pg. 8).
  - Factory Purchase step 3 may rearrange the whole harbor district (pg. 9).
  - Factory rearrangement happens only via Produce or Reprice (pg. 9), plus the outbid return (pg. 13).
  - Harbor rearrangement happens only via Factory Purchase, Reprice or the outbid return.
- **Rationale:** The harbor has no explicit restriction, so the factory's principle is applied to it.

### R-RULE-12: Loans and interest
- **12a. Short of cash at the interest step.**
  - **Status:** Settled.
  - **Ruling:**
    - With fewer than 2 loans, the player must take a new loan and pay.
    - With 2 loans, they default once per unpaid $1. Example: 2 loans and $1 in hand: pay $1 and default on the other loan.
    - A player may not choose to default while they can pay.
    - Modelled in `PayInterest`.
- **12b. Does a loan taken to pay interest accrue interest that turn?**
  - **Status:** Silent.
  - **Ruling:** No. Interest due = $1 × the number of loans held when the interest step begins.
  - **Rationale:** "At the start of your turn … for each outstanding loan you have" (pg. 17).
- **12c. Who decides during a default.** Settled: the player on the right (R-RULE-1) chooses the container within a location and the colour placed in each lot (pg. 17).
- **12d. Containers on the container bid tile.**
  - **Status:** Silent.
  - **Ruling:** Not seizable: they are in none of the 5 listed locations. This can arise, because the tile holder pays interest before winning. Modelled in `PayInterest`.
  - **Rationale:** "no containers the Bank can legally seize" (pg. 17) implies that some containers are not seizable.
- **12e. Repaying.** Settled: only on your own turn, after interest, and not after collecting in your own delivery auction (pg. 17).
- **12f. Borrowing during other players' turns.** Settled: allowed (pg. 16). See R-AUC-6 for how a client does it.
- **12g. Default in the Classic variant.** Standard rules: seized containers go to the Bank container lots. Classic: they are removed (pg. 20).
- **12h. Interest and seized containers are each one payment.**
  - **Rulebook:** "Distribute the total interest you pay among the Bank's cash lots, following the rules on pg. 14" (pg. 17); "Distribute the seized containers among the Bank's container lots, following the rules on pg. 14" (pg. 17).
  - **Status:** Settled.
  - **Ruling:** A turn's interest is one payment, and the containers seized in one default are one payment. Each starts at lot I and skips lots with an auction token (R-BANK-1, R-RULE-8g). Example: 2 seized containers with a token on container lot I go to lots II and III, in the payment order the player on the right chooses.
- **12i. Fewer seizable containers than unpaid loans.**
  - **Rulebook:** "For each loan you can't pay interest on, the Bank seizes 1 container from the first location below where you have at least 1 container" and "In the rare event you have no containers the Bank can legally seize, the Bank forgives your unpaid interest for the current turn only" (pg. 17).
  - **Status:** Settled by the per-loan wording. This agrees with `PayInterest` in specs/BankAuction.tla (seized = min(unpaid, seizable)).
  - **Ruling:** Each unpaid loan is settled on its own. While a seizable container is left, it is seized; the loans left over when none is left have their interest forgiven for this turn. Example: 2 unpaid loans and 1 seizable container: 1 container is seized and $1 is forgiven.

### R-RULE-13: Hidden and public information
- **Rulebook:** "Your available cash and bluff cards are kept secret in your hand throughout the game" (pg. 5). Scoring cards are secret (pg. 3). Delivery bids are face down until revealed (pg. 15).
- **Status:** Settled for what is secret; digital adaptation for derivability. **Decided by owner, 2026-11-11.**
- **Public:**
  - all board contents (factory and harbor lots with prices, ships and cargo, holding areas, scoring areas, Bank lots);
  - loans per player, at once (a loan taken with a sealed bid included, owner decision 2026-11-18, R-AUC-7);
  - bid tiles (cash bids are face up);
  - buildings;
  - revealed delivery bids.
- **Secret:**
  - cash-in-hand totals;
  - the scoring card;
  - unrevealed delivery and runoff bids.
- **Ruling:**
  - Cash totals are never shown to other players.
  - The full public event log of public transactions is kept.
  - Hidden values never appear in other players' views, apart from bids once revealed (R-AUC-7).
  - What a player's view (`viewFor`) contains (digital adaptation, no new rule):
    - the public items above, the turn state, and the supply's containers, factories and warehouses. The supply's cash ledger is left out: the cash supply is unlimited (R-RULE-20), so the ledger is not a game component, and with the Bank lots and bid tiles it would give the sum of all hands at a glance;
    - the viewer's own cash, scoring card, sealed bids and escrow;
    - for each delivery bidder, its amounts only once revealed, and whether it has bid only once its round has closed (the viewer's own status always, R-AUC-7); never another bidder's escrow;
    - the viewer's own open decisions with their legal moves, and the id, kind and owner of every other open decision (already public through `decisionOpened`); during an open sealed round, every other bidder's decision of that round, resolved or not (R-AUC-7);
    - once the game is finished, the final scores, which reveal every scoring card and cash total (pg. 18, R-RULE-14). The scoring areas still hold the discarded containers (scoring moves nothing); a client shows the discards from `scores.players[i].island.discard`;
    - never the seed or the PRNG state, not even after the game ends (they would reveal the undealt scoring cards, R-RULE-31).
- **Rationale:** At the table, every transfer is visible and starting cash is known. Note: with a public log, LLM agents can derive cash exactly, while a human usually cannot.

### R-RULE-14: Final scoring details
- **Status:** Settled (pg. 18–19).
- **Ruling:**
  - Order: discard, island, leftovers, loans, winner.
  - The two-value check uses the scoring area before the discard.
  - Tie for the most common colour: the player chooses among the tied colours, but if the two-value colour is among them it must be discarded.
  - The engine may auto-resolve the discard: the forced two-value colour if it is tied, otherwise the tied colour with the lowest card value. Report it as automatic.
  - Leftovers: $3 per container on the ship or in the holding area, $2 in the harbor, $0 in the factory.
  - Loans: −$11 each.
  - Winner: highest total. Tiebreak: most containers in the factory district, then a shared victory. Negative totals are allowed.
  - An empty scoring area discards nothing and scores $0.
  - Representation (digital adaptation): final scoring reads the finished state and moves nothing. The discarded containers stay in the scoring area and no scoring cash is paid; the itemised scores (`finalScores`, carried by the public `gameFinished` event) say what each step would move. The finished state therefore still shows each scoring area as it was at the game end, and every conservation invariant holds unchanged. A client showing the discards (crossed out, as on pg. 19) takes them from `scores.players[i].island.discard`, not from the scoring area. The scores reveal every scoring card and cash total, which is correct only once the game is finished (pg. 18: players reveal their cards and count their cash).
- **Rationale:** The discard choice never changes two-value eligibility or the tiebreak, so maximising money is always right. The pg. 19 example matches.

### R-RULE-15: Game-end sequence
- **Status:** Settled.
- **Ruling:**
  - The trigger player completes the whole turn, including a delivery auction, which then ends the turn.
  - The game then ends: no further turns and no interest.
  - Active Bank auctions resolve for their holders, who pay the Bank and collect. Containers won go to the holding area ($3 each).
  - Then final scoring follows.
- **Rationale:** pg. 18. Modelled in `EndTurn` (game-end resolution).

### R-RULE-16: Bluff ($0) cards
- **Rulebook:** "use one or both of your $0 bluff cards to disguise how many cards you are bidding" (pg. 16).
- **Status:** Digital adaptation.
- **Ruling:**
  - Bluff cards are omitted.
  - Bids are integers ≥ 0, and cash is an integer, not cards.
  - Opponents see only "has bid / has not bid".
- **Rationale:** Bluff cards only hide the card count of a face-down bid. A sealed digital bid shows no count.

### R-RULE-17: Can a purchase or bid be zero?
See R-RULE-26 (purchases) and R-RULE-8a (Bank bids). Delivery bids may be $0 (R-RULE-5a).

### R-RULE-18: First player
- **Status:** Settled.
- **Ruling:** Random (pg. 3 #14, the alternative).

### R-RULE-19: Ship start location
- **Status:** Settled.
- **Ruling:** All ships start in the single abstract ocean (pg. 3 #8). The ocean has no positions.

### R-RULE-20: Making change, cash supply and denominations
- **Status:** Settled; silent on cash running out.
- **Ruling:**
  - Cash is an integer, and change-making is implicit (pg. 5).
  - The cash supply, which also pays the subsidy, is unlimited.
- **Rationale:** No rule exists for the cash supply running out.

### R-RULE-21: The building supply running out
- **Rulebook:** "You may choose any factory color in the supply that you don't already have" (pg. 8). Supply counts are on pg. 2.
- **Status:** Settled for factories; silent for warehouses, but implied by the component counts.
- **Ruling:**
  - A factory can be built only in a colour still in the factory supply that the player does not own.
  - A warehouse can be built only if one remains in the supply.
  - Otherwise that Build option is illegal.
- **Rationale:** The supply counts are deliberately limited ("Return all unused components to the box", pg. 2).

### R-RULE-22: Lot prices changing between seeing and buying
- **Status:** Settled by structure.
- **Ruling:** The price paid is the lot price at the moment of the purchase.
- **Rationale:** Prices change only during their owner's Produce, Factory Purchase, Reprice or outbid return, and none of these can interleave with another player's purchase. R-PROTO-7 keeps this true digitally.

### R-RULE-23: Paying for things you can't afford
- **Status:** Settled by implication.
- **Ruling:**
  - Every payment is made in full from cash in hand, excluding bid-tile cash.
  - Loans may be taken to cover a payment.
  - An action whose cost cannot be met even after borrowing is illegal.
  - Interest has its own rules (R-RULE-12).

### R-RULE-24: Turn-step labels
- **Status:** Editorial.
- **Ruling:** "WIN BROKER AUCTION" (pg. 6) and "Win Bank Auction" (pg. 20) are the same step.

### R-RULE-25: Taking fewer than 2 actions, or passing
- **Rulebook:** "Take 2 actions" (pg. 6); "even if you have not taken 2 actions" (pg. 11).
- **Status:** Silent.
- **Ruling:** A voluntary "end turn" is allowed after 0 or 1 actions. This is the `end` choice in `specs/ActionSubmit.tla`.
- **Rationale:** At the table, a player can always waste an action.

### R-RULE-26: Zero-quantity purchases
- **Rulebook:** "buy any number of containers" (pg. 9, 10).
- **Status:** Ambiguous.
- **Ruling:**
  - A Factory or Harbor Purchase taken as one of the 2 actions buys at least 1 container.
  - Declining the free anchor Harbor Purchase is simply not taking it.
- **Rationale:** A zero purchase is equivalent to a Reprice or a no-op. R-RULE-25 already allows passing.

### R-RULE-27: Delivering a partial load
- **Status:** Settled.
- **Ruling:** All containers on the ship are auctioned and delivered together ("place all containers on your ship", pg. 15).

### R-RULE-28: Who must bid in a delivery auction
- **Status:** Settled.
- **Ruling:** Every opponent bids, possibly $0 ("Each of your opponents secretly places any amount", pg. 15). On timeout, the bid is $0 (R-AUC-2).

### R-RULE-29: Out-of-turn decisions (digital)
- **Status:** Digital adaptation.
- **Out-of-turn decisions:**
  - delivery bids and runoff bids;
  - loan requests;
  - placing returned containers after being outbid;
  - default choices by the player on the right.
- **Ruling:**
  - Each gets an explicit prompt (a decision, R-PROTO-1).
  - Loan requests are offered at every prompt where a payment or bid is pending (R-AUC-6).
  - Defaults:
    - bid $0;
    - returned containers go back to the lots they came from;
    - default choices by the player on the right: as in R-PROTO-8. In the harbor and factory districts, the container from the lowest-priced lot, ties broken by the fixed colour order red, yellow, green, blue, white; in the scoring area, ship and holding area, the colour order alone; seized colours are paid into the Bank lots in that colour order. This default is arbitrary, so the choice is still prompted first and the default applies only on timeout;
    - the Bank auction winner's container-per-lot placement: the fixed colour order of R-PROTO-8.
  - The active player's turn waits for these decisions (R-PROTO-7).

### R-RULE-30: Container identity and "never ship your own containers"
- **Status:** Settled by structure.
- **Ruling:**
  - Containers have only a colour and a location.
  - The ban is enforced by the action rules: purchases only from opponents, and no docking in your own harbor.
  - Containers that reach the Bank may be won and delivered by anyone, including the player who produced them.

### R-RULE-31: Scoring-card distribution
- **Status:** Settled (the deal). Card 5 was inferred and is now confirmed by the owner.
- **Ruling:** Shuffle the 5 cards ([Rules data](#rules-data)) and deal 1 per player. Undealt cards stay hidden.

### R-RULE-32: Classic variant
- **Status:** Out of scope; noted only.
- **Summary (pg. 20):**
  - No Bank board, auctions, tokens, tiles or bluffs.
  - Interest goes to the supply.
  - Seized containers are removed.
  - Delivery bids are at least $1 unless the bidder has no cash.
  - A buyout is paid to the supply.
- The engine could support it later behind a flag.

### R-RULE-33: The once-per-turn limit and the outbid return
- **Status:** Settled.
- **Ruling:** The outbid return's reprice is not a Reprice action. It uses no action and does not count toward any per-turn limit.

### R-RULE-34: Holding tiles at another player's turn start
- **Status:** Settled.
- **Ruling:** A bid tile is won only at its holder's own turn start (pg. 14–15), or at game end (R-RULE-15). This is modelled in `WinAuction`.

### R-RULE-35: A Reprice that moves nothing
- **Question:** Is a Reprice legal if it leaves every container where it is, or if the chosen district is empty?
- **Rulebook:** "Choose 1 district on your board. Rearrange any number of your containers in that district to set new prices for them." (pg. 10)
- **Status:** Settled by the rulebook ("any number" includes zero).
- **Ruling:** Legal. It uses one action and changes nothing. The arrangement must hold exactly the district's containers.
- **Rationale:** Like passing (R-RULE-25), a wasted action gives no advantage.

### R-RULE-36: A dead economy that cannot reach the game end
- **Question:** What happens when no player can do anything that moves the game toward its end?
- **Rulebook:** not addressed. The only end condition is the supply running out of 2 colours (pg. 18); unpaid interest with nothing left to seize is forgiven "for the current turn only" (pg. 17).
- **Status:** Decided by the owner (2026-11-18).
- **Facts:**
  - The state, during play (no delivery auction in progress):
    - every player has $0 in hand and is at 2 loans (anyone below 2 can borrow $10 at any time, pg. 16, then pay the wage and produce);
    - no container is on any board (factory and harbor districts, ship, holding area), except possibly in a scoring area;
    - no Bank auction is active: no bid tile is held (the holder of a container bid on a cash lot would win that lot's cash at its turn start and restart the economy).
  - Interest then goes unpaid, any scoring-area containers are seized, and from then on the interest is forgiven every turn (pg. 17).
  - From there no Produce ($1 wage), purchase (no seller has containers), Call Bank (the minimum opening bid is $1 or 1 container, R-RULE-8a, and nobody has either), or Build (no cash) is possible, so the supply never empties and the game cannot reach its end condition.
  - The protocol is never stuck: a pass is always legal, so turns would keep passing (R-RULE-25).
  - It requires every player, the human included, to be bankrupt. Random play in the engine's property tests reaches it in about 0.2–0.5% of games.
  - The check is exact, not complete: a state where every hand is $0, every player is at the loan limit and the Bank cash lots are empty, but containers are still on boards, also cannot reach the game end (nobody can pay for them, and a container bid wins no cash), yet it is not detected at once. The interest defaults then seize those containers turn by turn until the boards are empty and the check fires.
- **Ruling:**
  - When the game reaches that state, it ends at once and goes to the normal final scoring (pg. 18-19, R-RULE-14). Scoring-area containers still there are scored; they are not seized first. "At once" is read as the next turn boundary, before the next interest step.
  - The engine checks the state at every turn boundary: when a turn ends (before the next turn's interest), and when a turn's start steps (interest, a default and its seizure, a Bank win) are done, before its first move. The check is `isDeadEconomy` in `packages/engine/src/dead-economy.ts`.
  - Only that state ends the game. A stalled game that someone could still restart (a player with $1, a loan left to take, a container on a board, a held bid tile, a delivery auction) plays on. Except that a seat that has stopped taking its turns counts as stranded, whatever it holds (R-RULE-37).
  - The `gameFinished` event says why the game ended: `reason` is `supplyExhausted` or `deadEconomy`, or `idleSeats` for the extension to idle seats (R-RULE-37). A finished player view carries the same `endReason`. For `deadEconomy`, the event log and the final scoring ceremony say that no one could act any more.
- **Rationale:** Nothing can change any more except seizures of scoring-area containers and wasted moves, so passing turns forever only keeps the players from their scores.

### R-RULE-37: Idle seats in a dead economy
- **Question:** A seat whose agent is dead (or whose human is away, with a deadline) only passes, by timeout, and keeps its cash. What if everyone else is stranded?
- **Rulebook:** not in rulebook — digital adaptation.
- **Status:** Decided by the owner (2026-11-21): "A dead seat counts as stuck. A seat that has missed every turn since some point counts as having no possible move, so the dead-economy rule ends the game and scores it." It extends R-RULE-36.
- **Facts:**
  - A missed turn is a pass (R-PROTO-4) and a missed bid $0 (R-AUC-2), so a dead seat never spends its cash. R-RULE-36 needs every player at $0, so it never fires while a dead seat has cash.
  - Once the seats still playing are at the loan limit with empty hands and nothing left to sell, nobody can make progress: they cannot pay for anything, and the dead seat never buys, produces or sails. Turns pass forever.
  - The launcher's dead-agent game (3 players, short, one agent killed early): in an engine-only simulation of that game over 300 move orders, about 1 in 8 ended so. The full-stack test had to stop such games after 45 turns without progress.
- **Ruling:**
  - **Missed turn.** A seat's own turn in which it resolved none of the turn's decisions itself: each was resolved by a timeout, and so the turn ended by a timeout. A turn the seat played even in part (a loan taken, one action, the placement of a Bank auction it won at its turn start) is not missed. A seizure at its turn start is not the seat's own decision: it belongs to the player on the defaulter's right (R-RULE-12c), and resets that player's count, like any decision it resolves itself. Any decision the seat resolves itself, in its turn or not (a bid, a seller decision, a re-placement), sets its count back to 0. A missed bid does not count, only turns do. A sealed round's `roundClose` belongs to no one here: the server always resolves it.
  - **Idle.** A seat is idle when its last 2 own turns were both missed (`IDLE_AFTER_MISSED_TURNS` in `packages/engine/src/rules.ts`).
  - **The end.** At every turn boundary, where R-RULE-36 is checked, the game also ends at once and goes to the normal final scoring when: no Bank auction is active, no delivery auction is in progress, at least one seat is idle and at least one is not, and every seat that is not idle is stranded as in R-RULE-36 ($0 in hand, at the loan limit, no container outside its scoring area). The idle seats' own cash, loans and containers do not count. `isDeadEconomy` in `packages/engine/src/dead-economy.ts` checks both rules.
  - **Every seat idle.** Then this rule does not apply: the game ends only by the supply or by R-RULE-36 (every seat stranded, idle or not). With nobody playing there is no one whose being stuck makes the game over, and any seat may come back.
  - **The human.** The same rule, but only a seat with a deadline can miss a turn. By default the human has none (R-PROTO-3), so it is never idle and the game waits for it. With `--human-deadline-ms`, a human who stays away is idle after 2 missed turns like an agent. "Auto-pass my turns" submits the passes as the human's own, so an auto-passing human is not idle.
  - **Why the idle seat's assets do not block the end.** Containers in its factory or harbor district could only be bought for cash, and the stranded seats have none and cannot borrow. Its ship and holding area move only on its own actions, which it never takes. Its timeouts pay no one: a pass, a $0 bid, the automatic seizure and placement choices; it never sells at the island, because it never sails. Interest on its own loans goes into the Bank's cash lots, which only a container bid could win, and a default seizes its containers into the Bank's container lots, which only cash could win. So nothing it holds can reach a stranded seat.
  - **Stalls it does not cover.** None of these is a regression: each stalled the same way before this decision, and each still plays on, turn after turn of passes.
    - A human on "Auto-pass my turns" who still has cash, while every other seat is stranded: auto-pass submits the passes as the human's own, so the human is not idle (and by default has no deadline to miss).
    - Every seat idle: see above; only the supply or R-RULE-36 ends such a game.
    - A seat still playing that has cash but only passes (a live agent, or a human passing by hand): it resolves its own turns, so it is not idle, and it is not stranded.
  - **Auctions still block it.** As in R-RULE-36, the end waits while a Bank auction is active or a delivery auction is in progress: their settlement moves cash and containers. So it waits even for an idle seat's Bank auction, which its holder wins at its next turn start (R-RULE-8e); the boundary after that ends the game.
  - **Reason.** The `gameFinished` event has `reason: "idleSeats"` and lists the idle seats in `idle`; the finished view's `endReason` is `"idleSeats"`. The event log names the seats that stopped taking turns, the final scoring ceremony says that the players still taking their turns could not act any more, and the launcher's "game finished" line says that the game ended early.
  - **Replays.** The missed-turn count is part of the engine state, computed only from who resolved each decision (`resolve`'s `by`, the server's `resolved_by`), never from a clock. A replay of the resolution log after a restart rebuilds it exactly.
  - **Old games.** A game saved by a build from before this decision may have played on past a point where this rule would have ended it. Its stored resolutions replay under the old rule (the engine's `idleSeatsPlayOn`), and the first boot by a current build records the next resolution number (`idle_seats_from` in the meta table, checked like `fixed_close_from`). From there on idle seats count, with the missed turns counted from the whole log, so a stalled old game ends at its next turn boundary.
- **Rationale for the threshold (2 turns):**
  - One missed turn is not enough. The supervisor restarts a crashed agent after 250 ms the first time (then with backoff up to 5 s), a restarted agent picks up its open decision, and an agent that is up but slow submits its fallback itself before the deadline (the margin), which counts as its own resolution. So a single crash usually costs at most the one turn in which it happened, and with a threshold of 1 a crash at the wrong moment would end a game that the restarted seat could still have revived.
  - A single crash can still cost two turns at the shortest deadlines. At the 2 s minimum, when the other seats answer at once, the seat's next turn opens about 2 s after the missed one, and its deadline (less the agent's margin) can pass before the restarted agent is up again (the 250 ms backoff, then the process's start-up and its first read of the state). The launcher refuses agent deadlines under 2 s, in a game file too (`--resume`), so it is never shorter than that.
  - With 2, a seat must stay unable to answer for about a whole deadline or more, through its own turn, the other seats' turns and its next turn's deadline: at the default 90 s deadline, minutes, far beyond any restart. At the shortest deadline a slow restart can get there (above), as can an agent that keeps crashing (whose backoff reaches 5 s, and which is left down after 10 crashes a minute).
  - More would only delay the end by a whole round of the idle seat's deadlines per extra turn (90 s each by default), for no more safety against a single restart.
  - A wrong call costs little: the rule fires only when every other seat is already stranded, so at worst it ends a game that only the idle seat's return could have revived, and scores it as it stands. A seat that comes back before that point counts again from 0.

---

## Rules data

These facts were read from images or inferred rather than taken from the
rulebook text, so they are recorded here as rulings-relevant data.

### Final scoring cards

Each card has one colour per row: $10, the two-value colour ($10/$5), $6, $4, $2.

| Card | $10 | $10/$5 (two-value) | $6 | $4 | $2 | Source |
|---|---|---|---|---|---|---|
| 1 | White | Green | Red | Blue | Yellow | pg. 18 card; pg. 19 orange player (image) |
| 2 | Green | Red | Blue | Yellow | White | pg. 19 purple player (image) |
| 3 | Blue | Yellow | White | Green | Red | pg. 19 blue player (image) |
| 4 | Red | Blue | Yellow | White | Green | pg. 1 components photo (image) |
| 5 | Yellow | White | Green | Red | Blue | inferred from the rulebook images, confirmed by owner |

**How card 5 was inferred.** Cards 1–4 are rotations of one colour cycle,
White → Green → Red → Blue → Yellow, each starting at a different colour. The
only unused start, Yellow, gives card 5. Card 5 appears in no image.

### Build-track costs (pg. 3, 4, 8 images)

| Track | Slots | Storage limit |
|---|---|---|
| Factories | FREE, $6, $9, $12 (max 4, all different colours) | 2 per factory: 2 / 4 / 6 / 8 |
| Warehouses | FREE, $4, $5, $6, $7 (max 5) | 1 per warehouse: 1–5 |

Build costs are paid to the supply (pg. 8).

### Lot prices (pg. 4 image)

| District | Lot prices |
|---|---|
| Factory district | $1, $2, $3, $4 |
| Harbor district | $2, $3, $4, $5, $6 |

### Once-per-turn actions (pg. 7 action strip and page headers)

Exactly two actions carry the once-per-turn icon:

- Produce
- Call Bank

Build, Factory Purchase, Harbor Purchase, Sail and Reprice may be taken twice
in a turn.
