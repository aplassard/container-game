# @container/agent

One LLM player of Container, as its own OS process. It talks only to the game server (docs/API.md)
with its own seat token, keeps its model work in its own Pi Durable SQLite file, and plays until the
game is finished.

```sh
node packages/agent/dist/main.js [--faux] [--model <id>] [--base-url <url>] [--allow-custom-base-url] \
  [--reasoning off|low|medium|high] [--max-tokens <n>] [--margin-ms <n>] [--max-attempts <n>] \
  [--log-level debug|info|warn|error]
```

## Environment

| Variable | Meaning |
|---|---|
| `CONTAINER_SERVER_URL` | The game server, e.g. `http://127.0.0.1:4173`. Required. |
| `CONTAINER_PLAYER_TOKEN` | This seat's token. Required. Never logged. |
| `CONTAINER_AGENT_DB` | This agent's Pi Durable SQLite file. Required. One process per file. |
| `CONTAINER_AGENT_NAME` | A name for the logs. |
| `OPENROUTER_API_KEY` | Required unless `--faux`. Sent only to `https://openrouter.ai`. Never logged. |
| `CONTAINER_AGENT_FAUX=1` | The scripted model (no network); same as `--faux`. CI, `--fake-agents`, e2e tests. |
| `CONTAINER_AGENT_MODEL` | Model id; default `deepseek/deepseek-v4.1-flash-1017`. |
| `CONTAINER_AGENT_BASE_URL` | Model API base URL; default `https://openrouter.ai/api/v1`. Any other URL needs `--allow-custom-base-url` (`CONTAINER_AGENT_ALLOW_CUSTOM_BASE_URL=1`) and uses `CONTAINER_AGENT_CUSTOM_API_KEY`, never the OpenRouter key, and none of OpenRouter's own request fields. Meant for local mocks. |
| `CONTAINER_AGENT_REASONING` | `off` (default), `low`, `medium` or `high`; same as `--reasoning`. See below. |
| `CONTAINER_AGENT_MAX_TOKENS` | The output limit per request, reasoning tokens included; same as `--max-tokens`. Default: the reasoning level's. |
| `CONTAINER_AGENT_REQUEST_TIMEOUT_MS` | How long one model request may wait for its response to start (not a cap on the streamed reply; see below). Default: the reasoning level's. |
| `CONTAINER_AGENT_MARGIN_MS` | Submit the decision's default this long before its deadline (default 10000). |
| `CONTAINER_AGENT_LOG_LEVEL` | `debug`, `info` (default), `warn`, `error`. Logs are JSON lines on stderr. |

Deadlines are server times: the agent reads the server's clock from the `Date` header of
`/api/state` and counts on its local monotonic clock, so clock skew between the machines does not
matter.

## Reasoning

`--reasoning` (`CONTAINER_AGENT_REASONING`) sets OpenRouter's reasoning for every request:

| Level | Request field | Output limit | Request timeout (response start) |
|---|---|---|---|
| `off` (default) | `reasoning: { enabled: false }` | 256 | 30 s |
| `low` | `reasoning: { effort: "low" }` | 8000 | 110 s |
| `medium` | `reasoning: { effort: "medium" }` | 12000 | 170 s |
| `high` | `reasoning: { effort: "high" }` | 16000 | 230 s |

`off` is exactly the request the agent always sent: the default model reasons unless told not to.
The reasoning tokens count toward the output limit, and a reply that runs out of it mid-reasoning
has no move in it (the attempt is lost, and paid for), hence the larger limits; the limit is a cap,
not a cost.

