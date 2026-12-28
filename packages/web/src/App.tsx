import type { PublicPlayer } from "@container/engine";
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { LocalClient } from "./local/local-client.js";
import type { GameSession } from "./store/session.js";
import { Animator } from "./ui/Animator.js";
import { AuctionStage } from "./ui/AuctionStage.js";
import { Ceremony } from "./ui/Ceremony.js";
import { GameProvider, makeGameInfo } from "./ui/context.js";
import { DemoControls } from "./ui/DemoControls.js";
import { EventLog } from "./ui/EventLog.js";
import { HowToPlay } from "./ui/HowToPlay.js";
import { NowPanel } from "./ui/NowPanel.js";
import { PlayerBoard } from "./ui/PlayerBoard.js";
import { ActionPanel, ComposerHost } from "./ui/play/ActionPanel.js";
import { AutoPasser, AutoPassToggle } from "./ui/play/AutoPass.js";
import { PlayProvider } from "./ui/play/context.js";
import { SeaMap } from "./ui/SeaMap.js";
import { ConnectionBadge, Logo, TopBar } from "./ui/TopBar.js";
import { TurnBanner } from "./ui/TurnBanner.js";
import { YouPanel } from "./ui/YouPanel.js";

export function Splash({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="splash">
      <div className="splash-card">
        <Logo />
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

/** Opponents in turn order after the viewer, so the board strip reads like the table. */
export function opponentsInOrder(players: readonly PublicPlayer[], me: number): PublicPlayer[] {
  const n = players.length;
  return Array.from({ length: n - 1 }, (_, i) => players[(me + 1 + i) % n]).filter(
    (p): p is PublicPlayer => p !== undefined,
  );
}

export function App({
  session,
  demo,
  leave,
}: {
  session: GameSession;
  demo?: LocalClient;
  leave?: () => void;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  useEffect(() => {
    session.start();
    return () => session.stop();
  }, [session]);
  const info = useMemo(
    () => (state.snapshot ? makeGameInfo(state.snapshot) : null),
    [state.snapshot],
  );
  const [scoresOpen, setScoresOpen] = useState(true);
  const [scoresSeen, setScoresSeen] = useState(false);

  if (state.status === "auth") {
    return (
      <Splash title="This link is not valid for this game">
        <p>
          Open the link printed by <code>npm start</code> again.
        </p>
      </Splash>
    );
  }
  if (!info) {
    return (
      <Splash
        title={
          state.status === "connecting" && state.error
            ? "Waiting for the game server…"
            : "Joining the table…"
        }
      >
        {state.error ? (
          <p className="muted">{state.error} Retrying.</p>
        ) : (
          <div className="spinner" />
        )}
      </Splash>
    );
  }
  const { view, me } = info;
  const mine = view.players[me];
  return (
    <GameProvider value={info}>
      <PlayProvider session={session}>
        <div className={`app players-${view.players.length}`} data-phase={view.phase}>
          <TopBar>
            {view.phase !== "finished" ? (
              <>
                <AutoPassToggle />
                <HowToPlay />
              </>
            ) : null}
            {demo ? <DemoControls client={demo} /> : null}
            {leave ? (
              <button type="button" className="btn btn-ghost btn-small" onClick={leave}>
                New table
              </button>
            ) : (
              <ConnectionBadge status={state.status} demo={demo !== undefined} />
            )}
          </TopBar>
          {state.status === "reconnecting" ? (
            <div className="banner banner-warn" role="status">
              Connection lost — reconnecting. Your game is safe on the server.
            </div>
          ) : null}
          <main className="table">
            <div className="opponents">
              {opponentsInOrder(view.players, me).map((p) => (
                <PlayerBoard key={p.id} player={p} size="compact" />
              ))}
            </div>
            <SeaMap>
              <AuctionStage events={state.events} />
              <TurnBanner />
            </SeaMap>
            {mine ? (
              <div className="my-board">
                <PlayerBoard player={mine} size="full" />
              </div>
            ) : null}
          </main>
          <aside className="rail">
            <ActionPanel>
              <NowPanel />
            </ActionPanel>
            <YouPanel />
            <EventLog events={state.events} />
          </aside>
          <Animator batch={state.batch} snapshot={state.snapshot} />
          <ComposerHost />
          <AutoPasser />
          {view.phase === "finished" ? (
            scoresOpen ? (
              <Ceremony
                scores={view.scores}
                endReason={view.endReason}
                instant={scoresSeen}
                onClose={() => {
                  setScoresOpen(false);
                  setScoresSeen(true);
                }}
              />
            ) : (
              <button
                type="button"
                className="btn btn-primary reopen-scoring"
                onClick={() => setScoresOpen(true)}
                data-testid="open-scoring"
              >
                Final scores
              </button>
            )
          ) : null}
        </div>
      </PlayProvider>
    </GameProvider>
  );
}
