#!/usr/bin/env node
// One agent process: `node packages/agent/dist/main.js [--faux] [--model id] [--base-url url]
// [--margin-ms n] [--log-level debug|info|warn|error]`. Reads its env (see config.ts), opens its
// own Pi Durable SQLite file and plays until the game is finished (exit 0). SIGINT/SIGTERM stop it
// cleanly (exit 0); a refused token or bad config exits 2; transient server trouble never exits.

import { AgentLoop, type DiePoint } from "./agent.js";
import { createHttpApi, FatalApiError } from "./api.js";
import { ConfigError, DEFAULT_PRICES, loadConfig } from "./config.js";
import { Brain } from "./durable.js";
import { scriptedResponder } from "./faux.js";
import { createLogger, type Logger } from "./log.js";
import { systemPrompt } from "./prompt.js";

function dieHook(
  dieAt: { point: DiePoint; n: number } | null,
  log: Logger,
): (point: DiePoint) => void {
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
      process.stderr.write(`${JSON.stringify({ level: "error", msg: error.message })}\n`);
      return 2;
    }
    throw error;
  }
  const secrets = [config.token, process.env.OPENROUTER_API_KEY ?? ""];
  const log = createLogger({ level: config.logLevel, name: config.name, secrets });
  const api = createHttpApi({ baseUrl: config.serverUrl, token: config.token });
  const loop = new AgentLoop(api, log, config.settings, dieHook(config.dieAt, log));
  const brain = await Brain.open({
    dbPath: config.dbPath,
    log,
    maxTurns: 3,
    system: () => systemPrompt(loop.scoringCard()),
    onChoose: (decision, option, params, signal) => loop.choose(decision, option, params, signal),
    model: config.faux
      ? { kind: "faux", respond: scriptedResponder(loop, config.fauxSeed) }
      : {
          kind: "openrouter",
          modelId: config.modelId,
          baseUrl: config.baseUrl,
          maxTokens: config.maxTokens,
          prices: DEFAULT_PRICES,
          requestTimeoutMs: config.requestTimeoutMs,
        },
  });
  loop.attach(brain);
  const controller = new AbortController();
  const stop = (signal: string): void => {
    log.info("stopping", { signal });
    controller.abort(new Error(signal));
  };
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
  log.info("agent started", { model: config.faux ? "faux" : config.modelId });
  brain.resume();
  let code = 0;
  try {
    const result = await loop.run(controller.signal);
    log.info("agent exiting", { result });
  } catch (error) {
    if (error instanceof FatalApiError) {
      log.error("fatal server error", { error });
      code = 2;
    } else {
      log.error("agent crashed", { error });
      code = 1;
    }
  }
  try {
    const usage = await brain.usage();
    log.info("usage", { ...usage });
  } catch {
    // reporting only
  }
  await brain.close();
  return code;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(
      `${JSON.stringify({ level: "error", msg: "agent failed to start", error: error instanceof Error ? error.message : "unknown" })}\n`,
    );
    process.exit(1);
  },
);
