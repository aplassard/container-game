// A banner that sweeps across the sea map when the turn passes to another player.

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useGame } from "./context.js";
import { prefersReducedMotion } from "./motion.js";

const SHOW_MS = 1500;

export function TurnBanner() {
  const { view, me, nameOf, colorOf } = useGame();
  const active = view.phase === "playing" ? view.turn.activePlayer : null;
  const last = useRef(active);
  const [shown, setShown] = useState<{ player: number; key: number } | null>(null);
  useEffect(() => {
    if (active === last.current) return;
    last.current = active;
    if (active === null || prefersReducedMotion()) return;
    setShown({ player: active, key: Date.now() });
    const t = setTimeout(() => setShown(null), SHOW_MS);
    return () => clearTimeout(t);
  }, [active]);
  if (!shown) return null;
  const style = { "--pc": colorOf(shown.player) } as CSSProperties;
  return (
    <div className="turn-banner" style={style} key={shown.key} aria-hidden="true">
      <span>{shown.player === me ? "Your turn" : `${nameOf(shown.player)}'s turn`}</span>
    </div>
  );
}
