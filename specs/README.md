# TLA+ specifications

These specs pin down the protocol and the money and container rules before
any game code exists. Each spec is checked by TLC with the committed
configuration(s).

| Spec | Config(s) | Models |
|---|---|---|
| `ActionSubmit.tla` | `ActionSubmit.cfg`, `ActionSubmit_actions.cfg`, `ActionSubmit_nodeadline.cfg` (expected to fail liveness), `ActionSubmit_idle.cfg` | decision / submit protocol for turn moves, under a hostile network and crashing clients, with the idle-seat game end |
| `DeliveryAuction.tla` | `DeliveryAuction.cfg`, `DeliveryAuction_4p.cfg` | one delivery auction end to end: bids, reveal, runoff, seller decision, settlement |
| `BankAuction.tla` | `BankAuction.cfg`, `BankAuction_default.cfg`, `BankAuction_seize.cfg`, `BankAuction_endless.cfg`, `BankAuction_5p.cfg` | Off-Shore Bank auctions across turns, with interest, forced loans and default; 3–5 players |

Development history, counterexamples and mutation checks are in
[`docs/SPEC_NOTES.md`](../docs/SPEC_NOTES.md). The rule interpretations the
specs rely on are in [`docs/RULINGS.md`](../docs/RULINGS.md); the IDs are
cited below.

## Running

```sh
scripts/tlc.sh                 # all models; non-zero exit on any failure
scripts/tlc.sh BankAuction     # models whose name starts with BankAuction
TLA_JAR=/path/to/tla2tools.jar scripts/tlc.sh   # use an existing jar
```

The script downloads `tla2tools.jar` v1.7.4 (TLC 2.19) to
`~/.cache/tla/`, checks its sha256, runs each spec/config pair with
`-workers auto`, and prints distinct states, depth and time per model.

- A filter that matches no model is an error.
- `ActionSubmit_nodeadline.cfg` is a deliberate negative check. It passes
  only if all three of these hold:
  - TLC explores the complete state space with no safety violation;
  - TLC then reports a temporal-property violation;
  - that violation is the expected one. TLC does not name the violated
    temporal property, so the cfg lists exactly one liveness property,
    `NoDeadlineDecisionsResolved`, and the violation must be that one.
- The script never uses `-deadlock`. Every bounded model ends in explicit
  stuttering (`Done`), so TLC's deadlock check stays on and catches
  unintended stuck states. The endless BankAuction model never ends.

To run one model by hand:

```sh
cd specs
java -XX:+UseParallelGC -cp ~/.cache/tla/tla2tools-v1.7.4.jar tlc2.TLC -workers auto -config ActionSubmit.cfg ActionSubmit.tla
```

Measured with `scripts/tlc.sh`, pinned to 2 cores (`taskset -c 0,1`,
about what a CI runner has):

| Model | Distinct states | Depth | 2 cores |
|---|---|---|---|
| ActionSubmit | 178,632 | 23 | 38 s |
| ActionSubmit_actions | 19,107 | 18 | 5 s |
| ActionSubmit_nodeadline | 1,980 (then liveness violated, as required) | – | 2 s |
| ActionSubmit_idle | 77,046 | 26 | 43 s¹ |
| DeliveryAuction | 173,474 | 10 | 50 s |
| DeliveryAuction_4p | 19,482 | 8 | 12 s |
| BankAuction | 82,510 | 24 | 10 s |
| BankAuction_default | 75,046 | 24 | 8 s |
| BankAuction_seize | 2,838 | 18 | 1 s |
| BankAuction_endless | 7,586 | 55 | 3 s |
| BankAuction_5p | 11,357 | 25 | 4 s |

Total on 2 cores: about 2 min 35 s from a fresh clone, including JVM start-up.

¹ Measured on a slower machine, where the whole run took 3 min 40 s
(ActionSubmit 47 s, DeliveryAuction 72 s); expect about 35 s.

No config uses symmetry sets: TLC's liveness checking is unsound with them.

## ActionSubmit

**What it models.** Players 1..NumPlayers take turns. Each turn is a chain
of server-issued decisions to the active player. A decision is resolved by
one of:

- `act`: one of the `ActionsPerTurn` actions;
- `end`: the player ends the turn;
- a timeout, recorded as `pass`, which ends the turn.

