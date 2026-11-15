// The viewer's secrets: cash in hand and the scoring card, always visible.

import type { Color, ScoringRow } from "@container/engine";
import { SCORING_ROWS } from "@container/engine";
import { Box } from "./Box.js";
import { useGame } from "./context.js";
import { Money } from "./Money.js";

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
  const escrow = view.you.delivery?.escrow ?? 0;
  return (
    <section className="panel you-panel" aria-label="Your cash and scoring card">
      <div className="you-cash">
        <span className="eyebrow">Your cash</span>
        <Money value={view.you.cash} className="you-cash-value" testId="your-cash" />
        {escrow > 0 ? <span className="escrow">+ ${escrow} sealed in a bid</span> : null}
      </div>
      <div className="you-card">
        <span className="eyebrow">Secret scoring card</span>
        <ScoringCardView rows={rows} />
        <p className="card-note">
          The $10/$5 colour pays $10 only if your island has all five colours.
        </p>
      </div>
    </section>
  );
}
