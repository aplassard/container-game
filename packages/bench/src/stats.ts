// Aggregates finished games into per-contestant results.
//
// Only the finishing order counts. A game's point totals vary enormously with the deal (every
// player over 100 in one game, a winner on 30 in another), and winning by one point is as good as
// winning by fifty, so no statistic here is built from score differences: every comparison uses the
// engine's ranks (its tie-break included). The mean score is reported for information only.
//
// Win rating: a Luce choice model of who wins a table (Plackett-Luce, first place only): each
// contestant has a strength s, and a table's winner is seat i with probability s_i / sum(s at the
// table), so a win over a strong table counts for more than one over a weak table. Shared victories
// count 1/k to each winner. Fitted by the MM algorithm (Hunter 2004) with a weak prior (one win in
// two games against an average opponent) that keeps unbeaten or winless contestants finite. Shown on
// an Elo-like scale (400 points = 10:1 odds; the geometric-mean contestant at 1000) and as the
// chance of winning a table of the suite's size against average opponents.
//
// Placement rating: Bradley-Terry fitted to every pair of different contestants at a table (the
// better-placed one beats the other; a shared place counts half each), same scale. It uses the whole
// finishing order, so second place still counts for something.
//
// Uncertainty: the games on one deal (seed) are not independent, so the confidence intervals
// resample whole deals with replacement (a cluster bootstrap; in a random league every game is its
// own deal) and recompute every statistic on each resample. Few games, wide intervals.

import type { GameResult, SeatResult } from "./run-game.js";

export interface Interval {
  mean: number;
  lo: number;
  hi: number;
}

export interface ContestantSummary {
  id: string;
  kind: SeatResult["kind"];
  games: number;
  /** Who-wins-the-table strength, Elo scale. The leaderboard's order. */
  winRating: Interval;
  /** Chance of winning a table of the suite's size against average opponents (from winRating). */
  winVsAverage: Interval;
  /** Games won (a shared win counts 1/k), against whoever was at the table. */
  winRate: Interval;
  /** Mean finishing place (1 = first). */
  meanPlace: Interval;
  /** Finishing-order strength from pairwise placements, Elo scale. */
  placementRating: Interval;
  /** Mean final score: information only, not a measure of strength. */
  meanScore: number;
  /** Agent seats only (null for scripted seats). */
  process: {
    decisionsPerGame: number;
    /** Of the decisions put to the model. */
    firstTryRate: number;
    modelRate: number;
    fallbackRate: number;
    invalidPicksPerDecision: number;
    serverTimeoutsPerGame: number;
    latencyMs: { p50: number; p95: number; max: number };
    tokensPerDecision: { input: number; output: number; reasoning: number };
    costPerGame: number;
    costTotal: number;
    crashedGames: number;
    warnings: number;
  } | null;
}

export interface SeatSummary {
  winRate: number;
  meanPlace: number;
  meanScore: number;
}

export interface Summary {
  suite: string;
  /** Seats per table. */
  players: number;
  games: { finished: number; unfinished: number; deals: number };
  /** Best first, by win rating. */
  contestants: ContestantSummary[];
  /**
   * headToHead[a][b]: how often a finished ahead of b when they shared a table (a shared place
   * counts half), and in how many games.
   */
  headToHead: Record<string, Record<string, { rate: number; n: number }>>;
  /** By seat (0 moves first), over every finished game: shows the seat advantage. */
  seats: SeatSummary[];
  totalCost: number;
  bootstrap: { resamples: number; confidence: number };
}

/** mulberry32, for a reproducible bootstrap. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? 0;
  return a + (b - a) * (pos - lo);
}

const mean = (xs: readonly number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length;

/** Elo-like scale of a strength (strengths normalised to geometric mean 1). */
const elo = (s: number): number => 1000 + 400 * Math.log10(s);

/** One pairwise placement between two different contestants at the same table. */
export interface Pair {
  a: string;
  b: string;
  /** 1 a placed ahead, 0 b did, 0.5 a shared place. */
  aScore: number;
}

