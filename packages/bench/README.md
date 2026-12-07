# @container/bench

Language models play Container against each other and against scripted baselines, and are ranked
by their final scores. Every game runs in one process: the real rules engine behind the stub game
server (`@container/agent/testing`: the agent API of `docs/API.md`, per-seat views and tokens,
deadlines, sealed bid rounds), and for each model seat the real agent (`AgentLoop` + Pi Durable
`Brain`: the same prompt, option menu, `choose` tool and fallback as `npm start`), each seat with
its own model.

```sh
npm ci && npm run build
npm run bench -- run packages/bench/suites/smoke.json            # free, offline, ~20 s
npm run bench -- run packages/bench/suites/gauntlet.json --dry-run  # what a suite would play
export OPENROUTER_API_KEY=...
npm run bench -- run packages/bench/suites/gauntlet.json --budget 2
npm run bench -- report .container-bench/gauntlet                 # rebuild the report
```

Results go to `.container-bench/<suite name>/` (git-ignored; `--out` to choose):
`games.jsonl` (one line per game: seats, score breakdown, ranks, each agent seat's decisions,
latency, tokens and cost), `summary.json`, `report.md`, `suite.json` (the suite as resolved), and
`logs/` (each agent seat's JSON-lines log, keys and tokens redacted). **Running the same command
again resumes**: finished games are skipped, unfinished ones are played again, and seeds can be
added to the suite between runs. Changing anything else (contestants, tables, timing) is refused
for an existing directory, so results never mix.

## Suites

```jsonc
{
  "name": "gauntlet",
  "players": 4,                 // 3-5
  "length": "short",            // short | standard | extended
  "contestants": [
    { "id": "flash", "model": "deepseek/deepseek-v4.1-flash-1017" },
    { "id": "big", "model": "vendor/model", "reasoning": "low", "maxTokens": 8000,
      "prices": { "input": 3, "output": 15 } },
    { "id": "local", "model": "my-model", "baseUrl": "http://127.0.0.1:8000/v1" },
    { "id": "dry", "kind": "faux" },
    { "id": "bot", "kind": "scripted" }
  ],
  "tables": { "gauntlet": "bot" },
  "seeds": { "count": 10 },
  "rotate": true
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

**Tables.** Each table is one contestant id per seat, so the same id may fill several seats.

- A list of seatings, e.g. `[["a", "b", "bot", "bot"]]`.
- `{ "gauntlet": "bot" }`: every other contestant alone against a full table of `bot`. Cheap, and
  the opponents never change, so scores stay comparable between runs and contestants. Capable
  models beat the scripted bot nearly every time, so win rate and rating saturate there. Compare
  them on **margin** (the leaderboard breaks rating ties by it), or seat them together in a league.
- `{ "roundRobin": true, "exclude": ["bot"] }`: every set of `players` distinct contestants.

**Seeds and rotation.** A seed fixes the deal: the factories and every player's secret scoring
card. With `rotate` (the default) each table is played in every cyclic rotation, so each
contestant sits in each seat once per deal. That cancels both a seat advantage and a lucky card.
Games = tables × seeds × players.

**Timing.** These default to what the slowest reasoning level present needs: with reasoning off,
90 s per decision and 30 s sealed bid rounds. Otherwise the launcher's recommended deadlines apply.

- `deadlineMs`: time per decision.
- `bidWindowMs`: every sealed round stays open this long for all bidders, so it sets the pace of
  the auctions.
- `marginMs`: the agent posts the default this long before the deadline.
- `maxAttempts`: model runs per decision.
- `maxGameMinutes`: a game still running after this is stopped and recorded as unfinished.

A slow model loses moves to its own fallbacks. That is part of the score at a given timing, and it
shows separately in the report.

## The report

- **Leaderboard**, best first:
  - **Rating**: Bradley–Terry fitted to every pair of different contestants at a table (the higher
    final score wins the pair), on an Elo scale with mean 1000.
  - **Score**: the final score in game dollars.
  - **Margin**: the score minus the mean of the other seats.
  - **Win rate**: a shared win counts 1/k.
  - **Mean rank**.

  Brackets are 95% intervals from a bootstrap that resamples **whole deals**: the rotations of one
  deal are correlated. With few deals the intervals are wide.
- **How the agents played**:
  - legal on the first try, resolved by the model, fallbacks;
  - invalid picks per decision, moves the server resolved by its deadline;
  - latency p50 / p95, tokens per decision, cost per game and in total, crashed seats.
- **Head to head**: how often each contestant outscored each other one when they shared a table.
- **Seat check**: the mean score by seat, which shows the seat advantage that rotation cancels.

## Cost and time (estimates)

A short 4-player game has roughly 40-60 decisions per seat, with prompts of about 1.4-2.2k input
tokens and very short answers when reasoning is off. That is ~100k input tokens per model seat per
game. Price a run from that and the models' rates, or run 1-2 seeds with `--budget` first: the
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
($0.240) matched OpenRouter's account of the key ($0.235). On that basis, the full
`gauntlet.json` (160 games, 40 per model) would cost about $10. It would take about 7 hours at
`--concurrency 4`, because most of a game is spent waiting out the sealed bid rounds. Raise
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

A model can still fail partway through a game, for example on rate limits or slow replies. The
report flags any contestant that resolved fewer than half of its decisions itself, because its
score then measures the fallback defaults rather than the model.

## What this measures, and what it does not

- It measures play from the agent's prompt (`packages/agent/src/prompt.ts`), through its option
  menu. That includes the summary of the rules and strategy in that prompt, which every model gets.
- Changing the prompt changes the benchmark. Compare results only across runs made with the same
  version of the code.
- No sampling temperature is set: each provider's default applies. That is one reason to play many
  deals.
- The scripted baseline is random-ish. Telling strong models apart needs them at the same table: a
  league.
