import { useState } from "react";
import { App } from "../App.js";
import { playerColor } from "../game/seats.js";
import { LocalClient } from "../local/local-client.js";
import { GameSession } from "../store/session.js";
import { HowToPlay } from "../ui/HowToPlay.js";
import { Icon } from "../ui/Icon.js";
import { SetupHarbor } from "../ui/SetupHarbor.js";
import { Logo } from "../ui/TopBar.js";
import { lineup, type Preset, players, presets } from "./roster.js";
import { TournamentSeat } from "./seat.js";
import "./challenge.css";

export function Challenge() {
  const [preset, setPreset] = useState<Preset | "custom">("strongest");
  const [seats, setSeats] = useState(() => lineup("strongest"));
  const [session, setSession] = useState<GameSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [bid, setBid] = useState(15);
  const [delay, setDelay] = useState(500);
  async function start() {
    setBusy(true);
    setError("");
    const opponents: TournamentSeat[] = [];
    try {
      for (const entry of seats) opponents.push(new TournamentSeat(entry));
      await Promise.all(opponents.map((seat) => seat.start()));
      const client = new LocalClient({
        seed: crypto.getRandomValues(new Uint32Array(1))[0] ?? 0,
        players: 4,
        length: "standard",
        botDelayMs: delay,
        bidWindowMs: bid * 1000,
        exhibition: {
          opponents,
          onFailure: (name) => {
            setSession(null);
            setError(
              name +
                " could not complete a legal move. The exhibition stopped. Start a fresh game to retry.",
            );
          },
        },
      });
      setSession(new GameSession(client));
      window.scrollTo(0, 0);
    } catch {
      for (const seat of opponents) seat.close();
      setError(
        "Could not load the tournament players. Check your connection and WebAssembly support, then try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (session)
    return (
      <App
        session={session}
        leave={() => {
          if (
            session.getState().snapshot?.phase !== "finished" &&
            !window.confirm("Leave this game and return to the lineup? Progress will be lost.")
          )
            return;
          session.client.close();
          setSession(null);
        }}
      />
    );
  return (
    <main className="setup challenge">
      <div className="setup-shell">
        <header>
          <a className="brand" href={location.pathname === "/challenge" ? "/setup" : "../"}>
            <Logo />
            <span className="wordmark">Container</span>
          </a>
          <HowToPlay />
        </header>
        <div className="setup-card">
          <SetupHarbor />
          <div className="setup-body">
            <span className="eyebrow">Pilot 01 · Four players · Standard game</span>
            <h1>Tournament challenge</h1>
            <p>
              Take the fourth seat against three of the 18 original tournament players. Every game
              starts with a fresh deal.
            </p>
            <fieldset disabled={busy}>
              <div className="challenge-grid">
                <section>
                  <h2>Pick a lineup</h2>
                  <div className="presets">
                    {(Object.keys(presets) as Preset[]).map((key) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={key === preset}
                        onClick={() => {
                          setPreset(key);
                          setSeats(lineup(key));
                        }}
                      >
                        <b>{presets[key][0]}</b>
                        <small>{presets[key][1]}</small>
                      </button>
                    ))}
                  </div>
                  <small>
                    The three Opus entries swept the podium. All Opus seats them in effort order.
                    Select a random lineup again to redraw.
                  </small>
                </section>
                <section>
                  <h2>Your opponents</h2>
                  {seats.map((player, i) => (
                    <div key={playerColor(i + 1)} className="setup-seat">
                      <div style={{ color: playerColor(i + 1) }}>
                        <Icon name="sail" />
                        {i + 1}
                      </div>
                      <div>
                        <select
                          aria-label={`Opponent ${i + 1}`}
                          value={player.rank}
                          onChange={(event) => {
                            const chosen = players.find(
                              (p) => p.rank === Number(event.target.value),
                            );
                            if (!chosen) return;
                            setPreset("custom");
                            setSeats(
                              seats.map((p, j) => (i === j ? chosen : p === chosen ? player : p)),
                            );
                          }}
                        >
                          {players.map((p) => (
                            <option value={p.rank} key={p.rank}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                        <small>
                          #{player.rank} overall · {player.win}% win rate
                        </small>
                      </div>
                    </div>
                  ))}
                  <div className="pace">
                    <label>
                      Bid window
                      <select value={bid} onChange={(e) => setBid(Number(e.target.value))}>
                        {[5, 15, 30, 60].map((n) => (
                          <option value={n} key={n}>
                            {n} seconds
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Play speed
                      <select value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
                        <option value={1000}>Relaxed</option>
                        <option value={500}>Normal</option>
                        <option value={100}>Fast</option>
                      </select>
                    </label>
                  </div>
                </section>
              </div>
              {error && (
                <p className="setup-error" role="alert">
                  {error}
                </p>
              )}
              <footer>
                <span>Plays in this tab · No API key · Refreshing ends the game</span>
                <button type="button" className="btn btn-primary" onClick={() => void start()}>
                  {busy ? "Loading players…" : "Start game"}
                  <Icon name="endTurn" />
                </button>
              </footer>
            </fieldset>
          </div>
        </div>
      </div>
    </main>
  );
}
