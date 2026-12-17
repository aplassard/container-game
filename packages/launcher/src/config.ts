// Command-line parsing, the game file, and the game's data directory.
//
// The data directory holds everything one game needs to be resumed: `game.json` (mode 0600: it
// holds the seed and every seat's token), the server's `game.db`, one `agent-<seat>.db` per Pi
// seat, and the per-process logs. The directory is 0700. Nothing here ever prints the seed or a
// token: error messages name fields, never values.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  BOT_NAMES,
  type BotKind,
  DEFAULT_ROLLOUTS,
  isBotKind,
  MAX_ROLLOUTS,
} from "@container/bots";

import { isModelId } from "./models.js";

export type Opponent = BotKind | "pi";

function isOpponent(value: unknown): value is Opponent {
  return value === "pi" || isBotKind(value);
}

function parseOpponents(raw: string): Opponent[] {
  const list = raw.split(",").map((name) => {
    const id = name.trim().toLowerCase();
    return id === "montecarlo" ? "monte-carlo" : id;
  });
  if (list.length < 2 || list.length > 4 || !list.every(isOpponent)) {
    throw new UsageError(
      "--opponents needs 2 to 4 comma-separated names from trader, appraiser, merchant, monte-carlo, pi",
    );
  }
  return list;
}

function opponentNames(opponents: Opponent[]): string[] {
  return opponents.map((kind, index) => {
    const name = kind === "pi" ? "Pi" : BOT_NAMES[kind];
    const matches = opponents.filter((o) => o === kind);
    return matches.length === 1
      ? name
      : `${name} ${opponents.slice(0, index + 1).filter((o) => o === kind).length}`;
  });
}

export const LENGTHS = ["short", "standard", "extended"] as const;
export type Length = (typeof LENGTHS)[number];

export const DEFAULT_PORT = 4173;
export const DEFAULT_AGENT_DEADLINE_MS = 90_000;
/** The agent's own default safety margin (CONTAINER_AGENT_MARGIN_MS); see packages/agent. */
export const AGENT_DEFAULT_MARGIN_MS = 10_000;
/**
 * Below about this, an agent has no time to think: it answers its fallback (a pass, a $0 bid)
 * every time, and a game of passes never ends.
 */
export const MIN_AGENT_DEADLINE_MS = 2_000;
/** The shortest human deadline and sealed-round bid window (`--human-deadline-ms`, `--bid-window-ms`). */
export const MIN_DEADLINE_MS = 1_000;
export const DEFAULT_AGENT_MAX_RESTARTS = 10;
export const MAX_NAME_LENGTH = 32;

/** The agents' reasoning levels (`--agent-reasoning`, CONTAINER_AGENT_REASONING); see packages/agent. */
export const REASONING_LEVELS = ["off", "low", "medium", "high"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

/**
 * The deadlines each reasoning level wants: the defaults for a new game at that level, and below
 * them the banner warns (when the model plays). Keep in step with packages/agent/src/reasoning.ts:
 * RECOMMENDED_DEADLINES there is the same table, and each level's REASONING_DEFAULTS thinking time
 * is its agent deadline less the agent's 10 s margin; test/config.test.ts checks both, as this
 * package does not depend on the agent at run time. Measured on the default model at
 * `high` with a 180 s deadline and a 150 s bid window: p50 23 s, p95 159 s, max 170 s per decision,
 * and 7 of 177 decisions still fell back; `low` and `medium` are scaled from that, not measured.
 * `off` has no recommendation beyond the usual defaults.
 */
export const REASONING_DEADLINES: Readonly<
  Record<Exclude<ReasoningLevel, "off">, { agentMs: number; bidWindowMs: number }>
> = {
  low: { agentMs: 120_000, bidWindowMs: 90_000 },
  medium: { agentMs: 180_000, bidWindowMs: 150_000 },
  high: { agentMs: 240_000, bidWindowMs: 180_000 },
};

export function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return typeof value === "string" && (REASONING_LEVELS as readonly string[]).includes(value);
}

/** Fixed, port-themed names for the agent seats (seat 1 gets the first). */
export const AGENT_NAMES: readonly string[] = [
  "Captain Crane",
  "Dockside Dora",
  "Tugboat Tess",
  "Quay Quentin",
];

/** Public Pi settings. Credentials live only in the launcher's runtime dependencies. */
export interface PiSeat {
  seat: number;
  model: string;
  reasoning: ReasoningLevel;
  scripted: boolean;
}

