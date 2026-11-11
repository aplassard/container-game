# TLA+ specifications

These specs pin down the protocol and the money and container rules before
any game code exists. Each spec is checked by TLC with the committed
configuration(s).

| Spec | Config(s) | Models |
|---|---|---|
| `ActionSubmit.tla` | `ActionSubmit.cfg` | decision / submit protocol for turn moves, under a hostile network and crashing clients |
| `DeliveryAuction.tla` | `DeliveryAuction.cfg` | one delivery auction end to end: bids, reveal, runoff, seller decision, settlement |
| `BankAuction.tla` | `BankAuction.cfg`, `BankAuction_default.cfg` | Off-Shore Bank auctions across turns, with interest, forced loans and default |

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
`-workers auto`, and prints distinct states, depth and time per model. It
never uses `-deadlock`. Every spec ends in explicit stuttering (`Done`), so
TLC's deadlock check stays on and catches unintended stuck states.

To run one model by hand:

```sh
cd specs
java -XX:+UseParallelGC -cp ~/.cache/tla/tla2tools-v1.7.4.jar tlc2.TLC -workers auto -config ActionSubmit.cfg ActionSubmit.tla
```

Measured with `scripts/tlc.sh`, on 4 cores and pinned to 2 cores
(`taskset -c 0,1`, about what a CI runner has):

| Model | Distinct states | Depth | 4 cores | 2 cores |
|---|---|---|---|---|
| ActionSubmit | 177,633 | 23 | 30 s | 52 s |
| DeliveryAuction | 110,886 | 9 | 17 s | 33 s |
| BankAuction | 49,466 | 22 | 4 s | 6 s |
| BankAuction_default | 45,740 | 22 | 4 s | 6 s |

Total on 2 cores: about 1 min 37 s, including JVM start-up.

No config uses symmetry sets: TLC's liveness checking is unsound with them.

## ActionSubmit

**What it models.** Players 1..NumPlayers take turns. Each turn is a chain
of server-issued decisions to the active player. A decision is resolved by
one of:

- `act`: one of the `ActionsPerTurn` actions;
- `end`: the player ends the turn;
- a timeout, recorded as `pass`, which ends the turn.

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
| `NoRejectAfterResolve` | invariant | the owner of a closed decision is never told "rejected" |
| `TimeoutIsPass` | invariant | a timed-out move is recorded as `pass` and the turn ended there |
| `AgentSingleRun` | invariant | at most one model run per decision id, across crashes |
| `ResolutionImmutable` | action property | recorded resolutions never change; the decision table and log only grow |
| `EveryDecisionResolved` | liveness | every issued decision is eventually resolved |
| `EveryTurnEnds`, `GameEnds` | liveness | every turn ends; the game ends |

**Constants (`ActionSubmit.cfg`).** 2 players, 2 actions per turn,
2 turns (at most 6 decisions), `NoDeadline = {}`, `MaxCrashes = 1` per
client, `SendBudget = 2` submissions in total.

## DeliveryAuction

**What it models.** Player 1 sails to Container Island with `Cargo`
containers, and players 2..N bid. The steps:

- **Bidding.** All bid decisions are open at once.
- **Reveal.** When the last bid decision is resolved, the bid phase closes
  in the same transaction. If several players tie for the highest bid, the
  runoff decisions are issued; otherwise the seller decision is.
- **Seller decision.** Accept, picking a winner among the still-tied
  bidders; or buy out (R-AUC-5).
- **Settlement.**

Further details:

- **Escrow.** Accepted bids move from `hand` to escrow (`held`) at once
  (R-AUC-1).
- **Loans.** A bid, runoff or seller decision may take a loan in the same
  step (R-AUC-6).
- **Timeouts.** They apply R-AUC-2/3/4 atomically.
- **Clients.** The same adversary as ActionSubmit, for bidders and seller
  alike. A crash is a client that sends nothing; a restart with lost memory
  is a client that sends a different choice. A submission for someone
  else's decision uses one canonical choice, which is sound because it is
  rejected before its choice is read.
- **Privacy.** `sent` is a history of what the server disclosed: entries
  `[to, about, kind, phase]`. The server pushes every party its view after
  each commit, and a pull returns the same view until the next commit, so
  `sent' = sent \cup Broadcast'` at each commit records every view that can
  be sent. Echoed stored resolutions are recorded too.

**Not modelled:**

- Bank lot distribution of the buyout payment (`bank` is a single total;
  distribution is in BankAuction);
