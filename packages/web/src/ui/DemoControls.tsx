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
      <fieldset className="seg-group">
        <legend className="seg-label">Bots</legend>
        <span className="seg">
          {(Object.keys(SPEEDS) as Speed[]).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={String(SPEEDS[s]) === delay}
              className={`seg-btn${String(SPEEDS[s]) === delay ? " seg-on" : ""}`}
              onClick={() => client.setBotDelay(SPEEDS[s])}
            >
              {LABELS[s]}
            </button>
          ))}
        </span>
      </fieldset>
      <label className="toggle">
        <input
          type="checkbox"
          checked={autoplay === "true"}
          onChange={(e) => client.setAutoplay(e.currentTarget.checked)}
          data-testid="autoplay-toggle"
        />
        <span className="toggle-track" aria-hidden="true" />
        <span className="toggle-text">Auto-play my seat</span>
      </label>
    </div>
  );
}