export function parsePiSeats(value: unknown, seats: number[]): PiSeat[] {
  if (!Array.isArray(value) || value.length !== seats.length)
    throw new UsageError("Configure each Pi seat.");
  return value.map((raw, i) => {
    if (
      !raw ||
      raw.seat !== seats[i] ||
      !isModelId(raw.model) ||
      !isReasoningLevel(raw.reasoning) ||
      typeof raw.scripted !== "boolean"
    )
      throw new UsageError("Check each Pi model ID (provider/model) and reasoning level.");
    // Explicitly project only public fields, even if the caller supplied extra properties.
    return { seat: raw.seat, model: raw.model, reasoning: raw.reasoning, scripted: raw.scripted };
  });
}

export interface Options {
  help: boolean;
  setup: boolean;
  /** null: start a new game; else the data directory of the game to resume. */
  resume: string | null;
  players: 3 | 4 | 5;
  length: Length;
  /** null: a fresh random seed. */
  seed: number | null;
  /** 0: let the system pick a free port. */
  port: number;
  /** false when --port was given: then a busy port is an error, not a reason to move on. */
  portFallForward: boolean;
  agentDeadlineMs: number;
  humanDeadlineMs: number | null;
  /**
   * How long a sealed delivery round stays open, for every bidder, you included (R-AUC-7); null:
   * the game default (15 s for a local-only lineup, capped by the agent deadline).
   */
  bidWindowMs: number | null;
  /** null: `.container-game/<timestamp>` under the current directory. */
  data: string | null;
  fakeAgents: boolean;
  /** In seat order, excluding the human. Null preserves the legacy all-agent setup. */
  opponents: Opponent[] | null;
  monteCarloRollouts?: number;
  humanName: string;
  open: boolean;
  /** Passed to the agents as CONTAINER_AGENT_MARGIN_MS; null: the agent's default. */
  agentMarginMs: number | null;
  /** Restarts an agent may use within a minute before the launcher gives up on it. */
  agentMaxRestarts: number;
  /** The agents' reasoning level; stored in the game file. */
  agentReasoning: ReasoningLevel;
  piSeats?: PiSeat[];
}

export class UsageError extends Error {
  override readonly name = "UsageError";
}

export const USAGE = `Usage: npm start -- [options]

With no game flags, prints a private link for setting up or resuming games in the browser.
Pass game flags to start directly. --port and --open work in either mode.

  --players <3|4|5>          players including you (default 3, inferred with --opponents)
  --opponents <list>         2-4 seats in order from trader, appraiser, merchant, monte-carlo, pi
                             Repeat names freely. Explicit pi needs OPENROUTER_API_KEY
                             unless --fake-agents is given. Saved for --resume.
  --monte-carlo-rollouts <n> simulations per candidate (1-${MAX_ROLLOUTS}, default ${DEFAULT_ROLLOUTS})
  --length <short|standard|extended>
                             game length (default standard)
  --human-name <name>        your name at the table (default "You")
  --fake-agents              scripted stand-ins instead of the language model (no API key needed;
                             automatic without a key when --opponents is omitted)
  --port <n>                 port to serve on (default ${DEFAULT_PORT}, moving on to the next free
                             one if it is busy; 0 lets the system pick)
  --data <dir>               where the game is stored (default .container-game/<timestamp>)
  --resume <dir>             continue the game stored in <dir>
  --open                     also open the link in your default browser
  --help                     this text

Advanced:
  --seed <int>               deal a specific game (never printed)
  --agent-deadline-ms <n>    time each computer player has per decision (default ${DEFAULT_AGENT_DEADLINE_MS};
                             longer with --agent-reasoning)
  --human-deadline-ms <n>    give yourself a deadline too (default: none)
  --bid-window-ms <n>        how long each sealed round of a delivery auction stays open, for every
                             bidder, you included; it closes then, never earlier (default: the
                             agent deadline, at most 15000 for local bots only, otherwise
                             60000 or longer with --agent-reasoning)
  --agent-margin-ms <n>      how long before its deadline an agent falls back to the default move
                             (default: the agent's own, scaled down for short deadlines)
  --agent-max-restarts <n>   crashes per minute after which an agent is left down (default ${DEFAULT_AGENT_MAX_RESTARTS})
  --agent-reasoning <off|low|medium|high>
                             let the computer players' model reason before it moves (default off).
                             Slower and dearer: about 25 times the cost per decision at high, and
                             tens of seconds per move. Unless given, the agent deadline and the bid
                             window then default to ${seconds(REASONING_DEADLINES.low.agentMs)}/${seconds(REASONING_DEADLINES.low.bidWindowMs)} (low), ${seconds(REASONING_DEADLINES.medium.agentMs)}/${seconds(REASONING_DEADLINES.medium.bidWindowMs)} (medium) or
                             ${seconds(REASONING_DEADLINES.high.agentMs)}/${seconds(REASONING_DEADLINES.high.bidWindowMs)} (high)

Environment: OPENROUTER_API_KEY (the computer players' model key; never printed or logged).
Stop with Ctrl-C; the game can be resumed with --resume.`;

