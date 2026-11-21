// The final scoring ceremony: every scoring card is revealed, the discarded colour is crossed out,
// each card row and the leftovers, loans and cash are tallied, and the ranking ends on a podium
// (with confetti in the container colours). The steps play one after another; "Show all" jumps
// to the end, and with reduced motion everything is shown at once.

import type { Color, GameEndReason, PlayerScore, Scores, ScoringRow } from "@container/engine";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { CONTAINER_HEX } from "../game/seats.js";
import { Box } from "./Box.js";
import { useGame } from "./context.js";
import { useTweened } from "./Money.js";
import { prefersReducedMotion } from "./motion.js";

const ROW_LABEL: Record<ScoringRow, string> = {
  ten: "$10",
  twoValue: "$10/$5",
  six: "$6",
  four: "$4",
  two: "$2",
};

/** The reveal steps, in order. */
const STEPS = [
  "cards",
  "discard",
  "rows",
  "leftovers",
  "loans",
  "cash",
  "total",
  "podium",
] as const;
type Step = (typeof STEPS)[number];
const STEP_MS: Record<Step, number> = {
  cards: 900,
  discard: 1100,
  rows: 1500,
  leftovers: 1000,
  loans: 900,
  cash: 900,
  total: 1300,
  podium: 0,
};

function useReveal(instant: boolean): { at: number; showAll: () => void } {
  const reduced = useMemo(() => prefersReducedMotion(), []);
  const [at, setAt] = useState(reduced || instant ? STEPS.length - 1 : 0);
  useEffect(() => {
    if (at >= STEPS.length - 1) return;
    const step = STEPS[at] ?? "podium";
    const t = setTimeout(() => setAt((x) => x + 1), STEP_MS[step]);
    return () => clearTimeout(t);
  }, [at]);
  return { at, showAll: () => setAt(STEPS.length - 1) };
}

function Tally({ value, show, testId }: { value: number; show: boolean; testId?: string }) {
  const shown = useTweened(show ? value : 0, 900);
  return (
    <span className="tally" data-testid={testId} data-value={show ? value : undefined}>
      {show ? `${shown < 0 ? "−" : ""}$${Math.abs(shown)}` : "·"}
    </span>
  );
}

function ordinal(rank: number): string {
  return rank === 1 ? "1st" : rank === 2 ? "2nd" : rank === 3 ? "3rd" : `${rank}th`;
}

