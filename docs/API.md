# Game server API

The game server (`packages/server`) is the single authority for one game. Every client — the
human's browser and each agent process — talks to it over this HTTP API with its own seat token,
and sees only what its seat may see (R-RULE-13). This document is the contract for the agent and
web packages.

Engine types named below (`PlayerView`, `OwnDecision`, `GameEvent`, `Choice`, `Scores`,
`GamePhase`, `PlayerId`, …) are the ones exported by `@container/engine`
(`packages/engine/src/types.ts`, `views.ts`, `legal.ts`); server types (`SeatState`,
`OpenDecision`, `EventsPage`, `ServedEvent`, `SubmitResult`) are exported by `@container/server`
(`packages/server/src/types.ts`). Clients should import the types rather than copy them.

## Running the server

```sh
node packages/server/dist/main.js --game <game.json> --db <file> --port <n> \
  [--static <dir>] [--host <addr>] [--log-level debug|info|warn|error|silent]
```

- `--game`: the game file (the launcher writes it, mode 0600):

  ```json
  {
    "config": { "players": 3, "length": "standard", "seed": 123456789 },
    "seats": [
      { "seat": 0, "name": "You", "kind": "human", "token": "<random, at least 16 chars>" },
      { "seat": 1, "name": "Agent 1", "kind": "agent", "token": "<random>" },
      { "seat": 2, "name": "Agent 2", "kind": "agent", "token": "<random>" }
    ],
    "deadlines": { "agentMs": 90000, "humanMs": null, "bidWindowMs": 60000 }
  }
  ```

  One seat per player, listed in seat order 0..N-1; tokens distinct. `agentMs` is required (agents
  always have a deadline); `humanMs: null` means the human has none (the default, R-PROTO-3).
  `bidWindowMs` is how long each sealed delivery round stays open, for every bidder, the human
  included (R-AUC-7, R-AUC-8; owner decision 2026-11-18). It is optional: without it (game files
  and databases written before it existed) the window is min(60000, `agentMs`). The launcher also
  writes `"agents": { "reasoning": "off" }` (its setting for the agent processes, kept for
  `--resume`); the server ignores it, and other unknown top-level fields.
- `--db`: the game's SQLite file. If it does not exist, the game is created from the game file. If
  it exists, the game is reopened (replayed and verified) and the game file must match it exactly
  (config, seed, deadlines, seat names, kinds and tokens); on any mismatch the process exits with
  an error naming the fields (never their values) before any deadline fires.
- `--port`: `0` picks a free port; the bound port is logged (`{"msg":"listening","port":…}`).
- `--host`: default `127.0.0.1`.
- `--static`: the built web UI directory (`packages/web/dist`); without it non-API paths are 404.
- Logs are JSON lines on stderr. SIGINT / SIGTERM stop the HTTP server, close the database and
  exit 0; open long-polls and streams are cut without a response. One server process per database
  file: a second one fails with "database is locked".
- If the game becomes unusable while running (a failed COMMIT, a failure right after one, or a
  deadline timeout that keeps failing after retries with backoff of 1 s, 2 s, … up to 60 s), the
  process logs it and exits with status 1, so the launcher's supervisor restarts it; the restart
  replays the database. Until it exits, `/api/health` and every other `/api/*` call answer 503.
- Files the process creates are owner-only (umask 077), and the database, WAL and shared-memory
  files are set to 0600: the database holds the seed. Keep the data directory 0700.
- The process reads no environment variable; in particular it never reads `OPENROUTER_API_KEY`.

## Conventions

- All `/api/*` responses are JSON (`application/json; charset=utf-8`) with
  `Cache-Control: no-store`, except the SSE stream. No CORS headers are sent: the web UI is served
  from the same origin.
- Authentication: `Authorization: Bearer <seat token>` on every `/api/*` request except
  `/api/health` (the scheme name is case-insensitive). Authentication runs before routing, so an
  unknown `/api/*` path without a valid token is also 401. A missing, malformed or unknown token
  gives
  `401 {"error":"unauthorized"}` with `WWW-Authenticate: Bearer`. The server stores only SHA-256
  hashes of tokens and compares in constant time. Never put the token in a URL (the web UI keeps
  it in the URL fragment and sends it as a header).
