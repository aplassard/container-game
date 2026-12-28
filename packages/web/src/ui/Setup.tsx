import { BOT_NAMES, type BotKind, DEFAULT_ROLLOUTS, MAX_ROLLOUTS } from "@container/bots";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { capitalize, playerColor } from "../game/seats.js";
import { HowToPlay } from "./HowToPlay.js";
import { Icon } from "./Icon.js";
import { type Model, type PiSeat, PiSettings } from "./PiSettings.js";
import { SetupHarbor } from "./SetupHarbor.js";
import { Logo } from "./TopBar.js";

type Opponent = BotKind | "pi";
const names = { ...BOT_NAMES, pi: "Pi" };
const summary: Record<Opponent, string> = {
  trader: "Buys cheap goods and ships them quickly.",
  appraiser: "Bids based on the change in island score.",
  merchant: "Builds factories and warehouses early.",
  "monte-carlo": "Simulates moves to compare likely outcomes.",
  pi: "Uses a language model through OpenRouter.",
};

interface Saved {
  id: string;
  names: string[];
  length: string;
  piSeats: PiSeat[];
}
interface Status {
  hasKey: boolean;
  defaultModel: string;
  saved: Saved[];
  active: { id: string; url: string | null } | null;
}

async function request<T>(token: string | null, path: string, body?: object): Promise<T> {
  if (!token) throw new Error("Open the private setup link from your launcher terminal.");
  const response = await fetch(path, {
    redirect: "error",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function savedLabel(game: Saved) {
  const date = new Date(game.id.replace(/T(\d\d)-(\d\d)-(\d\d)Z.*/, "T$1:$2:$3Z"));
  return `${date.toLocaleString()} · ${capitalize(game.length)} · ${game.names.join(", ")}`;
}

function Advanced({ search }: { search: boolean }) {
  return (
    <details className="setup-advanced">
      <summary>Advanced settings</summary>
      {search && (
        <label>
          Rollouts per move
          <input
            type="number"
            name="rollouts"
            min="1"
            max={MAX_ROLLOUTS}
            defaultValue={DEFAULT_ROLLOUTS}
          />
        </label>
      )}
      <label>
        Game seed
        <input name="seed" type="number" min="0" placeholder="Random" />
      </label>
      <label>
        Bid window (s)
        <input name="bidWindowMs" type="number" min="1" placeholder="Auto" />
      </label>
      <label>
        Opponent timer (s)
        <input name="agentDeadlineMs" type="number" min="2" placeholder="Auto" />
      </label>
      <label>
        Your timer (s)
        <input name="humanDeadlineMs" type="number" min="1" placeholder="None" />
      </label>
    </details>
  );
}

function SetupForm({
  status,
  loadModels,
  launch,
}: {
  status: Status;
  loadModels: () => Promise<Model[]>;
  launch: (fields: object) => Promise<void>;
}) {
  const [count, setCount] = useState(3);
  const [seats, setSeats] = useState<Opponent[]>([
    "merchant",
    "appraiser",
    "trader",
    "monte-carlo",
  ]);
  const [resume, setResume] = useState("");
  const [edits, setEdits] = useState<Record<number, PiSeat>>({});
  const saved = status.saved.find((game) => game.id === resume);
  const opponents = seats.slice(0, count - 1);
  const defaults =
    saved?.piSeats ??
    opponents.flatMap((kind, i) =>
      kind === "pi" ? [{ seat: i + 1, model: "", reasoning: "off", scripted: false }] : [],
    );
  const piSeats = defaults.map((p) => edits[p.seat] ?? p);
  const live = piSeats.some((p) => !p.scripted);
  const search = opponents.includes("monte-carlo");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const settings: Record<string, unknown> = saved
      ? { resume: saved.id }
      : { opponents, ...Object.fromEntries(form) };
    for (const field of ["bidWindowMs", "agentDeadlineMs", "humanDeadlineMs"]) {
      if (settings[field]) settings[field] = Number(settings[field]) * 1000;
    }
    // Passwords have no name and never enter FormData, React state or storage.
    const keys = new Map<number, string>();
    const inputs = event.currentTarget.querySelectorAll<HTMLInputElement>("[data-key-seat]");
    for (const input of inputs) {
      const key = input.value.trim();
      if (key) keys.set(Number(input.dataset.keySeat), key);
    }
    if (!status.hasKey && !keys.has(0)) {
      for (const input of inputs) {
        const seat = Number(input.dataset.keySeat);
        if (seat && !keys.has(seat)) {
          input.setCustomValidity("Enter a key for this seat or use the shared key.");
          input.reportValidity();
          input.setCustomValidity("");
          return;
        }
      }
    }
    for (const input of inputs) input.value = "";
    if (keys.has(0)) settings.apiKey = keys.get(0);
    if (piSeats.length)
      settings.piSeats = piSeats.map((p) => ({
        ...p,
        model: p.scripted && !saved ? status.defaultModel : p.model.trim() || status.defaultModel,
        apiKey: keys.get(p.seat),
      }));
    void launch(settings);
  }
  return (
    <form onSubmit={submit} autoComplete="off">
      <div className="setup-heading">
        <h1>{saved ? "Resume game" : "New game"}</h1>
        {!saved && (
          <a className="btn btn-ghost" href="/challenge">
            Tournament challenge <Icon name="sail" />
          </a>
        )}
        {status.saved.length > 0 && (
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => {
              setResume(saved ? "" : (status.saved[0]?.id ?? ""));
              setEdits({});
            }}
          >
            {saved ? "New game" : `Saved games (${status.saved.length})`}
          </button>
        )}
      </div>
      {saved ? (
        <div className="setup-saved">
          <label>
            Saved game
            <select
              value={resume}
              onChange={(e) => {
                setResume(e.target.value);
                setEdits({});
              }}
            >
              {status.saved.map((game) => (
                <option key={game.id} value={game.id}>
                  {savedLabel(game)}
                </option>
              ))}
            </select>
          </label>
          <p>{saved.names.join(" · ")}</p>
        </div>
      ) : (
        <div className="setup-columns">
          <div className="setup-settings">
            <label>
              Your name
              <input type="text" maxLength={32} name="name" placeholder="You" />
            </label>
            <fieldset>
              <legend>Game length</legend>
              <div className="setup-choice">
                {["short", "standard", "extended"].map((length) => (
                  <label key={length}>
                    <input
                      type="radio"
                      name="length"
                      value={length}
                      defaultChecked={length === "standard"}
                    />
                    {capitalize(length)}
                  </label>
                ))}
              </div>
            </fieldset>
            <Advanced search={search} />
          </div>
          <div className="setup-lineup">
            <div className="setup-count">
              <h2>Opponents</h2>
              <button
                type="button"
                className="step-btn"
                disabled={count === 3}
                onClick={() => setCount(count - 1)}
                aria-label="Remove opponent"
              >
                −
              </button>
              <span>{count} players</span>
              <button
                type="button"
                className="step-btn"
                disabled={count === 5}
                onClick={() => setCount(count + 1)}
                aria-label="Add opponent"
              >
                +
              </button>
            </div>
            {opponents.map((kind, i) => (
              <div className="setup-seat" key={playerColor(i + 1)}>
                <div style={{ color: playerColor(i + 1) }}>
                  <Icon name="sail" />
                  {i + 1}
                </div>
                <div>
                  <select
                    aria-label={`Opponent ${i + 1}`}
                    value={kind}
                    onChange={(e) =>
                      setSeats(
                        seats.map((seat, index) =>
                          index === i ? (e.target.value as Opponent) : seat,
                        ),
                      )
                    }
                  >
                    {Object.entries(names).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <small>{summary[kind]}</small>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {piSeats.length > 0 && (
        <PiSettings
          key={resume}
          seats={piSeats}
          update={(p) => setEdits({ ...edits, [p.seat]: p })}
          hasKey={status.hasKey}
          defaultModel={status.defaultModel}
          savedNames={saved?.names}
          loadModels={loadModels}
        />
      )}
      <footer>
        <span>{live ? "Uses OpenRouter" : "Local play · No API key needed"}</span>
        <button className="btn btn-primary" type="submit">
          {saved ? "Resume game" : "Start game"} <Icon name="endTurn" />
        </button>
      </footer>
    </form>
  );
}

export function Setup({ token }: { token: string | null }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const loadModels = useCallback(() => request<Model[]>(token, "/api/models"), [token]);
  const refresh = useCallback(async () => {
    setBusy("");
    try {
      setStatus(await request<Status>(token, "/api/setup"));
    } catch {
      setError("Couldn’t connect. Open the latest private setup link from the launcher terminal.");
    }
  }, [token]);
  useEffect(() => {
    void refresh();
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) void refresh();
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, [refresh]);
  const active = status?.active;
  useEffect(() => {
    if (active && !active.url) {
      const timer = setTimeout(refresh, 1000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [active, refresh]);

  async function change(path: string, fields: object) {
    setBusy(active ? "Closing game…" : "Starting game…");
    setError("");
    try {
      const result = await request<{ url?: string }>(token, path, fields);
      if (result.url) {
        window.location.assign(result.url);
        return;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t update the game.");
    }
    await refresh();
  }

  return (
    <main className="setup">
      <div className="setup-shell">
        <header>
          <div className="brand">
            <Logo />
            <span className="wordmark">Container</span>
          </div>
          <HowToPlay />
        </header>
        <div className="setup-card">
          <SetupHarbor />
          <div className="setup-body">
            {busy && <h1 role="status">{busy}</h1>}
            <fieldset disabled={!!busy} hidden={!!busy}>
              {active ? (
                <section>
                  <h1>Game in progress</h1>
                  {active.url ? (
                    <>
                      <p>
                        The timers are still running. Save and close this game to start another one.
                      </p>
                      <footer>
                        <button
                          className="btn"
                          type="button"
                          onClick={() => void change("/api/stop", { id: active.id })}
                        >
                          Save &amp; close
                        </button>
                        <a className="btn btn-primary" href={active.url}>
                          Return to game <Icon name="endTurn" />
                        </a>
                      </footer>
                    </>
                  ) : (
                    <p>Starting game…</p>
                  )}
                </section>
              ) : status ? (
                <SetupForm
                  status={status}
                  loadModels={loadModels}
                  launch={(fields) => change("/api/start", fields)}
                />
              ) : (
                !error && <p>Loading…</p>
              )}
            </fieldset>
            {error && (
              <p className="setup-error" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