function pairsOf(game: GameResult): Pair[] {
  const out: Pair[] = [];
  const seats = game.seats.filter((s) => s.score !== null);
  for (let i = 0; i < seats.length; i++) {
    for (let j = i + 1; j < seats.length; j++) {
      const x = seats[i];
      const y = seats[j];
      if (!x?.score || !y?.score || x.contestant === y.contestant) continue;
      const d = y.score.rank - x.score.rank;
      out.push({ a: x.contestant, b: y.contestant, aScore: d > 0 ? 1 : d < 0 ? 0 : 0.5 });
    }
  }
  return out;
}

/** Strengths normalised to geometric mean 1 over `ids`. */
function normalise(ids: readonly string[], p: Map<string, number>): Map<string, number> {
  const logMean = mean(ids.map((id) => Math.log(p.get(id) ?? 1)));
  return new Map(ids.map((id) => [id, Math.exp(Math.log(p.get(id) ?? 1) - logMean)]));
}

/**
 * Bradley-Terry strengths by the MM algorithm with a prior of one win and one loss against a
 * virtual opponent of strength 1; geometric mean 1.
 */
export function bradleyTerry(ids: readonly string[], pairs: readonly Pair[]): Map<string, number> {
  const p = new Map(ids.map((id) => [id, 1]));
  const wins = new Map(ids.map((id) => [id, 1])); // the prior's win
  for (const { a, b, aScore } of pairs) {
    wins.set(a, (wins.get(a) ?? 0) + aScore);
    wins.set(b, (wins.get(b) ?? 0) + 1 - aScore);
  }
  for (let iter = 0; iter < 500; iter++) {
    const denom = new Map(ids.map((id) => [id, 2 / ((p.get(id) ?? 1) + 1)])); // the prior's 2 games
    for (const { a, b } of pairs) {
      const s = 1 / ((p.get(a) ?? 1) + (p.get(b) ?? 1));
      denom.set(a, (denom.get(a) ?? 0) + s);
      denom.set(b, (denom.get(b) ?? 0) + s);
    }
    let change = 0;
    for (const id of ids) {
      const next = (wins.get(id) ?? 0) / (denom.get(id) ?? 1);
      change = Math.max(change, Math.abs(Math.log(next) - Math.log(p.get(id) ?? 1)));
      p.set(id, next);
    }
    if (change < 1e-9) break;
  }
  return normalise(ids, p);
}

/** One finished table for the win model: who sat there (with repeats) and each seat's win share. */
export interface Table {
  seats: { id: string; win: number }[];
}

/**
 * Luce (first-place Plackett-Luce) strengths by the MM algorithm: P(seat i wins) = s_i / sum(s at
 * the table), a contestant in several seats counted in each. Prior: one win in two games against a
 * virtual opponent of strength 1. Geometric mean 1.
 */