The game ends after turn `MaxTurns` (the model's cutoff), or earlier, at
the end of a turn, by the idle-seat rule (R-RULE-37): a player whose last
`IdleAfter` turns were all resolved by the timer (`IdleIn`) is idle, and
when some player is idle and some is not, the game may end there
(`IdleEndAllowed`). Whether it does depends on the economy (every player
not idle stranded), which is not modelled, so both are allowed. Idleness
is read from the log's `by` fields alone, which is what makes the
engine's count replayable.

The rest of the model:

- **Server.** It owns the decision table `dec`, the append-only event log
  `log` and the turn state. It handles each delivered submission atomically
  (`Receive`). The deadline timer is asynchronous: `TimerFire` notes the
  decision; `TimerApply` later applies the default with a compare-and-set.
- **Network.** `net` and `replies` are histories of everything ever sent.
  Because the server may receive any element of `net` at any time, any
  number of times, or never, this covers loss, duplication, delay and
  reordering.
- **Clients.** They read their view (`ReadView`, possibly stale), start a
  durable model run per decision with `requestId = decisionId`
  (`StartRun`), and crash and restart (`Crash` loses `seen`; the Pi Durable
  store `runs` survives). `Send` lets any client submit any choice for any
  issued id, its own or not, current or long closed, up to `SendBudget`
  submissions. This over-approximates an honest agent that changes its mind
  after a crash, a replayed tool call, and a forging client.
- **The agent-side model is an assumption.** `ReadView`/`StartRun`/`runs`
  describe Pi Durable's `requestId` dedup. `AgentSingleRun` holds by
  construction (the `StartRun` guard *is* the dedup, and `runs` is durable),
  and the client model is not connected to `Send`. The invariant only rules
  out the mistake of keeping the dedup in volatile memory (SPEC_NOTES AS-F4).
  No server-side property depends on it.
- **Fairness.** Only on `TimerFire` and `TimerApply`.

**Not modelled:**

- what the actions do to the board (that is the other specs and the
  engine);
- free actions as separate choices (they are decisions of the same shape
  that use no action);
- the human's browser, as distinct from an agent (it is just another
  client);
- several concurrent games;
- Pi Durable internals beyond `requestId` dedup.

**Properties checked:**

| Property | Kind | Meaning |
|---|---|---|
| `TypeOK` | invariant | types |
| `AtMostOnce` | invariant | event-log ids strictly increase: no decision resolved twice, applied in decision order |
| `LogMatchesTable` | invariant | event log and decision table agree |
| `OneOpenDecision` | invariant | at most one open decision, the newest |
| `NoStaleResolution` | invariant | a player's resolution of d came from that player's submission naming d |
| `ResolvedByOwner` | invariant | only the decision's player resolves it |
| `RepliesAgree` | invariant | every accepted / already-resolved reply carries the recorded resolution |
| `ActionsWithinLimit` | invariant | no turn applies more than `ActionsPerTurn` actions |
| `TimeoutIsPass` | invariant | a timed-out move is recorded as `pass` and the turn ended there |
| `EarlyEndOnlyIdle` | invariant | a game over before the cutoff ended at the end of its turn with some player idle and some not, as the log decides (R-RULE-37) |
| `NoDeadlineNeverIdle` | invariant | a player without a deadline is never idle: only the timer misses a turn |
| `AgentSingleRun` | invariant | at most one model run per decision id across crashes: an **assumption** about Pi Durable (see above) |
| `ResolutionImmutable` | action property | recorded resolutions never change; the decision table and log only grow |
| `NoRejectAfterResolve` | action property | a "rejected" reply to a decision's owner is only ever sent while the decision is open |
| `EveryDecisionResolved` | liveness | every issued decision is eventually resolved |
| `EveryTurnEnds`, `GameEnds` | liveness | every turn ends; the game ends |

**Constants:**