function PlayerColumn({
  score,
  at,
  winner,
  shared,
  tiedOnTotal,
}: {
  score: PlayerScore;
  at: number;
  winner: boolean;
  shared: boolean;
  /** Another player has the same total: the factory containers break the tie. */
  tiedOnTotal: boolean;
}) {
  const { nameOf, colorOf, me } = useGame();
  const reached = (s: Step) => at >= STEPS.indexOf(s);
  const { island, leftovers, loans } = score;
  const discard = island.discard;
  const style = { "--pc": colorOf(score.player) } as CSSProperties;
  const leftoverCount =
    leftovers.ship.count +
    leftovers.holdingArea.count +
    leftovers.harbor.count +
    leftovers.factory.count;
  return (
    <section
      className={`score-col${winner && reached("podium") ? " score-winner" : ""}${score.player === me ? " score-mine" : ""}`}
      style={style}
      data-testid={`score-${score.player}`}
      aria-label={`${nameOf(score.player)}: $${score.total}`}
    >
      <header className="score-head">
        <span className="score-dot" aria-hidden="true" />
        <span className="score-name">{nameOf(score.player)}</span>
        {reached("podium") ? (
          <span className="score-rank" data-testid={`rank-${score.player}`}>
            {winner ? (shared ? "Shared win" : "Winner") : ordinal(score.rank)}
          </span>
        ) : null}
      </header>
      <div className={`score-card${reached("cards") ? " score-card-open" : ""}`}>
        <div className="score-card-inner">
          <div className="score-card-back" aria-hidden="true">
            <span>Container</span>
          </div>
          <ol className="score-rows" aria-label="Scoring card">
            {island.rows.map((r) => {
              const discarded = discard?.color === r.color && reached("discard");
              const before = island.containers[r.color];
              return (
                <li
                  key={r.row}
                  className={`score-row${discarded ? " score-row-discarded" : ""}`}
                  data-testid={discarded ? `discard-${score.player}` : undefined}
                >
                  <Box color={r.color} size={15} />
                  <span className="score-row-value">
                    {r.row === "twoValue" && reached("rows") ? `$${r.value}` : ROW_LABEL[r.row]}
                  </span>
                  <span className="score-row-count">
                    {discarded ? <s>×{before}</s> : `×${reached("discard") ? r.count : before}`}
                  </span>
                  <Tally value={r.total} show={reached("rows")} />
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      {discard && reached("discard") ? (
        <p className="score-note">
          {discard.count} {colorWord(discard.color)} discarded
          {discard.reason === "twoValueTied"
            ? " (the $10/$5 colour tied for most)"
            : discard.reason === "lowestValue"
              ? " (tie: the cheapest colour)"
              : " (most common)"}
        </p>
      ) : (
        <p className="score-note">
          {island.discard === null && reached("discard") ? "Empty island" : " "}
        </p>
      )}
      <dl className="score-lines">
        <div>
          <dt>Island</dt>
          <dd>
            <Tally value={island.total} show={reached("rows")} />
          </dd>
        </div>
        <div>
          <dt>Leftovers{leftoverCount ? ` (${leftoverCount})` : ""}</dt>
          <dd>
            <Tally value={leftovers.total} show={reached("leftovers")} />
          </dd>
        </div>
        <div>
          <dt>Loans{loans.count ? ` (${loans.count})` : ""}</dt>
          <dd>
            <Tally value={loans.total} show={reached("loans")} />
          </dd>
        </div>
        <div>
          <dt>Cash</dt>
          <dd>
            <Tally value={score.cash} show={reached("cash")} />
          </dd>
        </div>
        {tiedOnTotal && reached("podium") ? (
          <div className="score-tie" data-testid={`tie-${score.player}`}>
            <dt>Tie on total — factory containers left</dt>
            <dd>{score.factoryContainers}</dd>
          </div>
        ) : null}
        <div className="score-total">
          <dt>Total</dt>
          <dd>
            <Tally value={score.total} show={reached("total")} testId={`total-${score.player}`} />
          </dd>
        </div>
      </dl>
    </section>
  );
}

function colorWord(c: Color): string {
  return c;
}

const CONFETTI_COLORS: Color[] = ["red", "yellow", "green", "blue", "white"];

function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 90 }, (_, i) => ({
        id: i,
        color: CONTAINER_HEX[CONFETTI_COLORS[i % 5] ?? "red"],
        left: (i * 37) % 100,
        delay: ((i * 53) % 100) / 40,
        drift: ((i * 29) % 40) - 20,
        spin: (i * 71) % 360,
        dur: 2.6 + ((i * 17) % 20) / 10,
      })),
    [],
  );
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p) => (
        <span
          key={p.id}
          className="confetti-piece"
          style={
            {
              left: `${p.left}%`,
              background: p.color,
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.dur}s`,
              "--drift": `${p.drift}vw`,
              "--spin": `${p.spin}deg`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

function Podium({ scores }: { scores: Scores }) {
  const { nameOf, colorOf } = useGame();
  const top = scores.ranking.slice(0, 3);
  // Classic podium order: 2nd, 1st, 3rd.
  const order = [top[1], top[0], top[2]].filter((p): p is number => p !== undefined);
  return (
    <ol className="podium" aria-label="Ranking">
      {order.map((p) => {
        const s = scores.players[p];
        if (!s) return null;
        const style = { "--pc": colorOf(p) } as CSSProperties;
        return (
          <li key={p} className={`podium-step podium-${s.rank}`} style={style}>
            <span className="podium-name">{nameOf(p)}</span>
            <span className="podium-total">${s.total}</span>
            <span className="podium-block">{s.rank}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function Ceremony({
  scores,
  endReason = "supplyExhausted",
  onClose,
  instant = false,
}: {
  scores: Scores;
  /**
   * Why the game ended: a dead economy (R-RULE-36), or one of the seats still playing (R-RULE-37),
   * gets one line of explanation.
   */
  endReason?: GameEndReason;
  onClose: () => void;
  /** Show the end result at once (the ceremony was already watched). */
  instant?: boolean;
}) {
  const { nameOf, me } = useGame();
  const { at, showAll } = useReveal(instant);
  const done = at >= STEPS.length - 1;
  const reduced = useMemo(() => prefersReducedMotion(), []);
  const shared = scores.winners.length > 1;
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    heading.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      const el = root.current;
      if (e.key !== "Tab" || !el) return;
      // Keep Tab inside the ceremony.
      const items = [...el.querySelectorAll<HTMLElement>("button:not([disabled])")];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !el.contains(active) || active === heading.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !el.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const names = scores.winners.map(nameOf);
  const listed =
    names.length <= 1
      ? (names[0] ?? "")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const winnerText = shared
    ? `Shared victory: ${listed}`
    : scores.winners[0] === me
      ? "You win!"
      : `${nameOf(scores.winners[0] ?? 0)} wins`;
  return (
    <div
      ref={root}
      className="ceremony"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ceremony-title"
      data-testid="final-scoring"
    >
      {done && !reduced && !instant ? <Confetti /> : null}
      <div className="ceremony-inner">
        <header className="ceremony-head">
          <div>
            <span className="eyebrow">Final scoring</span>
            <h2 id="ceremony-title" ref={heading} tabIndex={-1}>
              {done ? (
                <span data-testid="winner" data-winners={scores.winners.join(",")}>
                  {winnerText}
                </span>
              ) : (
                "The cards are revealed…"
              )}
            </h2>
            {endReason === "deadEconomy" ? (
              <p className="ceremony-reason" data-testid="end-reason">
                The game ended early: no one could act any more.
              </p>
            ) : endReason === "idleSeats" ? (
              <p className="ceremony-reason" data-testid="end-reason">
                The game ended early: the players still taking their turns could not act any more.
              </p>
            ) : null}
          </div>
          <div className="ceremony-actions">
            {!done ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={showAll}
                data-testid="show-all"
              >
                Show all
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={onClose}
              data-testid="close-scoring"
            >
              See the board
            </button>
          </div>
        </header>
        {done ? <Podium scores={scores} /> : null}
        <div
          className="score-cols"
          style={{ gridTemplateColumns: `repeat(${scores.players.length}, minmax(0, 1fr))` }}
        >
          {scores.players.map((s) => (
            <PlayerColumn
              key={s.player}
              score={s}
              at={at}
              winner={scores.winners.includes(s.player)}
              shared={shared}
              tiedOnTotal={scores.players.some((o) => o.player !== s.player && o.total === s.total)}
            />
          ))}
        </div>
        <p className="ceremony-foot muted">
          Total = island + leftovers + loans + cash. Ties are broken by the most containers left in
          the factory district.
        </p>
      </div>
    </div>
  );
}
