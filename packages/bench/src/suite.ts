// A benchmark suite: the contestants, the tables they sit at, the seeds (deals) and the timing.
// Read from a JSON file and checked here; anything wrong is a SuiteError naming the field.
//
// Contestant kinds:
//   model    — a language model through the real agent (prompt, options menu, `choose` tool,
//              fallback before the deadline), on OpenRouter or an opt-in OpenAI-compatible endpoint
//   faux     — the agent with its scripted "model" (policy.ts): the same code path as `model`, no
//              network, no cost. For dry runs of a suite and for the tests.
//   scripted — a seat the stub server plays in-process with the scripted policy: a free baseline
//              opponent that answers at once.

import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_PRICES,
  DEFAULT_SETTINGS,
  isReasoningLevel,
  REASONING_DEFAULTS,
  REASONING_LEVELS,
  RECOMMENDED_DEADLINES,
  type ReasoningLevel,
  Rng,
} from "@container/agent";
import { GAME_LENGTHS, type GameLength, type PlayerCount } from "@container/engine";

export class SuiteError extends Error {
  override readonly name = "SuiteError";
}

export interface Prices {
  /** USD per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
}

export type Contestant =
  | {
      id: string;
      kind: "model";
      model: string;
      baseUrl: string;
      reasoning: ReasoningLevel;
      maxTokens: number;
      requestTimeoutMs: number;
      /** Only used when the provider's response carries no billed cost. */
      prices: Prices;
    }
  | { id: string; kind: "faux" }
  | { id: string; kind: "scripted" };

export interface Suite {
  name: string;
  players: PlayerCount;
  length: GameLength;
  contestants: Contestant[];
  /**
   * The tables to draw from: one contestant id per seat. In a fixed schedule each is played as
   * written (and rotated); in a random league each game picks one and seats it.
   */
  tables: string[][];
  /** Fixed schedule: the deals, every table played on each. Empty in a random league. */
  seeds: number[];
  /** Fixed schedule: play every cyclic rotation of each table on each deal. */
  rotate: boolean;
  /**
   * Random league: this many games, each on a fresh random deal, the tables and seats drawn to
   * keep appearances, pairings and seats even. Null for a fixed schedule.
   */
  games: number | null;
  /**
   * Random league: the seed the whole draw (tables, seats, deals) comes from, so that a run can be
   * resumed, extended and replayed. Null until a run picks one at random (and stores it with the
   * results), unless the suite gives one.
   */
  scheduleSeed: number | null;
  /**
   * Contestants taken out of the running: the games they finished still count, and no game not
   * yet finished seats them. May change between runs into the same results.
   */
  withdrawn: string[];
  /** Time an agent seat has per decision. */
  deadlineMs: number;
  /** How long each sealed delivery round stays open (for every bidder). */
  bidWindowMs: number;
  /** An agent submits the decision's default this long before its deadline. */
  marginMs: number;
  /** Model runs per decision before the agent falls back. */
  maxAttempts: number;
  /** A game still running after this long is stopped and recorded as unfinished. */
  maxGameMs: number;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
/** The agent needs some time inside a deadline beyond its fallback margin. */
const MIN_THINK_MS = 500;

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function int(v: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) {
    throw new SuiteError(`${field} must be an integer from ${min} to ${max}`);
  }
  return v;
}

function str(v: unknown, field: string): string {
  if (typeof v !== "string" || v.trim() === "") throw new SuiteError(`${field} must be a string`);
  return v;
}

function only(o: Json, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(o)) {
    if (!allowed.includes(key)) throw new SuiteError(`${where}: unknown field "${key}"`);
  }
}