function seconds(ms: number): string {
  return `${ms / 1000} s`;
}

function int(value: string, flag: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`${flag} must be a whole number`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new UsageError(`${flag} must be between ${min} and ${max}`);
  }
  return n;
}

/** Parses the launcher's argv. Throws UsageError (whose message never quotes a seed). */
export function parseOptions(argv: readonly string[]): Options {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        help: { type: "boolean", short: "h" },
        resume: { type: "string" },
        players: { type: "string" },
        opponents: { type: "string" },
        "monte-carlo-rollouts": { type: "string" },
        length: { type: "string" },
        seed: { type: "string" },
        port: { type: "string" },
        "agent-deadline-ms": { type: "string" },
        "human-deadline-ms": { type: "string" },
        "bid-window-ms": { type: "string" },
        data: { type: "string" },
        "fake-agents": { type: "boolean" },
        "human-name": { type: "string" },
        open: { type: "boolean" },
        "agent-margin-ms": { type: "string" },
        "agent-max-restarts": { type: "string" },
        "agent-reasoning": { type: "string" },
      },
    }));
  } catch (error) {
    // parseArgs quotes the offending argument; it may be a mistyped seed, so say less.
    const code = (error as { code?: string }).code;
    throw new UsageError(
      code === "ERR_PARSE_ARGS_UNKNOWN_OPTION"
        ? "unknown option (see --help)"
        : "invalid arguments (see --help)",
    );
  }
  const str = (k: string): string | undefined => {
    const v = values[k];
    return typeof v === "string" ? v : undefined;
  };
  const resume = str("resume") ?? null;
  if (resume !== null) {
    for (const k of [
      "players",
      "opponents",
      "monte-carlo-rollouts",
      "length",
      "seed",
      "agent-deadline-ms",
      "human-deadline-ms",
      "bid-window-ms",
      "data",
      "human-name",
      "agent-reasoning",
    ]) {
      if (values[k] !== undefined) {
        throw new UsageError(`--${k} cannot be combined with --resume: the game already has one`);
      }
    }
    if (resume === "") throw new UsageError("--resume needs a directory");
  }
  const raw = str("opponents");
  const opponents = raw === undefined ? null : parseOpponents(raw);
  const rollouts = str("monte-carlo-rollouts");
  if (rollouts !== undefined && !opponents?.includes("monte-carlo")) {
    throw new UsageError("--monte-carlo-rollouts needs a monte-carlo opponent");
  }
  const playersRaw = str("players") ?? String((opponents?.length ?? 2) + 1);
  if (opponents && Number(playersRaw) !== opponents.length + 1) {
    throw new UsageError("--players must equal the number of --opponents plus you");
  }
  if (!["3", "4", "5"].includes(playersRaw)) throw new UsageError("--players must be 3, 4 or 5");
  const length = str("length") ?? "standard";
  if (!(LENGTHS as readonly string[]).includes(length)) {
    throw new UsageError("--length must be short, standard or extended");
  }
  const seedRaw = str("seed");
  const portRaw = str("port");
  const humanName = (str("human-name") ?? "You").trim();
  if (humanName === "" || humanName.length > MAX_NAME_LENGTH || /\p{Cc}/u.test(humanName)) {
    throw new UsageError(`--human-name must be 1-${MAX_NAME_LENGTH} printable characters`);
  }
  if ((opponents ? opponentNames(opponents) : AGENT_NAMES).includes(humanName)) {
    throw new UsageError("--human-name is already one of the computer players' names");
  }
  const agentReasoning = str("agent-reasoning") ?? "off";
  if (!isReasoningLevel(agentReasoning)) {
    throw new UsageError("--agent-reasoning must be off, low, medium or high");
  }
  const agentDeadlineMs = str("agent-deadline-ms")
    ? int(str("agent-deadline-ms") ?? "", "--agent-deadline-ms", MIN_AGENT_DEADLINE_MS)
    : agentReasoning === "off"
      ? DEFAULT_AGENT_DEADLINE_MS
      : REASONING_DEADLINES[agentReasoning].agentMs;
  const humanRaw = str("human-deadline-ms");
  const windowRaw = str("bid-window-ms");
  const marginRaw = str("agent-margin-ms");
  const data = str("data");
  if (data === "") throw new UsageError("--data needs a directory");
  return {
    help: values.help === true,
    setup: Object.keys(values).every((key) => key === "open" || key === "port"),
    resume,
    players: Number(playersRaw) as 3 | 4 | 5,
    length: length as Length,
    seed: seedRaw === undefined ? null : int(seedRaw, "--seed", 0),
    port: portRaw === undefined ? DEFAULT_PORT : int(portRaw, "--port", 0, 65_535),
    portFallForward: portRaw === undefined,
    agentDeadlineMs,
    humanDeadlineMs:
      humanRaw === undefined ? null : int(humanRaw, "--human-deadline-ms", MIN_DEADLINE_MS),
    bidWindowMs:
      windowRaw === undefined ? null : int(windowRaw, "--bid-window-ms", MIN_DEADLINE_MS),
    data: data ?? null,
    fakeAgents: values["fake-agents"] === true,
    opponents,
    ...(opponents?.includes("monte-carlo")
      ? {
          monteCarloRollouts:
            rollouts === undefined
              ? DEFAULT_ROLLOUTS
              : int(rollouts, "--monte-carlo-rollouts", 1, MAX_ROLLOUTS),
        }
      : {}),
    humanName,
    open: values.open === true,
    agentMarginMs: marginRaw === undefined ? null : int(marginRaw, "--agent-margin-ms", 0),
    agentMaxRestarts:
      str("agent-max-restarts") === undefined
        ? DEFAULT_AGENT_MAX_RESTARTS
        : int(str("agent-max-restarts") ?? "", "--agent-max-restarts", 0, 1_000_000),
    agentReasoning,
  };
}

