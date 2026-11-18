// Boot and recovery (specs/README.md obligations 3 and 5): kill-and-restart at every step of a
// game gives the same result as an uninterrupted run, crashes inside the transaction lose and
// duplicate nothing, and a database that does not replay to what it recorded is refused loudly.

import { DatabaseSync } from "node:sqlite";
import type { Choice, GameEvent, Scores } from "@container/engine";
import { describe, expect, it } from "vitest";
import { ManualClock } from "../src/clock.js";
import {
  type ApplyStage,
  GameServer,
  matchesStoredEvent,
  ReplayMismatchError,
  resolutionLogOf,
} from "../src/game-server.js";
import {
  allOpen,
  assert,
  chooseFromState,
  createServer,
  playToEnd,
  Rng,
  replayLog,
  setup,
  tempDb,
} from "./helpers.js";

/** Everything every seat can observe, minus the random game id. */
function observable(server: GameServer) {
  return server.seatList().map(({ seat }) => {
    const { gameId: _, ...state } = server.stateFor(seat);
    return { state, events: server.eventsFor(seat, 0, 1000) };
  });
}

/**
 * Plays a scripted game: a random client (fixed seed) chooses from the seats' states only. With
 * `crash`, the server is closed and reopened after every resolution, and at every `every`-th step
 * the submission is first made to fail at an injected stage (before or after the commit) and then
 * retried by the client after a reopen.
 */
function scriptedGame(crash: false | { every: number }) {
  const clock = new ManualClock();
  const path = tempDb();
  let stage: ApplyStage | null = null;
  const options = {
    clock,
    faults: {
      apply: (s: ApplyStage) => {
        if (s === stage) throw new Error(`injected crash at ${s}`);
      },
    },
  };
  let server = GameServer.create(path, setup({ seed: 424_242_424_242 }), options);
  const rng = new Rng(99);
  const reopen = () => {
    server.close();
    server = GameServer.open(path, options);
  };
  let step = 0;
  const stages: ApplyStage[] = [
    "decision",
    "resolution",
    "events",
    "opened",
    "beforeCommit",
    "afterCommit",
  ];
  while (server.phase !== "finished") {
    const open = allOpen(server);
    const pick = rng.pick(open);
    const choice: Choice = chooseFromState(server, pick.seat, pick.decision, rng);
    if (crash && step % crash.every === 0) {
      const at = stages[(step / crash.every) % stages.length] ?? null;
      stage = at;
      expect(() => server.submit(pick.seat, pick.decision.id, choice)).toThrow(/injected/);
      stage = null;
      reopen();
      // The client retries its last submission after the restart.
      const retry = server.submit(pick.seat, pick.decision.id, choice);
      expect(retry.status).toBe(at === "afterCommit" ? "already_resolved" : "accepted");
    } else {
      expect(server.submit(pick.seat, pick.decision.id, choice).status).toBe("accepted");
    }
    if (crash) {
      reopen();
      // A retry after the restart is answered from the table, never applied twice.
      expect(server.submit(pick.seat, pick.decision.id, choice).status).toBe("already_resolved");
    }
    step += 1;
  }
  const result = { log: resolutionLogOf(server), observed: observable(server), steps: step };
  server.close();
  return result;
}