function prices(v: unknown, field: string, model: string): Prices {
  if (v === undefined) {
    // Known only for the agent's default model; otherwise the provider's billed cost is used, and
    // a response without one is counted as free (the report says where cost is unknown).
    return model === DEFAULT_MODEL ? { ...DEFAULT_PRICES } : { input: 0, output: 0, cacheRead: 0 };
  }
  if (!isObject(v)) throw new SuiteError(`${field} must be an object`);
  only(v, ["input", "output", "cacheRead"], field);
  const n = (x: unknown, f: string): number => {
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0) {
      throw new SuiteError(`${f} must be a non-negative number (USD per million tokens)`);
    }
    return x;
  };
  return {
    input: n(v.input, `${field}.input`),
    output: n(v.output, `${field}.output`),
    cacheRead: v.cacheRead === undefined ? 0 : n(v.cacheRead, `${field}.cacheRead`),
  };
}

function contestant(v: unknown, i: number): Contestant {
  const where = `contestants[${i}]`;
  if (!isObject(v)) throw new SuiteError(`${where} must be an object`);
  const id = str(v.id, `${where}.id`);
  if (!ID.test(id)) {
    throw new SuiteError(`${where}.id must be 1-48 letters, digits, ".", "_" or "-"`);
  }
  const kind = v.kind ?? "model";
  if (kind === "faux" || kind === "scripted") {
    only(v, ["id", "kind"], where);
    return { id, kind };
  }
  if (kind !== "model") throw new SuiteError(`${where}.kind must be model, faux or scripted`);
  only(
    v,
    ["id", "kind", "model", "baseUrl", "reasoning", "maxTokens", "requestTimeoutMs", "prices"],
    where,
  );
  const model = str(v.model, `${where}.model`);
  const reasoning = v.reasoning ?? "off";
  if (!isReasoningLevel(reasoning)) {
    throw new SuiteError(`${where}.reasoning must be one of ${REASONING_LEVELS.join(", ")}`);
  }
  const baseUrl = v.baseUrl === undefined ? DEFAULT_BASE_URL : str(v.baseUrl, `${where}.baseUrl`);
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new SuiteError(`${where}.baseUrl is not a URL`);
  }
  const openRouter = url.protocol === "https:" && url.hostname === "openrouter.ai";
  if (!openRouter && reasoning !== "off") {
    // The agent sends reasoning only as OpenRouter's own request field.
    throw new SuiteError(`${where}: reasoning levels other than off need OpenRouter`);
  }
  const defaults = REASONING_DEFAULTS[reasoning];
  return {
    id,
    kind: "model",
    model,
    baseUrl,
    reasoning,
    maxTokens:
      v.maxTokens === undefined
        ? defaults.maxTokens
        : int(v.maxTokens, `${where}.maxTokens`, 16, 1_000_000),
    requestTimeoutMs:
      v.requestTimeoutMs === undefined
        ? defaults.requestTimeoutMs
        : int(v.requestTimeoutMs, `${where}.requestTimeoutMs`, 1_000),
    prices: prices(v.prices, `${where}.prices`, model),
  };
}

function seeds(v: unknown): number[] {
  if (Array.isArray(v)) {
    if (v.length === 0) throw new SuiteError("seeds must not be empty");
    const out = v.map((s, i) => int(s, `seeds[${i}]`, 0, 2 ** 31 - 1));
    if (new Set(out).size !== out.length) throw new SuiteError("seeds must be distinct");
    return out;
  }
  if (isObject(v)) {
    only(v, ["count", "start"], "seeds");
    const count = int(v.count, "seeds.count", 1, 100_000);
    const start = v.start === undefined ? 1 : int(v.start, "seeds.start", 0, 2 ** 31 - 1 - count);
    return Array.from({ length: count }, (_, i) => start + i);
  }
  throw new SuiteError('seeds must be a list of integers or { "count": n, "start": s }');
}

/** All k-element combinations of `items`, in order. */
export function combinations<T>(items: readonly T[], k: number): T[][] {
  if (k === 0) return [[]];
  const out: T[][] = [];
  items.forEach((first, i) => {
    for (const rest of combinations(items.slice(i + 1), k - 1)) out.push([first, ...rest]);
  });
  return out;
}

