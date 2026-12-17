import { GAME_END_EMPTY_COLORS } from "@container/engine";
import type { CSSProperties, ReactNode } from "react";
import { COLORS } from "../game/counts.js";
import type { ConnectionStatus } from "../store/reducer.js";
import { Box } from "./Box.js";
import { useGame, useTurnMoves } from "./context.js";

export function Logo() {
  return (
    <span className="logo" aria-hidden="true">
      <svg viewBox="0 0 40 24" aria-hidden="true">
        <rect x="1" y="9" width="18" height="12" rx="1.5" fill="#e5484d" />
        <rect x="21" y="9" width="18" height="12" rx="1.5" fill="#3d8bf2" />
        <rect x="11" y="1" width="18" height="7" rx="1.5" fill="#f2c443" />
        <path
          d="M5 11v8M9 11v8M13 11v8M25 11v8M29 11v8M33 11v8"
          stroke="#000"
          strokeOpacity=".25"
        />
      </svg>
    </span>
  );
}

export function SupplyTracker() {
  const { view } = useGame();
  const empty = COLORS.filter((c) => view.supply.containers[c] === 0).length;
  const left = GAME_END_EMPTY_COLORS - empty;
  return (
    <section className="supply" data-testid="supply" aria-label="Container supply">
      <span className="supply-label">Supply</span>
      {COLORS.map((c) => {
        const n = view.supply.containers[c];
        return (
          <span
            key={c}
            className={`supply-item${n === 0 ? " supply-empty" : n <= 2 ? " supply-low" : ""}`}
            data-anchor={`supply:${c}`}
            title={`${n} ${c} left in the supply`}
          >
            <Box color={c} size={12} dim={n === 0} />
            <span className="supply-n">{n}</span>
          </span>
        );
      })}
      <span className={`supply-end${left <= 1 ? " supply-end-near" : ""}`}>
        {left <= 0
          ? "Last turn"
          : left === 1
            ? "1 more empty colour ends the game"
            : "Game ends at 2 empty colours"}
      </span>
    </section>
  );
}

export function TurnIndicator() {
  const { view, nameOf, colorOf, me } = useGame();
  if (view.phase === "finished") return <div className="turn">Game over</div>;
  if (view.phase === "ending") return <div className="turn">Settling the last Bank auctions…</div>;
  const p = view.turn.activePlayer;
  const style = { "--pc": colorOf(p) } as CSSProperties;
  const left = Math.max(0, 2 - view.turn.actionsUsed);
  const step =
    view.turn.step === "interest"
      ? "paying interest"
      : view.turn.step === "bankAuctions"
        ? "Bank auctions"
        : null;
  return (
    <div className="turn" style={style} data-testid="turn-indicator">
      <span className="turn-swatch" aria-hidden="true" />
      <span className="turn-name" title={nameOf(p)}>
        {p === me ? "Your turn" : `${nameOf(p)}'s turn`}
      </span>
      {step ? (
        <span className="turn-step">{step}</span>
      ) : (
        <span className="pips" role="img" aria-label={`${left} of 2 actions left`}>
          <span className={`pip${left >= 1 ? " pip-on" : ""}`} />
          <span className={`pip${left >= 2 ? " pip-on" : ""}`} />
          <span className="pips-label">
            {left} action{left === 1 ? "" : "s"} left
          </span>
        </span>
      )}
    </div>
  );
}

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
  auth: "Link not accepted",
  error: "Error",
};

export function ConnectionBadge({ status, demo }: { status: ConnectionStatus; demo: boolean }) {
  return (
    <span className={`conn conn-${status}`} data-testid="connection">
      <span className="conn-dot" aria-hidden="true" />
      {demo && status === "live" ? "Demo" : STATUS_TEXT[status]}
    </span>
  );
}

export function TopBar({ children }: { children?: ReactNode }) {
  const moves = useTurnMoves();
  const port = Number(new URLSearchParams(window.location.search).get("setup"));
  return (
    <header className="topbar">
      <div className="brand">
        <Logo />
        <span className="wordmark">Container</span>
      </div>
      {moves ? null : <TurnIndicator />}
      <SupplyTracker />
      <div className="topbar-end">
        {Number.isInteger(port) && port > 0 && port <= 65535 ? (
          <a className="btn btn-ghost btn-small" href={`http://127.0.0.1:${port}/setup`}>
            Setup
          </a>
        ) : null}
        {children}
      </div>
    </header>
  );
}