- container colours;
- loans beyond one per decision;
- the auction's place in the turn (it ends the seller's turn, R-RULE-6).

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
| `SealedBids` | invariant | no disclosure of another bidder's initial bid before the bid phase closes, or of its runoff bid before the runoff closes; this covers the seller |
| `SettlementCorrect` | invariant | winner is a highest total bidder; on accept, seller +2×bid, winner −bid, supply −bid, containers to the winner; on buyout, seller −bid, bank +bid, containers to the seller; losers whole |
| `AllResolvedWhenDone` | invariant | settlement only after every decision is resolved |
| `ResolutionImmutable` | action property | resolutions never change |
| `AuctionResolves` | liveness | every auction settles |

**Constants (`DeliveryAuction.cfg`).** 3 players (seller + 2 bidders), $1
each, loans of $1 (max 1), 1 container, supply $10, bank $6,
`SendBudget = 3`.

## BankAuction

**What it models.** Turns of 3 players (`NumPlayers` may be 3 or 4). Each
turn runs these steps:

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
   the next player's turn, or game over, where every active auction is won
   at once (pg. 18).

**Not modelled:**

- the 5-player rule of two concurrent auctions (R-BANK-3);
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
| `AtMostOneAuction` | invariant | 3–4 players: at most one active auction |
| `BidsWellFormed` | invariant | opening minimum respected; the tile matches the lot kind |
| `CallBankRestrictions` | invariant | no Call Bank in a winning or game-ending turn |
| `TokenLotFrozen` | action property | a lot holding the token never changes while its auction lives |
| `AuctionResolves` | liveness | every started auction is eventually resolved |
| `GameEnds` | liveness | the game ends |

**Constants:**

| | `BankAuction.cfg` | `BankAuction_default.cfg` |
|---|---|---|
| Players | 3 | 3 |
| Cash each | $2 | $3 |
| Loans at start | 1 | 2 |
| Max loans | 2 | 2 |
| Loan amount | $1 | $1 |
| Factory containers each | 1 | 1 |
| Factory limit | 2 | 2 |
| Harbor limit | 1 | 1 |
| Supply | $20, 5 containers | $20, 5 containers |
| Turns at most | 4 | 4 |

Bank lots start as in setup: cash $1/$2/$3, containers 2/1/0.

## Adversary and model bounds

| Bound | Value | Where |
|---|---|---|
| Client crashes | ≤ 1 per client | ActionSubmit `MaxCrashes` |
| Distinct submissions on the network | ≤ 2 | ActionSubmit `SendBudget` |
| Distinct submissions on the network | ≤ 3 | DeliveryAuction `SendBudget` |
| Message duplication, delay, reordering, loss | unbounded | history sets: any message can be delivered any number of times, or never |
| Turns | 2 | ActionSubmit |
| Turns | 4 | BankAuction |
| Money | $1–$3 per player, loans of $1 | DeliveryAuction, BankAuction |

The bounds limit how many distinct messages the adversary can create, not
how often they are delivered.

## Mapping to the implementation

| Spec element | Implementation |
|---|---|
| `dec` (id, player, kind, `res`) | the server's **decision table**: one row per decision, with status open/resolved, `by` (player or `timeout`), the choice and the result. Ids come from a monotonic counter persisted with the game. |
| `log` | the **append-only event log**: one durable record per resolution, written in the same transaction as the decision row and the state change |
| `Receive(m)` | `POST /games/:g/decisions/:id` (decisionId, choice): runs the checks of R-PROTO-2 in order, inside one transaction |
| `ResolveAndAdvance`, `Resolve`, `Advance` | the transaction that applies a resolution and issues the next decision(s) |
| `TimerFire` / `TimerApply`, `Timeout(d)` | the deadline scheduler: wakes for a decision, then runs a compare-and-set transaction "resolve d with the default if still open" |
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
3. **One transaction per resolution.** The decision status, event-log
   append, state change and next decision(s) are committed atomically.
   Phase closes and reveals happen in the transaction that resolves the
   phase's last decision.
4. **Timeouts are compare-and-set.** The deadline transaction re-checks that
   the decision is still open and is otherwise a no-op. Defaults:
   - turn move: `pass`, which ends the turn;
   - bid and runoff bid: $0 with no loan;
   - seller: accept, with a tie going to the earliest tied bidder after the
     seller.
5. **Every decision has a deadline**, unless the human is explicitly
   configured without one. Liveness depends on this.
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
   - Escrow moves are not public events before the reveal.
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
14. **Agent side.** Use `requestId = decisionId` for every model run. The
    server must not rely on it.
15. **Out-of-turn decisions** (outbid re-placement, default choices) block
    the active player's next decision until they are resolved (R-PROTO-7).