function tables(v: unknown, players: number, contestants: readonly Contestant[]): string[][] {
  const ids = contestants.map((c) => c.id);
  if (Array.isArray(v)) {
    if (v.length === 0) throw new SuiteError("tables must not be empty");
    return v.map((t, i) => {
      if (!Array.isArray(t) || t.length !== players) {
        throw new SuiteError(`tables[${i}] must list ${players} contestant ids, one per seat`);
      }
      return t.map((id, s) => {
        if (typeof id !== "string" || !ids.includes(id)) {
          throw new SuiteError(`tables[${i}][${s}] is not a contestant id`);
        }
        return id;
      });
    });
  }
  if (isObject(v) && "gauntlet" in v) {
    // Each other contestant alone against a full table of one fixed opponent.
    only(v, ["gauntlet"], "tables");
    const opponent = v.gauntlet;
    if (typeof opponent !== "string" || !ids.includes(opponent)) {
      throw new SuiteError("tables.gauntlet must be a contestant id");
    }
    const challengers = ids.filter((id) => id !== opponent);
    if (challengers.length === 0) throw new SuiteError("tables.gauntlet needs another contestant");
    return challengers.map((id) => [id, ...Array<string>(players - 1).fill(opponent)]);
  }
  if (isObject(v) && "roundRobin" in v) {
    // Every set of `players` distinct contestants (optionally leaving some out, e.g. a baseline).
    only(v, ["roundRobin", "exclude"], "tables");
    if (v.roundRobin !== true) throw new SuiteError("tables.roundRobin must be true");
    const exclude = v.exclude ?? [];
    if (!Array.isArray(exclude) || exclude.some((x) => typeof x !== "string" || !ids.includes(x))) {
      throw new SuiteError("tables.exclude must list contestant ids");
    }
    const pool = ids.filter((id) => !exclude.includes(id));
    if (pool.length < players) {
      throw new SuiteError(`tables.roundRobin needs at least ${players} contestants`);
    }
    return combinations(pool, players);
  }
  throw new SuiteError(
    'tables must be a list of seatings, { "gauntlet": "<id>" } or { "roundRobin": true }',
  );
}

/** The slowest reasoning level among the model contestants (it sets the default timing). */
function slowestLevel(contestants: readonly Contestant[]): ReasoningLevel {
  let best: ReasoningLevel = "off";
  for (const c of contestants) {
    if (
      c.kind === "model" &&
      REASONING_LEVELS.indexOf(c.reasoning) > REASONING_LEVELS.indexOf(best)
    )
      best = c.reasoning;
  }
  return best;
}

