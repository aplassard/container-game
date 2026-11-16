import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SeqEvent } from "../client/api.js";
import { describeEvent, type LogIcon } from "../game/describe.js";
import { useGame } from "./context.js";

const ICONS: Record<LogIcon, ReactNode> = {
  turn: <path d="M3 8h8M8 4l4 4-4 4" />,
  build: <path d="M2 13V7l4 2V7l4 2V3h3v10Z" />,
  produce: <path d="M3 5h10v7H3ZM6 5v7M10 5v7" />,
  buy: <path d="M3 4h2l1.5 7h6l1-5H6M7 14h.01M12 14h.01" />,
  sail: <path d="M2 11h12l-2 3H4ZM8 2v8M8 3l4 6H8" />,
  loan: <path d="M3 4h10v8H3ZM3 7h10M6 10h2" />,
  bank: <path d="M2 6l6-3 6 3M3 6v6M6 6v6M10 6v6M13 6v6M2 13h12" />,
  auction: <path d="M3 13h7M5 4l4 4M8 2l4 4M4 7l3-3M9 9l3-3M7 6l5 5" />,
  deliver: <path d="M2 9h12M4 9V5h8v4M5 12h6" />,
  money: <path d="M8 2v12M11 5H6.5a2 2 0 0 0 0 4h3a2 2 0 0 1 0 4H5" />,
  warning: <path d="M8 2l6 11H2ZM8 6v4M8 12h.01" />,
  end: <path d="M4 14V2M4 3h8l-2 3 2 3H4" />,
};

export function LogIconView({ icon }: { icon: LogIcon }) {
  return (
    <svg className={`log-icon log-icon-${icon}`} viewBox="0 0 16 16" aria-hidden="true">
      {ICONS[icon]}
    </svg>
  );
}

/** At most one announcement every few seconds: the newest (up to three) lines since the last. */
function useThrottledAnnouncement(
  newest: number,
  lines: readonly { seq: number; line: { text: string } }[],
): string {
  const [text, setText] = useState("");
  const lastSeq = useRef(newest);
  const lastAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(lines);
  latest.current = lines;
  useEffect(() => {
    if (newest <= lastSeq.current || timer.current) return;
    const flush = () => {
      timer.current = null;
      const fresh = latest.current.filter((l) => l.seq > lastSeq.current);
      if (fresh.length === 0) return;
      lastSeq.current = fresh[0]?.seq ?? lastSeq.current;
      lastAt.current = Date.now();
      setText(
        fresh
          .slice(0, 3)
          .map((l) => l.line.text)
          .reverse()
          .join(" "),
      );
    };
    const wait = Math.max(0, lastAt.current + ANNOUNCE_EVERY_MS - Date.now());
    timer.current = setTimeout(flush, wait);
  }, [newest]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return text;
}

const ANNOUNCE_EVERY_MS = 4000;

export function EventLog({ events }: { events: readonly SeqEvent[] }) {
  const { nameOf, me } = useGame();
  const lines = useMemo(() => {
    const out: { seq: number; line: NonNullable<ReturnType<typeof describeEvent>> }[] = [];
    for (let i = events.length - 1; i >= 0 && out.length < 250; i--) {
      const e = events[i];
      if (!e) continue;
      const line = describeEvent(e, nameOf, me);
      if (line) out.push({ seq: e.seq, line });
    }
    return out;
  }, [events, nameOf, me]);
  const announcement = useThrottledAnnouncement(lines[0]?.seq ?? 0, lines);
  return (
    <section className="panel log-panel" aria-label="Game log">
      <h2 className="panel-title">Harbor log</h2>
      {/* The list itself is not a live region (in a fast game it changes many times a second);
          a throttled summary of the newest lines is announced instead. */}
      <p className="sr-only" role="status" aria-live="polite" data-testid="log-announcer">
        {announcement}
      </p>
      <ol className="log" data-testid="event-log" aria-label="Game events, newest first">
        {lines.map(({ seq, line }) => (
          <li
            key={seq}
            className={`log-line${line.mine ? " log-mine" : ""}${line.major ? " log-major" : ""}`}
          >
            <LogIconView icon={line.icon} />
            <span>{line.text}</span>
          </li>
        ))}
        {lines.length === 0 ? <li className="log-empty muted">Nothing has happened yet.</li> : null}
      </ol>
    </section>
  );
}
