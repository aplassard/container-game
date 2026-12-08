# @container/bench

Language models play Container against each other and against scripted baselines, and are ranked
by where they finish: winning is what counts, not the size of the score.

Every game runs in one process: the real rules engine behind the stub game
server (`@container/agent/testing`: the agent API of `docs/API.md`, per-seat views and tokens,
deadlines, sealed bid rounds), and for each model seat the real agent (`AgentLoop` + Pi Durable
`Brain`: the same prompt, option menu, `choose` tool and fallback as `npm start`), each seat with
its own model.

```sh
npm ci && npm run build
npm run bench -- run packages/bench/suites/smoke.json            # free, offline, ~30 s
npm run bench -- run packages/bench/suites/league.json --dry-run  # what a suite would play
export OPENROUTER_API_KEY=...
npm run bench -- run packages/bench/suites/league.json --budget 3
npm run bench -- report .container-bench/league                   # rebuild the report
```

Results go to `.container-bench/<suite name>/` (git-ignored; `--out` to choose):
`games.jsonl` (one line per game: seats, score breakdown, ranks, each agent seat's decisions,
latency, tokens and cost), `summary.json`, `report.md`, `suite.json` (the suite as resolved), and
`logs/` (each agent seat's JSON-lines log, keys and tokens redacted). **Running the same command
again resumes**: finished games are skipped, and unfinished ones are played again. A league can be
extended by raising `games`, and a fixed schedule by adding seeds. Changing anything else
(contestants, tables, timing, the schedule seed) is refused for an existing directory, so results
never mix.

## Suites

A suite is either a **random league** (`games`, recommended) or a **fixed schedule** (`seeds`).

```jsonc
{
  "name": "league",
  "players": 4,                 // 3-5 seats per game
  "length": "short",            // short | standard | extended
  "contestants": [              // the pool: any number of models
    { "id": "flash", "model": "deepseek/deepseek-v4.1-flash-1017" },
    { "id": "big", "model": "vendor/model", "reasoning": "low", "maxTokens": 8000,
      "prices": { "input": 3, "output": 15 } },
    { "id": "local", "model": "my-model", "baseUrl": "http://127.0.0.1:8000/v1" },
    { "id": "mini", "model": "vendor/mini" },
    { "id": "other", "model": "vendor/other" }
  ],
  "games": 60                   // a random league of 60 games
}
```

**Contestants.**

- `model` (the default kind) is a language model played through the agent. It uses OpenRouter
  unless `baseUrl` names another OpenAI-compatible endpoint, which then uses
  `CONTAINER_AGENT_CUSTOM_API_KEY` and only `reasoning: "off"`.
  - `reasoning` is `off`, `low`, `medium` or `high`. `maxTokens` and `requestTimeoutMs` default to
    that level's values (`packages/agent/README.md`).
  - `prices` (USD per million tokens) only matter when the provider reports no billed cost.
    OpenRouter does report one.
- `faux` is the agent with its scripted model. It runs the same code path as a model, with no
  network and no cost: use it to try out a suite.
- `scripted` is a seat the server plays itself with the scripted policy, a weighted random choice
  among the legal options. It answers at once and is the free baseline. It is weak: beating it is
  a floor, not a goal.

**Random league (`games`).** Each game is played on a fresh random deal: the factories and every
player's secret scoring card. Its players and seats are drawn to keep things even, as follows:

- The table goes to the contestants who have played least, then to the pairings that have met
  least.
- Each contestant is seated where it has sat least.
- Every remaining tie is broken at random.

Over the league, every model plays about as many games as the others, meets every other model, and
sits in every seat about equally. With more models than seats, the pool rotates through the tables.

The whole draw (tables, seats and deals) comes from one **schedule seed**. A run picks it at random
and stores it with the results, unless the suite sets `"scheduleSeed"`. So rerunning the command
resumes the same games, raising `games` adds new ones after them, and the seed replays the league
exactly. The tables default to every set of `players` contestants; `tables` narrows the choice.
`--dry-run` shows the draw: each contestant's games, by seat.

Deal luck is not cancelled game by game here, as rotation does below. It averages out over many
games, and the intervals in the report say how far it has.

**Tables.** Each table is one contestant id per seat, so the same id may fill several seats.

- A list of seatings, e.g. `[["a", "b", "bot", "bot"]]`.
- `{ "gauntlet": "bot" }`: every other contestant alone against a full table of `bot`. Cheap, and
  the opponents never change, so results stay comparable between runs. Capable models beat the
  scripted bot nearly every time, though, so it cannot tell them apart: seat them together in a
  league for that.
- `{ "roundRobin": true, "exclude": ["bot"] }`: every set of `players` distinct contestants.

**Fixed schedule (`seeds`, `rotate`).** Instead of `games`: `"seeds": [1, 2, 3]` or
`{ "count": 10 }`. Every table is played on every seed, and with `rotate` (the default) in every
cyclic rotation, so each contestant sits in each seat once per deal. That cancels a seat advantage
and a lucky card exactly, at the cost of playing each deal several times.
Games = tables × seeds × players.

**Timing.** These default to what the slowest reasoning level present needs: with reasoning off,
90 s per decision and 30 s sealed bid rounds. Otherwise the launcher's recommended deadlines apply.

- `deadlineMs`: time per decision.
- `bidWindowMs`: every sealed round stays open this long for all bidders, so it sets the pace of
  the auctions.
- `marginMs`: the agent posts the default this long before the deadline.
- `maxAttempts`: model runs per decision.
- `maxGameMinutes`: a game still running after this is stopped and recorded as unfinished.

A slow model loses moves to its own fallbacks. That is part of the result at a given timing, and
it shows separately in the report.

## The report

Only the finishing order counts. A game's point totals swing enormously with the deal: in one game
everyone scores over 100, in another the winner has 30. Winning by one point is as good as winning
by fifty. So no figure in the report is built from score differences. Every comparison uses the
game's own ranks, including its tie-break (the most containers left in the factory district).

- **Leaderboard**, ordered by win rating:
  - **Win rating**: how likely a contestant is to win a table. It is fitted to who won every game,
    given who else sat there: a Luce / first-place Plackett–Luce model, P(seat i wins) =
    s_i / Σ s. So a win over strong opponents counts for more than one over weak opponents, and a
    random league's uneven tables are accounted for. It is shown on an Elo scale: 1000 is the
    average contestant of the run, and +400 is 10:1 odds.
  - **Wins vs average**: the same rating, as the chance of winning a game of the suite's size
    against average opponents. An even table is 1/players.
  - **Win rate**: the games actually won (a shared win counts 1/k).
  - **Mean place**: 1 is first.
  - **Placement rating**: Bradley–Terry on who finished ahead of whom, for every pair at a table.
    It uses the whole finishing order, so a steady second place counts for something here, though
    not in the win rating.

  Brackets are 95% intervals from a bootstrap. It resamples whole deals, which in a random league
  means single games, and in a fixed schedule means all the rotations of a deal together. Win
  data is thin, one winner per game, so expect wide intervals until there are dozens of games.
- **How the agents played**:
  - legal on the first try, resolved by the model, fallbacks;
  - invalid picks per decision, moves the server resolved by its deadline;
  - latency p50 / p95, tokens per decision, cost per game and in total, crashed seats.
- **Head to head**: how often each contestant finished ahead of each other one when they shared a
  table.
- **Seat check**: the win rate and mean place by seat. It shows the seat advantage that the even
  seating cancels.
- **Final scores**: the mean score, for information only.

## Cost and time (estimates)

A short 4-player game has roughly 40-60 decisions per seat, with prompts of about 1.4-2.2k input
tokens and very short answers when reasoning is off. That is ~100k input tokens per model seat per
game. Price a run from that and the models' rates, or play a few games with `--budget` first: the
report gives the measured cost per game.

Measured on 2026-12-07: one short 4-player game per model, against 3 scripted bots, at the suite's
default timing (90 s bid rounds, because two models reason at `low`).

| Model | Reasoning | Decisions | p50 / p95 per decision | Tokens in / out per decision | Cost per game | Game took |
|---|---|---|---|---|---|---|
| deepseek/deepseek-v4.1-flash-1017 | off | 31 | 0.8 / 1.6 s | 1525 / 46 | $0.008 | 8 min |
| openai/gpt-5-mini | low | 36 | 3.5 / 11 s | 1770 / 251 | $0.033 | 8 min |
| google/gemini-3.8-flash | low | 41 | 2.9 / 9.5 s | 1801 / 291 | $0.100 | 13 min |
| anthropic/claude-haiku-4.5 | off | 38 | 0.8 / 0.9 s | 2452 / 34 | $0.100 | 15 min |

Every decision was legal and made by the model (no fallbacks). The benchmark's own cost figure
($0.240) matched OpenRouter's account of the key ($0.235). On that basis, `league.json` (40 games,
all four models at every table) would cost about $10 and take about 2.5 hours at
`--concurrency 4`. `gauntlet.json` (40 games, 10 per model, against bots) would cost about $2.50 and
take about 2 hours. Most of a game is spent waiting out the sealed bid rounds, so raise
`--concurrency` if your rate limits allow.

