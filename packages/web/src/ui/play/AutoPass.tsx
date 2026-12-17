// "Auto-pass my turns": while on, each of the human's open decisions gets the default choice
// (end the turn, bid nothing, accept the sale, …) after a short pause, so the human can watch the
// game play on without answering. A visible, ordinary player choice: the same defaults a missed
// deadline would apply, but submitted as the human's own, so the seat is not idle (R-RULE-37).
// The game still ends only by the supply or a dead economy: if the human still has cash while
// everyone else is stranded, its passes keep the game going.

import { useEffect, useRef } from "react";
import { defaultFor } from "../../game/choices.js";
import { useGame } from "../context.js";
import { usePlay } from "./context.js";

const PAUSE_MS = 350;

export function AutoPasser() {
  const { snapshot, view } = useGame();
  const { autoPass, busy, send, composer } = usePlay();
  // Never act under an open dialog (for example End turn while a turn dialog is being filled in).
  const dialogOpen = composer !== null;
  const next = snapshot.decisions[0] ?? null;
  // The latest decision and sender, read when the timer fires (the effect is keyed by the id).
  const latest = useRef({ next, send });
  latest.current = { next, send };
  const id = next?.id ?? null;
  const finished = view.phase === "finished";
  useEffect(() => {
    if (!autoPass || busy || dialogOpen || id === null || finished) return;
    const t = setTimeout(() => {
      const d = latest.current.next;
      if (!d || d.id !== id) return;
      const built = defaultFor(d);
      if (built.ok) void latest.current.send(d.id, built.choice);
    }, PAUSE_MS);
    return () => clearTimeout(t);
  }, [autoPass, busy, dialogOpen, id, finished]);
  return null;
}

export function AutoPassToggle() {
  const { autoPass, setAutoPass } = usePlay();
  return (
    <label className="toggle autopass" title="Submit the default for each of your decisions">
      <input
        type="checkbox"
        aria-label="Auto-pass my turns"
        checked={autoPass}
        onChange={(e) => setAutoPass(e.target.checked)}
        data-testid="auto-pass"
      />
      <span className="toggle-track" aria-hidden="true" />
      <span>
        Auto-pass<span className="toggle-text"> my turns</span>
      </span>
    </label>
  );
}
