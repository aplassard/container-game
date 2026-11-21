# Spec development notes

This is the log of what TLC actually reported while the specs in `specs/`
were being written. Every specification piece started from the natural
(naive) formulation; each counterexample below is a real TLC run (TLC 2.19,
`tla2tools.jar` v1.7.4). Traces are condensed to the essential steps; the
state numbers are TLC's. Nothing here is reconstructed after the fact.

Each finding is classified as one of:

- **Design-level**: changes or pins down the protocol the implementation
  must follow (also listed as an obligation in `specs/README.md`).
- **Design-confirming**: the naive version fails exactly as the design
  anticipated; the design already prescribes the fix, and the trace shows why
  it is needed.
- **Spec slip**: a mistake in writing the spec itself (wrong formula, too weak
  an invariant, vacuous constants). Fixed in the spec; no protocol change.

Where TLC found nothing, this says so.

## ActionSubmit

### AS-F1: submissions without decision ids (design-confirming)

First formulation: a submission is `(player, choice)`; the server applies it
to the sender's currently open decision. A ghost field records the decision
the client meant to answer.

- Run 1 (clients may send for any decision): `NoStaleResolution` violated,
  4 states. (2) the timer resolves decision 1 (player 1) as a pass and issues
  decision 2 to player 2; (3) player 2 sends `act`, meant for decision 1;
  (4) the server applies it to player 2's open decision 2.
- Run 2 (clients restricted to their own decisions): `NoStaleResolution`
  violated, 4 states. (2) player 1 sends `act` for decision 1; (3) it is
  applied, decision 2 is issued to player 1 for its second action; (4) the
  network delivers the same message again and it is applied to decision 2.
- Root cause: without an id, a duplicate or late submission cannot be told
  from a fresh one.
- Fix: every submission names the decision id it answers.

### AS-F2: ids, but no "already resolved" check (design-confirming)

The server looked the decision up by id and applied any legal choice.

- `AtMostOnce` violated, 4 states. (2) the timer resolves decision 1 as a
  pass; the turn passes to player 2 (decision 2); (3) player 1's late `act`
  for decision 1 arrives; (4) the server resolves decision 1 again: the event
  log holds id 1 twice and the turn state is corrupt.
- Fix: a decision that is not open is never resolved again.

### AS-F3: closed decision answered with "rejected" (design-confirming)

The server rejected submissions for closed decisions instead of echoing the
stored resolution. `NoRejectAfterResolve` violated, 4 states: timeout, then a
late `act` for decision 1 gets "rejected". Note: this invariant was written
to encode the design's rule, so TLC only confirmed the naive version breaks
it. The reason the rule matters: a "rejected" reply tells the model its
choice was illegal, so it tries another choice for a decision that is already
dead.

### AS-F4: agent-side dedup in volatile memory (design-confirming)

The agent remembered in memory which decisions it had started a model run
for. `AgentSingleRun` violated, 7 states: read view, start run for decision 1,
crash, restart, read view, start a second run for decision 1. Fix: the
dedup key is Pi Durable's `requestId = decisionId`, stored durably. A
second `submit` with the same `requestId` returns the existing submission.

### AS-F5: no ownership check (design-level; plus a spec slip)

With AS-F1 to AS-F4 fixed, TLC passed (215,217 states). The pass was too
early: no invariant said that only the decision's owner may resolve it (spec
slip: invariant set too weak). After adding `ResolvedByOwner`, TLC reported
a violation in 3 states: (2) player 2 sends `act` for decision 1, which
belongs to player 1; (3) the server applies it.

- Root cause: the server rules in the design (open and legal → apply;
  resolved → stored resolution; illegal → reject; unknown → reject) never
  check that the sender is `decision.player`.
- Fix (design change): the first check is ownership. A submission from
  anyone but the decision's player is rejected and discloses nothing. See
  DA-F1 for why it must be *first*.

### AS-F6: asynchronous timer without compare-and-set (design-level)

An implementation's deadline timer runs apart from request handling, so the
spec split it into `TimerFire` (sees decision d open) and `TimerApply`
(writes the default).

- `AtMostOnce` violated, 5 states. (2) the timer fires for decision 1;
  (3)-(4) player 1's `act` for decision 1 arrives and is accepted; (5) the
  timer applies `pass` to decision 1 too.