export function winStrengths(
  ids: readonly string[],
  tables: readonly Table[],
): Map<string, number> {
  const p = new Map(ids.map((id) => [id, 1]));
  const wins = new Map(ids.map((id) => [id, 1])); // the prior's win
  for (const t of tables) for (const s of t.seats) wins.set(s.id, (wins.get(s.id) ?? 0) + s.win);
  for (let iter = 0; iter < 1000; iter++) {
    const denom = new Map(ids.map((id) => [id, 2 / ((p.get(id) ?? 1) + 1)])); // the prior's 2 games
    for (const t of tables) {
      const total = t.seats.reduce((sum, s) => sum + (p.get(s.id) ?? 1), 0);
      for (const s of t.seats) denom.set(s.id, (denom.get(s.id) ?? 0) + 1 / total);
    }
    let change = 0;
    for (const id of ids) {
      const next = (wins.get(id) ?? 0) / (denom.get(id) ?? 1);
      change = Math.max(change, Math.abs(Math.log(next) - Math.log(p.get(id) ?? 1)));
      p.set(id, next);
    }
    if (change < 1e-10) break;
  }
  return normalise(ids, p);
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

interface PointStats {
  winRating: Map<string, number>;
  winVsAverage: Map<string, number>;
  winRate: Map<string, number>;
  meanPlace: Map<string, number>;
  placementRating: Map<string, number>;
}

/** The point statistics of a set of finished games. */
function pointStats(
  ids: readonly string[],
  games: readonly GameResult[],
  players: number,
): PointStats {
  const wins = new Map<string, number[]>();
  const places = new Map<string, number[]>();
  const tables: Table[] = [];
  for (const g of games) {
    const seats: Table["seats"] = [];
    for (const s of g.seats) {
      if (!s.score) continue;
      push(wins, s.contestant, s.win);
      push(places, s.contestant, s.score.rank);
      seats.push({ id: s.contestant, win: s.win });
    }
    tables.push({ seats });
  }
  const avg = (m: Map<string, number[]>): Map<string, number> =>
    new Map(ids.map((id) => [id, mean(m.get(id) ?? [])]));
  const strength = winStrengths(ids, tables);
  return {
    winRating: new Map(ids.map((id) => [id, elo(strength.get(id) ?? 1)])),
    winVsAverage: new Map(
      ids.map((id) => {
        const s = strength.get(id) ?? 1;
        return [id, s / (s + players - 1)];
      }),
    ),
    winRate: avg(wins),
    meanPlace: avg(places),
    placementRating: new Map(
      [...bradleyTerry(ids, games.flatMap(pairsOf))].map(([id, s]) => [id, elo(s)]),
    ),
  };
}

export function summarize(
  suite: string,
  all: readonly GameResult[],
  options: { resamples?: number; confidence?: number; seed?: number } = {},
): Summary {
  const resamples = options.resamples ?? 1000;
  const confidence = options.confidence ?? 0.95;
  const games = all.filter((g) => g.status === "finished");
  const players = Math.max(0, ...all.map((g) => g.seats.length));
  const ids: string[] = [];
  const kinds = new Map<string, SeatResult["kind"]>();
  for (const g of all) {
    for (const s of g.seats) {
      if (!ids.includes(s.contestant)) ids.push(s.contestant);
      kinds.set(s.contestant, s.kind);
    }
  }

  const byDeal = new Map<number, GameResult[]>();
  for (const g of games) push(byDeal, g.seed, g);
  const deals = [...byDeal.values()];

  const point = pointStats(ids, games, players);
  const samples: PointStats[] = [];
  const random = rng(options.seed ?? 1);
  if (deals.length > 1) {
    for (let r = 0; r < resamples; r++) {
      const pick: GameResult[] = [];
      for (let i = 0; i < deals.length; i++) {
        pick.push(...(deals[Math.floor(random() * deals.length)] ?? []));
      }
      samples.push(pointStats(ids, pick, players));
    }
  }
  const alpha = (1 - confidence) / 2;
  const interval = (key: keyof PointStats, id: string): Interval => {
    const m = point[key].get(id) ?? 0;
    if (samples.length === 0) return { mean: m, lo: m, hi: m };
    // A resample may leave a contestant out entirely; its figure there says nothing about it.
    const xs = samples
      .filter((s) => s.meanPlace.get(id) !== 0)
      .map((s) => s[key].get(id) ?? 0)
      .sort((a, b) => a - b);
    if (xs.length === 0) return { mean: m, lo: m, hi: m };
    return { mean: m, lo: quantile(xs, alpha), hi: quantile(xs, 1 - alpha) };
  };

  const contestants = ids.map((id): ContestantSummary => {
    const seats = games.flatMap((g) => g.seats.filter((s) => s.contestant === id));
    const agentSeats = seats.filter((s) => s.kind !== "scripted");
    let process: ContestantSummary["process"] = null;
    if (agentSeats.length > 0) {
      const sum = (f: (s: SeatResult) => number): number =>
        agentSeats.reduce((acc, s) => acc + f(s), 0);
      const asked = sum((s) => s.decisions?.asked ?? 0);
      const ms = agentSeats.flatMap((s) => s.decisions?.ms ?? []).sort((a, b) => a - b);
      const per = (n: number): number => (asked === 0 ? 0 : n / asked);
      // Cost over every game the contestant played, unfinished ones too: they were paid for.
      const spent = all
        .flatMap((g) => g.seats.filter((s) => s.contestant === id))
        .reduce((acc, s) => acc + (s.usage?.cost ?? 0), 0);
      process = {
        decisionsPerGame: sum((s) => s.decisions?.total ?? 0) / agentSeats.length,
        firstTryRate: per(sum((s) => s.decisions?.firstTry ?? 0)),
        modelRate: per(sum((s) => s.decisions?.byModel ?? 0)),
        fallbackRate: per(sum((s) => s.decisions?.fallback ?? 0)),
        invalidPicksPerDecision: per(sum((s) => s.decisions?.invalidPicks ?? 0)),
        serverTimeoutsPerGame: sum((s) => s.serverTimeouts) / agentSeats.length,
        latencyMs: {
          p50: Math.round(quantile(ms, 0.5)),
          p95: Math.round(quantile(ms, 0.95)),
          max: ms[ms.length - 1] ?? 0,
        },
        tokensPerDecision: {
          input: Math.round(per(sum((s) => s.usage?.input ?? 0))),
          output: Math.round(per(sum((s) => s.usage?.output ?? 0))),
          reasoning: Math.round(per(sum((s) => s.usage?.reasoning ?? 0))),
        },
        costPerGame: sum((s) => s.usage?.cost ?? 0) / agentSeats.length,
        costTotal: spent,
        crashedGames: agentSeats.filter((s) => s.error !== null).length,
        warnings: sum((s) => s.warnings),
      };
    }
    return {
      id,
      kind: kinds.get(id) ?? "model",
      games: seats.length,
      winRating: interval("winRating", id),
      winVsAverage: interval("winVsAverage", id),
      winRate: interval("winRate", id),
      meanPlace: interval("meanPlace", id),
      placementRating: interval("placementRating", id),
      meanScore: mean(seats.map((s) => s.score?.total ?? 0)),
      process,
    };
  });
  // Ties on the win rating are broken by the finishing order, then by name.
  contestants.sort(
    (a, b) =>
      b.winRating.mean - a.winRating.mean ||
      b.placementRating.mean - a.placementRating.mean ||
      a.id.localeCompare(b.id),
  );

  const headToHead: Summary["headToHead"] = {};
  for (const { a, b, aScore } of games.flatMap(pairsOf)) {
    for (const [x, y, s] of [
      [a, b, aScore],
      [b, a, 1 - aScore],
    ] as const) {
      const row = headToHead[x] ?? {};
      headToHead[x] = row;
      const cell = row[y] ?? { rate: 0, n: 0 };
      row[y] = cell;
      cell.rate = (cell.rate * cell.n + s) / (cell.n + 1);
      cell.n++;
    }
  }

  const seats = Array.from({ length: players }, (_, seat): SeatSummary => {
    const at = games.flatMap((g) => {
      const s = g.seats[seat];
      return s?.score ? [{ win: s.win, place: s.score.rank, score: s.score.total }] : [];
    });
    return {
      winRate: mean(at.map((x) => x.win)),
      meanPlace: mean(at.map((x) => x.place)),
      meanScore: mean(at.map((x) => x.score)),
    };
  });

  return {
    suite,
    players,
    games: { finished: games.length, unfinished: all.length - games.length, deals: deals.length },
    contestants,
    headToHead,
    seats,
    totalCost: all.flatMap((g) => g.seats).reduce((acc, s) => acc + (s.usage?.cost ?? 0), 0),
    bootstrap: { resamples: samples.length, confidence },
  };
}
