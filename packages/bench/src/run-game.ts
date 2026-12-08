// Plays one game of a suite in-process: the real engine behind the stub server (the agent API of
// docs/API.md, per-seat views and tokens, deadlines, sealed rounds), one AgentLoop + Pi Durable
// Brain per agent seat (each with its own SQLite file and its own model), and the scripted seats
// played by the stub itself. Returns the final scores and, per seat, how its decisions went and
// what its model spent.

import { createWriteStream, mkdirSync, mkdtempSync, rmSync, type WriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentLoop,
  Brain,
  createHttpApi,
  createLogger,
  DEFAULT_SETTINGS,
  type DecisionRecord,
  type Logger,
  type ModelConfig,
  REASONING_DEFAULTS,
  scriptedResponder,
  systemPrompt,
} from "@container/agent";
import { autoplayer, StubServer } from "@container/agent/testing";
import { finalScores, type PlayerScore } from "@container/engine";
import { contestantById, type GameSpec, type Suite } from "./suite.js";

/** One seat's decisions, as the agent resolved them. */
export interface SeatDecisions {
  /** Decisions the agent handled (all of them, "direct" included). */
  total: number;
  /** Put to the model (all but "direct": a menu of one option needs no model). */
  asked: number;
  /** Resolved by the model's own pick. */
  byModel: number;
  /** Resolved by the model's pick on its first attempt with no invalid pick before. */
  firstTry: number;
  /** The agent posted the default (the model ran out of time or of attempts). */
  fallback: number;
  /** Resolved meanwhile by someone else (the server's timeout, a replayed tool call). */
  elsewhere: number;
  /** Invalid or rejected picks, summed. */
  invalidPicks: number;
  /** Decision times of the asked decisions (ms), for percentiles. */
  ms: number[];
  /** Option ids the model chose, with the seat and colour stripped (`buy-P`, `produce`...). */
  options: Record<string, number>;
}

export interface SeatUsage {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  /** USD: the provider's billed cost where it reported one, else priced from the suite. */
  cost: number;
}

export interface SeatResult {
  seat: number;
  contestant: string;
  kind: "model" | "faux" | "scripted";
  score: {
    total: number;
    rank: number;
    cash: number;
    island: number;
    leftovers: number;
    loans: number;
    allColors: boolean;
  } | null;
  /** Shared victory counts 1/k for each of k winners. */
  win: number;
  /** Decisions of this seat the server resolved by its deadline (a missed move). */
  serverTimeouts: number;
  decisions: SeatDecisions | null;
  usage: SeatUsage | null;
  /** Warnings and errors the agent logged. */
  warnings: number;
  /** The agent loop's error, if it crashed (its seat was then played by the deadlines). */
  error: string | null;
}

export interface GameResult {
  key: string;
  suite: string;
  table: number;
  seed: number;
  /** Null in a random league (the seats were drawn). */
  rotation: number | null;
  players: number;
  length: string;
  status: "finished" | "timeout" | "error";
  startedAt: string;
  durationMs: number;
  seats: SeatResult[];
  /** Seats from first to last place (finished games). */
  ranking: number[];
  error?: string;
}

export interface RunGameOptions {
  /** Where each agent seat's JSON-lines log goes; none if absent. */
  logDir?: string;
  logLevel?: "debug" | "info" | "warn" | "error";
  /** Keep each agent's SQLite file (its conversations with the model) here; deleted otherwise. */
  keepDbDir?: string;
  /** Aborts the game (Ctrl-C): recorded as "error". */
  signal?: AbortSignal;
  /** Long-poll wait of the agents; shorter keeps tests quick. */
  pollWaitMs?: number;
}

const COLOR = /-(red|yellow|green|blue|white)$/;

function emptyDecisions(): SeatDecisions {
  return {
    total: 0,
    asked: 0,
    byModel: 0,
    firstTry: 0,
    fallback: 0,
    elsewhere: 0,
    invalidPicks: 0,
    ms: [],
    options: {},
  };
}