- Fix (design change): the timeout transaction must re-check, in the same
  atomic transaction, that the decision is still open (compare-and-set on
  the decision's status). The final spec keeps the two-step timer with the
  re-check.

### Final model

All invariants and liveness properties pass: 177,633 distinct states.
Liveness held with fairness only on the timer, including with every client
dead and every message lost. Nothing else was found.

### AS-F7: the idle-seat game end (R-RULE-37, owner decision 2026-11-21; no counterexample)

The engine now ends a game early when every seat that is not idle is
stranded, a seat being idle once its last 2 turns were resolved by the
timer. That end reads the log's `by` fields, which is ActionSubmit's
domain, so the spec gained it: at the end of a turn before the cutoff,
`ResolveAndAdvance` may end the game when `IdleEndAllowed` holds (some
player idle per `IdleIn`, some not; the economy is not modelled, so going
on is allowed too). Two invariants were added to every config:
`EarlyEndOnlyIdle`, stated independently of `IdleIn` from the players'
own resolutions, and `NoDeadlineNeverIdle`. A new config,
`ActionSubmit_idle.cfg`, uses the engine's threshold (`IdleAfter = 2`) over
5 turns; the others use `IdleAfter = 1`.

TLC found no counterexample against the committed spec: every config
passes as before (the main config grows from 177,633 to 178,632 states;
the idle config has 77,046). To show that the new paths are really
explored, probe invariants (in a scratch copy, not committed) were each
violated as expected:

| Probe | Config | Shows | Trace |
|---|---|---|---|
| `~(over /\ turn < MaxTurns)` | main | an early end, after turn 1 | 3 |
| `~(over /\ turn = 3)` | idle | an early end after player 1 missed turns 1 and 3 | 7 |
| `~(turn = 5 /\ IdleIn(log, 1, 4) /\ IdleIn(log, 2, 4))` | idle | both players idle, so no early end, and the game goes on | 9 |
| `~(turn = 4 /\ ~IdleIn(log, 1, 3) /\ MissedIn(log, 3) /\ \E i \in 1..Len(log) : log[i].by = 1)` | idle | a player that played a turn itself is not idle after missing the next one | 8 |

Mutations (AS-11 to AS-15) are in the table below.

## DeliveryAuction

### DA-F1: the design's check order leaks a sealed bid (design-level)

The first version followed the design's order of checks literally: resolved
→ echo stored resolution; else ownership and legality. Replies were kept in a
history with the phase they were sent in.

- `SealedReplies` violated, 4 states. (2) bidder 3's bid decision (id 2)
  times out and is recorded as $0; (3) the seller sends a submission for
  id 2; (4) the server replies "resolved" with bidder 3's resolution
  (`[amt |-> 0, loan |-> FALSE]`) to the seller during the bid phase.
- Root cause: echoing the stored resolution before checking who asked
  discloses one bidder's sealed bid to anyone who names the decision id.
- Fix (design change): check ownership before anything else (as in
  AS-F5). A stored resolution is only ever echoed to its owner.

### DA-F2: a stuck seller decision (spec slip)

`AuctionResolves` violated: the behaviour stutters forever in phase
`seller`. Root cause: the settlement formula assigned `supply'` twice (once
for the loan, once for the subsidy). With a non-zero price the two
assignments contradict, so `Timeout` of the seller decision was never
enabled. Fixed the formula. The liveness check caught a bug that no
invariant would.

### DA-F3: views showed running totals during the runoff (spec slip that becomes a redaction rule)

The view revealed each bidder's total (initial + runoff) once the bid phase
had closed. `SealedBids` violated, 6 states: (2)-(3) both bids time out at
$0, which is a tie, so a runoff starts; (4)-(5) bidder 2's runoff bid of $1
is accepted; (6) the seller's view shows bidder 2's total as 1 while bidder
3's runoff decision is still open. Fix: show other bidders' initial bids
after the bid phase closes, and their runoff bids only after the runoff
closes.

### DA-F4: buyout the seller cannot afford (design-level rule)

`NonNegative` violated, 6 states: (2) bidder 3 times out; (3)-(4) bidder 2
bids $2 using a loan; (5)-(6) the seller (hand $1) buys out at $2, hand -1.
At the time the rulebook gave no rule for this. The rules audit has since
ruled the same way (R-RULE-5f). Fix: a buyout is legal only if the seller's
cash, including loans taken in the same decision, covers the winning bid
(R-AUC-5).

### DA-F5: the view history blew up the state space (modelling note, no counterexample)

With clients able to pull a view at any time, the history of views sent
multiplied the state space. Measured on the escrow-free variant, invariants
only, SendBudget 2: 1,186,757 distinct states with pulls versus 7,145
without. With liveness and SendBudget 3 the run did not finish in several
minutes. Fix: the server pushes every party a fresh view after each
committed transaction, and a pull returns the same content until the next
commit. So recording the pushed views at each commit (`sent' = sent \cup
Broadcast'`) records every view that can ever be sent, and the history stays
cheap. The privacy property is unchanged.

### DA-F6: bids not escrowed (design-level)

Before adopting escrow I checked the escrow-free formulation (bids recorded,
cash stays in hand until settlement, each bid validated against the hand)
on the same model. `BidsCovered` violated, 7 states: (2)-(3) bidder 2 bids
$1 (hand $1); (4)-(5) bidder 3 bids $1, which is a tie, so a runoff starts;
(6)-(7) bidder 2's runoff bid of $1 is validated against an unchanged hand
of $1 and accepted, for a total of $2 against $1 of cash. Settlement would
then drive the hand negative. Fix: an accepted bid moves cash from hand to
escrow at once (`held`). A runoff bid is validated against what is left.

### Final model

All properties pass: 110,886 distinct states. Mutation testing then found
one more slip (DA-F7).

### DA-F7: `MissedIsZero` was vacuous (spec slip, found by mutation)

The invariant compared a timed-out bid with the operator `MissedBid`, the
very definition under test. So a mutated default (`MissedBid == $1`) still
satisfied it. It now states the literal `[amt |-> 0, loan |-> FALSE]`. The
same review added `SellerTimeoutDefault` for the seller's timeout default.

### DA-F8: views showed who had bid (design-level, owner decision 2026-11-18)

The owner decided that whether a bidder has bid is sealed too until its
round closes (R-AUC-7). The view had only modelled amounts: its comment
said "whether others have bid is public". I added to the view what the
implementation shows (whether each other bidder has resolved its bid and
runoff-bid decisions, every party's loan count, and the decisions the
viewer waits for) and a new history `seen` of the part of each view about
the other parties, recorded at each commit while a round is open (ground
truth, like `roundOpen`). The new invariant `SealedStatus` (now a conjunct
of `SealedBids`) requires every view a party gets during one round to show
it the same about the others.

With the status shown as before (public at once), `SealedBids` violated,
2 states: (2) bidder 2's bid decision times out; the seller's and bidder
3's views now show bidder 2 as having bid, and decision 1 is gone from
the decisions they wait for, while bidder 3's decision is still open.
Fix: another bidder's status is hidden (`HIDDEN`) until the phase moves
past its round, and its decision of the round stays among the decisions
the viewer waits for, resolved or not.

### DA-F9: a loan taken with a bid showed that the bidder had bid (design-level, derived ruling; reversed by the owner)

**Reversed by the owner, 2026-11-18** (see "DA-F9 reversed" below): a loan
taken with a sealed bid is public at once. The fix described here is no
longer in the spec or the implementation; the finding is kept as the record
of what a loan discloses.

With DA-F8 fixed and loans still public at once (the old R-AUC-7 ruling),
`SealedBids` violated, 3 states: (2)-(3) bidder 2 submits a $0 bid with a
loan, which is accepted; the seller's and bidder 3's views show bidder 2's
loan count go from 0 to 1 while bidder 3's decision is still open. Fix: a
loan taken with a sealed bid or runoff bid is left out of the bidder's
loan count in the others' views until its round closes; the reveal makes
it public (in the implementation, the reveal event carries the loans).

With both fixes, every property passes: 143,668 distinct states (3
players) and 35,630 (4 players), the same as before the change, since
`seen` is a function of the path while the invariant holds.

### DA-F9 reversed: loans public at once (owner decision 2026-11-18)

The owner rejected the derived ruling: "Loans taken with a sealed bid
should not stay hidden until the reveal." The loan card goes next to the
player's board as soon as it is taken (pg. 16), and the owner accepts that a
loan during a round can suggest that the player is bidding. Changes:

- `View(q).loans` is `loans` for every party again (`SealedLoans` is gone).
- `Others`, the part of the view `SealedStatus` compares, no longer has the
  loan counts. Everything else in it (amounts, whether others have bid,
  the decisions waited for) is unchanged, so `SealedStatus` still checks
  that the bid status is sealed.
- New invariant `LoansPublic`: every view shows every party's loans as they
  are. It holds by definition now; it is there so that hiding a loan again
  fails the model check.

Results: every property passes, 143,668 distinct states (3 players) and
35,630 (4 players), as before. Mutations (scratch copy, reverted):

- loan counts compared by `SealedStatus` again: `SealedBids` violated, 3
  states, the DA-F9 trace: bidder 2 bids $0 with a loan, and the others'
  views show its loan count go from 0 to 1 while bidder 3's decision is
  still open. This is the observable the owner accepts, not a defect.
- the DA-F9 fix restored (sealed loans left out of the others' counts):
  `LoansPublic` violated, 3 states.
- views show whether others have bid during the bid phase (DA-13 again):
  `SealedBids` violated, 2 states.

What the spec does not show: event-log counts, sequence numbers and the
timing of wake-ups. The specs have no event log (obligation 8). These are
checked by the server's non-interference property test
(`packages/server/test/sealed.test.ts`), which found one more leak of
that kind: simultaneous deadline timeouts woke a seat once per timeout, so
a seat whose own bid timed out could tell that another bid was still
open at the deadline. The server now fires all due deadlines in one batch
and wakes the seats once.

### DA-F10: the last bid closed its round (design-level, owner decision 2026-11-18)

The owner decided that a bidder must not be able to infer that someone has
not bid yet. With rounds closing in the transaction of their last bid, a
bidder whose accepted bid did not close the round learnt that another
bidder had not bid, and the bidder whose bid closed it learnt that it was
the last. `SealedStatus` cannot see this: it compares views within an open
round, and the leak is the step in which the round closes. I added the
action property `FixedClose` (a round closes only in a step that resolves
nothing by a player) and ran it on the model as it was. `FixedClose`
violated, 5 states: (2) bidder 2's bid decision times out; (3)-(4) the
adversary sends bidder 3's $0 bid (and a forged one); (5) the server
accepts bidder 3's bid, the last open one, and the round closes in that
same step (a runoff opens): bidder 3 learns from its own accepted bid that
bidder 2 had bid. Fix: a round closes only at a fixed time. The model
gives each round a close decision (`closeBid`, `closeRunoff`, the
seller's, never submittable: a submission for it is always rejected the
same way) and a server step `CloseRound`, enabled in every state of an
open round, which times out the bids still open and resolves the close in
one step, then reveals and opens the next phase. A bid only escrows; bids
no longer time out on their own. `RoundOpen` counts the close decision, so
a round with every bid in is still open. Weak fairness on `CloseRound`
keeps `AuctionResolves`. A second new invariant, `CloseNeverWaits`
(`ENABLED CloseRound` in every state of an open round), states that the
close does not wait for the bids: a model where it did would close "at the
last bid" one step later and still satisfy `FixedClose`.

With the fix, every property passes: 173,474 distinct states (3 players)
and 19,482 (4 players). The 4-player space shrank because a bid no longer
times out on its own.

## BankAuction

### BA-F1: interest paid into the lot holding the token (implementation obligation)

The first Bank-payment function distributed over lots I, II, III without
skipping. `TokenLotFrozen` violated, 6 states: (4) player 1 starts an
auction on cash lot I with 1 container; (5)-(6) at player 2's turn start,
$1 of interest goes into cash lot I, which carries the token. The rule is in
the rulebook (pg. 14 c); the naive formula missed it. Fix: skip every lot of
that kind that carries a token, for every payment (interest, bid payment,
default seizure).

### BA-F2: storage limit ignoring reserve tokens (implementation obligation)

`StorageLimits` violated, 15 states: player 1 bids its factory container on
cash lot I (1 reserve token), then produces up to the limit counting only the
physical containers: factory 2 + 1 reserve > limit 2. If outbid, the
container comes back to a full district. Fix: count reserve tokens against
the limit (pg. 13).

### BA-F3: a vacuous configuration (spec slip)

With BA-F1 and BA-F2 fixed, a run with tile cash still not escrowed found
**no** violation (2,425 states). The reason was the constants, not the
spec: with $1 of starting cash and $1 of interest every turn, nobody ever had
cash left to place a cash bid. StartCash is now 2.

### BA-F4: bid-tile cash spent (implementation obligation)

`NonNegative` violated, 10 states: (4) player 1 bids $1 on container lot I
(cash still counted in hand); (5) player 1 buys a container for $1, hand 0;
(9) player 2 triggers the game end; (10) game-end resolution charges player
1's $1 bid, hand -1. Fix: the bid moves cash from hand to the tile
(escrow). Outbids return it; the win pays from the tile (pg. 12: tile cash
"can't" be spent "for any purpose").

### BA-F5: default never reached (coverage, no counterexample)

Probe invariants ("this never happens") showed that in the main
configuration a default with seizable containers is never reached, and so
is a seizure while a container lot holds the token. A second configuration,
`BankAuction_default.cfg` (2 loans and $3 each at the start), reaches both.
TLC reports both probes as reachable there. All properties pass on both
configurations.

TLC reported nothing else for the Bank auction lifecycle in this first
round. That was **not** evidence that the win rule, interest, forced loans,
default and minimum raises were right. Review round 1 showed that no
property checked them: mutations breaking each of them passed. See Review
round 1 below.

## Mutation checks

For each headline property: break the guard that protects it, confirm that
TLC reports the violation, then revert. These runs used a scratch copy of
the spec with the mutation applied; the committed specs are unchanged. The
"first property reported" column is what TLC stopped on: TLC checks
invariants in config order and reports the first violated one. The table
shows the results of re-running every mutation on the specs as changed in
review round 1 (below), which is why a few trace lengths and one property
name differ from the first round.

| ID | Spec | Mutation | Target | First property reported | Trace |
|---|---|---|---|---|---|
| AS-1 | ActionSubmit | drop the "already resolved" check | AtMostOnce | AtMostOnce | 5 |
| AS-2 | ActionSubmit | drop the ownership check | ResolvedByOwner | ResolvedByOwner | 3 |
| AS-3 | ActionSubmit | apply a submission to the sender's open decision, not the named id | NoStaleResolution | NoStaleResolution | 5 |
| AS-4 | ActionSubmit | echo the resubmitted choice, not the stored resolution | RepliesAgree | RepliesAgree | 5 |
| AS-5 | ActionSubmit | answer a closed decision with "rejected" | NoRejectAfterResolve | NoRejectAfterResolve (action property since R1-F1) | 5 |
| AS-6 | ActionSubmit | timer applies without re-checking open | AtMostOnce | AtMostOnce | 5 |
| AS-7 | ActionSubmit | timeout records a forfeited action as "act" | TimeoutIsPass | TimeoutIsPass | 3 |
| AS-8 | ActionSubmit | agent run dedup lost on crash | AgentSingleRun | AgentSingleRun | 7 |
| AS-9 | ActionSubmit | no fairness on the timer | EveryDecisionResolved | temporal properties violated | 11 |
| AS-10 | ActionSubmit | cfg `NoDeadline = {1}` (a player with no deadline) | EveryDecisionResolved | temporal properties violated | 11 |
| AS-11 | ActionSubmit (idle cfg) | a turn counts as missed when any of its resolutions timed out (a turn played in part, then timed out) | EarlyEndOnlyIdle | EarlyEndOnlyIdle | 9 |
| AS-12 | ActionSubmit (idle cfg) | the idle-seat end allowed with every player idle | EarlyEndOnlyIdle | EarlyEndOnlyIdle | 9 |
| AS-13 | ActionSubmit (idle cfg) | idle after the last missed turn only (threshold one too low) | EarlyEndOnlyIdle | EarlyEndOnlyIdle | 7 |
| AS-14 | ActionSubmit (no-deadline cfg) | every turn counts as missed | EarlyEndOnlyIdle | EarlyEndOnlyIdle | 3 |
| AS-15 | ActionSubmit (no-deadline cfg) | the timer also resolves the no-deadline player's decisions | NoDeadlineNeverIdle | NoDeadlineNeverIdle | 3 |
| DA-1 | DeliveryAuction | subsidy not taken from the supply | MoneyConserved | MoneyConserved | 5 |
| DA-2 | DeliveryAuction | bids not escrowed | BidsCovered | EscrowMatchesBids (BidsCovered: see DA-F6) | 4 |
| DA-3 | DeliveryAuction | drop the "already resolved" check | ResolutionImmutable | ResolutionImmutable | 4 |
| DA-4 | DeliveryAuction | views show other bids in the bid phase | SealedBids | SealedBids (initial state) | 1 |
| DA-5 | DeliveryAuction | views show runoff bids during the runoff | SealedBids | SealedBids | 3 |
| DA-6 | DeliveryAuction | resolved check before ownership check | SealedBids | SealedBids | 4 |
| DA-7 | DeliveryAuction | buyout without enough cash | NonNegative | NonNegative | 6 |
| DA-8 | DeliveryAuction | seller may pick any bidder | SettlementCorrect | SettlementCorrect | 6 |
| DA-9 | DeliveryAuction | missed bid defaults to $1 | MissedIsZero | MissedIsZero (after DA-F7) | 2 |
| DA-10 | DeliveryAuction | buyout puts the containers nowhere | ContainersConserved | ContainersConserved | 6 |
| DA-11 | DeliveryAuction | no fairness on the timer | AuctionResolves | temporal properties violated | 8 |
| DA-12 | DeliveryAuction | missed seller decision picks the last tied bidder | SellerTimeoutDefault | SellerTimeoutDefault | 6 |
| DA-13 | DeliveryAuction | views show whether others have bid during the bid phase (DA-F8) | SealedBids (SealedStatus) | SealedBids | 2 |
| DA-14 | DeliveryAuction | `SealedStatus` compares loan counts again (a loan taken with a bid is shown at once, DA-F9: intended since the owner's reversal of 2026-11-18, so this records the accepted observable, not a defect) | SealedBids (SealedStatus) | SealedBids | 3 |
| DA-15 | DeliveryAuction (4p) | waited-for decisions drop a bidder once it has bid | SealedBids (SealedStatus) | SealedBids | 2 |
| DA-16 | DeliveryAuction (4p) | views show whether others have made their runoff bid | SealedBids (SealedStatus) | SealedBids | 5 |
| DA-17 | DeliveryAuction | a loan taken with a bid hidden from the others until the reveal (the DA-F9 fix, reversed by the owner) | LoansPublic | LoansPublic | 3 |
| DA-18 | DeliveryAuction | the last bid closes its round (close-on-last-bid restored, DA-F10) | FixedClose | FixedClose | 5 |
| DA-19 | DeliveryAuction | the close waits until every bid of the round is in | CloseNeverWaits | CloseNeverWaits (initial state) | 1 |
| DA-20 | DeliveryAuction | a bidder's view drops the other bidders who have bid from what it waits for | SealedBids (SealedStatus) | SealedBids | 3 |
| BA-1 | BankAuction | outbid cash not returned | MoneyConserved | MoneyConserved | 12 |
| BA-2 | BankAuction | outbid containers not returned | ContainersConserved | ContainersConserved | 12 |
| BA-3 | BankAuction | outbid player's reserve tokens kept | ReserveTokensMatchTile | ReserveTokensMatchTile | 9 |
| BA-4 | BankAuction | Bank cash payments do not skip the token lot | TokenLotFrozen | TokenLotFrozen | 6 |
| BA-5 | BankAuction (default cfg) | default seizures do not skip the token lot | TokenLotFrozen | TokenLotFrozen | 12 |
| BA-6 | BankAuction | start allowed while an auction is active | AuctionLimits | AuctionLimits (was AtMostOneAuction) | 8 |
| BA-7 | BankAuction | Produce ignores reserve tokens | StorageLimits | StorageLimits | 15 |
| BA-8 | BankAuction | Call Bank allowed in the turn an auction was won | CallBankRestrictions | CallBankRestrictions | 14 |
| BA-9 | BankAuction | $0 opening bid allowed | BidsWellFormed | BidsWellFormed | 4 |
| BA-10 | BankAuction | bid-tile cash not escrowed | NonNegative | NonNegative | 11 |
| BA-11 | BankAuction | no fairness on EndTurn (turn deadline) | AuctionResolves | temporal properties violated | 14 |

Notes on the harness (not spec findings):

- DA-9 first used "missed bid takes a loan", which TLC reported as `TypeOK`
  (loans above the maximum). Switched to "$1". That mutation is what exposed
  DA-F7.
- BA-6 first only removed the `auctions = {}` guard. TLC then reported
  `MoneyConserved`, because `StartCashBid` still replaced the auction set and
  so dropped the old tile's cash. The final mutation also keeps the old
  auction.
- BA-9 first changed only the guard. TLC reported no error because `Next`
  only generates amounts from 1. The final mutation widens that range too.

## Review round 1 (2026-11-11)

An independent review mutated the specs and found guards whose breakage no
property detected. For each finding below: what was untested, the property
or config added, and the mutation that now fails, with its trace length.

Every new property passes on the committed spec. Every mutation was
re-applied in a scratch copy and re-run against the new properties. The
original mutation table above was re-run on the changed specs too, and
every entry still fails, with the property and trace length now listed
there. A few traces changed by one to four steps, because of the new
game-end `resolve` step.

### Findings and fixes

| Finding | What was untested | Added | Reviewer's mutation, now | Trace |
|---|---|---|---|---|
| B1a | the win at the holder's own turn start: liveness was discharged by the turn cutoff and the game-end collection | invariant `WinsAtOwnTurn` | M1 (WinAuction never collects): `WinsAtOwnTurn` violated | 13 |
| B1b | *when* an auction may leave the board | action property `AuctionExits` (outbid, holder's own turn start, game end) | M7 (auction won at any player's turn start): `AuctionExits` violated | 7 |
| B1c | liveness independent of the cutoff | `BankAuction_endless.cfg` (no game end) with `AuctionResolves` (per kind) and `HolderResolved` | M1 with `WinsAtOwnTurn` disabled, endless config: temporal properties violated | 53 |
| B2 | interest, forced loan, default seizure | action property `InterestCorrect` | M8 (tile holder pays no interest): violated, 12. M10 (default seizes nothing, default config): violated, 11. M11 (no forced loan): violated, 12 | 11–12 |
| B3 | minimum raise | action property `RaisesStrictly` | M5 (outbid with equal cash): violated, 8. M9 (equal container count): violated, 8 | 8 |
| B4 | `SealedBids` was stated over the spec's own `phase` | disclosures record `roundOpen` (some decision of that round still open); `SealedBids == \A f \in sent : ~f.roundOpen` | D3 (bid phase closes after the first bid), only `SealedBids` checked: `SealedBids` violated | 2 |
| B5 (i) | the actions-per-turn limit: `SendBudget = 2` cannot reach a third action | invariant `ActionsWithinLimit`; `ActionSubmit_actions.cfg` (1 turn, 3 submissions, no crashes) | A1 (Legal ignores actions left): `ActionsWithinLimit` violated | 7 |
| B5 (ii) | partial ties: with 2 bidders every tie includes everyone | invariant `RunoffOnlyTied`; `DeliveryAuction_4p.cfg` (3 bidders, 2 submissions) | D4 (runoff to all bidders), 4-player config: `RunoffOnlyTied` violated. On the 3-player config D4 still passes, as expected | 6 |
| B6 | a no-deadline player only appeared as a mutation | `ActionSubmit_nodeadline.cfg`, which `scripts/tlc.sh` requires to violate liveness with no safety violation | A10 (timer ignores `NoDeadline`) makes that config pass TLC, so `scripts/tlc.sh` reports FAIL | – |
| N2 | the kind check on choices: `Send` gave each decision only right-kind choices | one record shape for all choices; owners may send one canonical wrong-kind choice; invariant `ChoicesMatchKind` | D1 (bid legality skips the kind check): `ChoicesMatchKind` violated | 4 |
| N7 | 5 players, two auction tokens | parametric `AuctionLimits` (replaces `AtMostOneAuction`); `ResolveAtEnd` resolves every active auction in any order; `BankAuction_5p.cfg` | 5 players, cash payments without the token skip: `TokenLotFrozen` violated, 17. A second auction of the same kind: `AuctionLimits` violated, 8 | 8–17 |

Notes:

- **Self-outbid (reviewer M6) still passes `RaisesStrictly`.** The state is
  unreachable: a tile's holder only acts again after winning it at its
  own turn start, and Call Bank is once per turn.
- **5-player reachability.** In the 5-player config, probes confirm that
  two auctions are active at once, that a win happens with two auctions on
  the board, and that the game ends with two active.

### R1-F1: `NoRejectAfterResolve` was mis-stated (spec slip, found by the new config)

`ActionSubmit_actions.cfg` reported `NoRejectAfterResolve` violated,
9 states:

- (2)-(5) player 1 takes both actions; decision 3 is issued with no actions
  left;
- (6) the timer fires for decision 3;
- (7)-(8) player 1 submits `act` for decision 3 and is correctly told
  "rejected", because the choice is illegal and the decision is open;
- (9) the timer applies `pass`. Decision 3 is now closed, and the
  state invariant over the reply history now sees "a rejected reply to the
  owner of a closed decision".

The rule it encodes is about the moment a reply is sent; the history
invariant wrongly applied it to every later state. The main config never
reached this, because it has too few submissions. Fix: `NoRejectAfterResolve`
is now an action property over newly sent replies. Mutation AS-5 (answer a
closed decision with "rejected") still violates it, with trace 5.

### Other review items

- **N1.** `AgentSingleRun` is documented as an assumption about Pi Durable,
  not a verified property (spec comment and `specs/README.md`).
- **N3, B6.** Turn-start choices are now decisions with owners and
  defaults (R-PROTO-8). The owner's human-deadline decision is recorded in
  R-PROTO-3.
- **N4.** Implementation obligations were added for re-arming deadlines on
  boot, a single atomic commit, Pi Durable failed and busy runs, and the
  untested escrow-redaction rule.
- **N5.** `scripts/tlc.sh` exits 2 on a filter that matches no model.
- **N6.** Quote elisions are now marked.

## Review round 2 (2026-11-11)

The re-review confirmed every round-1 fix by running TLC. Two of its new
mutations survived, and it raised five smaller points. As before, each new
property passes on the committed spec, and each mutation was re-applied in
a scratch copy.

| Item | What was untested | Added | Mutation, now | Trace |
|---|---|---|---|---|
| 1 | `RunoffOnlyTied` checked one direction only: a tied bidder could get no runoff decision | invariant `RunoffAllTied` (each tied bidder gets exactly one runoff decision), in both DeliveryAuction configs | N3 (one tied bidder dropped from the runoff), 4-player config: `RunoffAllTied` violated | 4 |
| 2 | default-seizure order between the holding area and the harbor: no config reached a default with both occupied, so N2 left the state count unchanged | constants `StartHarbor` and `StartHolding` (0 in the setup-like configs); `BankAuction_seize.cfg`, where every player starts at the loan limit with a container in each of holding area, harbor and factory | N2 (seize from the harbor before the holding area), seize config: `InterestCorrect` violated | 2 |
| 3 | the no-deadline config had one submission and no crashes, so its safety check was nearly powerless: the timer/submission race was unreachable, and a broken compare-and-set (AS-6) still passed `scripts/tlc.sh` | `ActionSubmit_nodeadline.cfg` now allows 2 submissions, so player 1 can end its turn and player 2 (who has a deadline) can still race its timer. Its only liveness property is the new `NoDeadlineDecisionsResolved`, so the expected temporal violation is that one. `tlc.sh` also requires the complete state space to be explored before that violation | AS-6 (no compare-and-set), no-deadline config: `AtMostOnce` violated, so `tlc.sh` reports FAIL. A10 (timer ignores `NoDeadline`) still makes the config pass TLC, so `tlc.sh` also reports FAIL there | 7 |
| 4 | `specs/README.md` claimed TLC names `HolderResolved` as violated | wording corrected: TLC only reports that temporal properties were violated | – | – |
| 5 | R-BANK-4 overstated why the game-end order matters | it now says both winners receive the same in either order; only leftover Bank lot contents differ, and they do not affect scoring | – | – |
| 6 | R-PROTO-8's "lowest-priced lot" has no meaning for the scoring area, ship and holding area | there the colour order alone decides; the choice can change the defaulter's score; it is only a timeout default | – | – |
| 7 | coverage limits were not stated | new "Known coverage limits" section in `specs/README.md`: no loans in the 5-player config; non-cutoff liveness for cash-for-container auctions only; the set-valued `replies` blind spot of `NoRejectAfterResolve` | – | – |

The re-review's other mutations were already caught: N1, N5a/b, N6 and N9.
N4 (seller kind check removed) is benign, as the reviewer noted. The only
wrong-kind choice the model sends to a seller decision is the bid-shaped
canonical choice, whose `winner` is `NONE`, and that still fails the
`c.winner \in Finalists` check.

No new counterexample against the committed specs was found in this round.
