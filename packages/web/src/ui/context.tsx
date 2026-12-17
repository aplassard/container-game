import type { PlayerId } from "@container/engine";
import { createContext, useContext } from "react";
import type { SeatInfo, ServedView, StateSnapshot } from "../client/api.js";
import { playerColor } from "../game/seats.js";

export interface GameInfo {
  snapshot: StateSnapshot;
  view: ServedView;
  me: PlayerId;
  seats: SeatInfo[];
  nameOf: (player: PlayerId) => string;
  colorOf: (player: PlayerId) => string;
}

const Ctx = createContext<GameInfo | null>(null);

export function makeGameInfo(snapshot: StateSnapshot): GameInfo {
  const seats = snapshot.seats;
  return {
    snapshot,
    view: snapshot.view,
    me: snapshot.you,
    seats,
    nameOf: (p) => seats.find((s) => s.seat === p)?.name ?? `Player ${p + 1}`,
    colorOf: playerColor,
  };
}

export const GameProvider = Ctx.Provider;

export function useTurnMoves() {
  const { snapshot } = useGame();
  return snapshot.decisions.find((d) => d.kind === "turn")?.moves;
}

export function useGame(): GameInfo {
  const info = useContext(Ctx);
  if (!info) throw new Error("useGame outside a GameProvider");
  return info;
}