/**
 * The safety margin to give the agents for a deadline. An agent answers with its fallback once
 * less than its margin is left, so a margin at or above the deadline would make every agent pass
 * at once (and a game of passes never ends). Explicit nonsense is refused; the agent's default is
 * scaled down for short deadlines.
 */
export function agentMargin(
  deadlineMs: number,
  requested: number | null,
): { marginMs: number | null; adjusted: boolean } {
  if (requested !== null) {
    if (requested >= deadlineMs) {
      throw new UsageError(
        "--agent-margin-ms must be smaller than the agent deadline, or every agent move is a pass",
      );
    }
    return { marginMs: requested, adjusted: false };
  }
  if (deadlineMs >= 2 * AGENT_DEFAULT_MARGIN_MS) return { marginMs: null, adjusted: false };
  return { marginMs: Math.floor(deadlineMs / 4), adjusted: true };
}

export interface SeatEntry {
  seat: number;
  name: string;
  kind: "human" | "agent";
  token: string;
}

/** The game file the server reads (docs/API.md). */
export interface GameFile {
  config: { players: 3 | 4 | 5; length: Length; seed: number };
  seats: SeatEntry[];
  /** `bidWindowMs` is missing in game files written before it existed: then the default. */
  deadlines: { agentMs: number; humanMs: number | null; bidWindowMs?: number };
  /**
   * The launcher's settings for the agent processes, kept for --resume (the server ignores them).
   * Missing in game files written before it existed: reasoning off.
   */
  agents?: {
    reasoning: ReasoningLevel;
    opponents?: Opponent[];
    piSeats?: PiSeat[];
    monteCarloRollouts?: number;
  };
}

/** The bid window when none is given: min(60 s, the agent deadline), as the server's default. */
export function defaultBidWindowMs(agentMs: number): number {
  return Math.min(60_000, agentMs);
}

/**
 * The bid window a new game gets when none is given: the server's default with reasoning off, else
 * the level's, never longer than the agent deadline.
 */
export function newGameBidWindowMs(agentMs: number, reasoning: ReasoningLevel): number {
  if (reasoning === "off") return defaultBidWindowMs(agentMs);
  return Math.min(REASONING_DEADLINES[reasoning].bidWindowMs, agentMs);
}

/** The game's agent reasoning level (off for game files written before it existed). */
export function gameReasoning(game: GameFile): ReasoningLevel {
  return game.agents?.reasoning ?? "off";
}