| | `ActionSubmit.cfg` | `ActionSubmit_actions.cfg` | `ActionSubmit_nodeadline.cfg` | `ActionSubmit_idle.cfg` |
|---|---|---|---|---|
| Players | 2 | 2 | 2 | 2 |
| Actions per turn | 2 | 2 | 2 | 1 |
| Turns | 2 (≤ 6 decisions) | 1 | 2 | 4 (≤ 8 decisions) |
| `IdleAfter` | 1 | 1 | 1 | 2 (the engine's) |
| `NoDeadline` | {} | {} | {1} | {} |
| `MaxCrashes` | 1 per client | 0 | 0 | 0 |
| `SendBudget` | 2 | 3 | 2 | 1 |
| Purpose | the full adversary; an idle-seat end after turn 1 (`IdleAfter = 1`) | reach a third action attempt in one turn: the main config's 2 submissions cannot (review finding B5) | player 1 has no deadline. `NoDeadlineDecisionsResolved` must fail. Safety must hold, and the timer/submission race on player 2's decisions is reachable | the engine's threshold: player 1's turns 1 and 3 both missed allow an end after turn 3, and a turn it played itself resets the count |

**Which liveness properties hold under which assumption.**

- With every player having a deadline (`ActionSubmit.cfg`,
  `ActionSubmit_actions.cfg`), `EveryDecisionResolved`, `EveryTurnEnds` and
  `GameEnds` hold under fairness for the server's timer only, with no
  fairness for clients or the network.
- With a player who has no deadline (the default for the human, owner
  decision R-PROTO-3), only the safety properties are proved.
  `ActionSubmit_nodeadline.cfg` shows `NoDeadlineDecisionsResolved` fails:
  that player's decision can stay open forever. The deadline players'
  liveness is not checked separately there; their turns never come while
  the game waits. Liveness then additionally needs that player to
  eventually submit a legal choice that is delivered. This is not assumed in
  any model.
- The same split applies to DeliveryAuction and BankAuction. Their configs
  give every party a deadline (DeliveryAuction `NoDeadline = {}`), and
  BankAuction's turn deadline is the weak fairness of `EndTurn`.

## DeliveryAuction

**What it models.** Player 1 sails to Container Island with `Cargo`
containers, and players 2..N bid. The steps:

- **Bidding.** All bid decisions are open at once, with the round's close
  decision (`closeBid`, the seller's; no one submits it).
- **Reveal.** At the round's fixed close (`CloseRound`, the server's timer at
  the bid window end, owner decision 2026-11-18): the bids still open time
  out ($0) and the round closes, in one step. The close is enabled in every
  state of an open round, bids in or not, and never comes with a bid. If
  several players tie for the highest bid, the runoff decisions are issued
  with the runoff's own close (`closeRunoff`); otherwise the seller
  decision is.
- **Seller decision.** Accept, picking a winner among the still-tied
  bidders; or buy out (R-AUC-5).
- **Settlement.**

Further details:

- **Escrow.** Accepted bids move from `hand` to escrow (`held`) at once
  (R-AUC-1).
- **Loans.** A bid, runoff or seller decision may take a loan in the same
  step (R-AUC-6).
- **Timeouts.** They apply R-AUC-2/3/4 atomically: a bid's at its round's
  close, the seller's at its own deadline.
- **Clients.** The same adversary as ActionSubmit, for bidders and seller
  alike. A crash is a client that sends nothing; a restart with lost memory
  is a client that sends a different choice.
  - All choices share one record shape, and the owner may submit any choice
    of the decision's kind or a choice of the wrong kind, so the server's
    kind check is exercised.
  - One canonical wrong-kind choice per decision, and one canonical choice
    for someone else's decision, stand for all such choices. This is sound
    because both are rejected before any other field is read.
- **Privacy.** `sent` is a history of what the server disclosed: entries
  `[to, about, kind, roundOpen]`. `roundOpen` is ground truth, not the
  spec's `phase`: whether any decision of that bidding round (its bids, or
  its close) was still open when the disclosure was made.
  - The server pushes every party its view after each commit, and a pull
    returns the same view until the next commit. So
    `sent' = sent \cup Broadcast'` at each commit records every view that
    can be sent.
  - `seen` is a history of the part of each view about the other parties
    (`Others`), recorded with the round that was open (ground truth) at each
    commit while a round is open. `SealedStatus` requires it to be one
    value per party and round: a non-interference check within the model.
    Event counts, sequence numbers and wake-ups are not modelled; the
    server's non-interference test covers them (obligation 8).
  - Echoed stored resolutions are recorded too.

**Not modelled:**

- Bank lot distribution of the buyout payment (`bank` is a single total;
  distribution is in BankAuction);
- container colours;
- loans beyond one per decision;
- the auction's place in the turn (it ends the seller's turn, R-RULE-6);
- time. `CloseRound` may come in any state of an open round, so every
  window end is covered, but nothing in the model ties it to a time fixed
  when the round opened: `FixedClose` and `CloseNeverWaits` say only that
  the close is never in a bid's step and never waits for the bids. That the
  close time, and everything observed until and at it, is independent of
  the bids is checked by `packages/server/test/sealed.test.ts`;
- the order inside the close's batch: `CloseRound` times out the open bids
  and closes in one step; the server must time the bids out first
  (obligation 4).

