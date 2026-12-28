# container-game
Let's play container

A digital version of the board game *Container* (2024 edition): one human in
a browser plays against 2–4 local bots or Pi language model agents, each in its own process. `npm start` launches browser setup. The rules
engine, the server protocol and the auctions are specified in TLA+ and model-checked.

## Tournament challenge

[Play against the tournament entries](https://aplassard.github.io/container-game/play/?challenge=1) or choose **Tournament challenge** in local browser setup. Pick three of the 18 frozen players for a four-player standard exhibition. Strongest follows the overall leaderboard. All Opus seats the same trio in effort order. Best by family picks the top entries from three different models. Random players and Random elite draw without replacement. Change any seat to customize the lineup.

The match runs in this tab. Refreshing or leaving ends play. You can set the speed and your sealed bid window before starting. Bot-only bid rounds close after three seconds. No account, API key or model calls are required.

The browser checks the selected files against their pilot SHA-256 digests. Each submission runs as text inside an isolated QuickJS WebAssembly instance in a separate worker. It receives only its own seat view, legal decision, default choice, incremental public events and a policy seed. This exhibition uses browser wall-clock safeguards, so it is outside the official benchmark. To build a static version for a subdirectory, run `npm run build -w packages/web -- --base=./` and serve `packages/web/dist` over HTTPS or localhost with `?challenge=1`.

## Play

You need Node.js 22.19+ on the 22 line, 24, or 26 and later. From a fresh clone:

```sh
npm ci
npm start -- --open
```

The launcher builds missing or outdated packages and opens **New game** in your browser.
Plain `npm start` prints the private setup link so you can open it yourself. Keep the setup
and seat links private. Anyone with the setup link can start games using a configured key
and take your seat in the current game.

Choose your name and game length. Use **+** and **−** to set the table for 3–5 players,
including you. Each opponent can be Trader, Appraiser, Merchant, Monte Carlo or Pi.
The initial lineup is Merchant and Appraiser and costs nothing to play. **Advanced settings**
lets you set the seed, timers in seconds and Monte Carlo rollouts.

Choose **Pi** for one or more opponents to configure each separately. Each Pi can use
a different model, reasoning level and OpenRouter key, or play offline with **Use scripted
stand-in**. The seat numbers and colors match the lineup. Live Pi can incur charges.

- Search the [OpenRouter model catalog](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties)
  or paste a model ID like `provider/model`. Leaving it blank uses the agent default.
  The launcher fetches the public text-model list without credentials. Manual entry works
  even when the list is unavailable. Pi uses tool calls to submit moves, so models without
  tool support may pass or fail. The UI warns when a model lacks advertised support.
- A seat's key takes precedence over the shared key, then the launcher's `OPENROUTER_API_KEY`.
  Entered keys last for this session only. They stay out of URLs, game files and browser storage.
- The highest live reasoning level sets the default timers for the table. Each Pi uses its
  own reasoning setting. Saved games retain each model, level and initial scripted choice.
  You can toggle stand-ins again on resume.

Click **Start game**. The launcher runs the game on a separate local port. Use **Setup**
on the board to return to the launcher in the same tab. The game keeps running until you
choose **Save & close**. You can then start another game or select **Saved games** to resume
a game from the default `.container-game/` directory. Enter a key again for live Pi if you
haven't configured one in the environment. Ctrl-C stops the launcher and the current game.

In the browser you play your turns and answer bids and auctions through the action panel and its
dialogs. The **Auto-pass my turns** switch submits the default for each of your decisions (a pass,
a $0 bid) if you only want to watch. A delivery auction's sealed bids close at a fixed time, shown
as a countdown, the same for every bidder, you included: a bid not made by then counts as $0, and
the bids all open together then, never earlier. When the game ends the cards are revealed in the **final
scoring** ceremony: each player's cash, island, leftovers and loans, and the winner. The launcher
prints the same ranking in the terminal.

### Choose opponents

Game flags start a game directly, bypassing browser setup. The `--open` and `--port`
options work in both modes. Use `--opponents` to fill the seats after yours, in order. You can mix strategies and repeat
names. The launcher infers the player count and numbers repeated names on the board.

```sh
npm start -- --opponents merchant,appraiser --length short
npm start -- --opponents trader,trader,merchant
npm start -- --opponents monte-carlo,merchant --monte-carlo-rollouts 12
npm start -- --opponents pi,monte-carlo  # requires OPENROUTER_API_KEY
npm start -- --opponents trader,pi,appraiser,merchant  # requires OPENROUTER_API_KEY
```

| Opponent | How it plays |
|---|---|
| `trader` | The browser demo bot. Buys cheap goods, ships cargo and bids a share of its estimated card value. |
| `appraiser` | Plays Trader's turns and bids on the change to its island score, including the discard and five-color bonus. Keeps $2 in reserve when bidding. |
| `merchant` | Uses Appraiser's auction strategy. Prioritizes a second factory and warehouse and lists goods at $3 after producing and $5 after buying for resale. |
| `monte-carlo` | Simulates a shortlist of legal moves against different opponent strategies and chooses the best average result. |
| `pi` | Uses the existing Pi agent with OpenRouter. The reasoning and margin flags apply to Pi seats. |

Trader, Appraiser, Merchant and Monte Carlo run locally using only their own seat's view. They use no
model tokens or Pi databases. With only these bots, the default sealed round is 15 seconds
or the agent deadline, whichever is shorter. Set `--bid-window-ms` to change it.

On the command line, an explicit `pi` seat requires `OPENROUTER_API_KEY`. Add `--fake-agents` to use a scripted
stand-in for each Pi seat while keeping the other strategies. The lineup is saved in
`game.json`. Use `--resume <dir>` without repeating `--opponents`. If you want scripted Pi
seats again, repeat `--fake-agents` on resume.

### Monte Carlo

For turn actions and delivery auctions, Monte Carlo tries each candidate move in the same
sampled games. It deals unseen scoring cards without replacement, estimates cash on hand
and simulates unrevealed bids. Each simulated opponent plays as Trader, Appraiser or Merchant
using its own view. Monte Carlo uses Merchant for its own follow-up moves.

A rollout plays up to two trips around the table, with a limit of 80 follow-up decisions.
Finished games use actual scores and wins. Otherwise the bot estimates its lead over
the strongest rival, including the trading value of stock and extra buildings. For bank
placements, returns and seizures it uses Merchant directly.

The default is eight rollouts per candidate. `--monte-carlo-rollouts` changes that limit
for all Monte Carlo seats and is saved for resume. The launcher gives search about half
a second per decision, less near a deadline. Only complete comparisons count. If time
runs out before the first comparison finishes, the bot plays Merchant's move.

### Options

Run `npm start -- --help` for all flags.

| Flag | Default | |
|---|---|---|
| `--players 3\|4\|5` | 3 | players including you, must match the lineup if both flags are set |
| `--opponents <list>` | automatic | 2–4 comma-separated names from trader, appraiser, merchant, monte-carlo, pi |
| `--monte-carlo-rollouts <n>` | 8 | 1–64 simulations per candidate, requires a Monte Carlo seat |
| `--length short\|standard\|extended` | standard | game length |
| `--human-name <name>` | You | your name at the table |
| `--fake-agents` | off | scripted stand-ins instead of the language model |
| `--port <n>` | 4173 | moves on to the next free port if busy; `0` picks any |
| `--data <dir>` | `.container-game/<timestamp>` | where the game is stored |
| `--resume <dir>` | | continue a stored game |
| `--open` | off | open the link in your default browser |
| `--seed <int>` | random | deal a specific game (never printed or logged) |
| `--agent-deadline-ms <n>` | 90000 (longer with reasoning, below) | time a computer player has per decision (at least 2000) |
| `--human-deadline-ms <n>` | none | give yourself a deadline too |
| `--bid-window-ms <n>` | the agent deadline, capped at 15000 for local bots only or 60000 with Pi (longer with reasoning, below) | how long each sealed round of a delivery auction stays open, for every bidder, you included; it closes then, never earlier (at least 1000) |
| `--agent-margin-ms <n>` | the agent's | how early an agent falls back before its deadline |
| `--agent-max-restarts <n>` | 10 | crashes per minute after which an agent is left down |
| `--agent-reasoning off\|low\|medium\|high` | off | let the computer players' model reason before each move: slower and dearer (see below) |

**The key.** `OPENROUTER_API_KEY` is passed only to live Pi processes and is never printed or logged.
For a direct CLI start without `--opponents`, all seats after yours use Pi with a key, or scripted stand-ins
without a key or with `--fake-agents`. The stand-ins cost nothing and run offline.
Besides the key, a Pi agent gets only its own seat's settings and the proxy / CA variables (`HTTPS_PROXY`, `NO_PROXY`,
`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, and `NODE_OPTIONS`, which is passed through as you set it,
so whatever it loads runs in the agent processes too); `NO_PROXY` always includes `127.0.0.1` and
`localhost`, so the calls carrying the seat's token never go through a proxy. The launcher is for
Linux and macOS.

**Costs.** With the default model and no reasoning (the default; see below) a Pi player
spends about $0.00015 per decision. A short game has on the order of a hundred agent decisions and
a standard one a few hundred, so a whole game against two of them costs a few cents (estimate; the
agents log their usage and cost in their logs). Other models may cost substantially more.
Check OpenRouter for actual charges, since the fallback estimate uses default-model pricing.

**Reasoning.** By default the computer players' model answers at once, without reasoning.
`--agent-reasoning low|medium|high` asks it to reason first (OpenRouter's reasoning effort). Measured
on the default model at `high`, in a short game against 3 computer players (177 decisions, 180 s
agent deadline, 150 s bid window): about 6.3k output tokens and $0.0036 per decision, some 25 times the $0.00015
with reasoning off, so that game cost about $0.65 instead of a few cents (a standard game has a
few hundred decisions: estimate accordingly); a typical move took 23 s (p50; 28 s in an earlier
5-decision smoke run), the slow ones 159 s
(p95) and up to 170 s, and 7 decisions still ran out of time and fell back to the default (a pass,
a $0 bid), the reasoning paid for all the same. Whether the moves are better was not measured. `low` and `medium` were
not measured at this scale; expect them in between.

Because every move takes that long, and a sealed round of a delivery auction stays open for its
whole window, you included, a level other than `off` changes the defaults of a new game:

| `--agent-reasoning` | `--agent-deadline-ms` | `--bid-window-ms` |
|---|---|---|
| `off` | 90000 | the agent deadline, at most 60000 |
| `low` | 120000 | 90000 |
| `medium` | 180000 | 150000 |
| `high` | 240000 | 180000 |

These are also the recommended minimums: values you give yourself are kept, and when the language
model plays, the banner warns if they are shorter (not for the scripted stand-ins, which answer at
once). The level is stored with the game, so `--resume` keeps it (and cannot change
it); the banner shows it. Each agent's log records its level, output limit and request timeout at
start, and its reasoning tokens in the usage line. Only the OpenRouter endpoint supports it.

**Data.** Each game gets its own directory (mode 0700; `.container-game/` is git-ignored): the game
file `game.json` (mode 0600: it holds the seed and every seat's key), the server's `game.db`, one
`agent-<seat>.db` per Pi or scripted seat, and the logs `server.log` and `agent-<seat>.log` (JSON
lines; look there when the terminal reports a crash). The
launcher's own output is one line per notable event (a restart, a crash loop, the game's end).

**Stopping and resuming.** Ctrl-C stops every process cleanly. `npm start -- --resume <dir>`
continues the game where it stopped (the launcher prints the exact command). A game whose agent
deadline is under 2 s (earlier builds allowed 1 s) cannot be resumed; the launcher says so. When the game ends the
final scores are printed and the server stays up so you can look at the board; Ctrl-C to quit.

**Crashes.** Every process is supervised: a crashed agent or server is restarted (with backoff
from 250 ms up to 5 s) on the same database, and the server applies each decision at most once, so
a restart never duplicates a move. If an agent stays down, the server's deadlines play for it: a
missed turn is a pass and a missed bid is $0. A seat that has missed its last 2 turns counts as
out of the game for its end: once everyone still playing is broke, at the loan limit and has
nothing left to sell, the game ends early and is scored (the same holds for you, if you set
`--human-deadline-ms` and stay away; auto-pass is not away). If the launcher itself dies, its
children stop too.

## Development

Needs Node.js 22.19+ on the 22 line, 24, or 26 and later. The workspace is in `packages/`: the rules
engine (`packages/engine`) and the game server (`packages/server`, SQLite via the built-in
`node:sqlite`; its HTTP API is described in [`docs/API.md`](docs/API.md)), the agent
processes (`packages/agent`), the local strategies and shared move builders (`packages/bots`),
the web UI (`packages/web`), the launcher behind `npm start`
(`packages/launcher`) and the model benchmark behind `npm run bench` (`packages/bench`).

```sh
npm ci              # install the pinned dependencies
npm run typecheck   # tsc, strict
npm run lint        # Biome lint + format check (npm run format to fix formatting)
npm run build       # emit packages/*/dist (other packages import the engine from there)
npm test            # vitest unit and property tests
FC_NUM_RUNS=1000 FC_SEED=1 npm test -w packages/engine -- full-games   # more random full games
```

## Test

| What | Command | Notes |
|---|---|---|
| Unit and property tests | `npm test` | every package; no network, no processes beyond test servers |
| Web e2e | `npm run e2e -w packages/web` | Playwright, the UI in demo mode; `npx playwright install chromium` once (after `npm ci`), or set `PW_CHROMIUM_EXECUTABLE` |
| Full-stack e2e | `npm run build && npm run test:fullstack` | the real launcher, server and agent processes (scripted stand-ins): a whole game, SIGKILL chaos of agents and the server, an agent left down, stop and resume. About a minute. A failing test keeps its game directory and logs and prints the path (`CONTAINER_E2E_DIR` sets where) |
| Full-stack in the browser | `npm run build && npm run test:browser` | Playwright: `npm start`'s link opened in Chromium, a few moves through the real controls, auto-pass to the final scoring ceremony, whose totals must match the server and the launcher. `npx playwright install chromium` once (run it in `packages/launcher`), or set `PW_CHROMIUM_EXECUTABLE`. About 30 s |
| Model checking | `npm run model-check` | TLC on every spec; see below |
| Live smoke (spends money) | `node packages/agent/scripts/live-smoke.mjs --decisions 30 --budget 0.05` | one seat played by the real model; needs `OPENROUTER_API_KEY`; `--reasoning <level>` to try a reasoning level; see `packages/agent/README.md` |
| Benchmark smoke | `npm run build && npm run bench -- run packages/bench/suites/smoke.json --out /tmp/bench-smoke` | a whole benchmark league with the scripted model only: no network, no cost. About 30 s |

## Benchmark

`npm run bench` ranks language models by how they finish: winning counts, the size of the score does
not. Whole games run in one process over the real engine, with each seat played by its own model
(or by a scripted baseline). The agent, its prompt and its options menu are the same as in
`npm start`. In a random league, a pool of models plays N games, each on a fresh random deal, with
players and seats drawn to keep things even. The report gives a win rating that accounts for who
else was at the table, win rates and mean places with confidence intervals, plus legality,
fallbacks, latency and cost per model. Runs resume where they stopped.

```sh
npm run build
npm run bench -- run packages/bench/suites/league.json --dry-run   # what it would play
OPENROUTER_API_KEY=... npm run bench -- run packages/bench/suites/league.json --budget 3
```

The suite format, the statistics and the costs are described in
[`packages/bench/README.md`](packages/bench/README.md).

## Model checking

The protocol and the auction rules are specified in TLA+ under
[`specs/`](specs/README.md) and checked with TLC:

```sh
npm run model-check                              # = scripts/tlc.sh; needs Java 17+; downloads the pinned TLC jar
TLA_JAR=/path/to/tla2tools.jar scripts/tlc.sh    # or use an existing jar
```

What is checked:

- **ActionSubmit**: decisions are applied at most once, in order, and only
  by their owner, even with a lossy, duplicating network and crashing
  agents. When every player has a deadline, every decision resolves and the
  game progresses with only the server's timer assumed fair. A dedicated
  config shows that a player without a deadline (the human, by default) can
  make the game wait.
- **DeliveryAuction** (3 and 4 players): money and containers are
  conserved, bids are escrowed and never disclosed while their bidding round
  is open, nor whether anyone has bid, a round never closes in a bid's step
  and its close never waits for the bids (the model has no time: that the
  close comes at a time fixed when the round opens is checked by the
  server's non-interference test), settlement is correct, and every
  auction resolves.
- **BankAuction** (3–5 players): conservation, interest, forced loans and
  default, reserve tokens and storage limits, the minimum raise, the
  auction-token lot freeze, the auction limits per player count, the win at
  the holder's own turn start, and every auction resolving even in a game
  that never ends.

CI runs the same script on every pull request. Counterexamples found along
the way are in [`docs/SPEC_NOTES.md`](docs/SPEC_NOTES.md), and rule
interpretations are in [`docs/RULINGS.md`](docs/RULINGS.md).