/**
 * Warnings for deadlines shorter than the game's reasoning level wants (none with reasoning off):
 * the agents would fall back to a pass or a $0 bid more often, still paying for the reasoning.
 */
export function reasoningWarnings(game: GameFile): string[] {
  const level = gameReasoning(game);
  if (level === "off") return [];
  const want = REASONING_DEADLINES[level];
  const out: string[] = [];
  if (game.deadlines.agentMs < want.agentMs) {
    out.push(
      `the agent deadline (${seconds(game.deadlines.agentMs)}) is short for reasoning ${level}; ${seconds(want.agentMs)} or more is recommended`,
    );
  }
  const window = game.deadlines.bidWindowMs ?? defaultBidWindowMs(game.deadlines.agentMs);
  if (window < want.bidWindowMs) {
    out.push(
      `the bid window (${seconds(window)}) is short for reasoning ${level}; ${seconds(want.bidWindowMs)} or more is recommended`,
    );
  }
  return out;
}

/** The shortest time an agent gets for a decision: its deadline, or a sealed round's window. */
export function shortestAgentTimeMs(deadlines: GameFile["deadlines"]): number {
  return Math.min(
    deadlines.agentMs,
    deadlines.bidWindowMs ?? defaultBidWindowMs(deadlines.agentMs),
  );
}

export type RandomBytes = (n: number) => Buffer;

/** A random seed: 48 bits, a safe integer. */
export function randomSeed(random: RandomBytes = randomBytes): number {
  return random(6).readUIntBE(0, 6);
}

/** A fresh game: the human in seat 0, agents in the rest, 32-byte random hex tokens. */
export function createGameFile(options: Options, random: RandomBytes = randomBytes): GameFile {
  const tokens = new Set<string>();
  const seats: SeatEntry[] = [];
  const { opponents } = options;
  const names = opponents ? opponentNames(opponents) : AGENT_NAMES;
  const localOnly = opponents && !opponents.includes("pi");
  for (let seat = 0; seat < options.players; seat++) {
    let token = random(32).toString("hex");
    while (tokens.has(token)) token = random(32).toString("hex");
    tokens.add(token);
    seats.push(
      seat === 0
        ? { seat, name: options.humanName, kind: "human", token }
        : { seat, name: names[seat - 1] ?? `Agent ${seat}`, kind: "agent", token },
    );
  }
  return {
    config: {
      players: options.players,
      length: options.length,
      seed: options.seed ?? randomSeed(random),
    },
    seats,
    deadlines: {
      agentMs: options.agentDeadlineMs,
      humanMs: options.humanDeadlineMs,
      bidWindowMs:
        options.bidWindowMs ??
        (localOnly
          ? Math.min(15000, options.agentDeadlineMs)
          : newGameBidWindowMs(options.agentDeadlineMs, options.agentReasoning)),
    },
    agents: {
      reasoning: options.agentReasoning,
      ...(options.piSeats ? { piSeats: options.piSeats } : {}),
      ...(opponents ? { opponents } : {}),
      ...(options.monteCarloRollouts !== undefined
        ? { monteCarloRollouts: options.monteCarloRollouts }
        : {}),
    },
  };
}

export const GAME_FILE = "game.json";
export const GAME_DB = "game.db";
export const agentDbName = (seat: number): string => `agent-${seat}.db`;

/** `.container-game/<UTC timestamp>` under `cwd`, made unique with a suffix if needed. */
export function defaultDataDir(cwd: string, now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/:/g, "-");
  const base = join(cwd, ".container-game", stamp);
  let dir = base;
  for (let i = 2; existsSync(dir); i++) dir = `${base}-${i}`;
  return dir;
}

/**
 * Creates the data directory (0700) and writes the game file (0600, created exclusively, never
 * overwriting). Refuses a directory that already has files in it.
 */
export function writeNewGame(dir: string, game: GameFile): string {
  const path = resolve(dir);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (readdirSync(path).length > 0) {
    throw new UsageError(
      `${path} is not empty; pick another --data directory, or --resume to continue its game`,
    );
  }
  chmodSync(path, 0o700);
  const fd = openSync(
    join(path, GAME_FILE),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  );
  try {
    writeSync(fd, `${JSON.stringify(game, null, 2)}\n`);
  } finally {
    closeSync(fd);
  }
  return path;
}

