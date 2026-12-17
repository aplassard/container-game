// Chooses the client from the URL: a demo game in the page (`?demo=1`, and always in `vite dev`
// without a token), or the real server with the seat token from `#token=…`.

import type { GameLength, PlayerCount } from "@container/engine";
import type { GameClient } from "./client/api.js";
import { HttpClient } from "./client/http.js";
import { takeToken } from "./client/token.js";
import { fixtureClient, isFixture } from "./local/fixtures.js";
import { DEMO_BID_WINDOW_MS, LocalClient } from "./local/local-client.js";

export const SPEEDS = { slow: 1400, normal: 650, fast: 180, turbo: 25 } as const;
export type Speed = keyof typeof SPEEDS;

export interface DemoSettings {
  seed: number;
  players: PlayerCount;
  length: GameLength;
  speed: Speed;
  autoplay: boolean;
  /** `?window=<ms>`: how long a sealed delivery round stays open (default DEMO_BID_WINDOW_MS). */
  bidWindowMs: number;
}

export type Boot =
  | { kind: "setup"; token: string | null }
  | { kind: "demo"; client: LocalClient; settings: DemoSettings }
  | { kind: "live"; client: GameClient }
  | { kind: "no-token" };

function intParam(params: URLSearchParams, name: string): number | null {
  const raw = params.get(name);
  if (raw === null || !/^-?\d+$/.test(raw)) return null;
  return Number(raw);
}

export function demoSettings(search: string): DemoSettings {
  const params = new URLSearchParams(search);
  const players = intParam(params, "players");
  const seed = intParam(params, "seed");
  const length = params.get("length");
  const speed = params.get("speed");
  return {
    seed: seed ?? Math.floor(Math.random() * 1_000_000),
    players: players === 3 || players === 4 || players === 5 ? players : 3,
    length: length === "standard" || length === "extended" ? length : "short",
    speed: speed && speed in SPEEDS ? (speed as Speed) : "normal",
    // The human plays seat 0; `?spectate=1` lets a bot play it too.
    autoplay: params.get("spectate") === "1",
    bidWindowMs: Math.max(500, intParam(params, "window") ?? DEMO_BID_WINDOW_MS),
  };
}

export function boot(win: Window, dev: boolean): Boot {
  if (win.location.pathname === "/setup") {
    return {
      kind: "setup",
      token: takeToken(win.location, win.history, safeSession(win), "container.setup"),
    };
  }
  const params = new URLSearchParams(win.location.search);
  const token = takeToken(win.location, win.history, safeSession(win));
  if (params.get("demo") === "1" || (dev && !token)) {
    const settings = demoSettings(win.location.search);
    const fixture = params.get("fixture");
    if (isFixture(fixture)) {
      const client = fixtureClient(fixture, SPEEDS[settings.speed], settings.bidWindowMs);
      if (client) return { kind: "demo", client, settings };
    }
    const client = new LocalClient({
      seed: settings.seed,
      players: settings.players,
      length: settings.length,
      human: 0,
      autoplayHuman: settings.autoplay,
      botDelayMs: SPEEDS[settings.speed],
      bidWindowMs: settings.bidWindowMs,
    });
    return { kind: "demo", client, settings };
  }
  if (!token) return { kind: "no-token" };
  return { kind: "live", client: new HttpClient({ token }) };
}

function safeSession(win: Window): Storage | null {
  try {
    return win.sessionStorage;
  } catch {
    return null;
  }
}