**Properties checked:**

| Property | Kind | Meaning |
|---|---|---|
| `TypeOK` | invariant | types |
| `MoneyConserved` | invariant | Σ hands + Σ escrow + supply + bank = constant |
| `ContainersConserved` | invariant | ship + Σ scoring areas = cargo |
| `NonNegative` | invariant | no hand, escrow, supply or bank below 0 |
| `EscrowMatchesBids` | invariant | escrow = exactly the accepted bids (each bid applied once) |
| `BidsCovered` | invariant | a bidder's total never exceeds its cash plus loans |
| `MissedIsZero` | invariant | a missed bid or runoff bid is $0 with no loan |
| `SellerTimeoutDefault` | invariant | a missed seller decision accepts the earliest tied finalist after the seller |
| `SealedBids` | invariant | `SealedAmounts`: no message disclosing a bidder's initial (resp. runoff) amount to anyone else, the seller included, is sent while that round is open; and `SealedStatus`: while a round is open, every view a party gets, a bidder's included, shows it the same about the other parties (amounts, whether they have bid, the decisions it waits for), so nobody learns who has bid before the round closes (owner decision 2026-11-18). Loan counts are not compared: they are public at once (`LoansPublic`) |
| `LoansPublic` | invariant | every view shows every party's loans as they are, at once, a loan taken with a sealed bid included (pg. 16, R-RULE-13; owner decision 2026-11-18) |
| `CloseNeverWaits` | invariant | in every state of an open round, bids in or not, the close can come next (`ENABLED CloseRound`): the close never waits for the bids. The model has no time, so this does not say *when* the close comes; that it comes at a time fixed when the round opened is checked by the server's non-interference test (obligation 8) |
| `FixedClose` | action property | a round closes only in a step of the server's own (its close and the missed bids, all by timeout), never in a bid's step (the step that accepts a submission): no bidder learns from its own bid that it was the last (owner decision 2026-11-18, DA-F10) |
| `RunoffOnlyTied` | invariant | runoff decisions go only to bidders tied for the highest initial bid |
| `ChoicesMatchKind` | invariant | only choices of the decision's own kind are ever applied |
| `SettlementCorrect` | invariant | winner is a highest total bidder; on accept, seller +2×bid, winner −bid, supply −bid, containers to the winner; on buyout, seller −bid, bank +bid, containers to the seller; losers whole |
| `AllResolvedWhenDone` | invariant | settlement only after every decision is resolved |
| `ResolutionImmutable` | action property | resolutions never change |
| `AuctionResolves` | liveness | every auction settles (weak fairness on the seller's timeout and on `CloseRound`) |

**Constants.** Both configs: $1 each, loans of $1 (max 1), 1 container,
supply $10, bank $6.

| | `DeliveryAuction.cfg` | `DeliveryAuction_4p.cfg` |
|---|---|---|
| Players | 3 (seller + 2 bidders) | 4 (seller + 3 bidders) |
| `SendBudget` | 3 | 2 |
| Why | full adversary; every tie includes all bidders | ties can be partial: a runoff among 2 of 3 bidders (review finding B5) |

Both configs check every property, liveness included.

## BankAuction

**What it models.** Turns of 3–5 players. With 3–4 players one Bank
auction may be active at a time; with 5, one cash-lot and one container-lot
auction (two auction tokens, pg. 14). Each turn runs these steps:

1. **Interest** (`PayInterest`, a server step): $1 per loan into the cash
   lots, skipping the token lot. A forced loan if short; default at the loan
   limit, which seizes containers from holding, then harbor, then factory
   into the container lots, skipping the token lot. Tile containers are not
   seizable (R-RULE-12d).
2. **Win** (`WinAuction`, a server step): the holder of a bid tile pays the
   bid from the tile to the Bank, distributed from lot I and skipping token
   lots (R-BANK-1). It then collects the lot and cleans up.
3. **Actions.** Up to 2, chosen nondeterministically, with no fairness:
   - start an auction or outbid (once per turn; not in a turn with a win or
     a game-end trigger);
   - Produce (abstracted to +1 container, respecting the limit including
     reserve tokens);
   - Factory Purchase of 1 container for $1;
   - trigger the game end (abstracts the Produce that empties a second
     colour; not in a Call Bank turn, R-RULE-7a).
4. **EndTurn** (weakly fair, because the turn deadline forces it): either
   the next player's turn, or game end. At game end `ResolveAtEnd` (weakly
   fair) resolves every active auction for its holder, one at a time in any
   order (R-BANK-4), then the game is over (pg. 18).

