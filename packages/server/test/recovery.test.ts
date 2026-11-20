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
  matchesStoredRow,
  ReplayMismatchError,
  resolutionLogOf,
} from "../src/game-server.js";
import type { ServedEvent } from "../src/types.js";
import {
  AGENT_MS,
  allOpen,
  assert,
  chooseFromState,
  closeRound,
  createServer,
  playToEnd,
  playUntil,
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
    // Every bid in: the sealed round closes at its window end (R-AUC-7).
    if (open.length === 0 && closeRound(server)) continue;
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

  /**
   * Rewrites the stored events of a game as builds before the owner's decision of 2026-11-18
   * on who has bid (R-AUC-7) wrote them: a sealed bid's `decisionResolved` and `bidPlaced` /
   * `runoffBidPlaced` public, and the reveals without `loans`. (Its `loanTaken` was public, as it
   * is again now.) Returns how many rows changed.
   */
  function writtenByEarlierBuild(path: string): number {
    const db = new DatabaseSync(path);
    try {
      const rows = db
        .prepare(
          `SELECT e.seq, e.audience, e.json, d.kind FROM events e
             JOIN resolutions r ON r.n = e.resolution JOIN decisions d ON d.id = r.decision_id`,
        )
        .all();
      const update = db.prepare("UPDATE events SET audience = ?, json = ? WHERE seq = ?");
      let changed = 0;
      for (const row of rows) {
        const event = JSON.parse(String(row.json)) as GameEvent;
        const sealed = row.kind === "deliveryBid" || row.kind === "runoffBid";
        let old: unknown = null;
        if (
          sealed &&
          row.audience !== null &&
          (event.type === "decisionResolved" ||
            event.type === "bidPlaced" ||
            event.type === "runoffBidPlaced")
        ) {
          old = { ...event, visibility: { to: "all" } };
        } else if (event.type === "bidsRevealed" || event.type === "runoffRevealed") {
          old = { ...event, bids: event.bids.map(({ loans: _, ...b }) => b) };
        }
        if (old === null) continue;
        update.run(null, JSON.stringify(old), Number(row.seq));
        changed += 1;
      }
      return changed;
    } finally {
      db.close();
    }
  }

  /**
   * Rewrites the stored events of a game as main 6dbd2e4 wrote them: the loans taken with a sealed
   * bid or runoff bid (non-forced `loanTaken` of the bidder) private to the bidder, until the
   * owner decided they are public at once (2026-11-18). Returns how many rows changed.
   */
  function writtenBySealedLoansBuild(path: string): number {
    const db = new DatabaseSync(path);
    try {
      const rows = db
        .prepare(
          `SELECT e.seq, e.audience, e.json, d.kind, d.owner FROM events e
             JOIN resolutions r ON r.n = e.resolution JOIN decisions d ON d.id = r.decision_id`,
        )
        .all();
      const update = db.prepare("UPDATE events SET audience = ?, json = ? WHERE seq = ?");
      let changed = 0;
      for (const row of rows) {
        const event = JSON.parse(String(row.json)) as GameEvent;
        const sealed = row.kind === "deliveryBid" || row.kind === "runoffBid";
        if (!sealed || row.audience !== null || event.type !== "loanTaken" || event.forced) {
          continue;
        }
        expect(event.player).toBe(Number(row.owner));
        const old = { ...event, visibility: { to: "player", player: event.player } };
        update.run(event.player, JSON.stringify(old), Number(row.seq));
        changed += 1;
      }
      return changed;
    } finally {
      db.close();
    }
  }

  /** A sealed bid of all the cash in hand plus a loan, when one is available. */
  function allIn(server: GameServer, seat: number, id: number, kind: "deliveryBid" | "runoffBid") {
    const { view } = server.stateFor(seat);
    const loans = (view.players[seat]?.loans ?? 2) < 2 ? 1 : 0;
    const choice: Choice = { kind, amount: view.you.cash + 10 * loans, loans };
    expect(server.submit(seat, id, choice).status).toBe("accepted");
  }

  /** One random step; a sealed bid goes all in with a loan. */
  function stepWithLoans(server: GameServer, rng: Rng): void {
    const { seat, decision } = rng.pick(allOpen(server));
    if (decision.kind === "deliveryBid" || decision.kind === "runoffBid") {
      allIn(server, seat, decision.id, decision.kind);
      return;
    }
    const choice = chooseFromState(server, seat, decision, rng);
    expect(server.submit(seat, decision.id, choice).status).toBe("accepted");
  }

  /** What the seats know (their seq aside: old public events now count for every seat). */
  function knowledge(server: GameServer) {
    return server.seatList().map(({ seat }) => {
      const { gameId: _, seq: __, ...state } = server.stateFor(seat);
      return state;
    });
  }

  function expectGaplessSeqs(server: GameServer): void {
    for (const { seat } of server.seatList()) {
      const events: number[] = [];
      for (let after = 0; ; ) {
        const page = server.eventsFor(seat, after);
        events.push(...page.events.map((e) => e.seq));
        after = page.seq;
        if (!page.more) break;
      }
      expect(events).toEqual(events.map((_, i) => i + 1));
      expect(server.stateFor(seat).seq).toBe(events.length);
    }
  }

  describe("games saved before who has bid was sealed (R-AUC-7, 2026-11-18)", () => {
    const situations: [string, (server: GameServer) => boolean][] = [
      [
        "after an auction settled, with a bid on a loan",
        (server) =>
          server.stateFor(0).view.delivery === null &&
          server.eventsFor(0, 0).events.some((e) => e.type === "deliverySettled"),
      ],
      [
        "in the middle of the bidding, a bid on a loan in",
        (server) => {
          const d = server.stateFor(0).view.delivery;
          const open = allOpen(server).filter((o) => o.decision.kind === "deliveryBid").length;
          return d?.phase === "bidding" && open > 0 && open < d.bidders.length;
        },
      ],
      [
        "in the middle of a runoff, a runoff bid on a loan in",
        (server) => {
          // Every bid $0: a tie of all bidders, so a runoff (R-RULE-5a).
          for (const o of allOpen(server).filter((x) => x.decision.kind === "deliveryBid")) {
            server.submit(o.seat, o.decision.id, { kind: "deliveryBid", amount: 0 });
          }
          const runoff = allOpen(server).filter((o) => o.decision.kind === "runoffBid");
          const [first] = runoff;
          if (!first || runoff.length < 2) return false;
          allIn(server, first.seat, first.decision.id, "runoffBid");
          return true;
        },
      ],
    ];
    for (const [name, reached] of situations) {
      it(`reopens a game saved ${name}, to the same state, and plays it on`, () => {
        // Those builds closed a sealed round on its last bid, too.
        const { server, path, clock } = createServer(setup(), { closeOnLastBid: true });
        const rng = new Rng(17);
        for (let i = 0; !reached(server); i++) {
          assert(i < 3000 && server.phase !== "finished", "the situation was not reached");
          stepWithLoans(server, rng);
        }
        const expected = knowledge(server);
        server.close();
        expect(writtenByEarlierBuild(path)).toBeGreaterThan(0);
        // The old public bid events were taken with a loan: their rows really changed.
        const reopened = GameServer.open(path, { clock });
        try {
          expect(knowledge(reopened)).toEqual(expected);
          expectGaplessSeqs(reopened);
          playToEnd(reopened, new Rng(5));
        } finally {
          reopened.close();
        }
        // Old rows and new ones in one database: it still replays.
        const again = GameServer.open(path, { clock });
        try {
          expect(again.phase).toBe("finished");
          expectGaplessSeqs(again);
        } finally {
          again.close();
        }
      });
    }

    const tamperings: [string, string][] = [
      [
        "a bid's amount made public",
        `UPDATE events SET audience = NULL, json = json_set(json, '$.visibility', json('{"to":"all"}'))
           WHERE seq = (SELECT min(seq) FROM events WHERE json LIKE '%"bidEscrowed"%')`,
      ],
      [
        "an old public bid event about another player",
        `UPDATE events SET json = json_set(json, '$.player', (json_extract(json, '$.player') + 1) % 3)
           WHERE seq = (SELECT min(seq) FROM events WHERE json LIKE '%"bidPlaced"%')`,
      ],
      [
        "an old reveal with another amount",
        `UPDATE events SET json = json_set(json, '$.bids[0].amount', json_extract(json, '$.bids[0].amount') + 1)
           WHERE seq = (SELECT min(seq) FROM events WHERE json LIKE '%"bidsRevealed"%')`,
      ],
      [
        "a turn's decisionResolved made private",
        `UPDATE events SET audience = 0, json = json_set(json, '$.visibility', json('{"to":"player","player":0}'))
           WHERE seq = (SELECT min(seq) FROM events WHERE json LIKE '%"decisionResolved"%')`,
      ],
    ];
    for (const [what, sql] of tamperings) {
      it(`still refuses any other difference: ${what}`, () => {
        const { server, path, clock } = createServer(setup(), { closeOnLastBid: true });
        const rng = new Rng(17);
        while (!server.eventsFor(0, 0).events.some((e) => e.type === "deliverySettled")) {
          stepWithLoans(server, rng);
        }
        server.close();
        writtenByEarlierBuild(path);
        GameServer.open(path, { clock }).close(); // the old form itself opens
        const db = new DatabaseSync(path);
        expect(Number(db.prepare(sql).run().changes)).toBe(1);
        db.close();
        expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
      });
    }
  });

  describe("games saved while a sealed bid's loans were private (main 6dbd2e4)", () => {
    /** Whether `server` is in the middle of a bidding, after a bid on a loan in it, past a settled auction. */
    function midBiddingWithLoan(server: GameServer): boolean {
      const events: ServedEvent[] = [];
      for (let after = 0; ; ) {
        const page = server.eventsFor(0, after);
        events.push(...page.events);
        after = page.seq;
        if (!page.more) break;
      }
      const started = events.findLast((e) => e.type === "deliveryStarted")?.seq ?? 0;
      const settled = events.some((e) => e.type === "deliverySettled" && e.seq < started);
      const loanIn = events.some((e) => e.type === "loanTaken" && e.seq > started);
      const d = server.stateFor(0).view.delivery;
      const open = allOpen(server).some((o) => o.decision.kind === "deliveryBid");
      return settled && loanIn && d?.phase === "bidding" && open;
    }

    it("reopens a game with such loans, to the same state, and plays it on", () => {
      // An auction settled after bids on loans; then stop in the middle of a later bidding,
      // after a bid on a loan in it. The first driver seed that gets there.
      let reached: { server: GameServer; path: string; clock: ManualClock } | null = null;
      for (let seed = 1; !reached; seed++) {
        assert(seed < 50, "the situation was not reached");
        // That build closed a sealed round on its last bid, too.
        const attempt = createServer(setup(), { closeOnLastBid: true });
        const rng = new Rng(seed);
        while (attempt.server.phase !== "finished" && !midBiddingWithLoan(attempt.server)) {
          stepWithLoans(attempt.server, rng);
        }
        if (attempt.server.phase === "finished") attempt.server.close();
        else reached = attempt;
      }
      const { server, path, clock } = reached;
      const expected = knowledge(server);
      server.close();
      expect(writtenBySealedLoansBuild(path)).toBeGreaterThan(0);
      const reopened = GameServer.open(path, { clock });
      try {
        // The views are the same (the loan counts are public at once either way); the old rows
        // stay private to their bidder, so the other seats' event lists lack them, without gaps.
        expect(knowledge(reopened)).toEqual(expected);
        expectGaplessSeqs(reopened);
        playToEnd(reopened, new Rng(5));
      } finally {
        reopened.close();
      }
      const again = GameServer.open(path, { clock });
      try {
        expect(again.phase).toBe("finished");
        expectGaplessSeqs(again);
      } finally {
        again.close();
      }
    });

    const tamperings: [string, string][] = [
      [
        "an old private loan made private to another seat",
        `UPDATE events SET audience = (audience + 1) % 3,
             json = json_set(json, '$.visibility.player', (audience + 1) % 3)
           WHERE seq = (SELECT min(seq) FROM events WHERE audience IS NOT NULL AND json LIKE '%"loanTaken"%')`,
      ],
      [
        "an old private loan with another count",
        `UPDATE events SET json = json_set(json, '$.count', json_extract(json, '$.count') + 1)
           WHERE seq = (SELECT min(seq) FROM events WHERE audience IS NOT NULL AND json LIKE '%"loanTaken"%')`,
      ],
      [
        "a turn's loan made private",
        `UPDATE events SET audience = json_extract(json, '$.player'),
             json = json_set(json, '$.visibility', json_object('to', 'player', 'player', json_extract(json, '$.player')))
           WHERE seq = (SELECT min(e.seq) FROM events e JOIN resolutions r ON r.n = e.resolution
                          JOIN decisions d ON d.id = r.decision_id
                        WHERE d.kind = 'turn' AND e.json LIKE '%"loanTaken"%')`,
      ],
    ];
    for (const [what, sql] of tamperings) {
      it(`still refuses any other difference: ${what}`, () => {
        const { server, path, clock } = createServer(setup(), { closeOnLastBid: true });
        const rng = new Rng(17);
        while (!server.eventsFor(0, 0).events.some((e) => e.type === "deliverySettled")) {
          stepWithLoans(server, rng);
        }
        server.close();
        writtenBySealedLoansBuild(path);
        GameServer.open(path, { clock }).close(); // the old form itself opens
        const db = new DatabaseSync(path);
        expect(Number(db.prepare(sql).run().changes)).toBe(1);
        db.close();
        expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
      });
    }
  });

  it("matches the sealed-bid events of earlier builds only in exactly the old form", () => {
    const priv = { to: "player" as const, player: 2 };
    const pub = { to: "all" as const };
    const old = (event: GameEvent) => ({
      audience: null,
      json: JSON.stringify({ ...event, visibility: pub }),
    });
    const resolved: GameEvent = {
      type: "decisionResolved",
      decisionId: 9,
      player: 2,
      visibility: priv,
    };
    const placed: GameEvent = { type: "bidPlaced", player: 2, visibility: priv };
    const runoffPlaced: GameEvent = { type: "runoffBidPlaced", player: 2, visibility: priv };
    const escrow: GameEvent = {
      type: "bidEscrowed",
      player: 2,
      round: "initial",
      amount: 4,
      visibility: priv,
    };
    // Stored public, replayed private to the bidder: only these, only for its sealed decision.
    for (const e of [resolved, placed]) {
      expect(matchesStoredRow(old(e), e, "deliveryBid")).toBe(true);
    }
    for (const e of [resolved, runoffPlaced]) {
      expect(matchesStoredRow(old(e), e, "runoffBid")).toBe(true);
    }
    expect(matchesStoredRow(old(placed), placed, "runoffBid")).toBe(false);
    expect(matchesStoredRow(old(runoffPlaced), runoffPlaced, "deliveryBid")).toBe(false);
    for (const kind of ["turn", "sellerDecision", "seizure"] as const) {
      expect(matchesStoredRow(old(resolved), resolved, kind)).toBe(false);
    }
    // Never a bid's amount, another player's event, or any other difference.
    expect(matchesStoredRow(old(escrow), escrow, "deliveryBid")).toBe(false);
    const misdirected: GameEvent = { ...placed, visibility: { to: "player", player: 1 } };
    expect(matchesStoredRow(old(misdirected), misdirected, "deliveryBid")).toBe(false);
    expect(matchesStoredRow({ audience: 1, json: old(placed).json }, placed, "deliveryBid")).toBe(
      false,
    );

    // A sealed bid's loan is public again: builds before PR #19 stored it public, which matches
    // as it is; main 6dbd2e4 stored it private to the bidder, which matches only in exactly that
    // form, only for its sealed decision.
    const loan: GameEvent = {
      type: "loanTaken",
      player: 2,
      count: 1,
      forced: false,
      visibility: pub,
    };
    const sealedLoan = { audience: 2, json: JSON.stringify({ ...loan, visibility: priv }) };
    expect(matchesStoredRow(old(loan), loan, "deliveryBid")).toBe(true);
    for (const kind of ["deliveryBid", "runoffBid"] as const) {
      expect(matchesStoredRow(sealedLoan, loan, kind)).toBe(true);
    }
    for (const kind of ["turn", "sellerDecision", "seizure"] as const) {
      expect(matchesStoredRow(sealedLoan, loan, kind)).toBe(false);
    }
    const forced: GameEvent = { ...loan, forced: true } as GameEvent;
    expect(
      matchesStoredRow(
        { audience: 2, json: JSON.stringify({ ...forced, visibility: priv }) },
        forced,
        "deliveryBid",
      ),
    ).toBe(false);
    expect(matchesStoredRow({ ...sealedLoan, audience: 1 }, loan, "deliveryBid")).toBe(false);
    expect(
      matchesStoredRow(
        { audience: 1, json: JSON.stringify({ ...loan, visibility: { to: "player", player: 1 } }) },
        loan,
        "deliveryBid",
      ),
    ).toBe(false);
    expect(
      matchesStoredRow(
        { audience: 2, json: JSON.stringify({ ...loan, count: 2, visibility: priv }) },
        loan,
        "deliveryBid",
      ),
    ).toBe(false);
    // Not the other way round: a private loan is never replayed now, and a stored public loan
    // never matches a private replayed event.
    const privLoan: GameEvent = { ...loan, visibility: priv };
    expect(matchesStoredRow(old(privLoan), privLoan, "deliveryBid")).toBe(false);
    expect(matchesStoredRow(old(escrow), placed, "deliveryBid")).toBe(false);
    // The reveals: without `loans` (as earlier builds wrote them), or exactly.
    const revealed: GameEvent = {
      type: "bidsRevealed",
      seller: 0,
      bids: [
        { player: 1, amount: 3, loans: 0 },
        { player: 2, amount: 25, loans: 1 },
      ],
      visibility: pub,
    };
    const without = JSON.stringify({
      ...revealed,
      bids: [
        { player: 1, amount: 3 },
        { player: 2, amount: 25 },
      ],
    });
    expect(matchesStoredRow({ audience: null, json: without }, revealed, "deliveryBid")).toBe(true);
    expect(matchesStoredRow({ audience: 2, json: without }, revealed, "deliveryBid")).toBe(false);
    expect(matchesStoredEvent(without.replace('"amount":25', '"amount":24'), revealed)).toBe(false);
    expect(
      matchesStoredEvent(
        JSON.stringify({
          ...revealed,
          bids: [
            { player: 1, amount: 3 },
            { player: 2, amount: 25, loans: 1 },
          ],
        }),
        revealed,
      ),
    ).toBe(false);
    const runoff: GameEvent = {
      type: "runoffRevealed",
      seller: 0,
      bids: [{ player: 1, amount: 2, loans: 1, total: 7 }],
      visibility: pub,
    };
    const oldRunoff = JSON.stringify({ ...runoff, bids: [{ player: 1, amount: 2, total: 7 }] });
    expect(matchesStoredEvent(oldRunoff, runoff)).toBe(true);
    expect(matchesStoredEvent(oldRunoff.replace('"total":7', '"total":8'), runoff)).toBe(false);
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

describe("games saved before the fixed close of sealed rounds (R-AUC-7, 2026-11-18)", () => {
  const meta = (path: string, key: string): string | undefined => {
    const db = new DatabaseSync(path);
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
      return row === undefined ? undefined : String(row.value);
    } finally {
      db.close();
    }
  };

  /** A game played by an earlier build up to the middle of a bidding round, one bid in. */
  function midRound(kinds: ("human" | "agent")[]) {
    const gameSetup = setup({ kinds });
    const { server, path, clock } = createServer(gameSetup, { closeOnLastBid: true });
    playUntil(server, new Rng(4), () => {
      const bids = allOpen(server).filter((o) => o.decision.kind === "deliveryBid");
      return bids.length >= 2 && bids.some((o) => kinds[o.seat] === "human");
    });
    const [agent] = allOpen(server).filter(
      (o) => o.decision.kind === "deliveryBid" && kinds[o.seat] === "agent",
    );
    assert(agent, "an agent bidder");
    server.submit(agent.seat, agent.decision.id, { kind: "deliveryBid", amount: 0 });
    // The earlier build: no fixed close, no bid window, and the human's bid has no deadline.
    expect(server.stateFor(0).view.delivery?.closesAt).toBeNull();
    const n = resolutionLogOf(server).length;
    server.close();
    expect(meta(path, "fixed_close_from")).toBeUndefined();
    expect(JSON.parse(meta(path, "deadlines") ?? "{}")).toEqual({
      agentMs: AGENT_MS,
      humanMs: null,
    });
    return { path, clock, n, gameSetup };
  }

  it("reopens a game saved mid-round: that round still closes on its last bid, later ones at a fixed time", () => {
    const kinds: ("human" | "agent")[] = ["human", "agent", "agent"];
    const { path, clock, n, gameSetup } = midRound(kinds);
    // The game file of that build has no bidWindowMs either: it still matches.
    const old = { ...gameSetup, deadlines: { agentMs: AGENT_MS, humanMs: null } };
    const server = GameServer.open(path, { clock, expect: old });
    // The open round is the old build's: no close time; the human's bid closes it.
    expect(server.stateFor(0).view.delivery?.closesAt).toBeNull();
    const human = allOpen(server).find((o) => o.seat === 0);
    assert(human?.decision.kind === "deliveryBid", "the human still bids");
    expect(human.decision.deadline).toBeNull();
    server.submit(0, human.decision.id, { kind: "deliveryBid", amount: 0 });
    expect(server.stateFor(0).view.delivery?.phase).not.toBe("bidding");
    // The next auction opens with a fixed close, the default bid window min(60 s, agentMs).
    playUntil(server, new Rng(8), () => {
      const d = server.stateFor(0).view.delivery;
      return d?.phase === "bidding" && d.closesAt !== null;
    });
    const t = clock.now();
    expect(server.stateFor(1).view.delivery?.closesAt).toBe(
      new Date(t + Math.min(60_000, AGENT_MS)).toISOString(),
    );
    const before = server.seatList().map(({ seat }) => JSON.stringify(server.stateFor(seat)));
    server.close();
    // The first boot recorded where the fixed close starts: the next resolution then.
    expect(meta(path, "fixed_close_from")).toBe(String(n + 1));
    // Old rows and new ones in one database: it replays, and the open round keeps its close.
    const again = GameServer.open(path, { clock, expect: old });
    expect(again.seatList().map(({ seat }) => JSON.stringify(again.stateFor(seat)))).toEqual(
      before,
    );
    playToEnd(again, new Rng(9));
    again.close();
    GameServer.open(path, { clock }).close();
  });

  it("refuses a game whose recorded switch to the fixed close does not match its log", () => {
    const { path, clock } = midRound(["human", "agent", "agent"]);
    const db = new DatabaseSync(path);
    db.prepare("INSERT INTO meta (key, value) VALUES ('fixed_close_from', '1')").run();
    db.close();
    expect(() => GameServer.open(path, { clock })).toThrow(ReplayMismatchError);
  });

  it("refuses a recorded switch beyond the log's end, or not written as a resolution number", () => {
    const { server, path, clock } = createServer();
    playUntil(server, new Rng(4), () => resolutionLogOf(server).length >= 12);
    const n = resolutionLogOf(server).length;
    server.close();
    const set = (value: string) => {
      const db = new DatabaseSync(path);
      db.prepare("UPDATE meta SET value = ? WHERE key = 'fixed_close_from'").run(value);
      db.close();
    };
    // A later switch would bring back close-on-last-bid for the resolutions not yet made.
    for (const bad of [String(n + 2), String(n + 500), "01", "1.0", " 1", "0", "x"]) {
      set(bad);
      expect(() => GameServer.open(path, { clock }), bad).toThrow(ReplayMismatchError);
    }
    // The next resolution is the latest a reopening can record; the game must then replay.
    set(String(n + 1));
    GameServer.open(path, { clock }).close();
    set("1");
    GameServer.open(path, { clock }).close();
  });

  it("refuses a bid window that differs from the game file's", () => {
    const { server, path, clock } = createServer(setup({ deadlines: { bidWindowMs: 5_000 } }));
    server.close();
    expect(JSON.parse(meta(path, "deadlines") ?? "{}")).toMatchObject({ bidWindowMs: 5_000 });
    expect(() => GameServer.open(path, { clock, expect: setup() })).toThrow(
      /deadlines\.bidWindowMs/,
    );
    GameServer.open(path, { clock, expect: setup({ deadlines: { bidWindowMs: 5_000 } }) }).close();
  });
});
