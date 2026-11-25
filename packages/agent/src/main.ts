#!/usr/bin/env node
// One agent process: `node packages/agent/dist/main.js [--faux] [--model id] [--base-url url]
// [--allow-custom-base-url] [--reasoning off|low|medium|high] [--max-tokens n] [--margin-ms n]
// [--log-level debug|info|warn|error]`. Reads its env (see
// config.ts and README.md), opens its own Pi Durable SQLite file and plays until the game is
// finished.
//
// Exit codes (the launcher's restart contract):
//   0  the game is finished, or SIGINT / SIGTERM stopped the agent: do not restart;
//   1  a restartable failure (storage failure, an unexpected crash): restart with backoff, on the
//      same CONTAINER_AGENT_DB; the restarted process resumes or skips its decisions;
//   2  configuration or authentication error (bad env, refused token): do not restart.
// Transient server trouble (unreachable, 5xx, 503 while restarting) never exits: it is retried.
//
// Every line on stderr goes through the redacting logger, including crashes, so the player token
// and the API keys never appear in the output.

import { AgentLoop, type DiePoint } from "./agent.js";
import { createHttpApi, FatalApiError } from "./api.js";
import { ConfigError, DEFAULT_PRICES, loadConfig } from "./config.js";
import { Brain } from "./durable.js";
import { scriptedResponder } from "./faux.js";
import { createLogger, type Logger, parseLevel } from "./log.js";
import { systemPrompt } from "./prompt.js";
import { MIN_REASONING_MAX_TOKENS } from "./reasoning.js";

const secrets = [
  process.env.CONTAINER_PLAYER_TOKEN ?? "",
  process.env.OPENROUTER_API_KEY ?? "",
  process.env.CONTAINER_AGENT_CUSTOM_API_KEY ?? "",
];
const log: Logger = createLogger({
  level: parseLevel(process.env.CONTAINER_AGENT_LOG_LEVEL),
  name: process.env.CONTAINER_AGENT_NAME ?? "agent",
  secrets,
});

process.on("uncaughtException", (error) => {
  log.error("uncaught exception", { error });
  process.exit(1);
});
process.on("unhandledRejection", (error) => {
  log.error("unhandled rejection", { error });
  process.exit(1);
});

function dieHook(dieAt: { point: DiePoint; n: number } | null): (point: DiePoint) => void {
  if (!dieAt) return () => {};
  let hits = 0;
  return (point) => {
    if (point !== dieAt.point) return;
    hits += 1;
    if (hits === dieAt.n) {
      log.warn("test hook: dying", { point, hit: hits });
      process.kill(process.pid, "SIGKILL");
    }
  };
}

async function main(): Promise<number> {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(process.env, process.argv.slice(2));
  } catch (error) {
    if (error instanceof ConfigError) {
      log.error("configuration error", { error });
      return 2;
    }
    throw error;
  }
  const logger = createLogger({ level: config.logLevel, name: config.name, secrets });
  const api = createHttpApi({ baseUrl: config.serverUrl, token: config.token });
  const die = dieHook(config.dieAt);
  const loop = new AgentLoop(api, logger, config.settings, die);
  const brain = await Brain.open({
    dbPath: config.dbPath,
    log: logger,
    maxTurns: 3,
    system: () => systemPrompt(loop.scoringCard()),
    onChoose: (decision, option, params, signal) => loop.choose(decision, option, params, signal),
    model: config.faux
      ? { kind: "faux", respond: scriptedResponder(loop, config.fauxSeed, logger, die) }
      : {
          kind: "openrouter",
          modelId: config.modelId,
          baseUrl: config.baseUrl,
          reasoning: config.reasoning,
          maxTokens: config.maxTokens,
          prices: DEFAULT_PRICES,
          requestTimeoutMs: config.requestTimeoutMs,
        },
  });
  loop.attach(brain);
  const controller = new AbortController();
  let code = 0;
  const stop = (reason: string): void => {
    logger.info("stopping", { reason });
    controller.abort(new Error(reason));
  };
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
  void brain.ended().then((end) => {
    if (end === "failed" && !controller.signal.aborted) {
      logger.error("durable storage failed");
      code = 1;
      stop("storage failure");
    }
  });
  logger.info("agent started", {
    model: config.faux ? "faux" : config.modelId,
    // The scripted model does not reason: the level only matters with a real model.
    reasoning: config.faux ? "off (faux)" : config.reasoning,
    ...(config.faux
      ? {}
      : { maxTokens: config.maxTokens, requestTimeoutMs: config.requestTimeoutMs }),
  });
  if (!config.faux && config.reasoning !== "off" && config.maxTokens < MIN_REASONING_MAX_TOKENS) {
    logger.warn("the output limit leaves little room for reasoning; replies may be cut off", {
      reasoning: config.reasoning,
      maxTokens: config.maxTokens,
    });
  }
  try {
    const result = await loop.run(controller.signal);
    logger.info("agent exiting", { result });
  } catch (error) {
    if (error instanceof FatalApiError) {
      logger.error("fatal server error", { error });
      code = 2;
    } else {
      logger.error("agent crashed", { error });
      code = 1;
    }
  }
  try {
    const usage = await brain.usage();
    logger.info("usage", { ...usage });
  } catch {
    // reporting only
  }
  try {
    await brain.close();
  } catch (error) {
    logger.warn("close failed", { error });
  }
  return code;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    log.error("agent failed to start", { error });
    process.exit(1);
  },
);