The engine's other game end, a dead economy (R-RULE-36), needs no change
here: the nondeterministic `TriggerEnd` and the `MaxTurns` cutoff already
admit a game that ends after any turn. The engine may also end such a game
at a turn start, after interest and the Bank win; it does so only with no
auction active, so `ResolveAtEnd` has nothing to resolve and nothing the
spec checks changes. The same holds for its extension to idle seats
(R-RULE-37): it too ends the game only at a turn boundary with no auction
active. That end depends on who resolved the turns, which is
ActionSubmit's business and is modelled there.

**Not modelled:**

- container colours and lot prices;
- union wages;
- the once-per-turn limit on Produce;
- the outbid player's re-placement decision (counts only);
- the scoring area and ship as default-seizure locations;
- delivery auctions;
- voluntary loans and repayment.

The submit protocol that delivers turn moves is ActionSubmit's job.

**Why loans, interest and default are folded in instead of a separate
spec.** The extra spec the owner allowed for was "loans/interest/default
conservation". On its own, that is a few lines of arithmetic with little to
find. The interesting failures are where loans meet the Bank auction: when
a token lot is paid, when interest is paid while one's cash is on the tile,
and when containers are seized while one's containers are on the tile.
Folding a small interest/default step into BankAuction checks exactly
those, and it did catch BA-F1. A second config (`BankAuction_default.cfg`)
exists because probes showed the main config never reaches a default with
seizable containers (SPEC_NOTES BA-F5).

**Properties checked:**

| Property | Kind | Meaning |
|---|---|---|
| `TypeOK` | invariant | types |
| `MoneyConserved` | invariant | Σ hands + tile cash + Σ cash lots + supply = constant |
| `ContainersConserved` | invariant | Σ factory + harbor + holding + tile containers + Σ container lots + supply = constant |
| `NonNegative` | invariant | no negative cash or container count |
| `ReserveTokensMatchTile` | invariant | a player's reserve tokens = its containers on the tile, per district |
| `StorageLimits` | invariant | district contents + reserve tokens ≤ limit |
| `AuctionLimits` | invariant | ≤ 1 active auction per kind, ≤ number of auction tokens in all (3–4 players: 1; 5: 2), ≤ 1 tile per player |
| `BidsWellFormed` | invariant | opening minimum respected; the tile matches the lot kind |
| `CallBankRestrictions` | invariant | no Call Bank in a winning or game-ending turn |
| `WinsAtOwnTurn` | invariant | once the active player's actions begin, it holds no tile it did not take this turn: tiles are won at the holder's own turn start |
| `TokenLotFrozen` | action property | a lot holding a token never changes while its auction lives |
| `AuctionExits` | action property | an auction leaves the board only by an outbid on the same lot, its holder's own turn-start win, or game-end resolution |
| `RaisesStrictly` | action property | a new holder's bid beats the old by ≥ $1 / ≥ 1 container; a holder never changes its own bid |
| `InterestCorrect` | action property | interest step: exactly `loans` dollars into the cash lots, less unpaid default; exactly one forced loan when short and below the limit; one container seized per unpaid dollar (holding → harbor → factory) while one is seizable; tiles and reserve tokens untouched |
| `AuctionResolves` | liveness | for each kind, an active auction of that kind is eventually resolved |
| `HolderResolved` | liveness | a player holding a tile eventually holds none (wins it or is outbid) |
| `GameEnds` | liveness | the game ends (bounded configs only) |

**What the liveness properties do and do not show.**

- In the bounded configs (`BankAuction.cfg`, `_default`, `_5p`), every
  auction is also resolved by the game-end step that follows the turn
  cutoff. So `AuctionResolves` and `HolderResolved` there are discharged by
  the cutoff, and alone they say nothing about the win rule.
- There, the win rule is pinned by the safety properties `WinsAtOwnTurn`
  and `AuctionExits`. Review mutations M1 (the win never collects) and M7 (a
  tile won at any player's turn start) now fail these.
- `BankAuction_endless.cfg` has no game end (`MaxTurns = 0`). Its liveness
  properties are discharged only by the holder's own turn-start win (or an
  outbid), under fairness for the server's turn steps and the turn
  deadline. With the win disabled, TLC reports a temporal-property violation.
  TLC does not say which property failed; the counterexample is a tile that
  stays held forever.
- The endless model must stay finite without a turn counter, so it has no
  containers to bid or produce. It therefore checks cash-for-container
  auctions only.

