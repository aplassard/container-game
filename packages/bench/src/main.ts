#!/usr/bin/env node
// container-bench: language models play Container against each other (and scripted baselines)
// in-process over the real engine, and are ranked by their final scores.
//
//   container-bench run <suite.json> [--out <dir>] [--concurrency <n>] [--budget <usd>]
//                       [--log-level debug|info|warn|error] [--keep-dbs] [--dry-run]
//   container-bench report <out-dir>
//   container-bench preflight <suite.json>
//
// Exit codes: 0 done (or stopped by --budget / Ctrl-C, results kept), 1 failure, 2 usage error.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { preflightAll } from "./preflight.js";
import type { GameResult } from "./run-game.js";
import { finishedGames, loadResults, resolveSuite, runSuite, writeReport } from "./run-suite.js";
import { type Played, parseSuite, type Suite, SuiteError, schedule } from "./suite.js";

const USAGE = `Usage:
  container-bench run <suite.json> [options]   play the suite's games (resumes into --out)
  container-bench report <out-dir>             rewrite summary.json and report.md from games.jsonl
  container-bench preflight <suite.json>       check each model accepts its settings (one tiny request each)

Options for run:
  --out <dir>          results directory (default .container-bench/<suite name>)
  --concurrency <n>    games at once (default 2)
  --budget <usd>       start no new game once this much is spent
  --log-level <level>  agent logs in <out>/logs: debug, info (default), warn, error
  --keep-dbs           keep each agent's SQLite file (its conversations with the model)
  --dry-run            print the schedule and the timing, play nothing
  --skip-preflight     do not send each model one test request before the games

Model contestants need OPENROUTER_API_KEY (or, for a custom baseUrl,
CONTAINER_AGENT_CUSTOM_API_KEY). Neither is ever printed or logged.`;

class UsageError extends Error {}

function readSuite(path: string): Suite {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new UsageError(`cannot read ${path}: ${error instanceof Error ? error.message : error}`);
  }
  return parseSuite(raw);
}