describe("kill and restart", () => {
  it("restarting after every resolution, and crashing inside or after the transaction, changes nothing", () => {
    const straight = scriptedGame(false);
    const crashed = scriptedGame({ every: 5 });
    expect(crashed.steps).toBe(straight.steps);
    expect(crashed.log).toEqual(straight.log);
    expect(crashed.observed).toEqual(straight.observed);
    const ids = crashed.log.map((r) => r.decisionId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(replayLog(setup({ seed: 424_242_424_242 }).config, crashed.log).phase).toBe("finished");
  });
});

describe("replay verification on boot", () => {
  function finishedGame() {
    const { server, path, clock } = createServer();
    playToEnd(server, new Rng(6));
    server.close();
    return { path, clock };
  }

  const tamperings: [string, string][] = [
    [
      "an event's content",
      "UPDATE events SET json = replace(json, 'turnEnded', 'turnEndid') WHERE seq = (SELECT min(seq) FROM events WHERE json LIKE '%turnEnded%')",
    ],
    ["an event's audience", "UPDATE events SET audience = 1 WHERE seq = 1"],
    ["a missing last event", "DELETE FROM events WHERE seq = (SELECT max(seq) FROM events)"],
    [
      "an extra event",
      "INSERT INTO events (seq, resolution, at, audience, json) SELECT max(seq) + 1, 1, 0, NULL, '{}' FROM events",
    ],
    [
      "a changed stored choice",
      'UPDATE resolutions SET choice_json = \'{"kind":"takeLoan","count":1}\' WHERE n = 1',
    ],
    [
      "a decision row out of step with its resolution",
      "UPDATE decisions SET resolved_by = 'timeout' WHERE id = (SELECT decision_id FROM resolutions WHERE n = 1 AND resolved_by = 'player') ",
    ],
    ["a missing decision row", "DELETE FROM decisions WHERE id = (SELECT max(id) FROM decisions)"],
    [
      "an extra decision row",
      "INSERT INTO decisions (id, owner, kind, opened_seq, deadline_at, status) SELECT max(id) + 1, 0, 'turn', 0, NULL, 'open' FROM decisions",
    ],
    [
      "a stored choice in the decision table that differs from the log",
      'UPDATE decisions SET choice_json = \'{"kind":"takeLoan","count":1}\' WHERE id = (SELECT decision_id FROM resolutions WHERE n = 1)',
    ],
    [
      "a changed seed",
      "UPDATE meta SET value = replace(value, '\"seed\":', '\"seed\":1') WHERE key = 'config'",
    ],
  ];
  for (const [what, sql] of tamperings) {
    it(`refuses ${what}`, () => {
      const { path, clock } = finishedGame();
      const db = new DatabaseSync(path);
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec(sql);
      db.close();
      expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
      // And it does not keep the file locked.
      expect(() => new DatabaseSync(path).close()).not.toThrow();
    });
  }

  it("opens a game finished by an earlier build, whose gameFinished has no reason", () => {
    const { path, clock } = finishedGame();
    const before = GameServer.open(path, { clock });
    const expected = observable(before);
    before.close();
    // Store the event as builds before R-RULE-36 was decided wrote it.
    const db = new DatabaseSync(path);
    const row = db
      .prepare("SELECT seq, json FROM events WHERE json LIKE '%\"gameFinished\"%'")
      .get();
    const event = JSON.parse(String(row?.json)) as Extract<GameEvent, { type: "gameFinished" }>;
    expect(event.reason).toBe("supplyExhausted");
    const { reason: _, ...old } = event;
    db.prepare("UPDATE events SET json = ? WHERE seq = ?").run(
      JSON.stringify(old),
      Number(row?.seq),
    );
    db.close();
    const server = GameServer.open(path, { clock });
    try {
      expect(server.phase).toBe("finished");
      const now = observable(server);
      // The same finished state; the event log serves the event as it was stored.
      expect(now.map((o) => o.state)).toEqual(expected.map((o) => o.state));
      expect(now[0]?.state.scores).toBeDefined();
    } finally {
      server.close();
    }
  });

  it("matches a stored gameFinished without a reason only to an end by the supply", () => {
    const scores: Scores = { players: [], ranking: [], winners: [] };
    const finished = (reason: "supplyExhausted" | "deadEconomy"): GameEvent => ({
      type: "gameFinished",
      reason,
      scores,
      visibility: { to: "all" },
    });
    const old = JSON.stringify({ type: "gameFinished", scores, visibility: { to: "all" } });
    expect(matchesStoredEvent(old, finished("supplyExhausted"))).toBe(true);
    expect(matchesStoredEvent(old, finished("deadEconomy"))).toBe(false);
    expect(
      matchesStoredEvent(JSON.stringify(finished("deadEconomy")), finished("deadEconomy")),
    ).toBe(true);
    // A stored reason must match the replay's exactly.
    const stored = JSON.stringify(finished("deadEconomy"));
    expect(matchesStoredEvent(stored, finished("supplyExhausted"))).toBe(false);
    // Any other difference is still a mismatch.
    const otherScores = JSON.stringify({
      type: "gameFinished",
      scores: { ...scores, winners: [0] },
      visibility: { to: "all" },
    });
    expect(matchesStoredEvent(otherScores, finished("supplyExhausted"))).toBe(false);
  });

  it("refuses a changed seed or config even before the first resolution (setup digest)", () => {
    for (const sql of [
      "UPDATE meta SET value = replace(value, '\"seed\":', '\"seed\":1') WHERE key = 'config'",
      "UPDATE meta SET value = replace(value, '\"short\"', '\"extended\"') WHERE key = 'config'",
      "DELETE FROM meta WHERE key = 'setup_digest'",
    ]) {
      const { server, path, clock } = createServer();
      server.close();
      const db = new DatabaseSync(path);
      db.exec(sql);
      expect(Number(db.prepare("SELECT count(*) AS n FROM resolutions").get()?.n)).toBe(0);
      db.close();
      expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
    }
  });

  it("refuses a resolution log with its tail cut off (decisions say resolved)", () => {
    const { server, path, clock } = createServer();
    playToEnd(server, new Rng(6));
    server.close();
    const db = new DatabaseSync(path);
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(
      "DELETE FROM events WHERE resolution = (SELECT max(n) FROM resolutions); DELETE FROM resolutions WHERE n = (SELECT max(n) FROM resolutions)",
    );
    db.close();
    expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
  });

  it("an untouched game reopens to the same observable state", () => {
    const { server, path, clock } = createServer();
    const rng = new Rng(12);
    for (let i = 0; i < 30; i++) {
      const pick = rng.pick(allOpen(server));
      server.submit(
        pick.seat,
        pick.decision.id,
        chooseFromState(server, pick.seat, pick.decision, rng),
      );
    }
    const before = observable(server);
    server.close();
    const again = GameServer.open(path, { clock });
    expect(observable(again)).toEqual(before);
    again.close();
  });

  it("a mid-transaction crash leaves no trace in the file (the handle dies with the transaction open)", () => {
    let kill: (() => void) | null = null;
    const clock = new ManualClock();
    const path = tempDb();
    const server = GameServer.create(path, setup(), {
      clock,
      faults: {
        apply: (s) => {
          if (s === "events" && kill) kill();
        },
      },
    });
    const first = allOpen(server)[0];
    assert(first, "a decision is open");
    // "Kill": close the database handle in the middle of the transaction, as process death would.
    kill = () => {
      (server as unknown as { db: DatabaseSync }).db.close();
      throw new Error("process killed");
    };
    expect(() => server.submit(first.seat, first.decision.id, { kind: "endTurn" })).toThrow();
    const reopened = GameServer.open(path, { clock });
    expect(resolutionLogOf(reopened)).toEqual([]);
    expect(reopened.submit(first.seat, first.decision.id, { kind: "endTurn" }).status).toBe(
      "accepted",
    );
    reopened.close();
  });
});
