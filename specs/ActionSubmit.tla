---------------------------- MODULE ActionSubmit ----------------------------
(***************************************************************************)
(* The decision / action-submit protocol for turn moves.                  *)
(*                                                                         *)
(* The game server owns the authoritative state. State changes ONLY by    *)
(* resolving a *decision*: a server-issued prompt [id, player, kind,      *)
(* deadline] to exactly one player. Here every decision is a turn move:   *)
(* the active player either takes one of its ActionsPerTurn actions       *)
(* ("act") or ends the turn ("end"). A missed deadline is resolved by the *)
(* server itself as a pass, which ends the turn.                          *)
(*                                                                         *)
(* Clients (agent processes or the human's browser) read their private    *)
(* view, start one durable model run per open decision (Pi Durable,       *)
(* requestId = decisionId) and POST (decisionId, choice).                  *)
(*                                                                         *)
(* Failure model (adversary, NO fairness):                                 *)
(*   - the network loses, duplicates, delays and reorders submissions:    *)
(*     `net` is the set of every submission ever sent; the server may     *)
(*     receive any element of it at any time, any number of times, or     *)
(*     never. Replies are kept the same way in `replies`.                 *)
(*   - clients send any choice for any issued decision id, including      *)
(*     other players' and long-closed ones (an LLM may choose differently *)
(*     after a restart; a buggy or hostile client may forge), bounded by  *)
(*     SendBudget distinct submissions in total.                          *)
(*   - clients crash (losing volatile memory) and restart, at most        *)
(*     MaxCrashes times each; the Pi Durable store survives a crash.      *)
(* Fairness is assumed ONLY for the server's deadline timer.               *)
(*                                                                         *)
(* Idle seats (R-RULE-37): a player whose last IdleAfter turns were all   *)
(* resolved by the timer is idle. When a turn ends with some player idle  *)
(* and some not, the game MAY end there (the engine ends it when every    *)
(* player that is not idle is also stranded; the economy is not modelled, *)
(* so the spec lets either happen). Idleness is a function of the log's   *)
(* `by` fields only, so a replay of the log decides it the same way.      *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  TIMEOUT,        \* model value: the `by` of a resolution made by the deadline timer
  NONE,           \* model value: the `by` of a decision that is still open
  NumPlayers,     \* players 1..NumPlayers, seated in that turn order
  NoDeadline,     \* players with no deadline (the human by default); {} in the main configs
  ActionsPerTurn, \* 2 in the rules (pg. 7)
  MaxTurns,       \* model bound: the game is cut off after this many turns
  IdleAfter,      \* missed turns in a row after which a player is idle (2 in the engine)
  MaxCrashes,     \* adversary bound: crashes per client
  SendBudget      \* adversary bound: distinct submissions put on the network in total

ASSUME NumPlayers \in Nat \ {0} /\ NoDeadline \subseteq 1..NumPlayers
ASSUME ActionsPerTurn \in Nat /\ MaxTurns \in Nat \ {0} /\ IdleAfter \in Nat \ {0}
ASSUME MaxCrashes \in Nat /\ SendBudget \in Nat

Players  == 1..NumPlayers
Choices  == {"act", "end"}           \* what a client may submit
Resolved == Choices \cup {"pass"}     \* "pass" is only ever written by the timer
NoRes    == [by |-> NONE, choice |-> "none"]
MaxDec   == MaxTurns * (ActionsPerTurn + 1)  \* most decisions a game can issue
Ids      == 1..MaxDec

TurnPlayer(t) == ((t - 1) % NumPlayers) + 1

VARIABLES
  \* --- server (durable) ---
  dec,       \* decision table: dec[id] = [player, turn, left, res]; ids are 1..Len(dec),
             \* issued in increasing order and never reused. res = NoRes while open.
  log,       \* append-only event log of resolutions [id, by, choice], in apply order
  turn,      \* current turn number
  over,      \* the game has ended
  timer,     \* id the deadline timer has fired for and not yet applied (0 = idle)
  \* --- network (history sets; see header) ---
  net,       \* submissions [from, id, choice]
  replies,   \* replies [to, id, status, res]
  sends,     \* number of submissions sent so far (adversary budget)
  \* --- clients ---
  up,        \* up[p]: client process is running
  crashes,   \* crashes[p]: crashes so far
  seen,      \* seen[p]: open decision ids read from the view (volatile, lost on crash)
  runs,      \* runs[p]: decision ids with a Pi Durable submission (durable, requestId = id)
  runCount   \* runCount[id]: model runs ever started for id (ghost, for AgentSingleRun)

server  == <<dec, log, turn, over, timer>>
network == <<net, replies, sends>>
clients == <<up, crashes, seen, runs, runCount>>
vars    == <<server, network, clients>>

IsOpen(d)  == d \in 1..Len(dec) /\ dec[d].res = NoRes
OpenFor(p) == {d \in 1..Len(dec) : IsOpen(d) /\ dec[d].player = p}

Decision == [player : Players, turn : 1..MaxTurns, left : 0..ActionsPerTurn,
             res : {NoRes} \cup [by : Players \cup {TIMEOUT}, choice : Resolved]]
Status   == {"accepted", "resolved", "rejected"}

TypeOK ==
  /\ dec \in Seq(Decision) /\ Len(dec) <= MaxDec
  /\ log \in Seq([id : Ids, by : Players \cup {TIMEOUT}, choice : Resolved])
  /\ turn \in 1..MaxTurns /\ over \in BOOLEAN
  /\ timer \in 0..MaxDec
  /\ net \subseteq [from : Players, id : Ids, choice : Choices]
  /\ replies \subseteq [to : Players, id : Ids, status : Status,
                        res : {NoRes} \cup [by : Players \cup {TIMEOUT}, choice : Resolved]]
  /\ sends \in 0..SendBudget
  /\ up \in [Players -> BOOLEAN] /\ crashes \in [Players -> 0..MaxCrashes]
  /\ seen \in [Players -> SUBSET Ids] /\ runs \in [Players -> SUBSET Ids]
  /\ runCount \in [Ids -> Nat]

Init ==
  /\ dec = << [player |-> TurnPlayer(1), turn |-> 1, left |-> ActionsPerTurn, res |-> NoRes] >>
  /\ log = << >>
  /\ turn = 1
  /\ over = FALSE
  /\ timer = 0
  /\ net = {} /\ replies = {} /\ sends = 0
  /\ up = [p \in Players |-> TRUE]
  /\ crashes = [p \in Players |-> 0]
  /\ seen = [p \in Players |-> {}]
  /\ runs = [p \in Players |-> {}]
  /\ runCount = [d \in Ids |-> 0]

(***************************************************************************)
(* Idle seats (R-RULE-37), from a log `lg` of resolutions.                *)
(***************************************************************************)
\* Turn t (which is over) was missed: every resolution of it in lg is the
\* timer's. Every turn that is over has one, the one that ended it.
MissedIn(lg, t) == \A i \in 1..Len(lg) : dec[lg[i].id].turn = t => lg[i].by = TIMEOUT

\* After turns 1..t (all over), player p is idle: it has had IdleAfter turns
\* at least, and the last IdleAfter of them were all missed.
IdleIn(lg, p, t) ==
  LET own  == {u \in 1..t : TurnPlayer(u) = p}
      last == {u \in own : Cardinality({v \in own : v > u}) < IdleAfter}
  IN Cardinality(own) >= IdleAfter /\ \A u \in last : MissedIn(lg, u)

\* The idle-seat end may come after turn t: some player idle, some not.
IdleEndAllowed(lg, t) ==
  (\E p \in Players : IdleIn(lg, p, t)) /\ (\E p \in Players : ~IdleIn(lg, p, t))

\* Rules validation of a turn move. "act" stands for any of the 2 actions;
\* it is illegal once the player has no actions left.
Legal(d, c) == c = "end" \/ (c = "act" /\ dec[d].left > 0)

(***************************************************************************)
(* One atomic server transaction: record resolution r for open decision d *)
(* in the decision table and the event log, apply it, and issue the next  *)
(* decision (same player if the turn continues, else the next player).    *)
(***************************************************************************)
ResolveAndAdvance(d, r) ==
  LET table  == [dec EXCEPT ![d].res = r]
      logged == Append(log, [id |-> d, by |-> r.by, choice |-> r.choice])
  IN /\ log' = logged
     /\ IF r.choice = "act"
          THEN /\ dec' = Append(table, [player |-> dec[d].player, turn |-> turn,
                                        left |-> dec[d].left - 1, res |-> NoRes])
               /\ UNCHANGED <<turn, over>>
          ELSE IF turn = MaxTurns                       \* "end" or "pass": the turn ends
                 THEN /\ dec' = table /\ over' = TRUE /\ UNCHANGED turn
                 ELSE \/ /\ IdleEndAllowed(logged, turn)  \* R-RULE-37: the game may end here
                         /\ dec' = table /\ over' = TRUE /\ UNCHANGED turn
                      \/ /\ turn' = turn + 1
                         /\ dec' = Append(table, [player |-> TurnPlayer(turn + 1),
                                                  turn |-> turn + 1,
                                                  left |-> ActionsPerTurn, res |-> NoRes])
                         /\ UNCHANGED over

(***************************************************************************)
(* Client side.                                                            *)
(***************************************************************************)
\* GET the private view: learn own open decisions. The answer may be stale
\* by the time the client acts on it.
ReadView(p) ==
  /\ up[p]
  /\ seen' = [seen EXCEPT ![p] = @ \cup OpenFor(p)]
  /\ UNCHANGED <<server, network, up, crashes, runs, runCount>>

\* Hand decision d to the model: Pi Durable submit with requestId = d.
\* A second submit with the same requestId returns the existing submission
\* (no new run), so this step is only enabled for an unseen requestId.
StartRun(p, d) ==
  /\ up[p] /\ d \in seen[p] /\ d \notin runs[p]
  /\ runs' = [runs EXCEPT ![p] = @ \cup {d}]
  /\ runCount' = [runCount EXCEPT ![d] = @ + 1]
  /\ UNCHANGED <<server, network, up, crashes, seen>>

\* The `submit` tool POSTs (d, c). Over-approximation: any client may send
\* any choice for any issued id, at any time it is up (an honest client
\* sends only for d \in runs[p], possibly with a different choice after a
\* restart or after a tool replay).
Send(p, d, c) ==
  /\ up[p] /\ sends < SendBudget
  /\ d \in 1..Len(dec)
  /\ net' = net \cup {[from |-> p, id |-> d, choice |-> c]}
  /\ sends' = sends + 1
  /\ UNCHANGED <<server, replies, clients>>

Crash(p) ==
  /\ up[p] /\ crashes[p] < MaxCrashes
  /\ up' = [up EXCEPT ![p] = FALSE]
  /\ crashes' = [crashes EXCEPT ![p] = @ + 1]
  /\ seen' = [seen EXCEPT ![p] = {}]            \* volatile memory lost; `runs` is durable
  /\ UNCHANGED <<server, network, runs, runCount>>

Restart(p) ==
  /\ ~up[p]
  /\ up' = [up EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<server, network, crashes, seen, runs, runCount>>

(***************************************************************************)
(* Server side.                                                            *)
(***************************************************************************)
Reply(m, status, res) ==
  replies' = replies \cup {[to |-> m.from, id |-> m.id, status |-> status, res |-> res]}

\* Handle one delivery of submission m. Checks, in this order:
\*   1. sender owns the decision      else Rejected (no state change)
\*   2. decision still open           else reply the STORED resolution
\*   3. choice legal                  else Rejected, decision stays open
\*   4. resolve + apply + issue next, reply Accepted
Receive(m) ==
  /\ m \in net
  /\ LET d == m.id IN
     CASE m.from # dec[d].player ->
            Reply(m, "rejected", NoRes) /\ UNCHANGED server
       [] ~IsOpen(d) ->
            Reply(m, "resolved", dec[d].res) /\ UNCHANGED server
       [] Legal(d, m.choice) ->
            LET r == [by |-> m.from, choice |-> m.choice] IN
            /\ ResolveAndAdvance(d, r)
            /\ Reply(m, "accepted", r)
            /\ UNCHANGED timer
       [] OTHER ->
            Reply(m, "rejected", NoRes) /\ UNCHANGED server
  /\ UNCHANGED <<net, sends, clients>>

\* The deadline timer is asynchronous to request handling: it fires
\* (noting which decision it is for) and later applies the default in a
\* separate transaction, which must re-check that the decision is still
\* open (compare-and-set). Players in NoDeadline never time out.
TimerFire ==
  /\ timer = 0
  /\ \E d \in 1..Len(dec) : IsOpen(d) /\ dec[d].player \notin NoDeadline /\ timer' = d
  /\ UNCHANGED <<dec, log, turn, over, network, clients>>

TimerApply ==
  /\ timer # 0
  /\ timer' = 0
  /\ IF IsOpen(timer)
       THEN ResolveAndAdvance(timer, [by |-> TIMEOUT, choice |-> "pass"])
       ELSE UNCHANGED <<dec, log, turn, over>>
  /\ UNCHANGED <<network, clients>>

\* Explicit terminal stuttering once the game is over.
Done == over /\ UNCHANGED vars

Next ==
  \/ TimerFire \/ TimerApply
  \/ \E m \in net : Receive(m)
  \/ \E p \in Players : ReadView(p) \/ Crash(p) \/ Restart(p)
  \/ \E p \in Players, d \in Ids : StartRun(p, d)
  \/ \E p \in Players, d \in Ids, c \in Choices : Send(p, d, c)
  \/ Done

\* Fairness for the server's timer only: never for clients or the network.
Spec == Init /\ [][Next]_vars /\ WF_vars(TimerFire) /\ WF_vars(TimerApply)

(***************************************************************************)
(* Safety.                                                                 *)
(***************************************************************************)
\* Each action applied at most once: the event log's ids strictly increase
\* (so no id twice, and resolutions are applied in decision order).
AtMostOnce == \A i, j \in 1..Len(log) : i < j => log[i].id < log[j].id

\* The event log and the decision table agree.
LogMatchesTable ==
  /\ \A i \in 1..Len(log) :
       dec[log[i].id].res = [by |-> log[i].by, choice |-> log[i].choice]
  /\ \A d \in 1..Len(dec) : ~IsOpen(d) => \E i \in 1..Len(log) : log[i].id = d

\* At most one open decision, and it is the newest one.
OneOpenDecision == \A d \in 1..Len(dec) : IsOpen(d) => d = Len(dec)

\* A resolution by a player was submitted by that player for that very id:
\* a late or stale submission never resolves a different (newer) decision.
NoStaleResolution ==
  \A i \in 1..Len(log) :
    log[i].by # TIMEOUT =>
      [from |-> log[i].by, id |-> log[i].id, choice |-> log[i].choice] \in net

\* Only the decision's owner resolves it.
ResolvedByOwner ==
  \A i \in 1..Len(log) : log[i].by # TIMEOUT => log[i].by = dec[log[i].id].player

\* Every Accepted / already-resolved reply carries the recorded resolution.
RepliesAgree ==
  \A r \in replies : r.status \in {"accepted", "resolved"} => r.res = dec[r.id].res

\* Action property: the owner of a decision is told "rejected" only while
\* the decision is open; once closed it always gets the stored resolution
\* (a "rejected" would invite its model to retry a dead decision). Stated
\* at the moment the reply is sent: an earlier "rejected" for an illegal
\* choice stays valid after the decision later closes (SPEC_NOTES R1-F1).
NoRejectAfterResolve ==
  [][\A r \in replies' \ replies :
       (r.status = "rejected" /\ r.to = dec[r.id].player) => IsOpen(r.id)]_vars

\* A turn never applies more than ActionsPerTurn actions.
ActionsWithinLimit ==
  \A t \in 1..MaxTurns :
    Cardinality({i \in 1..Len(log) : log[i].choice = "act" /\ dec[log[i].id].turn = t})
      <= ActionsPerTurn

\* A timed-out turn move is recorded as a pass, and the turn ended there.
TimeoutIsPass ==
  \A d \in 1..Len(dec) :
    dec[d].res.by = TIMEOUT =>
      /\ dec[d].res.choice = "pass"
      /\ d < Len(dec) => dec[d + 1].turn = dec[d].turn + 1

\* A game that ended before the MaxTurns cutoff ended at the end of its
\* current turn, by the idle-seat rule (R-RULE-37): some player resolved
\* nothing itself in its last IdleAfter turns, and some other player did,
\* or has had fewer turns. Stated without IdleIn, from the players' own
\* resolutions in the log (final once the game is over).
SinceTurn(p, t) ==   \* the first of p's last IdleAfter turns in 1..t; 0 if it had fewer
  LET own == {u \in 1..t : TurnPlayer(u) = p}
  IN IF Cardinality(own) < IdleAfter THEN 0
     ELSE CHOOSE u \in own : Cardinality({v \in own : v >= u}) = IdleAfter
Silent(p, t) ==
  /\ SinceTurn(p, t) > 0
  /\ \A i \in 1..Len(log) : log[i].by = p => dec[log[i].id].turn < SinceTurn(p, t)
EarlyEndOnlyIdle ==
  (over /\ turn < MaxTurns) =>
    (\E p \in Players : Silent(p, turn)) /\ (\E p \in Players : ~Silent(p, turn))

\* A player without a deadline (the human, by default) is never idle: only
\* the timer misses a turn, and it never resolves such a player's decision.
NoDeadlineNeverIdle ==
  \A p \in NoDeadline, t \in 1..MaxTurns :
    (t < turn \/ (over /\ t = turn)) => ~IdleIn(log, p, t)

\* ASSUMPTION, not a verified property: Pi Durable's requestId dedup gives
\* one model run per decision across crashes. It holds by construction
\* (StartRun's guard IS the dedup, and `runs` is durable); the invariant
\* only guards against modelling the dedup in volatile memory (SPEC_NOTES
\* AS-F4). The client model is not connected to Send, which lets any client
\* send anything: none of the server-side properties depend on it.
AgentSingleRun == \A d \in Ids : runCount[d] <= 1

\* Action property: a recorded resolution never changes, decisions are
\* never removed, the event log is append-only.
ResolutionImmutable ==
  [][ /\ Len(dec') >= Len(dec)
      /\ \A d \in 1..Len(dec) : dec[d].res # NoRes => dec'[d] = dec[d]
      /\ SubSeq(log', 1, Len(log)) = log ]_vars

(***************************************************************************)
(* Liveness, under server-only fairness: holds even if every client is    *)
(* dead forever and every message is lost, PROVIDED every player has a   *)
(* deadline (NoDeadline = {}). With a no-deadline player only the safety *)
(* properties hold; liveness then also needs that player to act, which   *)
(* is not assumed (ActionSubmit_nodeadline.cfg shows the violation).     *)
(***************************************************************************)
EveryDecisionResolved == \A d \in Ids : IsOpen(d) ~> ~IsOpen(d)
\* The part of EveryDecisionResolved about players without a deadline. It is
\* the only liveness property in ActionSubmit_nodeadline.cfg, where it must
\* fail, so the expected temporal violation is this one.
NoDeadlineDecisionsResolved ==
  \A d \in Ids : (IsOpen(d) /\ dec[d].player \in NoDeadline) ~> ~IsOpen(d)
EveryTurnEnds == \A t \in 1..MaxTurns : (turn = t /\ ~over) ~> (turn > t \/ over)
GameEnds == <>over
=============================================================================
