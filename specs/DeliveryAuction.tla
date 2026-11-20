--------------------------- MODULE DeliveryAuction ---------------------------
(***************************************************************************)
(* The delivery auction (rulebook pg. 15-16), end to end, run by the      *)
(* server as a set of decisions:                                           *)
(*                                                                         *)
(*   bid      one sealed-bid decision per opponent, all open at once,      *)
(*            and the round's close decision ("closeBid", the seller's)    *)
(*   reveal   at the round's fixed close (`CloseRound`): the server's     *)
(*            timer at the bid window end, never a bid; the bids still     *)
(*            open then time out ($0) in the same step                     *)
(*   runoff   if several opponents tie for the highest bid: one further    *)
(*            sealed-bid decision per tied opponent, added to their bid,   *)
(*            closed the same way ("closeRunoff")                          *)
(*   seller   accept (choosing among still-tied bidders) or buy out        *)
(*   settle   money and containers move; escrowed bids are returned       *)
(*                                                                         *)
(* Bids are escrowed: an accepted bid moves cash from the bidder's hand   *)
(* to `held` at once. A bid, runoff or seller decision may include taking *)
(* one loan in the same step (R-AUC-6): loans may be taken during other   *)
(* players' turns and during delivery auctions (pg. 16).                  *)
(*                                                                         *)
(* Failure model, as in ActionSubmit: any party (any bidder or the        *)
(* seller) may submit anything for any issued decision id, any number of  *)
(* times (`net` is the history of all submissions; the server may receive *)
(* any of them at any time, repeatedly, or never), bounded by SendBudget. *)
(* A crashed client is one that sends nothing; a restarted client that    *)
(* lost its memory is one that sends an arbitrary, possibly different,    *)
(* choice for the same id: both are covered by this adversary. Fairness  *)
(* is assumed only for the server's timers: the seller's deadline and the *)
(* rounds' fixed close. The close may come at any point of a round, since *)
(* its time is fixed when the round opens, whatever the bidders do: it is *)
(* enabled in every state of an open round, bids in or not (R-AUC-7,      *)
(* owner decision 2026-11-18).                                            *)
(*                                                                         *)
(* Privacy: `sent` records, for every server message (view or reply),     *)
(* which other bidder's sealed amounts it disclosed, to whom, and whether *)
(* a decision of that bidding round was still open at the time (ground    *)
(* truth, not the spec's own `phase` variable). `seen` records, for every *)
(* view sent while a round is open, the part of it about the other        *)
(* parties, so that `SealedStatus` can require it to stay the same for    *)
(* the whole round: nobody, the seller and the bidders included, learns   *)
(* whether another bidder has bid before the round closes (R-AUC-7, owner *)
(* decision 2026-11-18). `FixedClose` adds that a round never closes in  *)
(* a bid's step, and `CloseNeverWaits` that its close never waits for    *)
(* the bids. The model has no time: that the close comes at a time fixed *)
(* when the round opened is checked by the server's non-interference     *)
(* test (packages/server/test/sealed.test.ts). Loans are public at       *)
(* once, those taken with a sealed bid included (owner decision          *)
(* 2026-11-18, DA-F9): they are in every view but not in the part        *)
(* `SealedStatus` compares.                                               *)
(***************************************************************************)
EXTENDS Naturals, Integers, FiniteSets, Sequences

CONSTANTS
  TIMEOUT, NONE, HIDDEN, \* model values
  NumPlayers,   \* player 1 is the seller; 2..NumPlayers bid (turn order after the seller)
  NoDeadline,   \* parties without a deadline for the seller decision ({} for
                \* liveness); a sealed round's bids always close with it
  StartCash,    \* every player's cash in hand at the start
  Cargo,        \* containers on the seller's ship
  LoanAmount,   \* cash per loan ($10 in the rules, scaled down)
  MaxLoans,     \* loans a player may hold (2 in the rules)
  SupplyCash0,  \* cash in the supply at the start
  BankCash0,    \* cash in the Off-Shore Bank's cash lots at the start
  SendBudget    \* adversary bound: distinct submissions in total

ASSUME NumPlayers >= 3 /\ NoDeadline \subseteq 1..NumPlayers
ASSUME StartCash \in Nat /\ Cargo \in Nat /\ LoanAmount \in Nat /\ MaxLoans \in Nat
ASSUME SendBudget \in Nat
\* The supply can always fund every loan plus the largest possible subsidy.
ASSUME SupplyCash0 >= NumPlayers * LoanAmount * MaxLoans + 2 * (StartCash + LoanAmount * MaxLoans)

Players == 1..NumPlayers
Seller  == 1
Bidders == 2..NumPlayers
MaxAmt  == StartCash + LoanAmount * MaxLoans
Amounts == 0..MaxAmt

\* All choices share one record shape, so that a client can submit a
\* choice of the wrong kind and the server's kind check is exercised.
BidChoices    == [mode : {"bid"}, amt : Amounts, winner : {NONE}, loan : BOOLEAN]
SellerChoices == [mode : {"accept", "buyout"}, amt : {0}, winner : Bidders, loan : BOOLEAN]
\* The only resolution of a round's close decision (the server's, at its time).
CloseChoice   == [mode |-> "close", amt |-> 0, winner |-> NONE, loan |-> FALSE]
AllChoices    == BidChoices \cup SellerChoices \cup {CloseChoice}
MissedBid     == [mode |-> "bid", amt |-> 0, winner |-> NONE, loan |-> FALSE]  \* R-AUC-2, R-AUC-3
NoRes         == [by |-> NONE, choice |-> NONE]
\* Bids, runoff bids, the seller decision and the two rounds' closes.
MaxDec        == 2 * Cardinality(Bidders) + 3
Ids           == 1..MaxDec
Phases        == {"bid", "runoff", "seller", "done"}

VARIABLES
  phase,    \* auction phase
  dec,      \* decisions: dec[id] = [player, kind, res]; ids never reused
  hand,     \* cash in hand
  held,     \* escrowed bid cash per bidder
  loans,    \* outstanding loans
  bid,      \* accepted initial sealed bid per bidder
  extra,    \* accepted runoff bid per bidder
  supply,   \* cash supply
  bank,     \* cash in the Off-Shore Bank's cash lots (lot distribution: BankAuction)
  ship,     \* containers on the seller's ship
  scoring,  \* containers in each player's scoring area
  outcome,  \* settlement record [mode, winner, price]; NONE until settled
  net,      \* history of submissions [from, id, choice]
  sends,    \* submissions sent so far (adversary budget)
  sent,     \* disclosures [to, about, kind, roundOpen]: `to` was shown bidder
            \* `about`'s `kind` ("bid" or "runoff") amount while some
            \* decision of that kind was (roundOpen) or was not still open
  seen      \* views sent while a round was open: [to, round, others], where
            \* `others` is the part of `to`'s view about the other parties

state == <<phase, dec, hand, held, loans, bid, extra, supply, bank, ship, scoring, outcome>>
vars  == <<state, net, sends, sent, seen>>

-----------------------------------------------------------------------------
RECURSIVE Sum(_, _)
Sum(f, S) == IF S = {} THEN 0 ELSE LET x == CHOOSE x \in S : TRUE IN f[x] + Sum(f, S \ {x})
Min(S) == CHOOSE x \in S : \A y \in S : x <= y
Top(S, f(_)) == {b \in S : \A c \in S : f(c) <= f(b)}

Total(b)    == bid[b] + extra[b]
Tied        == Top(Bidders, LAMBDA b : bid[b])      \* highest initial bids
Finalists   == Top(Tied, Total)                      \* still tied after the runoff
IsOpen(d)   == d \in 1..Len(dec) /\ dec[d].res = NoRes
\* The close decision of the round of `kind` ("bid" or "runoff").
CloseKind(kind) == IF kind = "bid" THEN "closeBid" ELSE "closeRunoff"
CloseKinds == {"closeBid", "closeRunoff"}
\* Ground truth for "the bidding round has not closed": some decision of
\* that round, its bids or its close, is still open (independent of the
\* spec's `phase` variable). With every bid in, the round is still open
\* until its close.
RoundOpen(kind) == \E d \in 1..Len(dec) : IsOpen(d) /\ dec[d].kind \in {kind, CloseKind(kind)}
LoanCash(c) == IF c.loan THEN LoanAmount ELSE 0
\* The open round, by ground truth: "bid", "runoff" or "none".
Round == IF RoundOpen("bid") THEN "bid" ELSE IF RoundOpen("runoff") THEN "runoff" ELSE "none"

\* Whether b has resolved its decision of `kind`, and whether it has one.
HasDecision(b, kind) == \E d \in 1..Len(dec) : dec[d].player = b /\ dec[d].kind = kind
Resolved(b, kind) ==
  \E d \in 1..Len(dec) : dec[d].player = b /\ dec[d].kind = kind /\ dec[d].res # NoRes
\* The phase's sealed decision kind, if it is a sealed round.
PhaseKind == IF phase = "bid" THEN "bid" ELSE IF phase = "runoff" THEN "runoff" ELSE NONE

(* Party q's private view: its own amounts always; another bidder's      *)
(* initial bid once the bid phase has closed; its runoff bid once the    *)
(* runoff has closed. Whether another bidder has bid in a round is shown  *)
(* only once that round has closed; until then its decision of the round *)
(* stays among those q waits for (DA-F8). Every loan count is public at   *)
(* once, loans taken with a sealed bid included (DA-F9, reversed).        *)
View(q) ==
  [bids   |-> [b \in Bidders |-> IF b = q \/ phase # "bid" THEN bid[b] ELSE HIDDEN],
   extras |-> [b \in Bidders |-> IF b = q \/ phase \in {"seller", "done"} THEN extra[b] ELSE HIDDEN],
   hasBid |-> [b \in Bidders |-> IF b = q \/ phase # "bid" THEN Resolved(b, "bid") ELSE HIDDEN],
   hasRunoffBid |-> [b \in Bidders |->
                      IF b = q \/ phase # "runoff" \/ ~HasDecision(b, "runoff")
                        THEN Resolved(b, "runoff") ELSE HIDDEN],
   loans  |-> loans,
   \* A round's close is no one's to decide: it is in no one's list.
   waiting |-> {d \in 1..Len(dec) :
                  /\ dec[d].player # q /\ dec[d].kind \notin CloseKinds
                  /\ (IsOpen(d) \/ dec[d].kind = PhaseKind)}]

\* The part of view v of party q about the other parties that must not
\* change during a round. The loan counts are left out: a loan is public
\* at once (owner decision 2026-11-18), and one taken with a sealed bid
\* may suggest that the bidder is bidding, which the owner accepts.
Others(q, v) ==
  [bids |-> [b \in Bidders \ {q} |-> v.bids[b]],
   extras |-> [b \in Bidders \ {q} |-> v.extras[b]],
   hasBid |-> [b \in Bidders \ {q} |-> v.hasBid[b]],
   hasRunoffBid |-> [b \in Bidders \ {q} |-> v.hasRunoffBid[b]],
   waiting |-> v.waiting]

\* What every party is shown now about the others, while a round is open.
Seen == IF Round = "none" THEN {}
        ELSE {[to |-> q, round |-> Round, others |-> Others(q, View(q))] : q \in Players}

Disclosed(q, v) ==
  {[to |-> q, about |-> b, kind |-> "bid", roundOpen |-> RoundOpen("bid")] :
     b \in {x \in Bidders \ {q} : v.bids[x] # HIDDEN}}
  \cup
  {[to |-> q, about |-> b, kind |-> "runoff", roundOpen |-> RoundOpen("runoff")] :
     b \in {x \in Bidders \ {q} : v.extras[x] # HIDDEN}}

\* Everything the views disclose in the current state. The server pushes
\* every party its fresh view after each committed transaction, and a
\* view pulled (GET) later returns the same content until the next commit,
\* so recording `Broadcast'` at each commit records every view ever sent.
Broadcast == UNION {Disclosed(q, View(q)) : q \in Players}

TypeOK ==
  /\ phase \in Phases
  /\ dec \in Seq([player : Players, kind : {"bid", "runoff", "seller"} \cup CloseKinds,
                  res : {NoRes} \cup [by : Players \cup {TIMEOUT}, choice : AllChoices]])
  /\ Len(dec) <= MaxDec
  /\ hand \in [Players -> Int] /\ held \in [Bidders -> Int]
  /\ loans \in [Players -> 0..MaxLoans]
  /\ bid \in [Bidders -> Amounts] /\ extra \in [Bidders -> Amounts]
  /\ supply \in Int /\ bank \in Int
  /\ ship \in 0..Cargo /\ scoring \in [Players -> 0..Cargo]
  /\ outcome \in {NONE} \cup [mode : {"accept", "buyout"}, winner : Bidders, price : Nat]
  /\ net \subseteq [from : Players, id : Ids, choice : AllChoices]
  /\ sends \in 0..SendBudget
  /\ sent \subseteq [to : Players, about : Bidders, kind : {"bid", "runoff"}, roundOpen : BOOLEAN]
  /\ \A f \in seen : f.to \in Players /\ f.round \in {"bid", "runoff"}

Init ==
  /\ phase = "bid"
  \* The bids, in turn order after the seller, then the round's close.
  /\ dec = [i \in 1..Cardinality(Bidders) + 1 |->
              IF i <= Cardinality(Bidders)
                THEN [player |-> i + 1, kind |-> "bid", res |-> NoRes]
                ELSE [player |-> Seller, kind |-> "closeBid", res |-> NoRes]]
  /\ hand = [p \in Players |-> StartCash]
  /\ held = [b \in Bidders |-> 0]
  /\ loans = [p \in Players |-> 0]
  /\ bid = [b \in Bidders |-> 0]
  /\ extra = [b \in Bidders |-> 0]
  /\ supply = SupplyCash0
  /\ bank = BankCash0
  /\ ship = Cargo
  /\ scoring = [p \in Players |-> 0]
  /\ outcome = NONE
  /\ net = {} /\ sends = 0
  /\ sent = Broadcast                \* the initial views
  /\ seen = Seen

-----------------------------------------------------------------------------
(* Rules validation of choice c for open decision d.                      *)
Legal(d, c) ==
  LET p == dec[d].player IN
  /\ c.loan => loans[p] < MaxLoans
  /\ IF dec[d].kind \in {"bid", "runoff"}
       THEN /\ c \in BidChoices
            /\ c.amt <= hand[p] + LoanCash(c)          \* only cash in hand (pg. 15)
       ELSE /\ c \in SellerChoices
            /\ c.winner \in Finalists                 \* a highest (total) bidder
            /\ c.mode = "buyout" => Total(c.winner) <= hand[p] + LoanCash(c)  \* R-AUC-5

\* Seller default (R-AUC-4): accept; among still-tied bidders, the one
\* earliest in turn order after the seller.
SellerDefault == [mode |-> "accept", amt |-> 0, winner |-> Min(Finalists), loan |-> FALSE]

\* Issue the next decisions when a round closes. `dd` is the decision table
\* after the close (every decision of the round resolved).
Advance(dd) ==
  LET tied == Top(Bidders, LAMBDA b : bid[b])
      runoffDecs == [i \in 1..Cardinality(tied) |->
                       [player |-> CHOOSE b \in tied : Cardinality({x \in tied : x < b}) = i - 1,
                        kind |-> "runoff", res |-> NoRes]]
  IN IF phase = "bid" /\ Cardinality(tied) > 1
       THEN dec' = (dd \o runoffDecs) \o <<[player |-> Seller, kind |-> "closeRunoff", res |-> NoRes]>>
            /\ phase' = "runoff"
       ELSE dec' = Append(dd, [player |-> Seller, kind |-> "seller", res |-> NoRes])
            /\ phase' = "seller"

\* Apply a resolved bid or runoff bid: optional loan, then escrow. The
\* round stays open, even when this was its last bid (R-AUC-7).
ApplyBid(d, r) ==
  LET b == dec[d].player
      c == r.choice
      bid1 == IF dec[d].kind = "bid" THEN [bid EXCEPT ![b] = c.amt] ELSE bid
  IN /\ bid' = bid1
     /\ extra' = IF dec[d].kind = "runoff" THEN [extra EXCEPT ![b] = c.amt] ELSE extra
     /\ loans' = [loans EXCEPT ![b] = @ + (IF c.loan THEN 1 ELSE 0)]
     /\ supply' = supply - LoanCash(c)
     /\ hand' = [hand EXCEPT ![b] = @ + LoanCash(c) - c.amt]
     /\ held' = [held EXCEPT ![b] = @ + c.amt]
     /\ dec' = [dec EXCEPT ![d].res = r]
     /\ UNCHANGED phase

\* Settlement (pg. 15-16). Every escrow returns to its bidder except an
\* accepted winner's, which goes to the seller together with an equal
\* subsidy from the supply. On a buyout the seller pays the winning bid to
\* the Bank and takes the containers.
Settle(c) ==
  LET w == c.winner
      price == Total(w)
      accept == c.mode = "accept"
  IN /\ loans' = [loans EXCEPT ![Seller] = @ + (IF c.loan THEN 1 ELSE 0)]
     /\ hand' = [p \in Players |->
                   IF p = Seller
                     THEN IF accept THEN hand[p] + LoanCash(c) + 2 * price
                                    ELSE hand[p] + LoanCash(c) - price
                     ELSE IF accept /\ p = w THEN hand[p] ELSE hand[p] + held[p]]
     /\ held' = [b \in Bidders |-> 0]
     /\ supply' = supply - LoanCash(c) - (IF accept THEN price ELSE 0)
     /\ bank' = bank + (IF accept THEN 0 ELSE price)
     /\ scoring' = [scoring EXCEPT ![IF accept THEN w ELSE Seller] = @ + ship]
     /\ ship' = 0
     /\ outcome' = [mode |-> c.mode, winner |-> w, price |-> price]
     /\ phase' = "done"

\* Record resolution r of open decision d and apply it, atomically.
Resolve(d, r) ==
  IF dec[d].kind = "seller"
    THEN /\ dec' = [dec EXCEPT ![d].res = r]
         /\ Settle(r.choice)
         /\ UNCHANGED <<bid, extra>>
    ELSE /\ ApplyBid(d, r)
         /\ UNCHANGED <<bank, ship, scoring, outcome>>

-----------------------------------------------------------------------------

\* Choices of d's own kind, and one canonical choice of the wrong kind: the
\* server must reject a wrong-kind choice before reading its fields, so one
\* stands for all of them (as with forged submissions below).
KindChoices(d) ==
  CASE dec[d].kind = "seller" -> SellerChoices
    [] dec[d].kind \in CloseKinds -> {CloseChoice}
    [] OTHER -> BidChoices
WrongKind(d) ==
  IF dec[d].kind \in {"seller"} \cup CloseKinds THEN MissedBid
  ELSE [mode |-> "accept", amt |-> 0, winner |-> CHOOSE b \in Bidders : TRUE, loan |-> FALSE]

\* A client submits; over-approximates every client failure mode (see the
\* header). A submission for someone else's decision is rejected before
\* its choice is looked at, so one canonical choice stands for all of them.
Send(p, d, c) ==
  /\ sends < SendBudget
  /\ d \in 1..Len(dec)
  /\ IF p = dec[d].player
       THEN c \in KindChoices(d) \cup {WrongKind(d)}
       ELSE c = MissedBid
  /\ net' = net \cup {[from |-> p, id |-> d, choice |-> c]}
  /\ sends' = sends + 1
  /\ UNCHANGED <<state, sent, seen>>

\* Disclosure made by echoing the stored resolution of d to party q.
EchoDisclosure(q, d) ==
  IF q # dec[d].player /\ dec[d].kind \in {"bid", "runoff"}
    THEN {[to |-> q, about |-> dec[d].player, kind |-> dec[d].kind, roundOpen |-> RoundOpen(dec[d].kind)]}
    ELSE {}

\* Server handles one delivery of submission m. The order of the checks
\* matters: ownership comes first, so a stored resolution (a sealed bid)
\* is only ever echoed to its owner.
Receive(m) ==
  /\ m \in net
  /\ LET d == m.id IN
     CASE m.from # dec[d].player ->                \* Rejected (not yours)
            UNCHANGED <<state, sent, seen>>
       [] ~IsOpen(d) ->                            \* reply with the stored resolution
            /\ sent' = sent \cup EchoDisclosure(m.from, d)
            /\ UNCHANGED <<state, seen>>
       [] dec[d].kind \in CloseKinds ->            \* the close is the server's:
            UNCHANGED <<state, sent, seen>>         \* the same rejection while open
       [] Legal(d, m.choice) ->                    \* Accepted: apply atomically
            /\ Resolve(d, [by |-> m.from, choice |-> m.choice])
            /\ sent' = sent \cup Broadcast'
            /\ seen' = seen \cup Seen'
       [] OTHER ->                                 \* Rejected; decision stays open
            UNCHANGED <<state, sent, seen>>
  /\ UNCHANGED <<net, sends>>

\* The seller decision's deadline passes: the server resolves it with the
\* default. (Atomic compare-and-set; the asynchronous two-step timer is
\* checked in ActionSubmit.)
Timeout(d) ==
  /\ IsOpen(d) /\ dec[d].kind = "seller" /\ dec[d].player \notin NoDeadline
  /\ Resolve(d, [by |-> TIMEOUT, choice |-> SellerDefault])
  /\ sent' = sent \cup Broadcast'
  /\ seen' = seen \cup Seen'
  /\ UNCHANGED <<net, sends>>

\* The open round's bid window ends: its fixed close, the same time for every
\* bidder (the human too), fixed when the round opened. Enabled in every
\* state of an open round, whether or not its bids are in. In one batch of
\* the server's deadline machinery (one step here: nothing is sent in
\* between), every bid of the round still open times out ($0, no loan:
\* R-AUC-2, R-AUC-3), then the close decision is resolved, the round is
\* revealed and the next phase opens.
CloseRound ==
  /\ phase \in {"bid", "runoff"}
  /\ LET k == PhaseKind
         missed == {d \in 1..Len(dec) : IsOpen(d) /\ dec[d].kind = k}
         closing == {d \in 1..Len(dec) : IsOpen(d) /\ dec[d].kind = CloseKind(k)}
     IN Advance([d \in 1..Len(dec) |->
                   IF d \in missed
                     THEN [dec[d] EXCEPT !.res = [by |-> TIMEOUT, choice |-> MissedBid]]
                     ELSE IF d \in closing
                       THEN [dec[d] EXCEPT !.res = [by |-> TIMEOUT, choice |-> CloseChoice]]
                       ELSE dec[d]])
  \* A missed bid moves nothing: its amount is $0 and it takes no loan.
  /\ UNCHANGED <<hand, held, loans, bid, extra, supply, bank, ship, scoring, outcome>>
  /\ sent' = sent \cup Broadcast'
  /\ seen' = seen \cup Seen'
  /\ UNCHANGED <<net, sends>>

Done == phase = "done" /\ UNCHANGED vars

Next ==
  \/ \E d \in Ids : Timeout(d)
  \/ CloseRound
  \/ \E m \in net : Receive(m)
  \/ \E p \in Players, d \in Ids, c \in AllChoices : Send(p, d, c)
  \/ Done

Spec == Init /\ [][Next]_vars
          /\ WF_vars(\E d \in Ids : Timeout(d))
          /\ WF_vars(CloseRound)

-----------------------------------------------------------------------------
(* Safety.                                                                *)
TotalCash0 == NumPlayers * StartCash + SupplyCash0 + BankCash0

MoneyConserved ==
  Sum(hand, Players) + Sum(held, Bidders) + supply + bank = TotalCash0

ContainersConserved == ship + Sum(scoring, Players) = Cargo

NonNegative ==
  /\ \A p \in Players : hand[p] >= 0
  /\ \A b \in Bidders : held[b] >= 0
  /\ supply >= 0 /\ bank >= 0

\* Each bid applied at most once: the escrow holds exactly the accepted bids.
EscrowMatchesBids ==
  \A b \in Bidders : held[b] = IF phase = "done" THEN 0 ELSE Total(b)

\* Bids never exceed the bidder's cash (start cash plus loans taken).
BidsCovered == \A b \in Bidders : Total(b) <= StartCash + LoanAmount * loans[b]

\* A missed bid or runoff bid is $0 (and takes no loan).
MissedIsZero ==
  \A d \in 1..Len(dec) :
    (dec[d].res.by = TIMEOUT /\ dec[d].kind \in {"bid", "runoff"}) =>
      dec[d].res.choice = [mode |-> "bid", amt |-> 0, winner |-> NONE, loan |-> FALSE]
      \* (the literal, not MissedBid: see SPEC_NOTES DA-F7)

\* A missed seller decision accepts, and a tie that survived the runoff
\* goes to the tied bidder earliest in turn order after the seller.
SellerTimeoutDefault ==
  \A d \in 1..Len(dec) :
    (dec[d].res.by = TIMEOUT /\ dec[d].kind = "seller") =>
      /\ dec[d].res.choice.mode = "accept"
      /\ dec[d].res.choice.winner = Min(Finalists)
      /\ ~dec[d].res.choice.loan

\* No message discloses a bidder's sealed amount to anyone else while any
\* decision of that round (initial bids, resp. runoff bids) is still open.
SealedAmounts == \A f \in sent : ~f.roundOpen

\* Nor whether it has bid: while a round is open, every view a party is
\* sent, a bidder's included, shows it the same about the others (their
\* amounts, whether they have bid, the decisions it waits for), whatever,
\* whenever and however (submitted or timed out) they bid in that round.
\* Their loan counts are public at once and not compared (owner decision
\* 2026-11-18). The round being open is itself part of every view:
\* `FixedClose` keeps it independent of the bids too.
SealedStatus ==
  \A f, g \in seen : (f.to = g.to /\ f.round = g.round) => f.others = g.others

SealedBids == SealedAmounts /\ SealedStatus

\* Every view shows every party's loans as they are, at once: a loan card
\* goes next to the player's board as soon as it is taken (pg. 16,
\* R-RULE-13), a loan taken with a sealed bid included (owner decision
\* 2026-11-18, reversing DA-F9's fix).
LoansPublic == \A q \in Players : View(q).loans = loans

\* The close never waits for the bids: in every state of an open round,
\* bids in or not, it can come next (the window may end then). This says
\* nothing about when it comes: the model has no time (see the header).
CloseNeverWaits == phase \in {"bid", "runoff"} => ENABLED CloseRound

\* A round closes only in a step of the server's own (its close and the
\* missed bids, all by TIMEOUT), never in a bid's step (the step that accepts
\* a bidder's submission): a bidder whose bid closed the round would learn
\* that it was the last, the others that someone had not bid yet (owner
\* decision 2026-11-18; DA-F10).
FixedClose ==
  [][ \A k \in {"bid", "runoff"} :
        (RoundOpen(k) /\ ~RoundOpen(k)') =>
          \A d \in 1..Len(dec) :
            (dec[d].res = NoRes /\ dec'[d].res # NoRes) => dec'[d].res.by = TIMEOUT ]_vars

\* Only the bidders tied for the highest initial bid get runoff decisions.
RunoffOnlyTied ==
  \A d \in 1..Len(dec) : dec[d].kind = "runoff" => dec[d].player \in Tied /\ Cardinality(Tied) > 1

\* Conversely, every tied bidder gets exactly one runoff decision.
RunoffAllTied ==
  (phase # "bid" /\ Cardinality(Tied) > 1) =>
    \A b \in Tied :
      Cardinality({d \in 1..Len(dec) : dec[d].kind = "runoff" /\ dec[d].player = b}) = 1

\* Only choices of the decision's own kind are ever applied.
ChoicesMatchKind ==
  \A d \in 1..Len(dec) :
    dec[d].res # NoRes => dec[d].res.choice \in KindChoices(d)

\* Settlement is correct.
SettlementCorrect ==
  phase = "done" =>
    LET o == outcome
        w == o.winner
        base(p) == StartCash + LoanAmount * loans[p]
    IN /\ w \in Top(Bidders, Total)                    \* a highest total bidder
       /\ o.price = Total(w)
       /\ \A b \in Bidders \ {w} : hand[b] = base(b)    \* losers got their bids back
       /\ IF o.mode = "accept"
            THEN /\ hand[Seller] = base(Seller) + 2 * o.price
                 /\ hand[w] = base(w) - o.price
                 /\ supply = SupplyCash0 - LoanAmount * Sum(loans, Players) - o.price
                 /\ bank = BankCash0
                 /\ scoring[w] = Cargo
            ELSE /\ hand[Seller] = base(Seller) - o.price
                 /\ hand[w] = base(w)
                 /\ supply = SupplyCash0 - LoanAmount * Sum(loans, Players)
                 /\ bank = BankCash0 + o.price
                 /\ scoring[Seller] = Cargo

\* Settlement happens only after every decision was resolved.
AllResolvedWhenDone == phase = "done" => \A d \in 1..Len(dec) : ~IsOpen(d)

\* A recorded resolution never changes; decisions are never removed.
ResolutionImmutable ==
  [][ /\ Len(dec') >= Len(dec)
      /\ \A d \in 1..Len(dec) : dec[d].res # NoRes => dec'[d] = dec[d] ]_vars

(* Liveness under server-only fairness.                                   *)
\* Every auction eventually settles; with AllResolvedWhenDone this also
\* means every decision it issued was resolved.
AuctionResolves == <>(phase = "done")
=============================================================================