**Constants:**

| | `BankAuction.cfg` | `_default.cfg` | `_seize.cfg` | `_endless.cfg` | `_5p.cfg` |
|---|---|---|---|---|---|
| Players | 3 | 3 | 3 | 3 | 5 |
| Cash each | $2 | $3 | $1 | $4 | $2 |
| Loans at start | 1 | 2 | 2 | 1 | 0 |
| Max loans | 2 | 2 | 2 | 2 | 2 |
| Loan amount | $1 | $1 | $1 | $1 | $1 |
| Containers each at start (factory / harbor / holding) | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 1 / 1 | 0 / 0 / 0 | 1 / 0 / 0 |
| Factory limit | 2 | 2 | 2 | 2 | 2 |
| Harbor limit | 1 | 1 | 1 | 0 | 0 |
| Supply | $20, 5 containers | $20, 5 containers | $20, 5 containers | $20, 0 containers | $20, 0 containers |
| Turns at most | 4 | 4 | 3 | unbounded (no game end) | 6 |
| Purpose | forced loans | default seizure with a token on the board | default seizure order: holding area, then harbor, then factory, with all three occupied | liveness without the cutoff | two tokens: payments skip a token lot of their kind |

The default-seizure order in the rulebook (pg. 17) is: scoring area, ship,
holding area, harbor, factory. BankAuction models no scoring area or ship,
so it checks only the last three, in that order.

Bank lots start as in setup: cash $1/$2/$3, containers 2/1/0.

## Adversary and model bounds

| Bound | Value | Where |
|---|---|---|
| Client crashes | ≤ 1 per client | ActionSubmit `MaxCrashes` |
| Distinct submissions on the network | ≤ 2 (`_actions`: 3; `_nodeadline`: 1; `_idle`: 1) | ActionSubmit `SendBudget` |
| Distinct submissions on the network | ≤ 3 (`_4p`: 2) | DeliveryAuction `SendBudget` |
| Message duplication, delay, reordering, loss | unbounded | history sets: any message can be delivered any number of times, or never |
| Turns | 2 (`_idle`: 4) | ActionSubmit |
| Turns | 4 (`_5p`: 6; `_endless`: unbounded) | BankAuction |
| Money | $1–$3 per player, loans of $1 | DeliveryAuction, BankAuction |

The bounds limit how many distinct messages the adversary can create, not
how often they are delivered.

## Known coverage limits

- **The idle-seat end (R-RULE-37) is checked only against the protocol.**
  ActionSubmit has only turn moves, so a seat's count can only be reset in
  its own turn; in the engine a bid or a seller decision it makes itself
  resets it too (unit-tested in `packages/engine/test/idle-seats.test.ts`).
  Whether every seat not idle is stranded is the engine's
  `idleSeatFacts`, checked by the engine's tests, not here. Clients have
  no clock in the model, so that a restarted agent misses at most one turn
  is an argument about timings (RULINGS R-RULE-37), not a checked property.

- **`BankAuction_5p.cfg` has no loans.** So no interest or default payment
  has to skip a token there. With two tokens, only bid payments and
  game-end payments are checked to skip. Interest and seizure skipping is
  checked with one token, in `BankAuction.cfg`, `_default` and `_seize`.
- **Non-cutoff liveness covers cash-for-container auctions only.** The
  endless config has no containers. For container-for-cash auctions, the
  timing of the win is checked only as safety, by `WinsAtOwnTurn` and
  `AuctionExits` in the bounded configs.
- **`NoRejectAfterResolve` has a blind spot.** `replies` is a set, so a
  "rejected" reply byte-identical to an earlier, legitimate one adds nothing
  new to the set, and `NoRejectAfterResolve` cannot see it. A re-sent
  rejection of the same illegal choice after the decision closed is
  therefore invisible. Mutation N9, which rejects closed and illegal
  submissions, is still caught (review round 2), but via a reply that
  differs from any earlier one.
