# @container/agent

One LLM player of Container, as its own OS process. It talks only to the game server (docs/API.md)
with its own seat token, keeps its model work in its own Pi Durable SQLite file, and plays until the
game is finished.

```sh
node packages/agent/dist/main.js [--faux] [--model <id>] [--base-url <url>] [--allow-custom-base-url] \
  [--margin-ms <n>] [--max-attempts <n>] [--log-level debug|info|warn|error]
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
| `CONTAINER_AGENT_MARGIN_MS` | Submit the decision's default this long before its deadline (default 10000). |
| `CONTAINER_AGENT_LOG_LEVEL` | `debug`, `info` (default), `warn`, `error`. Logs are JSON lines on stderr. |

Deadlines are server times: the agent reads the server's clock from the `Date` header of
`/api/state` and counts on its local monotonic clock, so clock skew between the machines does not
matter.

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
```

One seat is played by the real model against an engine-backed stub server; it prints the
legal-on-first-try rate, fallback rate, latency and cost, and stops at the budget.
