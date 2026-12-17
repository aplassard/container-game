import { useSyncExternalStore } from "react";
import { SPEEDS, type Speed } from "../boot.js";
import type { LocalClient } from "../local/local-client.js";

const LABELS: Record<Speed, string> = {
  slow: "Slow",
  normal: "Normal",
  fast: "Fast",
  turbo: "Turbo",
};

export function DemoControls({ client }: { client: LocalClient }) {
  const state = useSyncExternalStore(
    (cb) => client.onChange(cb),
    () => `${client.delay}|${client.autoplaying}`,
  );
  const [delay, autoplay] = state.split("|");
  return (
    <div className="demo-controls" data-testid="demo-controls">
      <label className="bot-speed">
        Bots
        <select
          aria-label="Bot speed"
          value={delay}
          onChange={(e) => client.setBotDelay(Number(e.currentTarget.value))}
        >
          {(Object.keys(SPEEDS) as Speed[]).map((s) => (
            <option key={s} value={SPEEDS[s]}>
              {LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="toggle" title="Auto-play my seat">
        <input
          type="checkbox"
          aria-label="Auto-play my seat"
          checked={autoplay === "true"}
          onChange={(e) => client.setAutoplay(e.currentTarget.checked)}
          data-testid="autoplay-toggle"
        />
        <span className="toggle-track" aria-hidden="true" />
        <span>
          Auto-play<span className="toggle-text"> my seat</span>
        </span>
      </label>
    </div>
  );
}
