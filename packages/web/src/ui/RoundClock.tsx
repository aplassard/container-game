// The fixed close of a sealed delivery round (R-AUC-7, owner decision 2026-11-18): every round
// closes at its bid window end, the same time for everyone and never earlier, even when every bid
// is in. Shown as a countdown in the bid composer, on the auction stage and in the status panel.

import { useNow } from "./PlayerStatus.js";

/** "12s" or "1:05": the time left until `end` (epoch ms), never negative. */
export function leftText(end: number, now: number): string {
  const secs = Math.max(0, Math.ceil((end - now) / 1000));
  return secs >= 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : `${secs}s`;
}

/**
 * "closes in 12s" for a round closing at `closesAt` (ISO), or nothing without a close time (an
 * old game whose round closes on its last bid, or a demo view without deadlines).
 */
export function RoundClock({
  closesAt,
  prefix = "closes in",
  testId = "round-clock",
}: {
  closesAt: string | null | undefined;
  prefix?: string;
  testId?: string;
}) {
  const end = closesAt ? Date.parse(closesAt) : Number.NaN;
  const now = useNow(Number.isFinite(end), 250);
  if (!Number.isFinite(end)) return null;
  return (
    <span
      className="round-clock"
      data-testid={testId}
      data-closes-at={closesAt ?? ""}
      title={`The round closes at ${new Date(end).toLocaleTimeString()}, for everyone`}
    >
      <span className="round-clock-dot" aria-hidden="true" />
      {prefix} {leftText(end, now)}
    </span>
  );
}