function seconds(ms: number): string {
  if (ms < 10_000 && ms % 1000 !== 0) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function describe(suite: Suite, stored: boolean, finished: Map<string, Played>): string {
  const games = schedule(suite, finished);
  const perContestant = new Map<string, number>();
  const perSeat = new Map<string, number[]>();
  for (const g of games) {
    g.seats.forEach((id, seat) => {
      perContestant.set(id, (perContestant.get(id) ?? 0) + 1);
      const held = perSeat.get(id) ?? Array<number>(suite.players).fill(0);
      held[seat] = (held[seat] ?? 0) + 1;
      perSeat.set(id, held);
    });
  }
  const plan =
    suite.games !== null
      ? `random league: ${games.length} games, each a fresh random deal, drawn from ${suite.tables.length} possible table(s); schedule seed ${suite.scheduleSeed}${stored ? "" : " (new: stored with the results, so a rerun resumes the same games)"}`
      : `${suite.tables.length} table(s) x ${suite.seeds.length} seed(s) x ${suite.rotate ? suite.players : 1} rotation(s) = ${games.length} games`;
  const lines = [
    `suite "${suite.name}": ${suite.players} players, ${suite.length} games`,
    plan,
    `timing: ${seconds(suite.deadlineMs)} per decision, sealed bid rounds ${seconds(suite.bidWindowMs)}, fallback ${seconds(suite.marginMs)} early, at most ${seconds(suite.maxGameMs)} per game`,
    "contestants:",
  ];
  for (const c of suite.contestants) {
    const what =
      c.kind === "model"
        ? `${c.model} (reasoning ${c.reasoning}, max ${c.maxTokens} tokens)`
        : c.kind === "faux"
          ? "the agent with its scripted model (no network)"
          : "scripted seat (no agent, no network)";
    const seats = perSeat.get(c.id);
    const out = suite.withdrawn.includes(c.id) ? " [withdrawn: plays no more games]" : "";
    lines.push(
      `  ${c.id}: ${what}; ${perContestant.get(c.id) ?? 0} seat-games${seats ? ` (by seat ${seats.join("/")})` : ""}${out}`,
    );
  }
  return lines.join("\n");
}

function checkKeys(suite: Suite): void {
  for (const c of suite.contestants) {
    if (c.kind !== "model") continue;
    const openRouter = new URL(c.baseUrl).hostname === "openrouter.ai";
    const key = openRouter ? "OPENROUTER_API_KEY" : "CONTAINER_AGENT_CUSTOM_API_KEY";
    if (!process.env[key]) throw new UsageError(`${key} is not set (needed by "${c.id}")`);
  }
}

function line(r: GameResult): string {
  const seats = r.seats
    .map((s) => `${s.contestant} ${s.score ? s.score.total : "-"}${s.win > 0 ? "*" : ""}`)
    .join(", ");
  return `${r.key} ${r.status} in ${seconds(r.durationMs)}: ${seats}${r.error ? ` (${r.error})` : ""}`;
}

/** Preflights every seated model and prints the results; true if all passed. */
async function preflightReport(suite: Suite): Promise<boolean> {
  const seated = new Set(suite.tables.flat().filter((id) => !suite.withdrawn.includes(id)));
  const checks = await preflightAll(suite.contestants.filter((c) => seated.has(c.id)));
  for (const r of checks) {
    console.log(`preflight ${r.ok ? "ok  " : "FAIL"} ${r.id}: ${r.detail} (${r.ms} ms)`);
    if (r.warning) console.log(`  warning: ${r.warning}`);
  }
  return checks.every((r) => r.ok);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      concurrency: { type: "string" },
      budget: { type: "string" },
      "log-level": { type: "string" },
      "keep-dbs": { type: "boolean" },
      "dry-run": { type: "boolean" },
      "skip-preflight": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, target] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  if (command === "preflight") {
    if (!target) throw new UsageError("preflight needs the suite file");
    const suite = readSuite(target);
    checkKeys(suite);
    return (await preflightReport(suite)) ? 0 : 2;
  }
  if (command === "report") {
    if (!target) throw new UsageError("report needs the results directory");
    const suite = JSON.parse(readFileSync(join(target, "suite.json"), "utf8")) as Suite;
    console.log(writeReport(target, suite.name));
    return 0;
  }
  if (command !== "run" || !target) throw new UsageError(`unknown command\n\n${USAGE}`);

  const given = readSuite(target);
  const concurrency = Number(values.concurrency ?? 2);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new UsageError("--concurrency must be a positive integer");
  }
  const budget = values.budget === undefined ? undefined : Number(values.budget);
  if (budget !== undefined && !(Number.isFinite(budget) && budget > 0)) {
    throw new UsageError("--budget must be a positive number of USD");
  }
  const level = values["log-level"] ?? "info";
  if (!["debug", "info", "warn", "error"].includes(level)) {
    throw new UsageError("--log-level must be debug, info, warn or error");
  }
  const outDir = values.out ?? join(".container-bench", given.name.replace(/[^\w.-]+/g, "_"));
  // A league's schedule seed: the one stored with earlier results, the suite's, or a new one.
  const suite = resolveSuite(given, outDir);
  const stored =
    suite.scheduleSeed === null ||
    given.scheduleSeed !== null ||
    existsSync(join(outDir, "suite.json"));
  const previous = loadResults(join(outDir, "games.jsonl")).filter((g) => g.status === "finished");
  console.log(describe(suite, stored, finishedGames(previous)));
  if (values["dry-run"]) return 0;
  checkKeys(suite);
  if (!values["skip-preflight"]) {
    // One tiny request per model that plays: a refused model fails here, not as a game of
    // fallbacks.
    if (!(await preflightReport(suite))) {
      throw new UsageError(
        "a model failed its preflight request; fix the suite (model id, reasoning, maxTokens) or pass --skip-preflight",
      );
    }
  }

  console.log(
    `results: ${outDir}${previous.length > 0 ? ` (resuming: ${previous.length} game(s) already finished)` : ""}`,
  );
  const controller = new AbortController();
  process.once("SIGINT", () => {
    console.log("\nstopping: the games in progress are dropped and played again next run");
    controller.abort();
  });
  const outcome = await runSuite(suite, {
    outDir,
    concurrency,
    ...(budget === undefined ? {} : { budgetUsd: budget }),
    logLevel: level as "debug" | "info" | "warn" | "error",
    keepDbs: values["keep-dbs"] === true,
    signal: controller.signal,
    onGame: (r, done, total, spent) =>
      console.log(`[${done}/${total}] ${line(r)} | spent $${spent.toFixed(4)}`),
  });
  if (outcome.stoppedBy === "budget") console.log(`stopped: the budget of $${budget} is spent`);
  if (outcome.stoppedBy === "signal") console.log("stopped by Ctrl-C; run again to resume");
  console.log(`\n${readFileSync(join(outDir, "report.md"), "utf8")}`);
  console.log(`report: ${join(outDir, "report.md")}`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    if (error instanceof UsageError || error instanceof SuiteError) {
      console.error(`container-bench: ${error.message}`);
      process.exit(2);
    }
    console.error(error);
    process.exit(1);
  },
);