- **Bounded adversary.** The adversary is bounded by `SendBudget` and
  `MaxCrashes`, and the money and container amounts are small (see
  [Adversary and model bounds](#adversary-and-model-bounds)).

## What is not composed across specs

Each spec checks one piece. These combinations are not model-checked
together; they are implementation obligations and integration tests.

- **Several open decisions.** ActionSubmit's `OneOpenDecision` holds for
  turn moves. DeliveryAuction has several bid decisions open at once.
  Out-of-turn decisions (R-PROTO-7, R-PROTO-8) may be open during someone
  else's turn. No spec has turn moves, auction bids and out-of-turn
  decisions in one model. In particular, "an out-of-turn decision blocks
  the active player's next decision" (R-PROTO-7) is not checked anywhere.
- **The two-step timer.** It is checked only in ActionSubmit.
  DeliveryAuction uses an atomic compare-and-set timeout.
- **Loans.** They are folded into decisions in DeliveryAuction (one per
  decision) and into the interest step in BankAuction. Voluntary loans and
  repayment on one's own turn are not modelled.
- **Bank lot distribution of a delivery buyout.** DeliveryAuction pays the
  Bank as a single total. The distribution rule itself is checked in
  BankAuction.
- **The delivery auction inside a turn.** It ends the seller's turn
  (R-RULE-6), but its interaction with Bank auctions and interest is not
  modelled.

## Mapping to the implementation

| Spec element | Implementation |
|---|---|
| `dec` (id, player, kind, `res`) | the server's **decision table**: one row per decision, with status open/resolved, `by` (player or `timeout`), the choice and the result. Ids come from a monotonic counter persisted with the game. |
| `log` | the **append-only event log**: one durable record per resolution, written in the same transaction as the decision row and the state change |
| `Receive(m)` | `POST /games/:g/decisions/:id` (decisionId, choice): runs the checks of R-PROTO-2 in order, inside one transaction |
| `ResolveAndAdvance`, `Resolve`, `Advance` | the transaction that applies a resolution and issues the next decision(s) |
| `IdleIn`, `IdleEndAllowed` | the engine's `liveness.missedTurns` (counted in `resolve` from `by`, and in `endTurn`), `idleSeats` and `idleSeatFacts` in `dead-economy.ts`; the server passes the logged `resolved_by` to `resolve` when it applies and when it replays |
| `TimerFire` / `TimerApply`, `Timeout(d)` | the deadline scheduler: wakes for a decision, then runs a compare-and-set transaction "resolve d with the default if still open" |
| `CloseRound`, `closeBid` / `closeRunoff` | the round's `roundClose` decision, whose deadline (and every bid's of the round) is the bid window end: one batch of the deadline scheduler times out the open bids, then resolves the close (reveal, next phase) |
| `View(q)`, `Broadcast` | the per-player **redacted view** (GET, and a push after each commit) |
| `ReadView`, `StartRun`, `Send` | the **agent loop**: read view → for each open decision, `conversation.submit({requestId: decisionId, …})` → the model's `submit` tool POSTs (decisionId, choice); the tool is `replay: "safe"` |
| `net`, `replies`, `sent` | not stored. They are proof devices for what crossed the network. |
| `held`, bid-tile `cash`/`f`/`h` | escrow columns: cash and containers that left the hand or district but are not yet paid |
| `cashLots`, `contLots`, `supplyCash` | the Bank lots and the supply, kept as separate ledgers |

## Implementation obligations

Each item becomes a conformance or property test.

1. **Decision ids.** They are unique, monotonic and never reused. Every
   submission names one, and the server never resolves "the player's
   current decision" implicitly.
2. **Check order (R-PROTO-2).** Ownership, then already-resolved (echo the
   stored resolution, no state change), then legality (Rejected; the
   decision stays open), then apply. Never echo a stored resolution to
   anyone but its owner.
3. **One transaction per resolution.** The decision table row, the
   event-log append, the state change and the next decision(s) are
   committed in one atomic commit. A sealed round's close and reveal happen
   in the transaction that resolves its `roundClose` decision, at the
   round's fixed close time, never in a bid's (owner decision 2026-11-18).
4. **Timeouts are compare-and-set.** The deadline transaction re-checks that
   the decision is still open and is otherwise a no-op. Defaults:
   - turn move: `pass`, which ends the turn;
   - bid and runoff bid: $0 with no loan;
   - seller: accept, with a tie going to the earliest tied bidder after the
     seller.

   Deadlines that pass at the same time fire in one batch, in (deadline, id)
   order, whatever order the clock fires their timers in: a sealed round's
   bids share its `roundClose`'s deadline and have lower ids, so they time
   out before their round closes (`CloseRound` does both in one step). A
   round's close also times out any of its due bids still open (one whose
   own timeout failed), so the close is never late because a bid was missed.