- Errors: `400` bad parameters or body, `404` unknown path, `405` wrong method (with `Allow`),
  `413` body above 64 KiB, `415` POST body not `application/json`, `500` internal error,
  `503` the game is shutting down or restarting (retry).
- Clients MUST retry on network errors too, not only on 503: a restart shows up as
  `ECONNREFUSED` / `ECONNRESET`, and on shutdown long-polls and streams are closed without a
  response. Retry with a short backoff and re-read `/api/state`; resubmitting a decision is safe
  (see below).
- Times are ISO 8601 strings in UTC.

## `GET /api/health`

No auth. `200 {"ok":true}` once the game is loaded and serving; `503 {"ok":false}` when the game
is closed or broken (the process is about to exit for a restart). Carries no game details. The
launcher polls it before printing the human's URL.

## `GET /api/state`

Everything the caller's seat may know now: `200 SeatState`.

```ts
interface SeatState {
  gameId: string;            // random id of this game (not derived from the seed)
  you: PlayerId;             // the caller's seat
  seats: { seat: PlayerId; name: string; kind: "human" | "agent" }[];
  seq: number;               // the caller's event high-water mark, in its own sequence (see Events); 0 = none yet
  phase: GamePhase;          // "playing" | "ending" | "finished"
  view: PlayerView;          // engine viewFor(state, you)
  decisions: OpenDecision[]; // the caller's own open decisions
  scores?: Scores;           // only when phase === "finished"
}
type OpenDecision = OwnDecision & { deadline: string | null };
```

- `view` contains the public board, the caller's own cash, scoring card, sealed bids and escrow,
  its own open decisions with moves (`view.decisions`), and the id / kind / owner of everyone
  else's open decisions (`view.waitingFor`). It never contains another player's cash, scoring card
  or unrevealed bid, the seed or the PRNG state (R-RULE-13, obligation 16).
- Sealed rounds (R-AUC-7, owner decision 2026-11-18): while a delivery auction's bidding round or
  runoff is open, nothing served tells the caller whether another bidder has bid in it, the
  caller being a bidder or not. A round closes only at its fixed close time, never when its last
  bid is in (R-AUC-8): `view.delivery.closesAt` (ISO 8601) is that time, the same for every seat,
  set when the round opens; it is null outside a sealed round (and in a round of a game saved
  before the fixed close, which closes on its last bid). In
  `view.delivery.bidders`, another bidder's `hasBid` (in the runoff, `hasRunoffBid`) is `null`
  (not shown) until the round closes, then `true`; the caller's own is always `true` / `false`.
  `view.waitingFor` keeps listing every other bidder's decision of the open round, resolved or not,
  until the round closes: the auction reads as waiting on all of its bidders. The one exception is
  a loan taken with a sealed bid: like every loan it is public at once (owner decision 2026-11-18,
  R-AUC-7, R-RULE-13), as a public `loanTaken` event and in that player's `loans`; the reveal event
  names it again (`bidsRevealed.bids[].loans`, `runoffRevealed.bids[].loans`). What such a loan
  shows about the bid is listed under "Known limits". Apart from its loans,
  another seat's bid changes nothing in the caller's state, `seq`, events, long-polls or stream
  until the round closes, nor at the close (a $0 bid and a timeout look the same; only amounts
  differ in the reveal).
- A round's close is a decision of kind `roundClose`, owned by the seller, opened after the round's
  bids (public `decisionOpened`) and resolved by the server at `closesAt` (public
  `decisionResolved`, then the reveal). It is in no seat's `decisions` or `waitingFor`. While the
  round is open, a submission for it gets `422 {"status":"rejected","reason":…}` from the seller
  (the same reason whatever the bids) and `not_owner` from anyone else; once the round has closed,
  the seller gets `already_resolved` with `{"kind":"roundClose"}` and `by: "timeout"`, like any
  resolved decision.
