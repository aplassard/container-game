----------------------------- MODULE BankAuction -----------------------------
(***************************************************************************)
(* The Off-Shore Bank auction lifecycle across turns (rulebook pg. 6,     *)
(* 12-15, 17-18). With 3-4 players one auction may be active at a time;  *)
(* with 5 players one cash-lot and one container-lot auction (pg. 14).    *)
(*                                                                         *)
(*   start    Call Bank: put the auction token on a lot and an opening     *)
(*            bid (>= $1 / >= 1 container, R-RULE-8a) on the bid tile:     *)
(*            cash bid tile for a container lot, container bid tile for a  *)
(*            cash lot (containers from factory/harbor; reserve tokens)    *)
(*   outbid   Call Bank: bid >= +1; the outbid player's bid returns        *)
(*   win      at the start of the high bidder's own next turn, after       *)
(*            interest: pay the bid to the Bank (cash -> cash lots,        *)
(*            containers -> container lots, one unit at a time from lot I, *)
(*            skipping any lot with a token), collect the lot, clean up    *)
(*   game end the high bidder wins at once                                 *)
(*                                                                         *)
(* Loans, interest and default are folded in (see specs/README.md): every *)
(* turn starts with interest paid into the cash lots (skipping the token  *)
(* lot), a forced loan when short, and default seizure into the container *)
(* lots when already at the loan limit. Bid-tile cash cannot pay interest *)
(* and bid-tile containers cannot be seized (R-RULE-12d).                 *)
(*                                                                         *)
(* Turn moves are plain nondeterministic choices here: the submit protocol *)
(* that delivers them is ActionSubmit. A turn always ends eventually      *)
(* (the turn deadline), so EndTurn and the server's own turn-start steps  *)
(* are weakly fair; the players' moves are not.                           *)
(***************************************************************************)
EXTENDS Naturals, Integers, Sequences, FiniteSets

CONSTANTS
  NumPlayers,    \* 3, 4 (1 auction token) or 5 (2 auction tokens)
  StartCash,     \* cash in hand at the start (scaled down from $20)
  StartFactory,  \* containers in each factory district at the start
  StartHarbor,   \* containers in each harbor district at the start (setup: 0)
  StartHolding,  \* containers in each Bank holding area at the start (setup: 0);
                 \* non-zero only to reach defaults that seize from several locations
  FactoryLimit,  \* factory storage limit (2 per factory)
  HarborLimit,   \* harbor storage limit (1 per warehouse)
  StartLoans,    \* loans each player starts with (to exercise interest/default)
  LoanAmount,    \* cash per loan ($10 in the rules, scaled down)
  MaxLoans,      \* 2 in the rules
  SupplyCash0, SupplyCont0,
  MaxTurns       \* model bound: the game ends after this many turns at the latest;
                 \* 0 = endless mode: no game end at all (for honest liveness)

ASSUME NumPlayers \in {3, 4, 5}
ASSUME MaxTurns \in Nat
ASSUME StartLoans <= MaxLoans
ASSUME StartFactory <= FactoryLimit /\ StartHarbor <= HarborLimit
ASSUME SupplyCash0 >= NumPlayers * MaxLoans * LoanAmount   \* loans never drain the supply

Players   == 1..NumPlayers
Endless   == MaxTurns = 0
NumTokens == IF NumPlayers = 5 THEN 2 ELSE 1   \* setup table (pg. 2)
Kinds     == {"cash", "cont"}
Lots      == 1..3                     \* lots I, II, III
CashLots0 == <<1, 2, 3>>              \* setup step 6 (pg. 2)
ContLots0 == <<2, 1, 0>>              \* setup step 5 (pg. 2)
\* Upper bound on any cash bid: all cash that exists outside the supply.
MaxBid    == NumPlayers * (StartCash + MaxLoans * LoanAmount) + 6

VARIABLES
  \* --- turn ---
  turn, cur,  \* turn number, active player
  step,       \* "interest" -> "win" -> "act" -> next turn ... -> "resolve" -> "over"
  acts,       \* actions left this turn
  called,     \* Call Bank used this turn (once per turn)
  won,        \* won a Bank auction this turn (no Call Bank then)
  ending,     \* this turn triggers the game end (no Call Bank then, R-RULE-7a)
  \* --- players ---
  hand, factory, harbor, holding,   \* cash in hand; containers per location
  resF, resH,                       \* reserve tokens in factory / harbor district
  loans,
  \* --- Bank and supply ---
  cashLots, contLots,               \* <<I, II, III>>
  supplyCash, supplyCont,
  auctions    \* active auctions [kind, lot, high, cash, f, h]: kind is the LOT's
              \* kind; the bid tile holds `cash` (container lot) or f + h
              \* containers from factory/harbor (cash lot)

turnVars   == <<turn, cur, step, acts, called, won, ending>>
playerVars == <<hand, factory, harbor, holding, resF, resH, loans>>
bankVars   == <<cashLots, contLots, supplyCash, supplyCont, auctions>>
vars       == <<turnVars, playerVars, bankVars>>

-----------------------------------------------------------------------------
RECURSIVE Sum(_, _)
Sum(f, S) == IF S = {} THEN 0 ELSE LET x == CHOOSE x \in S : TRUE IN f[x] + Sum(f, S \ {x})
Lot3(s) == s[1] + s[2] + s[3]
Min(a, b) == IF a <= b THEN a ELSE b

\* Lots of a kind carrying an auction token.
TokenLots(kind) == {a.lot : a \in {x \in auctions : x.kind = kind}}

\* Paying the Bank (pg. 14): n units placed one at a time, starting at lot I,
\* I -> II -> III -> I ..., skipping every lot in `skip`. Each payment
\* restarts at lot I (R-RULE-8g).
RECURSIVE Distribute(_, _, _, _)
Distribute(lots, n, i, skip) ==
  IF n = 0 THEN lots
  ELSE IF i \in skip THEN Distribute(lots, n, (i % 3) + 1, skip)
  ELSE Distribute([lots EXCEPT ![i] = @ + 1], n - 1, (i % 3) + 1, skip)
PayCash(lots, n)  == Distribute(lots, n, 1, TokenLots("cash"))
PayConts(lots, n) == Distribute(lots, n, 1, TokenLots("cont"))

TileCash  == Sum([a \in auctions |-> a.cash], auctions)
TileConts == Sum([a \in auctions |-> a.f + a.h], auctions)
Holds(p)  == {a \in auctions : a.high = p}

TypeOK ==
  /\ turn \in 1..(IF Endless THEN 1 ELSE MaxTurns) /\ cur \in Players
  /\ step \in {"interest", "win", "act", "resolve", "over"}
  /\ acts \in 0..2 /\ called \in BOOLEAN /\ won \in BOOLEAN /\ ending \in BOOLEAN
  /\ \A f \in {hand, factory, harbor, holding, resF, resH, loans} : f \in [Players -> Int]
  /\ cashLots \in [Lots -> Nat] /\ contLots \in [Lots -> Nat]
  /\ supplyCash \in Int /\ supplyCont \in Int
  /\ auctions \subseteq [kind : {"cash", "cont"}, lot : Lots, high : Players,
                         cash : Nat, f : Nat, h : Nat]

Init ==
  /\ turn = 1 /\ cur = 1 /\ step = "interest" /\ acts = 2
  /\ called = FALSE /\ won = FALSE /\ ending = FALSE
  /\ hand = [p \in Players |-> StartCash]
  /\ factory = [p \in Players |-> StartFactory]
  /\ harbor = [p \in Players |-> StartHarbor]
  /\ holding = [p \in Players |-> StartHolding]
  /\ resF = [p \in Players |-> 0] /\ resH = [p \in Players |-> 0]
  /\ loans = [p \in Players |-> StartLoans]
  /\ cashLots = CashLots0 /\ contLots = ContLots0
  /\ supplyCash = SupplyCash0 /\ supplyCont = SupplyCont0
  /\ auctions = {}

-----------------------------------------------------------------------------
(* Turn start, step 1: interest (pg. 17, R-RULE-12). $1 per loan held at  *)
(* the start of the step goes to the cash lots. Short of cash: a forced   *)
(* loan if below the limit, else pay what you can and default on the      *)
(* rest: per unpaid $1 seize 1 container from holding area, then harbor,  *)
(* then factory (scoring area and ship are not modelled), into the        *)
(* container lots; with nothing seizable the rest is forgiven.            *)
PayInterest ==
  /\ step = "interest"
  /\ LET p == cur
         due == loans[p]
     IN IF hand[p] >= due
          THEN /\ hand' = [hand EXCEPT ![p] = @ - due]
               /\ cashLots' = PayCash(cashLots, due)
               /\ UNCHANGED <<loans, supplyCash, holding, harbor, factory, contLots>>
        ELSE IF loans[p] < MaxLoans
          THEN /\ hand' = [hand EXCEPT ![p] = @ + LoanAmount - due]
               /\ loans' = [loans EXCEPT ![p] = @ + 1]
               /\ supplyCash' = supplyCash - LoanAmount
               /\ cashLots' = PayCash(cashLots, due)
               /\ UNCHANGED <<holding, harbor, factory, contLots>>
        ELSE LET unpaid == due - hand[p]
                 sHold == Min(unpaid, holding[p])
                 sHarb == Min(unpaid - sHold, harbor[p])
                 sFact == Min(unpaid - sHold - sHarb, factory[p])
             IN /\ hand' = [hand EXCEPT ![p] = 0]
                /\ cashLots' = PayCash(cashLots, hand[p])
                /\ holding' = [holding EXCEPT ![p] = @ - sHold]
                /\ harbor' = [harbor EXCEPT ![p] = @ - sHarb]
                /\ factory' = [factory EXCEPT ![p] = @ - sFact]
                /\ contLots' = PayConts(contLots, sHold + sHarb + sFact)
                /\ UNCHANGED <<loans, supplyCash>>
  /\ step' = "win"
  /\ UNCHANGED <<turn, cur, acts, called, won, ending, resF, resH, supplyCont, auctions>>

\* High bidder of auction a pays the Bank, collects the lot, cleans up.
\* Payment first, so the token is still on the won lot while paying.
Collect(a) ==
  LET p == a.high IN
  /\ IF a.kind = "cont"
       THEN \* container lot won with cash from the tile
            /\ cashLots' = PayCash(cashLots, a.cash)
            /\ holding' = [holding EXCEPT ![p] = @ + contLots[a.lot]]
            /\ contLots' = [contLots EXCEPT ![a.lot] = 0]
            /\ UNCHANGED <<hand, resF, resH>>
       ELSE \* cash lot won with containers from the tile
            /\ contLots' = PayConts(contLots, a.f + a.h)
            /\ hand' = [hand EXCEPT ![p] = @ + cashLots[a.lot]]
            /\ cashLots' = [cashLots EXCEPT ![a.lot] = 0]
            /\ resF' = [resF EXCEPT ![p] = 0] /\ resH' = [resH EXCEPT ![p] = 0]
            /\ UNCHANGED holding
  /\ auctions' = auctions \ {a}

\* Turn start, step 2: win the auction whose tile you hold (pg. 14).
WinAuction ==
  /\ step = "win"
  /\ IF Holds(cur) # {}
       THEN Collect(CHOOSE a \in Holds(cur) : TRUE) /\ won' = TRUE
       ELSE UNCHANGED <<hand, holding, resF, resH, cashLots, contLots, auctions, won>>
  /\ step' = "act"
  /\ UNCHANGED <<turn, cur, acts, called, ending, factory, harbor, loans, supplyCash, supplyCont>>

-----------------------------------------------------------------------------
(* Step 3: actions (the active player's choices; not fair).               *)
CanCallBank == step = "act" /\ acts > 0 /\ ~called /\ ~won /\ ~ending

\* A new auction on a lot of `kind` may start (pg. 14): a free auction token,
\* and no active auction of that kind (there is one bid tile per kind).
CanStart(kind) ==
  /\ Cardinality(auctions) < NumTokens
  /\ \A a \in auctions : a.kind # kind

\* Start an auction on container lot `lot` with a cash bid (escrowed on the tile).
StartCashBid(lot, amt) ==
  /\ CanCallBank /\ CanStart("cont")
  /\ amt \in 1..hand[cur]
  /\ hand' = [hand EXCEPT ![cur] = @ - amt]
  /\ auctions' = auctions \cup {[kind |-> "cont", lot |-> lot, high |-> cur, cash |-> amt, f |-> 0, h |-> 0]}
  /\ acts' = acts - 1 /\ called' = TRUE
  /\ UNCHANGED <<turn, cur, step, won, ending, factory, harbor, holding, resF, resH, loans,
                 cashLots, contLots, supplyCash, supplyCont>>

\* Start an auction on cash lot `lot` with f factory + h harbor containers.
StartContBid(lot, f, h) ==
  /\ CanCallBank /\ CanStart("cash")
  /\ f <= factory[cur] /\ h <= harbor[cur] /\ f + h >= 1
  /\ factory' = [factory EXCEPT ![cur] = @ - f] /\ harbor' = [harbor EXCEPT ![cur] = @ - h]
  /\ resF' = [resF EXCEPT ![cur] = @ + f] /\ resH' = [resH EXCEPT ![cur] = @ + h]
  /\ auctions' = auctions \cup {[kind |-> "cash", lot |-> lot, high |-> cur, cash |-> 0, f |-> f, h |-> h]}
  /\ acts' = acts - 1 /\ called' = TRUE
  /\ UNCHANGED <<turn, cur, step, won, ending, hand, holding, loans, cashLots, contLots,
                 supplyCash, supplyCont>>

\* Outbid on a container lot: >= $1 more; the previous bid returns to hand.
OutbidCash(a, amt) ==
  /\ CanCallBank /\ a \in auctions /\ a.kind = "cont" /\ a.high # cur
  /\ amt >= a.cash + 1 /\ amt <= hand[cur]
  /\ hand' = [hand EXCEPT ![cur] = @ - amt, ![a.high] = @ + a.cash]
  /\ auctions' = (auctions \ {a}) \cup {[a EXCEPT !.high = cur, !.cash = amt]}
  /\ acts' = acts - 1 /\ called' = TRUE
  /\ UNCHANGED <<turn, cur, step, won, ending, factory, harbor, holding, resF, resH, loans,
                 cashLots, contLots, supplyCash, supplyCont>>

\* Outbid on a cash lot: >= 1 more container; the previous containers go
\* back to their districts and that player's reserve tokens are removed.
\* (Where in the district they go is the outbid player's out-of-turn
\* decision, R-RULE-8f; only counts are modelled.)
OutbidConts(a, f, h) ==
  /\ CanCallBank /\ a \in auctions /\ a.kind = "cash" /\ a.high # cur
  /\ f <= factory[cur] /\ h <= harbor[cur] /\ f + h >= a.f + a.h + 1
  /\ LET o == a.high IN
     /\ factory' = [factory EXCEPT ![cur] = @ - f, ![o] = @ + a.f]
     /\ harbor' = [harbor EXCEPT ![cur] = @ - h, ![o] = @ + a.h]
     /\ resF' = [resF EXCEPT ![cur] = @ + f, ![o] = 0]
     /\ resH' = [resH EXCEPT ![cur] = @ + h, ![o] = 0]
  /\ auctions' = (auctions \ {a}) \cup {[a EXCEPT !.high = cur, !.f = f, !.h = h]}
  /\ acts' = acts - 1 /\ called' = TRUE
  /\ UNCHANGED <<turn, cur, step, won, ending, hand, holding, loans, cashLots, contLots,
                 supplyCash, supplyCont>>

\* Produce 1 container (abstracted): respects the factory limit counting
\* reserve tokens (pg. 13). Union wages are not modelled.
Produce ==
  /\ step = "act" /\ acts > 0
  /\ factory[cur] + resF[cur] < FactoryLimit /\ supplyCont > 0
  /\ factory' = [factory EXCEPT ![cur] = @ + 1]
  /\ supplyCont' = supplyCont - 1
  /\ acts' = acts - 1
  /\ UNCHANGED <<turn, cur, step, called, won, ending, hand, harbor, holding, resF, resH, loans,
                 cashLots, contLots, supplyCash, auctions>>

\* Factory Purchase of 1 container from opponent o at $1 (abstracted):
\* paid from cash in hand only; harbor limit counts reserve tokens.
Purchase(o) ==
  /\ step = "act" /\ acts > 0 /\ o # cur
  /\ factory[o] > 0 /\ hand[cur] >= 1 /\ harbor[cur] + resH[cur] < HarborLimit
  /\ factory' = [factory EXCEPT ![o] = @ - 1]
  /\ harbor' = [harbor EXCEPT ![cur] = @ + 1]
  /\ hand' = [hand EXCEPT ![cur] = @ - 1, ![o] = @ + 1]
  /\ acts' = acts - 1
  /\ UNCHANGED <<turn, cur, step, called, won, ending, holding, resF, resH, loans,
                 cashLots, contLots, supplyCash, supplyCont, auctions>>

\* This turn triggers the game end (abstracts the Produce that empties a
\* second colour). Not in a turn with a Call Bank (pg. 12, 18; R-RULE-7a).
TriggerEnd ==
  /\ ~Endless
  /\ step = "act" /\ ~called /\ ~ending
  /\ ending' = TRUE
  /\ UNCHANGED <<turn, cur, step, acts, called, won, playerVars, bankVars>>

\* The turn ends (by the player or its deadline). At game end every active
\* auction is won at once by its high bidder (pg. 18): step "resolve".
EndTurn ==
  /\ step = "act"
  /\ IF ~Endless /\ (ending \/ turn = MaxTurns)
       THEN /\ step' = "resolve"
            /\ UNCHANGED <<turn, cur, acts, called, won, ending>>
       ELSE /\ turn' = IF Endless THEN turn ELSE turn + 1
            /\ cur' = (cur % NumPlayers) + 1
            /\ step' = "interest" /\ acts' = 2
            /\ called' = FALSE /\ won' = FALSE
            /\ UNCHANGED ending
  /\ UNCHANGED <<playerVars, bankVars>>

\* Game end: resolve the active auctions one at a time, in any order (with
\* 5 players there may be two; each payment skips lots still carrying a
\* token), then the game is over.
ResolveAtEnd ==
  /\ step = "resolve"
  /\ IF auctions # {}
       THEN /\ \E a \in auctions : Collect(a)
            /\ UNCHANGED step
       ELSE /\ step' = "over"
            /\ UNCHANGED <<hand, holding, resF, resH, cashLots, contLots, auctions>>
  /\ UNCHANGED <<turn, cur, acts, called, won, ending, factory, harbor, loans, supplyCash, supplyCont>>

Done == step = "over" /\ UNCHANGED vars

Next ==
  \/ PayInterest \/ WinAuction \/ EndTurn \/ ResolveAtEnd
  \/ \E lot \in Lots, amt \in 1..MaxBid : StartCashBid(lot, amt)
  \/ \E lot \in Lots, f, h \in 0..FactoryLimit : StartContBid(lot, f, h)
  \/ \E a \in auctions, amt \in 1..MaxBid : OutbidCash(a, amt)
  \/ \E a \in auctions, f, h \in 0..FactoryLimit : OutbidConts(a, f, h)
  \/ Produce \/ TriggerEnd
  \/ \E o \in Players : Purchase(o)
  \/ Done

\* Fairness only for the server's own steps and the turn deadline.
Spec == Init /\ [][Next]_vars
          /\ WF_vars(PayInterest) /\ WF_vars(WinAuction) /\ WF_vars(EndTurn)
          /\ WF_vars(ResolveAtEnd)

-----------------------------------------------------------------------------
(* Safety.                                                                *)
MoneyConserved ==
  Sum(hand, Players) + TileCash + Lot3(cashLots) + supplyCash
    = NumPlayers * StartCash + Lot3(CashLots0) + SupplyCash0

ContainersConserved ==
  Sum(factory, Players) + Sum(harbor, Players) + Sum(holding, Players) + TileConts
    + Lot3(contLots) + supplyCont
    = NumPlayers * (StartFactory + StartHarbor + StartHolding) + Lot3(ContLots0) + SupplyCont0

NonNegative ==
  /\ \A p \in Players : /\ hand[p] >= 0 /\ factory[p] >= 0 /\ harbor[p] >= 0
                        /\ holding[p] >= 0 /\ resF[p] >= 0 /\ resH[p] >= 0
  /\ supplyCash >= 0 /\ supplyCont >= 0

\* Reserve tokens on a board <=> that player's containers on the bid tile.
ReserveTokensMatchTile ==
  \A p \in Players :
    /\ resF[p] = Sum([a \in Holds(p) |-> a.f], Holds(p))
    /\ resH[p] = Sum([a \in Holds(p) |-> a.h], Holds(p))

\* Storage limits, counting reserve tokens (pg. 13).
StorageLimits ==
  \A p \in Players : /\ factory[p] + resF[p] <= FactoryLimit
                     /\ harbor[p] + resH[p] <= HarborLimit

\* Auction limits (pg. 14): at most one active auction per kind (one bid
\* tile each), at most NumTokens in all (3-4 players: 1; 5 players: 2), and
\* a player holds at most one tile (R-RULE-8e).
AuctionLimits ==
  /\ Cardinality(auctions) <= NumTokens
  /\ \A a, b \in auctions : a.kind = b.kind => a = b
  /\ \A p \in Players : Cardinality(Holds(p)) <= 1

\* Opening minimum respected and the bid tile matches the lot kind.
BidsWellFormed ==
  \A a \in auctions : IF a.kind = "cont" THEN a.cash >= 1 /\ a.f + a.h = 0
                                         ELSE a.cash = 0 /\ a.f + a.h >= 1

\* No Call Bank in a turn in which the player won an auction or triggers the end.
CallBankRestrictions == called => ~won /\ ~ending

\* Action property: nothing is added to (or taken from) a lot that carries
\* the auction token, for the whole life of that auction.
TokenLotFrozen ==
  [][\A a \in auctions : \A b \in auctions' :
       (a.lot = b.lot /\ a.kind = b.kind) =>
         IF a.kind = "cont" THEN contLots'[a.lot] = contLots[a.lot]
                            ELSE cashLots'[a.lot] = cashLots[a.lot]]_vars

\* An auction is never still held by the active player once its actions
\* begin, unless it took that tile this very turn: the tile is won at the
\* holder's own turn start (pg. 14).
WinsAtOwnTurn == (step = "act" /\ ~called) => Holds(cur) = {}

\* Action property: an auction leaves `auctions` only (1) replaced by an
\* outbid on the same lot, (2) won by its holder at the holder's own turn
\* start, or (3) at game end.
AuctionExits ==
  [][\A a \in auctions \ auctions' :
       \/ \E b \in auctions' : b.kind = a.kind /\ b.lot = a.lot /\ b.high # a.high
       \/ step = "win" /\ a.high = cur
       \/ step = "resolve"]_vars

\* Action property: when the holder of an auction changes, the new bid
\* beats the old by at least $1 / 1 container (pg. 12-13), and a holder
\* never changes its own bid. Opening bids are covered by BidsWellFormed.
RaisesStrictly ==
  [][\A a \in auctions : \A b \in auctions' :
       (b.kind = a.kind /\ b.lot = a.lot) =>
         IF b.high = a.high THEN b = a
         ELSE IF a.kind = "cont" THEN b.cash >= a.cash + 1
                                 ELSE b.f + b.h >= a.f + a.h + 1]_vars

\* Action property: the interest step (pg. 17, R-RULE-12a/b/d). With
\* due = loans held at the start of the step:
\*   - enough cash: pay due into the cash lots;
\*   - short, below the loan limit: exactly one forced loan, then pay due;
\*   - short at the limit: pay all cash; for each unpaid $1 seize one
\*     container (holding area, then harbor, then factory) into the
\*     container lots while one is seizable; the rest is forgiven.
\* Bid tiles and reserve tokens are untouched (tile containers are not
\* seizable).
InterestCorrect ==
  [][(step = "interest") =>
       LET p == cur
           due == loans[p]
           short == hand[p] < due
           forced == short /\ loans[p] < MaxLoans
           unpaid == IF short /\ ~forced THEN due - hand[p] ELSE 0
           seizable == holding[p] + harbor[p] + factory[p]
           seized == Min(unpaid, seizable)
       IN /\ step' = "win"
          /\ Lot3(cashLots') - Lot3(cashLots) = due - unpaid
          /\ loans'[p] = loans[p] + (IF forced THEN 1 ELSE 0)
          /\ Lot3(contLots') - Lot3(contLots) = seized
          /\ holding'[p] = holding[p] - Min(seized, holding[p])
          /\ harbor'[p] = harbor[p] - Min(seized - Min(seized, holding[p]), harbor[p])
          /\ holding'[p] + harbor'[p] + factory'[p] = seizable - seized
          /\ auctions' = auctions /\ resF' = resF /\ resH' = resH]_vars

(* Liveness. In the bounded configs every auction is also resolved by the *)
(* game-end step, so there AuctionResolves and HolderResolved are         *)
(* discharged by the turn cutoff; WinsAtOwnTurn and AuctionExits pin the  *)
(* win rule. The endless config (MaxTurns = 0: no game end at all) checks *)
(* both without that help: a held tile is won at the holder's next turn  *)
(* start (or it is outbid), given only server fairness and turn deadlines.*)
AuctionResolves ==
  \A k \in Kinds : (\E a \in auctions : a.kind = k) ~> ~(\E a \in auctions : a.kind = k)
HolderResolved == \A p \in Players : (Holds(p) # {}) ~> (Holds(p) = {})
GameEnds == <>(step = "over")
=============================================================================