5. **Deadlines.**
   - Every agent decision has a deadline. The human has none by default;
     a human deadline is optional (owner decision R-PROTO-3). Liveness
     depends on deadlines.
   - A sealed round's bids, the human's included, and its `roundClose`
     share one deadline: the round's bid window end, fixed when it opens
     (owner decision 2026-11-18).
   - On server boot, every open decision's deadline is re-armed from the
     persisted decision table. A deadline that passed while the server was
     down fires at once. The specs' timer fairness assumes this.
6. **Replies are idempotent.** Resubmitting any (id, choice), with a
   different choice too, after resolution returns the stored resolution, and
   never "rejected" to the owner.
7. **Escrow.**
   - An accepted delivery bid moves cash out of hand at once.
   - Runoff bids are validated against the remaining hand.
   - A Bank bid moves cash or containers onto the tile; an outbid returns
     them; a win pays from the tile.
   - Tile cash is never spendable, including for interest.
8. **Redaction.**
   - Before the bid phase closes, no message to anyone but the bidder
     (seller included) contains that bidder's amount.
   - Runoff amounts are hidden until the runoff closes.
   - Whether a bid or runoff bid was resolved by timeout (`by: timeout`) is
     hidden from everyone but its owner until that round closes: a timed-out
     bid is known to be $0 (R-AUC-2).
   - Whether a bidder has bid at all is hidden from everyone else, the
     seller included, until the round closes (owner decision 2026-11-18):
     its decision stays among the decisions the others wait for, the events
     of its bid are its own, and nothing the others can observe (state,
     events, sequence numbers, wake-ups, replies) changes when it bids or
     times out, except the loans it takes with the bid: those are public at
     once (a `loanTaken` event and its loan count, owner decision
     2026-11-18), even though they can suggest that it is bidding. The other
     bidders included: the round closes at its fixed time, never when its
     last bid is in, so the close tells no one who had bid. The model checks
     the view (`SealedStatus`, `LoansPublic`) and that the close never comes
     in a bid's step and never waits for the bids (`FixedClose`,
     `CloseNeverWaits`); `packages/server/test/sealed.test.ts` checks the
     rest, the close's timing included, up to and including the close.
   - Escrow moves are not public events before the reveal. This is **not**
     model-checked (the specs have no event log of public events) and must
     be covered by a redaction test.
   - Cash totals are never shown to others (R-RULE-13).
9. **Buyout affordability.** A buyout is legal only if the seller's hand
   plus loans taken in the same decision covers the winning total.
10. **Paying the Bank.** Each payment starts at lot I, places one unit at a
    time and skips every lot of that kind holding a token. This applies to
    interest, buyout, bid payment and seized containers.
11. **Storage limits** count reserve tokens.
12. **Conservation.** Run as property tests over random games:
    - money: Σ hands + escrow + tile cash + Bank cash lots + supply is
      constant;
    - containers: summed over every location, tile included, is constant.
13. **Turn start.** Interest is paid (forced loan, or default per unpaid $1),
    then Bank auctions are won, then actions follow. Winnings never pay this
    turn's interest. Tile containers are not seizable.
14. **Agent side (Pi Durable).**
    - Use `requestId = decisionId` for every model run. The server must
      not rely on it.
    - After a failed run (model error, `interrupted`, `restart_limit`),
      queued inputs wait for the next input unless
      `settings.afterFailedRun` is `"continue"`. Set it, or start the next
      decision explicitly, so one failure does not silence the agent.
    - A busy conversation queues later inputs behind a long run, which can
      push them past their deadline. Before handing a decision to the
      model, and when a run finishes, the agent re-reads its view. It
      aborts or skips any run for a decision the server reports resolved,
      and never queues a new decision behind a stale run.
    - However the agent fails, the outcome degrades to the timeout defaults
      ($0 bids, passes, the seller accepting). It never leaves the game
      stuck, because the server's deadlines do not depend on the agent.
15. **Out-of-turn decisions** (outbid re-placement, default choices) block
    the active player's next decision until they are resolved (R-PROTO-7).
16. **The seed and PRNG state are secret.** `config.seed` and the engine's
    `prng` state never appear in a player view, event, log line or API
    response during a game. Setup is deterministic from the seed, so the seed
    reveals every player's scoring card (R-RULE-13).
17. **Idle seats are counted from the log (R-RULE-37).** The engine is told
    who resolved each decision (`by`: the player, or the timeout), when the
    server applies it and when it replays the log, and counts each seat's
    missed turns from that alone, never from a clock; a replay gets the same
    counts and the same game end. Resolutions logged by a build from before
    the rule replay under the old end (`idle_seats_from`).