- `decisions` are the same decisions as `view.decisions` plus their `deadline`: `{ id, kind,
  moves, deadline }`, where `moves` is the engine helper output for the kind (`TurnMoves`,
  `DeliveryBidMoves`, `RunoffBidMoves`, `SellerMoves`, `ReturnPlacementMoves`,
  `BankPlacementMoves`, `SeizureMoves`). `deadline` is null for the human by default, except for
  a sealed round's bid: there it is the round's `closesAt`, for every bidder.
- Usually there is at most one open decision per seat; during a delivery auction every bidder has
  one at the same time. While an out-of-turn decision (outbid re-placement, seizure, Bank
  placement) is open, the active player has no turn decision (R-PROTO-7).
- The engine opens the first decision at creation without an event: read `/api/state` first, then
  follow the events.
- When `phase` is `"finished"`, `view.endReason` says why the game ended: `"supplyExhausted"` (the
  supply ran out of 2 colours and the last turn was completed, pg. 18), `"deadEconomy"` (no
  player could act toward the end any more, so the game ended at once, R-RULE-36) or
  `"idleSeats"` (the same, except for seats that had stopped taking their turns: each missed its
  last 2 turns, every decision of them resolved by a timeout, R-RULE-37). The view never says how
  many turns a seat has missed.

## `POST /api/decisions/:id`

Resolves decision `:id` with a choice. Body: `{"choice": <Choice>}` (`application/json`, at most
64 KiB, strict JSON). The choice is the engine `Choice` for the decision's kind (see
`packages/engine/src/types.ts`; the `moves` in the state say what is legal).

The server checks, in this order (specs/README.md obligation 2, R-PROTO-2):

1. **Ownership** → `403 {"status":"not_owner"}`. The same reply for an id that does not exist, is
   malformed, or belongs to another seat, open or resolved: it reveals nothing about the decision.
2. **Already resolved** → `200 {"status":"already_resolved","resolution":{"choice":…,"by":"player"|"timeout"}}`.
   The stored resolution, for any resubmission by the owner, the same choice or a different one,
   legal or not. Never "rejected" once resolved (obligation 6). Only the owner ever gets it.
3. **Legality** → `422 {"status":"rejected","reason":"…"}`. The decision stays open; fix the choice
   and submit again before the deadline. The reason is for the submitter only and may quote its
   own cash.
4. **Apply** → `200 {"status":"accepted","seq":n}`. `seq` is the caller's event high-water mark
   after the commit: `GET /api/events?after=<previous seq>` returns what the choice did.

Malformed bodies (`400`: not JSON, not UTF-8, not an object with a `choice` key) and `413` / `415`
are refused before any of these checks and change nothing. A leading UTF-8 byte-order mark is
accepted.

Retrying is always safe: a client that does not know whether its submission arrived (timeout,
connection reset, server restart) re-POSTs the same `(id, choice)`; it gets `accepted` if the first
one was lost, else `already_resolved` with what was stored. Each decision is applied at most once
(specs/ActionSubmit.tla). Agents should key their model run by the decision id (Pi Durable
`requestId`), but the server does not rely on it.

## Events

```ts
type ServedEvent = GameEvent & { seq: number; at: string }; // engine event + the seat's seq + commit time
interface EventsPage { events: ServedEvent[]; seq: number; more: boolean }
```

Every resolution appends the engine's events in one transaction. A seat sees only public events
and events private to it (`visibility`), and `seq` numbers them in the seat's own sequence: 1, 2,
3, ... over the events that seat may see, without gaps. Two seats give the same event different
seqs. A seat's `seq` (in `/api/state`, `accepted`, and an empty page) is the seq of the last event
it can see, which is also how many it can see. A seat's seqs never depend on the events it cannot
see: with a global number, the gaps would let it count another seat's private events (during a
sealed round, whether another bidder has bid, R-AUC-7).