function tally(d: SeatDecisions, r: DecisionRecord): void {
  d.total++;
  if (r.by === "direct") return;
  d.asked++;
  d.invalidPicks += r.invalid;
  d.ms.push(r.ms);
  if (r.by === "model") {
    d.byModel++;
    if (r.attempts === 1 && r.invalid === 0) d.firstTry++;
    const key = (r.option ?? "?").replace(/-P\d+/, "-P").replace(COLOR, "");
    d.options[key] = (d.options[key] ?? 0) + 1;
  } else if (r.by === "fallback") d.fallback++;
  else d.elsewhere++;
}

/**
 * A logger that tallies the agent's "decision done" records (the loop keeps only its last 1000)
 * and its warnings, and writes everything at `level` to `out`.
 */
function seatLogger(
  name: string,
  secrets: string[],
  level: NonNullable<RunGameOptions["logLevel"]>,
  out: WriteStream | null,
  decisions: SeatDecisions,
  counts: { warnings: number },
): Logger {
  const file = createLogger({
    level,
    name,
    secrets,
    write: (line) => {
      out?.write(line);
    },
  });
  return {
    debug: (m, f) => file.debug(m, f),
    info: (m, f) => {
      if (m === "decision done" && f) tally(decisions, f as unknown as DecisionRecord);
      file.info(m, f);
    },
    warn: (m, f) => {
      counts.warnings++;
      file.warn(m, f);
    },
    error: (m, f) => {
      counts.warnings++;
      file.error(m, f);
    },
  };
}

/** A per-seat seed for the scripted model, distinct across seats and deals. */
const fauxSeed = (seed: number, seat: number): number => (seed * 7919 + seat * 104_729 + 1) >>> 0;

function slimScore(s: PlayerScore): NonNullable<SeatResult["score"]> {
  return {
    total: s.total,
    rank: s.rank,
    cash: s.cash,
    island: s.island.total,
    leftovers: s.leftovers.total,
    loans: s.loans.count,
    allColors: s.island.allColors,
  };
}

interface Seat {
  seat: number;
  loop: AgentLoop;
  brain: Brain;
  decisions: SeatDecisions;
  counts: { warnings: number };
  log: WriteStream | null;
  error: string | null;
}