export function parseSuite(raw: unknown): Suite {
  if (!isObject(raw)) throw new SuiteError("the suite must be a JSON object");
  only(
    raw,
    [
      "$comment",
      "name",
      "players",
      "length",
      "contestants",
      "tables",
      "seeds",
      "rotate",
      "games",
      "scheduleSeed",
      "withdrawn",
      "deadlineMs",
      "bidWindowMs",
      "marginMs",
      "maxAttempts",
      "maxGameMinutes",
    ],
    "suite",
  );
  const name = raw.name === undefined ? "suite" : str(raw.name, "name");
  const players = int(raw.players ?? 4, "players", 3, 5) as PlayerCount;
  const length = raw.length ?? "short";
  if (typeof length !== "string" || !(GAME_LENGTHS as readonly string[]).includes(length)) {
    throw new SuiteError(`length must be one of ${GAME_LENGTHS.join(", ")}`);
  }
  if (!Array.isArray(raw.contestants) || raw.contestants.length === 0) {
    throw new SuiteError("contestants must be a non-empty list");
  }
  const contestants = raw.contestants.map(contestant);
  const dup = contestants.find((c, i) => contestants.findIndex((d) => d.id === c.id) !== i);
  if (dup) throw new SuiteError(`contestant id "${dup.id}" is used twice`);
  const level = slowestLevel(contestants);
  const recommended = level === "off" ? undefined : RECOMMENDED_DEADLINES[level];
  const marginMs = int(raw.marginMs ?? DEFAULT_SETTINGS.marginMs, "marginMs", 0);
  const deadlineMs = int(raw.deadlineMs ?? recommended?.agentMs ?? 90_000, "deadlineMs", 1_000);
  const bidWindowMs = int(
    raw.bidWindowMs ?? Math.min(deadlineMs, recommended?.bidWindowMs ?? 30_000),
    "bidWindowMs",
    500,
  );
  for (const [field, ms] of [
    ["deadlineMs", deadlineMs],
    ["bidWindowMs", bidWindowMs],
  ] as const) {
    if (ms < marginMs + MIN_THINK_MS) {
      throw new SuiteError(
        `${field} (${ms}) must exceed marginMs (${marginMs}) by at least ${MIN_THINK_MS}: an agent falls back marginMs before it`,
      );
    }
  }
  const random = raw.games !== undefined;
  if (random && (raw.seeds !== undefined || raw.rotate !== undefined)) {
    throw new SuiteError(
      "games (a random league: a fresh deal per game) cannot be combined with seeds or rotate (a fixed schedule)",
    );
  }
  if (!random && raw.scheduleSeed !== undefined) {
    throw new SuiteError("scheduleSeed only applies to a random league (games)");
  }
  const rotate = raw.rotate ?? true;
  if (typeof rotate !== "boolean") throw new SuiteError("rotate must be true or false");
  // A random league defaults to every set of `players` contestants.
  const tableList = tables(
    raw.tables ?? (random ? { roundRobin: true } : undefined),
    players,
    contestants,
  );
  const withdrawn = raw.withdrawn ?? [];
  if (
    !Array.isArray(withdrawn) ||
    withdrawn.some((id) => typeof id !== "string" || !contestants.some((c) => c.id === id))
  ) {
    throw new SuiteError("withdrawn must list contestant ids");
  }
  if (!tableList.some((t) => t.every((id) => !withdrawn.includes(id)))) {
    throw new SuiteError("withdrawn leaves no table to play");
  }
  // Unused contestants are allowed (a shared contestants list across suites), but say nothing.
  return {
    name,
    players,
    length: length as GameLength,
    contestants,
    tables: tableList,
    seeds: random ? [] : seeds(raw.seeds ?? { count: 5 }),
    rotate: random ? false : rotate,
    games: random ? int(raw.games, "games", 1, 100_000) : null,
    scheduleSeed:
      raw.scheduleSeed === undefined ? null : int(raw.scheduleSeed, "scheduleSeed", 0, 2 ** 31 - 1),
    withdrawn: [...new Set(withdrawn as string[])],
    deadlineMs,
    bidWindowMs,
    marginMs,
    maxAttempts: int(raw.maxAttempts ?? DEFAULT_SETTINGS.maxAttempts, "maxAttempts", 1, 10),
    maxGameMs: int(raw.maxGameMinutes ?? 180, "maxGameMinutes", 1, 24 * 60) * 60_000,
  };
}

export function contestantById(suite: Suite, id: string): Contestant {
  const c = suite.contestants.find((x) => x.id === id);
  if (!c) throw new SuiteError(`no contestant "${id}"`);
  return c;
}

/** One game of the schedule: a table, a deal and the seating. */
export interface GameSpec {
  /**
   * Stable across runs of the same suite: `t<table>-s<seed>-r<rotation>` in a fixed schedule,
   * `g<n>` (from 1) in a random league.
   */
  key: string;
  /** Index into `suite.tables`. */
  table: number;
  seed: number;
  /** Fixed schedule: the rotation of the table; null in a random league (seats are drawn). */
  rotation: number | null;
  /** Contestant id per seat. */
  seats: string[];
}

/** The distinct orderings of `items` (duplicates, like several seats of one bot, counted once). */
function orderings(items: readonly string[]): string[][] {
  if (items.length <= 1) return [[...items]];
  const out = new Map<string, string[]>();
  items.forEach((first, i) => {
    for (const rest of orderings([...items.slice(0, i), ...items.slice(i + 1)])) {
      const o = [first, ...rest];
      out.set(o.join("\u0000"), o);
    }
  });
  return [...out.values()];
}