The request timeout does not bound a reply as it streams. pi-ai hands it to the openai SDK
(7.19.0) as `timeout`, which for a streamed request only covers the wait for the response headers:
the timer is cleared once they arrive. So a long reasoning stream is ended only by the agent's own
fallback before the decision's deadline (it stops waiting, posts the default and aborts the run),
or by `noDeadlineMs` for a decision without one; with the launcher's games that bound is the
agent deadline less the 10 s margin. The per-level timeouts (that same thinking time) are only
generous waits for a slow start. There is deliberately no separate per-request cap: it would
have to wrap the provider's fetch, would end in Pi Durable's provider-error path (one retry), and
at the recommended deadlines a cut-off request's retry could not finish before the fallback anyway.
`--max-tokens` / `CONTAINER_AGENT_MAX_TOKENS` and
`CONTAINER_AGENT_REQUEST_TIMEOUT_MS` still win (a limit under 2048 with reasoning on is logged as a
warning). `CONTAINER_AGENT_NO_DEADLINE_MS`, the thinking time for a decision without a deadline
(which the launcher's games never have), defaults to the level's thinking time (as in the table)
instead of 60 s.
The safety margin does not change with the level: it covers posting the fallback, not thinking.

Every request forces the `choose` tool, except for an Anthropic model (`anthropic/...`) with
reasoning on. With a forced tool, or any tool required, Anthropic models switch extended thinking
off without an error. Measured on `anthropic/claude-haiku-5.5` at `medium`: 0 reasoning tokens with
the tool forced, 379 with `tool_choice: "auto"`. So with any level but `off`, those models get
`"auto"` and call the tool themselves. A reply without the tool is retried with a note, like any
reply that makes no move.

Measured on the default model at `high` (16000-token limit): about 6.3k output tokens and $0.0036
per decision against $0.00015 with reasoning off; in a short game with a 180 s deadline, p50 23 s
(28 s in an earlier 5-decision smoke run), p95 159 s per decision, and 7 of 177 decisions still fell
back. A 3-decision live smoke run
at `low` (too small a sample to generalize from) used about 1.8k output tokens and $0.0012 per
decision, all 3 legal on the first try, slowest 27 s. The launcher's `--agent-reasoning` passes the
level and picks deadlines to match (see the top-level README).

The agent starts with an `agent started` line naming the level, the output limit and the request
timeout. The scripted model (`--faux`) accepts any level and ignores it.

A custom endpoint (`--allow-custom-base-url`) gets none of OpenRouter's request fields, and other
APIs spell reasoning differently, so any level but `off` is a configuration error there (exit 2).

How the reply is read (pi-ai 1.5.2, `openai-completions`): reasoning arrives as `reasoning` /
`reasoning_details` deltas and becomes a thinking block ahead of the tool call, which is parsed as
usual; this does not depend on the model being declared a reasoning model (the agent declares it
not to be, so that pi-ai's request for `off` is unchanged). The usage line counts the reasoning:
`output` is OpenRouter's `completion_tokens`, which includes it, `reasoning` is its
`reasoning_tokens`, and `cost` is OpenRouter's billed cost when the response carries one, else the
output priced at the model's output rate. A request that is cut off (the decision's fallback, a
request that never started in time) has no usage in its stream, so its tokens are not in the log, though the provider
may still bill them: with reasoning on, check OpenRouter's own figures. The reasoning text is
stored with the decision's conversation, so the agent's file grows faster: by roughly the reasoning's
text on top of the figures below (an estimate: some 25 KB per decision at `high`).

## Exit codes (the launcher's contract)

| Code | Meaning | Launcher |
|---|---|---|
| 0 | The game is finished, or SIGINT / SIGTERM stopped the agent. | Do not restart. |
| 1 | Restartable failure: storage failure (e.g. the SQLite file is locked by another process), an unexpected crash. | Restart with capped backoff, on the same `CONTAINER_AGENT_DB`. |
| 2 | Configuration or authentication error: missing or invalid env, a refused token (401), a disallowed base URL. | Do not restart; report it. |

Transient server trouble (unreachable, 5xx, 503 while the server restarts) never ends the process:
it is retried with capped backoff. Killing and restarting the agent at any point is safe: the
server applies each decision at most once, the restarted agent resumes or skips what it was doing,
and a decision it misses is resolved by the server's deadline (a pass, a $0 bid, accept).

## Storage

Each decision gets its own small durable conversation (that is what keeps the model's context
bounded over a long game). Pi Durable 1.5.2 has no supported way to delete conversations, so the
file grows by roughly 15-20 KB per decision handled by the model: a few MB for a whole game. The
launcher gives every game a fresh data directory, hence a fresh agent file per game; delete it with
the game's directory.

Errors from the model provider are stored in that file as the provider returned them. OpenRouter
does not echo request headers in its errors; a custom endpoint that echoed the `Authorization`
header would put its own key on disk (never the OpenRouter key, which only goes to OpenRouter).

## Live smoke test (spends money; not in CI)

```sh
npm run build -w @container/agent
node packages/agent/scripts/live-smoke.mjs --decisions 30 --budget 0.05
node packages/agent/scripts/live-smoke.mjs --decisions 3 --budget 0.03 --reasoning low
```

One seat is played by the real model against an engine-backed stub server; it prints the
legal-on-first-try rate, fallback rate, latency, tokens (reasoning included) and cost, and stops at
the budget (checked between decisions, so a slow reasoning decision can go a little past it).
`--reasoning <level>` uses that level's output limit and request timeout, and gives the stub the
deadline and bid window the launcher gives a new game at that level (`--deadline-ms`,
`--bid-window-ms` to change them). With reasoning off the stub keeps its own 90 s deadline and
500 ms bid window, so sealed bids fall back at once and the run stays quick.