The last event of a game is the public `{ type: "gameFinished", reason, scores }`, or
`{ type: "gameFinished", reason: "idleSeats", idle, scores }`. `reason` is the same as
`view.endReason` (`"supplyExhausted"`, `"deadEconomy"`, R-RULE-36, or `"idleSeats"`, R-RULE-37);
`idle` lists the idle seats, in seat order, and is there only for `"idleSeats"`. A game that
finished under a build from before R-RULE-36 was decided keeps its stored event, which has no
`reason`; such a game always ended by the supply.

A game saved by a build from before idle seats counted as stranded (R-RULE-37, 2026-11-21)
replays as it was played: its turns kept passing even when only an idle seat had anything left.
The first reopening by a current build records where the game stands (`idle_seats_from` in the
database's meta table), and from the next resolution on idle seats count: such a stalled game
ends at its next turn boundary. The missed turns are counted from the stored `resolved_by` of
every resolution, the old ones included. Both switches are recorded only by a reopening that is
accepted: one refused because the game file does not match the database writes nothing.

A game saved by a build from before the fixed close of sealed rounds (R-AUC-8, 2026-11-18)
replays as it was played: its auctions have no `roundClose`, and each of their rounds closed in the
transaction of its last bid. The first reopening by a current build records where the game stands
(`fixed_close_from` in the database's meta table): the auction in progress, if any, finishes under
the old rule, and every auction opened after that closes at a fixed time.

A game saved by a build from before who has bid was sealed (R-AUC-7, 2026-11-18) reopens with its
events as they were stored: the sealed bids it already had keep their public `decisionResolved` and
`bidPlaced` / `runoffBidPlaced` events, and its `bidsRevealed` / `runoffRevealed` events have no
`loans`. (Their `loanTaken` events were public, as they are now.) Every seat sees those public
events, so its own sequence counts them; everything resolved after the reopen follows the current
rules. Replay accepts exactly these two differences and refuses any other.

A game saved by the build that kept a sealed bid's loans hidden until the reveal (main 6dbd2e4,
before the owner decided on 2026-11-18 that they are public at once) reopens likewise: the loans
taken with the sealed bids it already had keep their `loanTaken` event private to the bidder, so
the other seats' event lists (and sequences) do not have them. Their loans are in the public
`loans` of the view and in the round's reveal event all the same. Replay accepts exactly that
difference (a non-forced `loanTaken` of the bidder, in the resolution of its `deliveryBid` or
`runoffBid`, stored private to it) and refuses any other.

### `GET /api/events?after=<seq>&waitMs=<0..25000>`

- Returns the caller's visible events with seq > `after` (default 0), at most 1000. `seq` is the
  last returned event's seq; when `more` is true, call again with `after=seq` at once.
- Long-poll: if there is nothing to return, waits up to `waitMs` (default 0; values above 25000
  are clamped to 25000, not refused) for a
  commit that gives the caller a visible event, then returns it; on timeout returns
  `{"events":[],"seq":<high-water mark>,"more":false}`. It is never woken by events the caller
  cannot see. Bad values (`after=-1`, `waitMs=x`) are `400`.
- Typical loop: `GET /api/state` → act on own decisions → `GET /api/events?after=<seq>&waitMs=25000`
  → repeat (re-reading the state whenever events arrive).

### `GET /api/stream?after=<seq>`

Server-Sent Events of the same `ServedEvent` objects (same auth header, so use `fetch` streaming
rather than `EventSource`, which cannot send headers). Each event is

```
id: <seq>
event: game
data: <ServedEvent JSON>

```

The stream starts with a `retry: 2000` line (the reconnect delay hint), then sends everything after
`after` (or after the `Last-Event-ID` header, whichever is larger) in as many pages as needed, then
each new visible event as it commits. Comment lines (`: keep-alive`) every 15 s keep
it open. It ends when the server shuts down; reconnect with `after=<last id>`.

## Deadlines and timeouts

- Every agent-owned decision gets `deadline = opened + agentMs`. Human-owned decisions get none
  unless `humanMs` is set (R-PROTO-3).
- The exception is a sealed delivery round: its bid decisions, every bidder's (the human's
  included), and its `roundClose` all get `deadline = opened + bidWindowMs`, the round's
  `closesAt` (R-AUC-7, R-AUC-8). Agents should treat it like any decision deadline.
