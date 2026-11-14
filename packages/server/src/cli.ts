// The server process: creates or reopens one game from a game file and serves it over HTTP.
//
//   node packages/server/dist/main.js --game <game.json> --db <file> --port <n>
//        [--static <dir>] [--host <addr>] [--log-level debug|info|warn|error|silent]
//
// game.json (written by the launcher, mode 0600):
//   { "config": { "players": 3, "length": "standard", "seed": <int> },
//     "seats": [ { "seat": 0, "name": "You", "kind": "human", "token": "<random>" }, ... ],
//     "deadlines": { "agentMs": 90000, "humanMs": null } }
//
// A missing database file is created from the game file. An existing one is reopened, and must
// match the game file (config, seed, deadlines, seats and tokens); otherwise the process fails
// loudly before touching the game. The process reads no environment variable (no API key).

import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import { parseArgs } from "node:util";
import type { Clock } from "./clock.js";
import { GameServer } from "./game-server.js";
import { createHandler, listen, stop } from "./http.js";
import { createLogger, type LogLevel, type SecretAwareLogger } from "./log.js";
import type { GameSetup } from "./types.js";

export interface StartOptions {
  gamePath: string;
  dbPath: string;
  port: number;
  host?: string;
  staticDir?: string | null;
  logger?: SecretAwareLogger;
  clock?: Clock;
}

export interface Running {
  port: number;
  http: Server;
  game: GameServer;
  /** Stops HTTP (ending streams and long-polls), then closes the game. Idempotent. */
  close(): Promise<void>;
}

/** Reads and shape-checks a game file. Error messages never quote its contents. */
export function readGameFile(path: string): GameSetup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("cannot read the game file as JSON");
  }
  const o = parsed as Partial<GameSetup> | null;
  if (
    typeof o !== "object" ||
    o === null ||
    typeof o.config !== "object" ||
    o.config === null ||
    !Array.isArray(o.seats) ||
    typeof o.deadlines !== "object" ||
    o.deadlines === null
  ) {
    throw new Error("the game file needs config, seats and deadlines");
  }
  return {
    config: o.config,
    seats: o.seats,
    deadlines: { agentMs: o.deadlines.agentMs, humanMs: o.deadlines.humanMs ?? null },
  };
}

export async function start(options: StartOptions): Promise<Running> {
  const logger = options.logger ?? createLogger({ level: "silent" });
  const setup = readGameFile(options.gamePath);
  for (const seat of setup.seats) {
    if (typeof seat?.token === "string") logger.addSecret(seat.token);
  }
  const runtime = { logger, ...(options.clock ? { clock: options.clock } : {}) };
  const game = existsSync(options.dbPath)
    ? GameServer.open(options.dbPath, { ...runtime, expect: setup })
    : GameServer.create(options.dbPath, setup, runtime);
  let http: Server;
  let port: number;
  try {
    ({ server: http, port } = await listen(
      createHandler({ game: () => game, staticDir: options.staticDir ?? null, logger }),
      { port: options.port, ...(options.host ? { host: options.host } : {}) },
    ));
  } catch (error) {
    game.close();
    throw error;
  }
  logger.info("listening", { host: options.host ?? "127.0.0.1", port });
  let closing: Promise<void> | null = null;
  return {
    port,
    http,
    game,
    close: () => {
      closing ??= stop(http).then(() => game.close());
      return closing;
    },
  };
}

const USAGE =
  "usage: main.js --game <game.json> --db <file> --port <n> [--static <dir>] [--host <addr>] " +
  "[--log-level debug|info|warn|error|silent]";

/** The process entry: parses argv, starts, and stops cleanly on SIGINT / SIGTERM. */
export async function main(argv: readonly string[]): Promise<void> {
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        game: { type: "string" },
        db: { type: "string" },
        port: { type: "string" },
        static: { type: "string" },
        host: { type: "string" },
        "log-level": { type: "string" },
      },
      strict: true,
    }));
  } catch {
    fail(USAGE);
  }
  const level = values["log-level"] ?? "info";
  if (!["debug", "info", "warn", "error", "silent"].includes(level)) fail(USAGE);
  const port = Number(values.port);
  if (!values.game || !values.db || !/^\d{1,5}$/.test(values.port ?? "") || port > 65535) {
    fail(USAGE);
  }
  const logger = createLogger({ level: level as LogLevel });
  let running: Running;
  try {
    running = await start({
      gamePath: values.game,
      dbPath: values.db,
      port,
      staticDir: values.static ?? null,
      logger,
      ...(values.host ? { host: values.host } : {}),
    });
  } catch (error) {
    logger.error("cannot start", { error: error instanceof Error ? error.message : "unknown" });
    process.exit(1);
  }
  const shutdown = (signal: string): void => {
    logger.info("shutting down", { signal });
    running.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}