/** Reads a game file back and checks its shape; messages name fields, never values. */
export function parseGameFile(text: string): GameFile {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    throw new UsageError("the game file is not valid JSON");
  }
  const g = o as Partial<GameFile> | null;
  const bad = (what: string): never => {
    throw new UsageError(`the game file has an invalid ${what}`);
  };
  if (typeof g !== "object" || g === null) return bad("structure");
  const c = g.config;
  if (typeof c !== "object" || c === null) return bad("config");
  if (![3, 4, 5].includes(c.players)) bad("config.players");
  if (!(LENGTHS as readonly string[]).includes(c.length)) bad("config.length");
  if (!Number.isSafeInteger(c.seed)) bad("config.seed");
  const d = g.deadlines;
  if (typeof d !== "object" || d === null) return bad("deadlines");
  if (!Number.isSafeInteger(d.agentMs) || d.agentMs < 1) bad("deadlines.agentMs");
  // Launcher builds before 2026-11-16 allowed agent deadlines from 1 s. The deadlines are stored
  // with the game (the server refuses a game file that differs), so they cannot be raised on
  // resume; such a game is refused, saying why, rather than played under a deadline this build
  // does not support (the idle-seat threshold of R-RULE-37 assumes at least 2 s).
  if (d.agentMs < MIN_AGENT_DEADLINE_MS) {
    throw new UsageError(
      `the game file's agent deadline (deadlines.agentMs) is below this build's minimum of ${MIN_AGENT_DEADLINE_MS} ms: an earlier build made it, and it cannot be resumed; start a new game`,
    );
  }
  if (d.humanMs !== null && (!Number.isSafeInteger(d.humanMs) || d.humanMs < MIN_DEADLINE_MS)) {
    bad("deadlines.humanMs");
  }
  if (
    d.bidWindowMs !== undefined &&
    (!Number.isSafeInteger(d.bidWindowMs) || d.bidWindowMs < MIN_DEADLINE_MS)
  ) {
    bad("deadlines.bidWindowMs");
  }
  if (g.agents !== undefined) {
    if (typeof g.agents !== "object" || g.agents === null) bad("agents");
    if (!isReasoningLevel(g.agents?.reasoning)) bad("agents.reasoning");
    const opponents = g.agents?.opponents;
    if (
      opponents !== undefined &&
      (!Array.isArray(opponents) ||
        opponents.length !== c.players - 1 ||
        !opponents.every(isOpponent))
    )
      bad("agents.opponents");
    if (g.agents.piSeats !== undefined) {
      if (!opponents) return bad("agents.piSeats");
      g.agents.piSeats = parsePiSeats(
        g.agents.piSeats,
        opponents.flatMap((kind, i) => (kind === "pi" ? [i + 1] : [])),
      );
    }
    const rolls = g.agents?.monteCarloRollouts;
    if (
      rolls !== undefined &&
      (!opponents?.includes("monte-carlo") ||
        !Number.isInteger(rolls) ||
        rolls < 1 ||
        rolls > MAX_ROLLOUTS)
    )
      bad("agents.monteCarloRollouts");
  }
  if (!Array.isArray(g.seats) || g.seats.length !== c.players) return bad("seats");
  const tokens = new Set<string>();
  g.seats.forEach((s, i) => {
    if (
      typeof s !== "object" ||
      s === null ||
      s.seat !== i ||
      typeof s.name !== "string" ||
      s.kind !== (i === 0 ? "human" : "agent") ||
      typeof s.token !== "string" ||
      s.token.length < 16 ||
      tokens.has(s.token)
    ) {
      bad(`seats[${i}]`);
    }
    tokens.add(s.token);
  });
  return g as GameFile;
}

/** Opens a stored game for --resume: the directory, its game file and its database must exist. */
export function loadGame(dir: string): { dir: string; game: GameFile } {
  const path = resolve(dir);
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch {
    throw new UsageError(`cannot resume: ${path} does not exist`);
  }
  if (!st.isDirectory()) throw new UsageError(`cannot resume: ${path} is not a directory`);
  let text: string;
  try {
    text = readFileSync(join(path, GAME_FILE), "utf8");
  } catch {
    throw new UsageError(`cannot resume: ${path} has no readable ${GAME_FILE}`);
  }
  let game: GameFile;
  try {
    game = parseGameFile(text);
  } catch (error) {
    throw new UsageError(`cannot resume: ${(error as Error).message}`);
  }
  if (!existsSync(join(path, GAME_DB))) {
    throw new UsageError(`cannot resume: ${path} has no ${GAME_DB} (the game never started)`);
  }
  chmodSync(path, 0o700);
  chmodSync(join(path, GAME_FILE), 0o600);
  return { dir: path, game };
}