- `--budget` is checked before each game starts. Games already running still finish, so with
  `--concurrency n` a run can go past it by up to n games.
- A game takes minutes: the sealed bid rounds wait out their window.
- `--concurrency` (default 2) runs games in parallel. Mind the provider's rate limits.

## Preflight

Before any game, `run` sends each seated model one tiny request in the agent's exact request
shape: the forced `choose` tool, the output limit, and the reasoning field. It refuses to start if
any model fails, and quotes the provider's message. Each check costs a fraction of a cent.
`--skip-preflight` turns it off. It catches:

- a wrong model id, or a refused key;
- a model that cannot turn reasoning off. On OpenRouter, reasoning-native models such as
  `openai/gpt-5-mini` and `google/gemini-3.8-flash` answer `HTTP 400: Reasoning is mandatory for
  this endpoint and cannot be disabled.` to the agent's `reasoning: "off"`. Give them
  `"reasoning": "low"` or higher;
- a model that answers without calling the tool;
- an output limit too small for the model's reasoning.

It also prints each model's reasoning tokens. If a model was given a reasoning level but used no
reasoning tokens, it still passes, with a warning. That is how Anthropic models behaved while the
agent forced the tool: they silently switched thinking off, so Claude Haiku 5.5 "low" and "medium"
played as the same model with no reasoning. The agent now lets those models pick the tool
themselves (`packages/agent/README.md`). The warning cannot be a failure, because some models skip
reasoning on the preflight's easy question but reason in a game: GPT-6.2 Sol at `low`, and Claude
Haiku 5.5 itself, which reasoned about 360 tokens per decision in a real game. After a game, check
the reasoning tokens in the report's "How the agents played" table.

A model can still fail partway through a game, for example on rate limits or slow replies. The
report flags any contestant that resolved fewer than half of its decisions itself, because its
results then measure the fallback defaults rather than the model.

## What this measures, and what it does not

- It measures play from the agent's prompt (`packages/agent/src/prompt.ts`), through its option
  menu. That includes the summary of the rules and strategy in that prompt, which every model gets.
- Changing the prompt changes the benchmark. Compare results only across runs made with the same
  version of the code.
- No sampling temperature is set: each provider's default applies. That is one reason to play many
  deals.
- The scripted baseline is random-ish. Telling strong models apart needs them at the same table: a
  league.