/** Picks uniformly among the items with the least cost (compared element by element). */
function cheapest<T>(items: readonly T[], cost: (t: T) => number[], rng: Rng): T {
  let best: T[] = [];
  let bestCost: number[] | null = null;
  for (const item of items) {
    const c = cost(item);
    const cmp = bestCost === null ? -1 : compare(c, bestCost);
    if (cmp < 0) {
      best = [item];
      bestCost = c;
    } else if (cmp === 0) best.push(item);
  }
  const pick = best[rng.int(0, best.length - 1)];
  if (pick === undefined) throw new Error("nothing to pick from");
  return pick;
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * A random league: game by game, the table whose contestants have played least (then, whose
 * pairings have met least), seated so each contestant takes the seats it has had least, on a fresh
 * deal; every tie drawn at random. Sequential, so a longer league starts with the same games.
 */
function league(
  suite: Suite,
  games: number,
  scheduleSeed: number,
  finished: ReadonlyMap<string, Played>,
): GameSpec[] {
  const rng = new Rng(scheduleSeed);
  const played = new Map<string, number>();
  const met = new Map<string, number>();
  const seatsHeld = new Map<string, number[]>();
  const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  const pairs = (table: readonly string[]): string[] => {
    const ids = [...new Set(table)];
    return ids.flatMap((a, i) => ids.slice(i + 1).map((b) => pairKey(a, b)));
  };
  const open = suite.tables
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.every((id) => !suite.withdrawn.includes(id)));
  const out: GameSpec[] = [];
  for (let n = 1; n <= games; n++) {
    const table = cheapest(
      open,
      ({ t }) => [
        t.reduce((sum, id) => sum + (played.get(id) ?? 0), 0),
        pairs(t).reduce((sum, k) => sum + (met.get(k) ?? 0), 0),
      ],
      rng,
    );
    const drawn = cheapest(
      orderings(table.t),
      (o) => [o.reduce((sum, id, seat) => sum + (seatsHeld.get(id)?.[seat] ?? 0), 0)],
      rng,
    );
    const seed = rng.int(0, 2 ** 31 - 1);
    // A finished game stays as it was played (its draw may predate a withdrawal), and the later
    // draws balance around it.
    const done = finished.get(`g${n}`);
    const seats = done ? done.seats : drawn;
    seats.forEach((id, seat) => {
      played.set(id, (played.get(id) ?? 0) + 1);
      const held = seatsHeld.get(id) ?? Array<number>(suite.players).fill(0);
      held[seat] = (held[seat] ?? 0) + 1;
      seatsHeld.set(id, held);
    });
    for (const k of pairs(seats)) met.set(k, (met.get(k) ?? 0) + 1);
    out.push({
      key: `g${n}`,
      table: done ? done.table : table.i,
      seed: done ? done.seed : seed,
      rotation: null,
      seats,
    });
  }
  return out;
}

/** A game already finished, as it was played. */
export type Played = Pick<GameSpec, "table" | "seed" | "seats">;

/**
 * Every game of the suite. A fixed schedule is seed-major (all tables and rotations of the first
 * deal, then the next), so a run stopped early still has whole deals to compare. A random league
 * needs its `scheduleSeed` (runSuite picks and stores one). `finished` holds the games already
 * played, by key: they keep their seats and deal, and a withdrawn contestant is seated in no other.
 */
export function schedule(
  suite: Suite,
  finished: ReadonlyMap<string, Played> = new Map(),
): GameSpec[] {
  if (suite.games !== null) {
    if (suite.scheduleSeed === null) {
      throw new SuiteError("a random league needs a scheduleSeed to draw its games from");
    }
    return league(suite, suite.games, suite.scheduleSeed, finished);
  }
  const out: GameSpec[] = [];
  for (const seed of suite.seeds) {
    suite.tables.forEach((table, t) => {
      const rotations = suite.rotate ? table.length : 1;
      for (let r = 0; r < rotations; r++) {
        const seats = table.map((_, s) => table[(s + r) % table.length] as string);
        const key = `t${t}-s${seed}-r${r}`;
        if (seats.some((id) => suite.withdrawn.includes(id)) && !finished.has(key)) continue;
        out.push({ key, table: t, seed, rotation: r, seats });
      }
    });
  }
  return out;
}
