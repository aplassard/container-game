// The viewer's private scoring card.

import type { Color, ScoringRow } from "@container/engine";
import { SCORING_ROWS } from "@container/engine";
import { capitalize } from "../game/seats.js";
import { Box } from "./Box.js";
import { useGame } from "./context.js";

const ROW_VALUE: Record<ScoringRow, string> = {
  ten: "$10",
  twoValue: "$10/$5",
  six: "$6",
  four: "$4",
  two: "$2",
};

export function ScoringCardView({ rows }: { rows: { row: ScoringRow; color: Color }[] }) {
  return (
    <ol className="card-rows">
      {rows.map(({ row, color }) => (
        <li key={row} className={`card-row card-${row}`}>
          <Box color={color} size={13} />
          <span className="card-color">{color}</span>
          <span className="card-value">{ROW_VALUE[row]}</span>
        </li>
      ))}
    </ol>
  );
}

export function YouPanel() {
  const { view } = useGame();
  const card = view.you.scoringCard;
  const rows = SCORING_ROWS.map((row) => ({ row, color: card[row] }));
  return (
    <section className="panel you-card" aria-label="Your scoring card">
      <h2 className="panel-title">
        Secret scoring card
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <rect x="5" y="10" width="14" height="11" rx="2" />
          <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
        </svg>
      </h2>
      <ScoringCardView rows={rows} />
      <p className="card-note">
        {capitalize(card.twoValue)} pays $10 with all five colours on your island, otherwise $5.
      </p>
    </section>
  );
}
