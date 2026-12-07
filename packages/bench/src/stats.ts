// Aggregates finished games into per-contestant results.
//
// Uncertainty: the games of one deal (seed) are not independent (the same cards, every rotation),
// so the confidence intervals resample whole deals with replacement (a cluster bootstrap) and
// recompute every statistic on each resample. With few deals the intervals are wide: that is the
// honest answer, not a bug.
//
// Rating: Bradley-Terry strengths fitted to every pair of different contestants at a table (the
// higher final score beats the lower; equal scores count half each), shown on an Elo-like scale
// (400 points = 10:1 odds; the mean contestant at 1000). A weak prior (one win and one loss against
// an average opponent) keeps unbeaten or winless contestants finite.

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
  score: Interval;
  /** Score minus the mean score of the other seats at the table. */
  margin: Interval;
  winRate: Interval;
  meanRank: number;
  rating: Interval;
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

export interface Summary {
  suite: string;
  games: { finished: number; unfinished: number; deals: number };
  contestants: ContestantSummary[];
  /** headToHead[a][b]: how often a outscored b when they shared a table (ties half), and n. */
  headToHead: Record<string, Record<string, { rate: number; n: number }>>;
  /** Mean score by seat (0 starts), over every finished game: shows the seat advantage. */
  seatMeans: number[];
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

/** One pairwise outcome between two different contestants at the same table. */
interface Pair {
  a: string;
  b: string;
  /** 1 a won, 0 b won, 0.5 tie. */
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
      const d = x.score.total - y.score.total;
      out.push({ a: x.contestant, b: y.contestant, aScore: d > 0 ? 1 : d < 0 ? 0 : 0.5 });
    }
  }
  return out;
}

/**
 * Bradley-Terry by the MM algorithm (Hunter 2004) with a prior of one win and one loss against a
 * virtual opponent of strength 1. Returns Elo-scale ratings centred at 1000.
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
  const logMean = mean(ids.map((id) => Math.log10(p.get(id) ?? 1)));
  return new Map(ids.map((id) => [id, 1000 + 400 * (Math.log10(p.get(id) ?? 1) - logMean)]));
}

interface PointStats {
  score: Map<string, number>;
  margin: Map<string, number>;
  winRate: Map<string, number>;
  rating: Map<string, number>;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The point statistics of a set of finished games. */
function pointStats(ids: readonly string[], games: readonly GameResult[]): PointStats {
  const score = new Map<string, number[]>();
  const margin = new Map<string, number[]>();
  const wins = new Map<string, number[]>();
  for (const g of games) {
    const total = g.seats.reduce((s, x) => s + (x.score?.total ?? 0), 0);
    for (const s of g.seats) {
      if (!s.score) continue;
      const others = (total - s.score.total) / (g.seats.length - 1);
      push(score, s.contestant, s.score.total);
      push(margin, s.contestant, s.score.total - others);
      push(wins, s.contestant, s.win);
    }
  }
  const avg = (m: Map<string, number[]>): Map<string, number> =>
    new Map(ids.map((id) => [id, mean(m.get(id) ?? [])]));
  return {
    score: avg(score),
    margin: avg(margin),
    winRate: avg(wins),
    rating: bradleyTerry(ids, games.flatMap(pairsOf)),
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

  const point = pointStats(ids, games);
  const samples: PointStats[] = [];
  const random = rng(options.seed ?? 1);
  if (deals.length > 1) {
    for (let r = 0; r < resamples; r++) {
      const pick: GameResult[] = [];
      for (let i = 0; i < deals.length; i++) {
        pick.push(...(deals[Math.floor(random() * deals.length)] ?? []));
      }
      samples.push(pointStats(ids, pick));
    }
  }
  const alpha = (1 - confidence) / 2;
  const interval = (key: keyof PointStats, id: string): Interval => {
    const m = point[key].get(id) ?? 0;
    if (samples.length === 0) return { mean: m, lo: m, hi: m };
    const xs = samples.map((s) => s[key].get(id) ?? 0).sort((a, b) => a - b);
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
      score: interval("score", id),
      margin: interval("margin", id),
      winRate: interval("winRate", id),
      meanRank: mean(seats.map((s) => s.score?.rank ?? 0)),
      rating: interval("rating", id),
      process,
    };
  });
  // Ties on rating (e.g. every model beat every bot of a gauntlet) are broken by the margin.
  contestants.sort(
    (a, b) =>
      b.rating.mean - a.rating.mean || b.margin.mean - a.margin.mean || a.id.localeCompare(b.id),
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

  const players = Math.max(0, ...games.map((g) => g.seats.length));
  const seatMeans = Array.from({ length: players }, (_, seat) =>
    mean(games.flatMap((g) => (g.seats[seat]?.score ? [g.seats[seat].score.total] : []))),
  );

  return {
    suite,
    games: { finished: games.length, unfinished: all.length - games.length, deals: deals.length },
    contestants,
    headToHead,
    seatMeans,
    totalCost: all.flatMap((g) => g.seats).reduce((acc, s) => acc + (s.usage?.cost ?? 0), 0),
    bootstrap: { resamples: samples.length, confidence },
  };
}
