// Runs a suite's schedule into a results directory, resumably:
//
//   <out>/suite.json   the suite as resolved (defaults filled in); a rerun must match it
//   <out>/games.jsonl  one GameResult per line, appended as each game ends
//   <out>/summary.json and report.md, rewritten at the end (or by `container-bench report`)
//   <out>/logs/        each agent seat's JSON-lines log (keys and tokens redacted)
//
// A rerun with the same --out skips the games already finished and plays the rest (unfinished
// ones again); the last line for a game key wins. Seeds may be added to a suite between runs, a
// league may be lengthened, and contestants may be withdrawn; anything else that changes the games
// refuses to mix results.

import { randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markdownReport } from "./report.js";
import { type GameResult, runGame } from "./run-game.js";
import { summarize } from "./stats.js";
import { type GameSpec, type Played, type Suite, SuiteError, schedule } from "./suite.js";

export interface RunSuiteOptions {
  outDir: string;
  /** Games played at once. */
  concurrency: number;
  /** Stop starting games once this much (USD) is spent; running games still finish. */
  budgetUsd?: number;
  logLevel?: "debug" | "info" | "warn" | "error";
  keepDbs?: boolean;
  signal?: AbortSignal;
  onGame?: (result: GameResult, done: number, total: number, spent: number) => void;
  /** Agent long-poll wait (tests). */
  pollWaitMs?: number;
}

export interface RunSuiteResult {
  results: GameResult[];
  played: number;
  skipped: number;
  stoppedBy: "done" | "budget" | "signal";
}

/** The games of a results file, the last line per game key winning. */
export function loadResults(file: string): GameResult[] {
  if (!existsSync(file)) return [];
  const byKey = new Map<string, GameResult>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const g = JSON.parse(line) as GameResult;
      byKey.set(g.key, g);
    } catch {
      // A line cut short by a crash mid-write: that game is simply played again.
    }
  }
  return [...byKey.values()];
}

/**
 * What must not change between runs into the same directory. The seeds of a fixed schedule and the
 * number of games of a league may grow, the time cap may change, and contestants may be withdrawn.
 */
function fingerprint(suite: Suite): string {
  const { seeds: _seeds, games, maxGameMs: _max, scheduleSeed: _s, withdrawn: _w, ...rest } = suite;
  return JSON.stringify({ ...rest, league: games !== null });
}

/**
 * The suite with its league's schedule seed: the one stored with earlier results, else the suite's
 * own, else a fresh random one. Refuses a suite whose games differ from the stored results'.
 */
export function resolveSuite(suite: Suite, outDir: string): Suite {
  const suiteFile = join(outDir, "suite.json");
  const before = existsSync(suiteFile)
    ? (JSON.parse(readFileSync(suiteFile, "utf8")) as Suite)
    : undefined;
  if (before) {
    const stored = before.scheduleSeed ?? null;
    const differs =
      fingerprint({ ...before, games: before.games ?? null, scheduleSeed: stored }) !==
        fingerprint(suite) ||
      (suite.scheduleSeed !== null && stored !== null && suite.scheduleSeed !== stored);
    if (differs) {
      throw new SuiteError(
        `${outDir} holds results of a different suite (contestants, tables, timing, game settings or schedule seed changed); use another --out`,
      );
    }
    if (suite.games !== null && suite.scheduleSeed === null)
      return { ...suite, scheduleSeed: stored };
  }
  if (suite.games !== null && suite.scheduleSeed === null) {
    return { ...suite, scheduleSeed: randomInt(0, 2 ** 31 - 1) };
  }
  return suite;
}

/** The finished games of a results list, as they were played, by key. */
export function finishedGames(results: readonly GameResult[]): Map<string, Played> {
  return new Map(
    results
      .filter((g) => g.status === "finished")
      .map((g) => [
        g.key,
        { table: g.table, seed: g.seed, seats: g.seats.map((s) => s.contestant) },
      ]),
  );
}

export function writeReport(outDir: string, suiteName: string): string {
  const results = loadResults(join(outDir, "games.jsonl"));
  const summary = summarize(suiteName, results);
  writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const md = markdownReport(summary);
  writeFileSync(join(outDir, "report.md"), md);
  return md;
}

export async function runSuite(given: Suite, options: RunSuiteOptions): Promise<RunSuiteResult> {
  const { outDir } = options;
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const suite = resolveSuite(given, outDir);
  writeFileSync(join(outDir, "suite.json"), `${JSON.stringify(suite, null, 2)}\n`);

  const gamesFile = join(outDir, "games.jsonl");
  const previous = loadResults(gamesFile);
  const finished = finishedGames(previous);
  const all = schedule(suite, finished);
  const pending = all.filter((g) => !finished.has(g.key));
  const results = new Map(previous.map((g) => [g.key, g]));
  const spent = (): number =>
    [...results.values()].flatMap((g) => g.seats).reduce((a, s) => a + (s.usage?.cost ?? 0), 0);

  let next = 0;
  let played = 0;
  let stoppedBy: RunSuiteResult["stoppedBy"] = "done";
  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.signal?.aborted) {
        stoppedBy = "signal";
        return;
      }
      if (options.budgetUsd !== undefined && spent() >= options.budgetUsd) {
        stoppedBy = "budget";
        return;
      }
      const spec: GameSpec | undefined = pending[next++];
      if (!spec) return;
      const result = await runGame(suite, spec, {
        logDir: join(outDir, "logs"),
        logLevel: options.logLevel ?? "info",
        ...(options.keepDbs ? { keepDbDir: join(outDir, "agent-dbs") } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.pollWaitMs === undefined ? {} : { pollWaitMs: options.pollWaitMs }),
      });
      // A game cut short by Ctrl-C is not recorded: the next run plays it again.
      if (options.signal?.aborted && result.status !== "finished") {
        stoppedBy = "signal";
        return;
      }
      appendFileSync(gamesFile, `${JSON.stringify(result)}\n`, { mode: 0o600 });
      results.set(result.key, result);
      played++;
      options.onGame?.(result, all.length - pending.length + played, all.length, spent());
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(options.concurrency, pending.length)) }, worker),
  );
  writeReport(outDir, suite.name);
  return {
    results: [...results.values()],
    played,
    skipped: all.length - pending.length,
    stoppedBy,
  };
}
