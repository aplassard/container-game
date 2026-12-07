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
      "One deal only: no intervals. Play more games before reading much into the gaps.",
      "",
    );
  }

  if (s.games.finished === 0) {
    lines.push("No finished games yet: nothing to rank.", "");
    return lines.join("\n");
  }

  const rating = (n: number): string => fixed(n, 0);
  lines.push("## Leaderboard", "");
  lines.push(
    `| # | Contestant | Kind | Games | Win rating | Wins vs ${s.players - 1} average | Win rate | Mean place | Placement rating |`,
  );
  lines.push("|---|---|---|---|---|---|---|---|---|");
  s.contestants.forEach((c, i) => {
    lines.push(
      `| ${i + 1} | ${c.id} | ${c.kind} | ${c.games} | ${ci(c.winRating, rating, wide)} | ${ci(c.winVsAverage, pct, wide)} | ${ci(c.winRate, pct, wide)} | ${ci(c.meanPlace, (n) => fixed(n, 2), wide)} | ${ci(c.placementRating, rating, wide)} |`,
    );
  });
  lines.push(
    "",
    "Only the finishing order counts: a win by one point is as good as a win by fifty, and no figure here uses point margins.",
    "",
    `- **Win rating** (the order of the table): how likely each contestant is to win a table, fitted to who won every game given who else sat there, so a win over strong opponents counts for more. Elo scale: 1000 is the average contestant of this run, and +400 is 10:1 odds.`,
    `- **Wins vs ${s.players - 1} average**: the same rating as the chance of winning a ${s.players}-player game against average opponents (an even table is ${pct(1 / s.players)}).`,
    "- **Win rate**: the games actually won, against whoever was at the table. A shared win counts 1/k.",
    "- **Mean place**: 1 is first. Ties use the game's own tie-break (containers left in the factory district).",
    "- **Placement rating**: the whole finishing order, as pairwise placements (who finished ahead of whom), on the same scale. It credits a steady second place that the win rating ignores.",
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
      "How often the row finished ahead of the column when both sat at the same table (n games).",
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
    "By seat over every finished game (seat 1 moves first). A league or a rotated schedule spreads every contestant evenly over the seats, so a seat advantage shows here and cancels out above (a fixed schedule without rotation does not).",
    "",
  );
  lines.push(`| | ${s.seats.map((_, i) => `Seat ${i + 1}`).join(" | ")} |`);
  lines.push(`|---|${s.seats.map(() => "---").join("|")}|`);
  lines.push(`| Win rate | ${s.seats.map((x) => pct(x.winRate)).join(" | ")} |`);
  lines.push(`| Mean place | ${s.seats.map((x) => fixed(x.meanPlace, 2)).join(" | ")} |`, "");

  lines.push("## Final scores (information only)", "");
  lines.push(
    "Mean final score in game dollars. It is not a measure of strength: totals swing widely from deal to deal, and only the order at the end of a game matters.",
    "",
  );
  lines.push("| Contestant | Mean score |");
  lines.push("|---|---|");
  for (const c of s.contestants) lines.push(`| ${c.id} | ${fixed(c.meanScore)} |`);
  lines.push("");
  return lines.join("\n");
}