export async function runGame(
  suite: Suite,
  spec: GameSpec,
  options: RunGameOptions = {},
): Promise<GameResult> {
  const startedAt = new Date();
  const started = performance.now();
  const contestants = spec.seats.map((id) => contestantById(suite, id));
  const agentSeats = contestants.flatMap((c, seat) => (c.kind === "scripted" ? [] : [seat]));
  const stub = new StubServer({
    config: { players: suite.players, length: suite.length, seed: spec.seed },
    agentSeats,
    deadlineMs: suite.deadlineMs,
    bidWindowMs: suite.bidWindowMs,
    autoplay: autoplayer(fauxSeed(spec.seed, 99)),
    autoplayDelayMs: 0,
  });
  const dir = options.keepDbDir ?? mkdtempSync(join(tmpdir(), "container-bench-"));
  if (options.keepDbDir) mkdirSync(dir, { recursive: true });
  if (options.logDir) mkdirSync(options.logDir, { recursive: true });
  const seats: Seat[] = [];
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  options.signal?.addEventListener("abort", stop, { once: true });
  let status: GameResult["status"] = "finished";
  let gameError: string | undefined;
  try {
    await stub.start();
    for (const seat of agentSeats) {
      const c = contestants[seat];
      if (!c || c.kind === "scripted") continue;
      const token = stub.tokens[seat] ?? "";
      const decisions = emptyDecisions();
      const counts = { warnings: 0 };
      const out = options.logDir
        ? createWriteStream(join(options.logDir, `${spec.key}-seat${seat}.log`), { mode: 0o600 })
        : null;
      const secrets = [
        token,
        process.env.OPENROUTER_API_KEY,
        process.env.CONTAINER_AGENT_CUSTOM_API_KEY,
      ].filter((s): s is string => typeof s === "string" && s !== "");
      const log = seatLogger(
        `${c.id}@${seat}`,
        secrets,
        options.logLevel ?? "info",
        out,
        decisions,
        counts,
      );
      const noDeadlineMs =
        c.kind === "model"
          ? REASONING_DEFAULTS[c.reasoning].noDeadlineMs
          : DEFAULT_SETTINGS.noDeadlineMs;
      const loop = new AgentLoop(createHttpApi({ baseUrl: stub.url, token }), log, {
        ...DEFAULT_SETTINGS,
        marginMs: suite.marginMs,
        maxAttempts: suite.maxAttempts,
        noDeadlineMs,
        ...(options.pollWaitMs === undefined ? {} : { pollWaitMs: options.pollWaitMs }),
      });
      const model: ModelConfig =
        c.kind === "model"
          ? {
              kind: "openrouter",
              modelId: c.model,
              baseUrl: c.baseUrl,
              reasoning: c.reasoning,
              maxTokens: c.maxTokens,
              prices: c.prices,
              requestTimeoutMs: c.requestTimeoutMs,
            }
          : { kind: "faux", respond: scriptedResponder(loop, fauxSeed(spec.seed, seat)) };
      const brain = await Brain.open({
        dbPath: join(dir, `${spec.key}-seat${seat}.sqlite`),
        log,
        maxTurns: 3,
        system: () => systemPrompt(loop.scoringCard()),
        onChoose: (d, o, p, s) => loop.choose(d, o, p, s),
        model,
      });
      loop.attach(brain);
      seats.push({ seat, loop, brain, decisions, counts, log: out, error: null });
    }

    const watchdog = setTimeout(() => {
      status = "timeout";
      controller.abort();
    }, suite.maxGameMs);
    try {
      // A crashed loop leaves its seat to the server's deadlines; the others play on to the end.
      await Promise.all(
        seats.map((s) =>
          s.loop.run(controller.signal).catch((error: unknown) => {
            if (!controller.signal.aborted) {
              s.error = error instanceof Error ? error.message : String(error);
            }
            return "stopped" as const;
          }),
        ),
      );
      // With no agent seat at all, or every agent loop crashed, wait for the stub to finish.
      while (stub.state.phase !== "finished" && !controller.signal.aborted) {
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      clearTimeout(watchdog);
    }
    if (stub.state.phase !== "finished" && status === "finished") {
      status = "error";
      gameError = options.signal?.aborted ? "aborted" : "the game did not finish";
    }
  } catch (error) {
    status = "error";
    gameError = error instanceof Error ? error.message : String(error);
  } finally {
    options.signal?.removeEventListener("abort", stop);
    controller.abort();
  }

  const usages = new Map<number, SeatResult["usage"]>();
  for (const s of seats) {
    try {
      const u = await s.brain.usage();
      usages.set(s.seat, { ...u });
    } catch {
      usages.set(s.seat, null);
    }
    await s.brain.close().catch(() => {});
    await new Promise<void>((done) => (s.log ? s.log.end(() => done()) : done()));
  }
  await stub.stop();
  if (!options.keepDbDir) rmSync(dir, { recursive: true, force: true });

  const scores = stub.state.phase === "finished" ? finalScores(stub.state) : null;
  const timeouts = new Map<number, number>();
  for (const r of stub.resolutions.values()) {
    if (r.by === "timeout" && r.choice.kind !== "roundClose") {
      timeouts.set(r.owner, (timeouts.get(r.owner) ?? 0) + 1);
    }
  }
  const winners = scores?.winners ?? [];
  const result: GameResult = {
    key: spec.key,
    suite: suite.name,
    table: spec.table,
    seed: spec.seed,
    rotation: spec.rotation,
    players: suite.players,
    length: suite.length,
    status,
    startedAt: startedAt.toISOString(),
    durationMs: Math.round(performance.now() - started),
    seats: contestants.map((c, seat): SeatResult => {
      const s = seats.find((x) => x.seat === seat);
      const score = scores?.players[seat];
      return {
        seat,
        contestant: c.id,
        kind: c.kind,
        score: score ? slimScore(score) : null,
        win: winners.includes(seat) ? 1 / winners.length : 0,
        serverTimeouts: timeouts.get(seat) ?? 0,
        decisions: s ? s.decisions : null,
        usage: s ? (usages.get(seat) ?? null) : null,
        warnings: s ? s.counts.warnings : 0,
        error: s ? s.error : null,
      };
    }),
    ranking: scores?.ranking ?? [],
  };
  if (gameError !== undefined) result.error = gameError;
  return result;
}
