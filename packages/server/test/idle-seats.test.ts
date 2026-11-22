// Idle seats at the server (R-RULE-37, owner decision 2026-11-21): the engine counts a seat's
// missed turns from who resolved each decision, so the server passes it `by` both when it applies
// a resolution and when it replays the log. Games saved before the rule replay as they were made,
// and from their first boot by this build on, idle seats count as stranded.

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { type GameState, idleSeatFacts } from "@container/engine";
import { describe, expect, it } from "vitest";
import { GameServer, ReplayMismatchError, resolutionLogOf } from "../src/game-server.js";
import type { SeatKind, ServedEvent } from "../src/types.js";
import {
  AGENT_MS,
  allOpen,
  assert,
  chooseFromState,
  clockOf,
  createServer,
  Rng,
  setup,
} from "./helpers.js";

/** The seat that never answers. */
const DOWN = 2;

function meta(path: string, key: string): string | undefined {
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row === undefined ? undefined : String(row.value);
  } finally {
    db.close();
  }
}

function setMeta(path: string, key: string, value: string): void {
  const db = new DatabaseSync(path);
  try {
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
  } finally {
    db.close();
  }
}

/**
 * Whether every seat of `server` still playing is stranded, seat DOWN being idle: the rule's
 * facts, read from the server's state as this build's engine sees them, even in a game played by
 * an earlier build (which replays under `idleSeatsPlayOn`).
 */
function idleFacts(server: GameServer): boolean {
  const { idleSeatsPlayOn: _, ...state } = (server as unknown as { state: GameState }).state;
  return idleSeatFacts(state);
}

/** Every event seat 0 may see. */
function events(server: GameServer): ServedEvent[] {
  const all: ServedEvent[] = [];
  for (let after = 0; ; ) {
    const page = server.eventsFor(0, after);
    all.push(...page.events);
    after = page.seq;
    if (!page.more) return all;
  }
}

/**
 * One step of a game in which seat DOWN never answers: a random choice of another seat, from its
 * own state; with none open, the time passes to the next deadline (seat DOWN's decision, or a
 * sealed round's close).
 */
function stepWithSeatDown(server: GameServer, rng: Rng): void {
  const open = allOpen(server).filter((o) => o.seat !== DOWN);
  if (open.length === 0) {
    clockOf(server)?.advance(AGENT_MS);
    return;
  }
  const { seat, decision } = rng.pick(open);
  const result = server.submit(seat, decision.id, chooseFromState(server, seat, decision, rng));
  assert(result.status === "accepted", `not accepted: ${JSON.stringify(result)}`);
}

/**
 * A game with seat DOWN left down from the start (every seat has the agents' deadline, the human
 * too), played from driver seed 1, 2, ... until `done` holds for one; returns that one.
 */
function playUntil(
  kinds: SeatKind[],
  done: (server: GameServer) => boolean,
  options: Parameters<typeof createServer>[1] = {},
): ReturnType<typeof createServer> {
  const gameSetup = setup({ kinds, deadlines: { agentMs: AGENT_MS, humanMs: AGENT_MS } });
  for (let seed = 1; seed < 60; seed++) {
    const attempt = createServer(gameSetup, options);
    const rng = new Rng(seed);
    for (let i = 0; i < 5000; i++) {
      if (done(attempt.server)) return attempt;
      if (attempt.server.phase === "finished") break;
      stepWithSeatDown(attempt.server, rng);
    }
    attempt.server.close();
  }
  throw new Error("no game got there");
}

function endReason(server: GameServer, seat = 0): string | null {
  const { view } = server.stateFor(seat);
  return view.phase === "finished" ? view.endReason : null;
}

const endsIdle = (server: GameServer) => endReason(server) === "idleSeats";

describe("idle seats at the server (R-RULE-37)", () => {
  it("ends a game whose only seat with anything left is down, by its timeouts", () => {
    const { server, path, clock } = playUntil(["human", "agent", "agent"], endsIdle);
    const last = events(server).at(-1);
    expect(last?.type === "gameFinished" && last.idle).toEqual([DOWN]);
    const log = resolutionLogOf(server);
    expect(log.filter((r) => r.by === "timeout").length).toBeGreaterThan(2);
    const expected = JSON.stringify(server.stateFor(1));
    server.close();
    expect(meta(path, "idle_seats_from")).toBe("1");
    // The replay passes who resolved each decision: the same end.
    const again = GameServer.open(path, { clock });
    expect(JSON.stringify(again.stateFor(1))).toBe(expected);
    again.close();
  });

  it("refuses a log whose resolved_by was changed: the replay would not end the same way", () => {
    const { server, path, clock } = playUntil(["human", "agent", "agent"], endsIdle);
    server.close();
    const db = new DatabaseSync(path);
    db.exec("UPDATE resolutions SET resolved_by = 'player'");
    db.exec("UPDATE decisions SET resolved_by = 'player' WHERE status = 'resolved'");
    db.close();
    expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
  });

  it("ends the game when the human, with a deadline, is away and the agents are stranded", () => {
    // Seat DOWN is the human here.
    const { server } = playUntil(["agent", "agent", "human"], endsIdle);
    expect(endReason(server, DOWN)).toBe("idleSeats");
    server.close();
  });
});