- Deadlines that have passed at the same moment fire together: the server resolves all of them,
  then wakes the long-polls and streams once. A round's close is such a moment: its missed bids
  time out first ($0), then the round closes and is revealed, and every seat is woken once.
- When a deadline passes, the server resolves the decision itself with the engine's
  `defaultChoice`, recorded `by: "timeout"` (R-PROTO-4, R-AUC-2..4, R-PROTO-8): a missed turn move
  is a pass (the turn ends), a missed bid or runoff bid is $0 with no loan, a missed seller
  decision accepts (a remaining tie goes to the earliest tied bidder after the seller), a missed
  seizure / placement uses the fixed colour-order default, a missed outbid re-placement leaves the
  containers where they came from.
- The timeout is a compare-and-set: a submission and a timeout racing for the same decision give
  exactly one resolution; the loser sees `already_resolved`.
- Deadlines are persisted; after a server restart they are re-armed from the database, and any that
  passed while it was down fire at once. A submission made after the deadline gets
  `already_resolved` with `by: "timeout"`.
- With every player silent the game still advances (agents' decisions time out); with a human
  without a deadline it waits for the human.

## What is never exposed

- Another seat's cash, scoring card, unrevealed bid or runoff bid, escrow, or open-decision
  deadline; the stored resolution of another seat's decision; another seat's rejection reasons.
- Whether a bid or runoff bid was resolved by timeout, to anyone but its owner (R-AUC-7).
- While a round is open, any sign of whether a given seat has bid in it (owner decision
  2026-11-18): no response, event, `seq`, wake-up or stream byte changes when another seat bids or
  times out, for any seat, the round's other bidders included, except for the loans it takes with
  its bid, which are public at once (see "Known limits"); and the round's close comes at its fixed
  time whatever the bids.
- The seed and the PRNG state, in any response, event, or log line, during or after the game
  (obligation 16). Tokens, in any response or log line.
- The resolution log (it holds sealed bids) — it is internal to the server.

## Static files

`GET`/`HEAD` on any non-API path serves the `--static` directory: the file if it exists (with a
content type by extension, `nosniff`, a same-origin CSP and `X-Frame-Options: DENY`), else
`index.html` for paths without an extension (client-side routes), else 404. Paths are resolved
after percent-decoding and symlinks, and anything outside the directory is 404 (or 400 for
malformed paths).

## Known limits

- **Loans taken with a sealed bid are public at once** (owner decision 2026-11-18). A loan during
  an open round can only be taken with a bid or runoff bid (R-AUC-6). The owner accepts what a
  public `loanTaken` of a bidder then shows to every seat, the seller included (at the table the
  loan card goes next to the player's board at once, pg. 16):
  - that it has bid, and when (the event comes at the moment of the bid); so, between bidders who
    both borrowed, the order of their bids. Never that it was the last, nor that another bidder
    has not bid: the round closes at its fixed time, never with a bid (R-AUC-8);
  - a range for the amount: cash can be derived from the public log, and the web client and the
    agent take the fewest loans that cover the bid, so a 1-loan bid is, by inference, between
    cash + $1 and cash + $10, and a 2-loan bid between cash + $11 and cash + $20. An inference,
    not a certainty: validation accepts more loans than needed (a $0 bid with a loan is legal).

  The amount, the escrow, and everything about a bid taken without a loan (whether it was made,
  and when) are not shown before the close.
- **Timing side channels (not modelled).** Response times can vary while another seat's bid is
  being written (requests wait for the one writer). It carries no amount.
- **Games saved before the fixed close.** The auction such a game was in when it was reopened still
  closes on its last bid (see Events), with what that told the bidders.
- The server's log lines and its database are the operator's (the launcher keeps them in the
  0700 data directory): the database holds every sealed bid, and debug log lines name decisions
  as they resolve. They are not served to any seat.
- One game per server process.
