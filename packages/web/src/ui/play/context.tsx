// Submitting choices: one place that talks to the session, tracks "sending…", shows rejections
// inline and turns already_resolved / not_owner into a notice. No optimistic state: the board
// changes only when the events and the next snapshot arrive.

import type { Choice } from "@container/engine";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import type { GameSession } from "../../store/session.js";

export type Composer =
  | { kind: "build" }
  | { kind: "produce" }
  | { kind: "factoryPurchase"; seller?: number }
  | { kind: "harborPurchase" }
  | { kind: "sail"; to?: "ocean" | "island" | "bank" | { harbor: number } }
  | { kind: "reprice"; district?: "factory" | "harbor" }
  | { kind: "callBank"; lot?: string }
  | { kind: "loan" }
  | { kind: "decision"; id: number };

export interface Play {
  busy: boolean;
  error: string | null;
  notice: string | null;
  composer: Composer | null;
  open(c: Composer): void;
  close(): void;
  clearNotice(): void;
  clearError(): void;
  /** "Auto-pass my turns": the default is submitted for each of the human's decisions. */
  autoPass: boolean;
  setAutoPass(on: boolean): void;
  /** Sends a choice; resolves true when accepted. */
  send(decisionId: number, choice: Choice): Promise<boolean>;
}

const Ctx = createContext<Play | null>(null);

export function PlayProvider({ session, children }: { session: GameSession; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [composer, setComposer] = useState<Composer | null>(null);
  const [autoPass, setAutoPassState] = useState(false);
  const setAutoPass = useCallback((on: boolean) => {
    setAutoPassState(on);
    if (on) setComposer(null);
  }, []);

  const clearError = useCallback(() => setError(null), []);
  const send = useCallback(
    async (decisionId: number, choice: Choice): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const result = await session.submit(decisionId, choice);
        switch (result.status) {
          case "accepted":
            setComposer(null);
            return true;
          case "rejected":
            setError(result.reason);
            return false;
          case "already_resolved":
            setComposer(null);
            // After a retry this is usually our own first attempt that went through.
            if (
              result.resolution.by === "player" &&
              JSON.stringify(result.resolution.choice) === JSON.stringify(choice)
            )
              return true;
            setNotice(
              result.resolution.by === "timeout"
                ? "Too late: the time for that decision ran out and the default was applied."
                : "That decision was already made.",
            );
            return false;
          case "not_owner":
            setComposer(null);
            setNotice("That decision is no longer open.");
            return false;
          case "auth":
            setComposer(null);
            setNotice("This seat link is no longer valid: your choice was not sent.");
            return false;
          case "error":
            setError(
              result.unconfirmed
                ? "We could not confirm your choice — checking… If this dialog stays open, it was not received: try again."
                : `${result.message} Your choice was not sent; try again.`,
            );
            return false;
        }
      } finally {
        setBusy(false);
      }
    },
    [session],
  );

  const value = useMemo<Play>(
    () => ({
      busy,
      error,
      notice,
      composer,
      open: (c) => {
        setError(null);
        setComposer(c);
      },
      close: () => {
        setError(null);
        setComposer(null);
      },
      clearNotice: () => setNotice(null),
      clearError,
      autoPass,
      setAutoPass,
      send,
    }),
    [busy, error, notice, composer, send, autoPass, setAutoPass, clearError],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePlay(): Play {
  const play = useContext(Ctx);
  if (!play) throw new Error("usePlay outside a PlayProvider");
  return play;
}

/** Optional access (components that render with or without play controls). */
export function useMaybePlay(): Play | null {
  return useContext(Ctx);
}