describe("games saved before idle seats counted as stranded (R-RULE-37)", () => {
  /**
   * A game played by an earlier build past the point where the rule would have ended it: its
   * seats still playing stranded, seat DOWN idle, then two more rounds of turns.
   */
  function stalledOldGame() {
    const old = playUntil(["human", "agent", "agent"], idleFacts, { beforeIdleSeats: true });
    const { server, path } = old;
    const turnsEnded = () => events(server).filter((e) => e.type === "turnEnded").length;
    const from = turnsEnded();
    const rng = new Rng(3);
    while (turnsEnded() < from + 6) {
      assert(server.phase === "playing", "the earlier build ended the game");
      stepWithSeatDown(server, rng);
    }
    expect(server.phase).toBe("playing");
    expect(idleFacts(server)).toBe(true);
    const n = resolutionLogOf(server).length;
    server.close();
    expect(meta(path, "idle_seats_from")).toBeUndefined();
    return { ...old, n };
  }

  it("reopens such a game to the same state, and ends it at its next turn boundary", () => {
    const { path, clock, n } = stalledOldGame();
    const server = GameServer.open(path, { clock });
    expect(server.phase).toBe("playing");
    const rng = new Rng(4);
    const turnsEnded = () => events(server).filter((e) => e.type === "turnEnded").length;
    const from = turnsEnded();
    while (server.phase !== "finished" && turnsEnded() <= from) stepWithSeatDown(server, rng);
    expect(server.phase).toBe("finished");
    expect(endReason(server)).toBe("idleSeats");
    server.close();
    expect(meta(path, "idle_seats_from")).toBe(String(n + 1));
    // Old rows and new ones in one database: it still replays.
    const again = GameServer.open(path, { clock });
    expect(again.phase).toBe("finished");
    again.close();
  });

  it("refuses such a game when the recorded switch is moved back to its start", () => {
    const { path, clock } = stalledOldGame();
    GameServer.open(path, { clock }).close();
    // Applied from the first resolution, the rule would have ended the game in the middle of the
    // old log.
    setMeta(path, "idle_seats_from", "1");
    expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
  });

  it("refuses a recorded switch beyond the log's end, or not written as a resolution number", () => {
    const { server, path, clock } = createServer();
    const rng = new Rng(4);
    for (let i = 0; i < 12; i++) stepWithSeatDown(server, rng);
    const n = resolutionLogOf(server).length;
    server.close();
    expect(meta(path, "idle_seats_from")).toBe("1");
    for (const bad of [String(n + 2), "01", "1.0", " 1", "0", "-1", "x"]) {
      setMeta(path, "idle_seats_from", bad);
      expect(() => GameServer.open(path, { clock }), bad).toThrow(ReplayMismatchError);
    }
    setMeta(path, "idle_seats_from", String(n + 1));
    GameServer.open(path, { clock }).close();
  });

  it("records the switches only once an open is accepted: a refused open leaves the database as it was", () => {
    // A game made by a build from before the fixed close (so before idle seats too).
    const gameSetup = setup();
    const { server, path, clock } = createServer(gameSetup, { closeOnLastBid: true });
    const rng = new Rng(4);
    for (let i = 0; i < 12; i++) stepWithSeatDown(server, rng);
    const n = resolutionLogOf(server).length;
    server.close();
    const before = readFileSync(path);
    // Opened with a game file that does not match: refused, nothing written.
    const wrong = { ...gameSetup, config: { ...gameSetup.config, length: "standard" as const } };
    expect(() => GameServer.open(path, { clock, expect: wrong })).toThrow(/config\.length/);
    expect(meta(path, "fixed_close_from")).toBeUndefined();
    expect(meta(path, "idle_seats_from")).toBeUndefined();
    expect(readFileSync(path).equals(before)).toBe(true);
    // Opened with the right one: both recorded, for the next resolution.
    GameServer.open(path, { clock, expect: gameSetup }).close();
    expect(meta(path, "fixed_close_from")).toBe(String(n + 1));
    expect(meta(path, "idle_seats_from")).toBe(String(n + 1));
  });

  it("records no switch in a game made by such a build, nor in one before the fixed close", () => {
    for (const options of [{ beforeIdleSeats: true }, { closeOnLastBid: true }]) {
      const { server, path } = createServer(setup(), options);
      server.close();
      expect(meta(path, "idle_seats_from")).toBeUndefined();
    }
  });
});
