// The summary as a Markdown report: the leaderboard, how each agent played (legality, fallbacks,
// latency, tokens, cost), head to head, and the seat check.

import type { Interval, Summary } from "./stats.js";

const fixed = (n: number, d = 1): string => n.toFixed(d);
const pct = (n: number): string => `${(100 * n).toFixed(0)}%`;
const usd = (n: number): string =>
  n === 0 ? "$0" : n < 0.01 ? `$${n.toFixed(5)}` : `$${n.toFixed(3)}`;

function ci(i: Interval, f: (n: number) => string, wide: boolean): string {
  return wide ? `${f(i.mean)} [${f(i.lo)}, ${f(i.hi)}]` : f(i.mean);
}

export function markdownReport(s: Summary): string {
  const wide = s.bootstrap.resamples > 0;
  const lines: string[] = [];
  lines.push(`# Container benchmark: ${s.suite}`, "");
  lines.push(
    `${s.games.finished} finished game(s) over ${s.games.deals} deal(s)` +
      (s.games.unfinished > 0
        ? `, ${s.games.unfinished} unfinished (left out of the scores)`
        : "") +
      `. Model spend ${usd(s.totalCost)}.`,
    "",
  );
  if (wide) {
    lines.push(
      `Brackets: ${pct(s.bootstrap.confidence)} intervals from ${s.bootstrap.resamples} bootstrap resamples of whole deals.`,
      "",
    );
  } else {
    lines.push(
      "One deal only: no intervals. Run more seeds before reading much into the gaps.",
      "",
    );
  }

  if (s.games.finished === 0) {
    lines.push("No finished games yet: nothing to rank.", "");
    return lines.join("\n");
  }

  lines.push("## Leaderboard", "");
  lines.push("| # | Contestant | Kind | Games | Rating | Score | Margin | Win rate | Mean rank |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  s.contestants.forEach((c, i) => {
    lines.push(
      `| ${i + 1} | ${c.id} | ${c.kind} | ${c.games} | ${ci(c.rating, (n) => fixed(n, 0), wide)} | ${ci(c.score, (n) => fixed(n), wide)} | ${ci(c.margin, (n) => fixed(n), wide)} | ${ci(c.winRate, pct, wide)} | ${fixed(c.meanRank, 2)} |`,
    );
  });
  lines.push(
    "",
    "Rating: Bradley-Terry on every pair of different contestants at a table, Elo scale (mean 1000; +400 = 10:1 odds of outscoring). Score: final score in game dollars. Margin: score minus the mean of the other seats at the table. Win rate: a shared win counts 1/k.",
    "",
  );

  const agents = s.contestants.filter((c) => c.process !== null);
  if (agents.length > 0) {
    lines.push("## How the agents played", "");
    lines.push(
      "| Contestant | Decisions/game | Legal 1st try | By model | Fallback | Invalid/decision | Missed (server) | p50 / p95 ms | Tokens in / out (reasoning) | Cost/game | Cost total | Crashes |",
    );
    lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const c of agents) {
      const p = c.process;
      if (!p) continue;
      lines.push(
        `| ${c.id} | ${fixed(p.decisionsPerGame, 0)} | ${pct(p.firstTryRate)} | ${pct(p.modelRate)} | ${pct(p.fallbackRate)} | ${fixed(p.invalidPicksPerDecision, 2)} | ${fixed(p.serverTimeoutsPerGame, 1)} | ${p.latencyMs.p50} / ${p.latencyMs.p95} | ${p.tokensPerDecision.input} / ${p.tokensPerDecision.output} (${p.tokensPerDecision.reasoning}) | ${usd(p.costPerGame)} | ${usd(p.costTotal)} | ${p.crashedGames} |`,
      );
    }
    lines.push(
      "",
      "Rates are of the decisions put to the model (a menu of one option is answered without it). Fallback: the agent posted the default (a pass, a $0 bid) because the model ran out of time or attempts. Missed (server): decisions the server resolved by its deadline. Cost: the provider's billed cost where reported, else priced from the suite.",
      "",
    );
    // A model that never moved itself was not measured: its seat played the defaults.
    for (const c of agents) {
      const p = c.process;
      if (p && p.modelRate < 0.5) {
        lines.push(
          `**Warning: ${c.id} resolved only ${pct(p.modelRate)} of its decisions itself.** Its score mostly measures the fallback defaults, not the model. Check its logs and the preflight (a refused request, a wrong model id, a reasoning setting the model does not accept, too small a maxTokens, or too short a deadline).`,
          "",
        );
      }
    }
  }

  const ids = s.contestants.map((c) => c.id).filter((id) => s.headToHead[id]);
  if (ids.length > 1) {
    lines.push("## Head to head", "");
    lines.push(
      "How often the row outscored the column when both sat at the same table (n games).",
      "",
    );
    lines.push(`| | ${ids.join(" | ")} |`);
    lines.push(`|---|${ids.map(() => "---").join("|")}|`);
    for (const a of ids) {
      const row = ids.map((b) => {
        const cell = s.headToHead[a]?.[b];
        return a === b || !cell ? "" : `${pct(cell.rate)} (${cell.n})`;
      });
      lines.push(`| ${a} | ${row.join(" | ")} |`);
    }
    lines.push("");
  }

  lines.push("## Seat check", "");
  lines.push(
    "Mean score by seat over every finished game (seat 1 moves first). With rotation on, every contestant sits in every seat equally often, so a seat advantage shows here and cancels out above.",
    "",
  );
  lines.push(`| ${s.seatMeans.map((_, i) => `Seat ${i + 1}`).join(" | ")} |`);
  lines.push(`|${s.seatMeans.map(() => "---").join("|")}|`);
  lines.push(`| ${s.seatMeans.map((m) => fixed(m)).join(" | ")} |`, "");
  return lines.join("\n");
}
