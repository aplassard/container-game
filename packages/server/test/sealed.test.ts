// Sealed status over the server (R-AUC-7, owner decisions 2026-11-18; specs/README.md obligation
// 8): while a sealed round (the delivery bids, or the runoff) is open, nothing any other seat can
// observe, the other bidders included, depends on whether, when or how a bidder bids, or on
// whether it times out. A round closes only at its fixed close time, its bid window end, never
// earlier, even with every bid in: so not even a bidder can tell from the close that another one
// had not bid yet.
//
// Each case plays one random game to a delivery auction twice, on two servers with manual clocks,
// and runs the same schedule for every seat but one target bidder T, whose behaviour differs
// between the two runs: it bids at another time or another amount, never, or times out instead
// of bidding $0. T never takes a loan here: loans are out of scope of this property (they are a
// separate owner decision). At every point in time of either schedule, every other seat's
// observations are recorded: its state (as JSON, so its seq and the round's `closesAt` too), its
// whole event list (with its seqs and times), how often its subscriptions (long-polls, streams)
// were woken, the replies to its own submissions, and probe submissions for T's decision and for
// the round's close. They must be the same in both runs at every point before the window end, and
// at every point at all when T's resolution is the same choice in both (for example a $0 bid
// against a timeout, or the same bid at another time). Every round must still be open at every
// point before its window end and closed at every point from it on.
//
// The last test does the same over HTTP, byte for byte: the state and events bodies and the SSE
// stream of the seller and of the other bidder (a human).

import type { IncomingMessage } from "node:http";
import { request } from "node:http";
import type { Choice, PlayerCount } from "@container/engine";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chooseFor, type Seat } from "../../engine/test/driver.js";
import { ManualClock } from "../src/clock.js";
import { type GameServer, resolutionLogOf } from "../src/game-server.js";
import { createHandler, listen, stop } from "../src/http.js";
import type { OpenDecision, SeatKind, ServedEvent } from "../src/types.js";
import {
  allOpen,
  assert,
  createServer,
  playUntil,
  Rng,
  setup,
  tokenFor,
  WINDOW_MS,
} from "./helpers.js";

type RoundKind = "deliveryBid" | "runoffBid";

/**
 * A submission `at` ms after the round opened: $0, all the cash in hand plus one loan (if one is
 * still available, else all the cash; never for T), or a random legal choice from `pick`
 * (without loans for T).
 */
interface Act {
  at: number;
  pick: number | "zero" | "loan";
}

interface Case {
  players: PlayerCount;
  seed: number;
  kinds: SeatKind[];
  round: RoundKind;
  /** Index of T among the round's bidders. */
  target: number;
  /** The other bidders' submissions (by index, cycled), the same in both runs; null: none. */
  others: (Act | null)[];
  /** T's submission in each run; null: none (it then times out at the window end). */
  a: Act | null;
  b: Act | null;
}

interface Run {
  /** Per point in time, per observer seat: everything it observed, as JSON. */
  obs: Map<number, string>[];
  /** Per point in time: whether the round was still open. */
  open: boolean[];
  /** Per point in time: whether T's decision was resolved. */
  targetResolved: boolean[];
  /** Per point in time: whether every bid of the round was in. */
  allIn: boolean[];
  /** T's stored resolution (JSON) and how, or null. */
  target: { choice: string; by: string } | null;
  /** The seats with a decision in the round, and whether one of them is the human. */
  bidders: number[];
  humanBids: boolean;
}

function allEvents(server: GameServer, seat: number): ServedEvent[] {
  const out: ServedEvent[] = [];
  let after = 0;
  for (;;) {
    const page = server.eventsFor(seat, after);
    out.push(...page.events);
    after = page.seq;
    if (!page.more) return out;
  }
}

/** The choice `act` stands for, from the bidder's own state (the same in both runs). */
function choiceFor(
  server: GameServer,
  seat: number,
  decision: OpenDecision,
  kind: RoundKind,
  act: Act,
  target: boolean,
): Choice {
  if (act.pick === "zero") return { kind, amount: 0 };
  const { view } = server.stateFor(seat);
  const me = view.players[seat];
  assert(me, "own board");
  if (act.pick === "loan" && !target) {
    const loans = me.loans < 2 ? 1 : 0;
    return { kind, amount: view.you.cash + 10 * loans, loans };
  }
  const s: Seat = {
    me,
    borrower: typeof act.pick === "number" && act.pick % 2 === 0,
    gameEndTriggered: view.turn.gameEndTriggered,
  };
  const choice = chooseFor(decision, s, new Rng(typeof act.pick === "number" ? act.pick : 0));
  if (!target || !("amount" in choice)) return choice;
  // T takes no loan: its amount is capped at its cash in hand.
  return { kind, amount: Math.min(choice.amount, view.you.cash) };
}

/** The id of the open round's roundClose, from the public `decisionOpened` events. */
function closeDecisionId(server: GameServer): number {
  const opened = allEvents(server, 0).filter(
    (e) => e.type === "decisionOpened" && e.decision.kind === "roundClose",
  );
  const last = opened.at(-1);
  assert(last?.type === "decisionOpened", "a roundClose");
  return last.decision.id;
}

/** The sealed round of `c` on a fresh server, opened at the clock's time; null if none came. */
function openRound(c: Case): { server: GameServer; clock: ManualClock } | null {
  const { server, clock } = createServer(
    setup({ players: c.players, seed: c.seed, kinds: c.kinds }),
    { durability: "normal" },
  );
  try {
    playUntil(server, new Rng(c.seed), () =>
      allOpen(server).some((o) => o.decision.kind === "deliveryBid"),
    );
  } catch {
    server.close();
    return null;
  }
  if (c.round === "runoffBid") {
    // Every bid $0: a tie of all bidders, so all of them run off (R-RULE-5a), at the window end.
    for (const o of allOpen(server)) {
      server.submit(o.seat, o.decision.id, { kind: "deliveryBid", amount: 0 });
    }
    clock.advance(WINDOW_MS);
    assert(
      allOpen(server).some((o) => o.decision.kind === "runoffBid"),
      "the runoff opened at the bid window end",
    );
  }
  return { server, clock };
}

function play(c: Case, plan: Act | null, times: readonly number[]): Run | null {
  const opened = openRound(c);
  if (!opened) return null;
  const { server, clock } = opened;
  try {
    const t0 = clock.now();
    const round = allOpen(server).filter((o) => o.decision.kind === c.round);
    assert(round.length >= 2, "a sealed round with at least two bidders");
    const closeId = closeDecisionId(server);
    // The round's close time is fixed when it opens, the same for everyone (R-AUC-7).
    const closesAt = new Date(t0 + WINDOW_MS).toISOString();
    for (const { seat } of server.seatList()) {
      assert(server.stateFor(seat).view.delivery?.closesAt === closesAt, "closesAt");
    }
    for (const o of round) assert(o.decision.deadline === closesAt, "a bid's deadline");
    const target = round[c.target % round.length];
    assert(target, "a target bidder");
    const schedule: { at: number; seat: number; id: number; choice: Choice }[] = [];
    round
      .filter((o) => o !== target)
      .forEach((o, i) => {
        const act = c.others[i % c.others.length] ?? null;
        if (act) {
          const choice = choiceFor(server, o.seat, o.decision, c.round, act, false);
          schedule.push({ at: act.at, seat: o.seat, id: o.decision.id, choice });
        }
      });
    if (plan) {
      const choice = choiceFor(server, target.seat, target.decision, c.round, plan, true);
      schedule.push({ at: plan.at, seat: target.seat, id: target.decision.id, choice });
    }
    const observers = server
      .seatList()
      .map((s) => s.seat)
      .filter((s) => s !== target.seat);
    const woken = new Map<number, number>(observers.map((s) => [s, 0]));
    for (const s of observers) server.subscribe(s, () => woken.set(s, (woken.get(s) ?? 0) + 1));
    const ids = round.map((o) => o.decision.id);
    const run: Run = {
      obs: [],
      open: [],
      targetResolved: [],
      allIn: [],
      target: null,
      bidders: round.map((o) => o.seat),
      humanBids: round.some((o) => c.kinds[o.seat] === "human"),
    };
    const roundOpen = () => server.stateFor(0).view.delivery?.closesAt === closesAt;
    for (const t of times) {
      clock.advanceTo(t0 + t);
      const replies = new Map<number, unknown[]>();
      for (const s of schedule.filter((x) => x.at === t).sort((x, y) => x.seat - y.seat)) {
        const reply = server.submit(s.seat, s.id, s.choice);
        replies.set(s.seat, [...(replies.get(s.seat) ?? []), reply]);
      }
      const point = new Map<number, string>();
      for (const s of observers) {
        const probe = server.submit(s, target.decision.id, { kind: c.round, amount: 0 });
        const closeProbe = server.submit(s, closeId, { kind: "roundClose" });
        point.set(
          s,
          JSON.stringify({
            // The game id is random per game file, so the twin runs differ in it by design.
            state: { ...server.stateFor(s), gameId: "the game" },
            events: allEvents(server, s),
            woken: woken.get(s),
            replies: replies.get(s) ?? [],
            probe,
            closeProbe,
          }),
        );
      }
      run.obs.push(point);
      run.open.push(roundOpen());
      const log = resolutionLogOf(server);
      run.targetResolved.push(log.some((r) => r.decisionId === target.decision.id));
      run.allIn.push(ids.every((id) => log.some((r) => r.decisionId === id)));
    }
    const stored = resolutionLogOf(server).find((r) => r.decisionId === target.decision.id);
    run.target = stored ? { choice: JSON.stringify(stored.choice), by: stored.by } : null;
    return run;
  } finally {
    server.close();
  }
}

const coverage = {
  cases: 0,
  /** Points compared while open where T had resolved in one run only. */
  openDiffering: 0,
  /** ... of those, observations of another bidder of the round. */
  bidderObserved: 0,
  /** Points before the window end with every bid in (in one run at least): still open. */
  allInOpen: 0,
  /** Points compared after the close where T bid in one run and timed out in the other. */
  closedTimeoutVsBid: 0,
  /** Points compared after the close where T made the same bid at different times. */
  closedOtherTime: 0,
  /** Cases that examined a runoff round. */
  runoffs: 0,
  /** Cases with the human among the round's bidders. */
  humanBidders: 0,
};

function check(c: Case): void {
  const acts = [...c.others, c.a, c.b].filter((x): x is Act => x !== null);
  const times = [
    ...new Set([
      0,
      1,
      WINDOW_MS - 1,
      WINDOW_MS,
      WINDOW_MS + 1,
      2 * WINDOW_MS + 1,
      ...acts.map((x) => x.at),
    ]),
  ].sort((x, y) => x - y);
  const a = play(c, c.a, times);
  const b = play(c, c.b, times);
  if (!a || !b) return; // the game ended before any delivery auction
  coverage.cases += 1;
  if (c.round === "runoffBid") coverage.runoffs += 1;
  if (a.humanBids) coverage.humanBidders += 1;
  const sameChoice = a.target !== null && b.target !== null && a.target.choice === b.target.choice;
  for (const [i, t] of times.entries()) {
    const beforeClose = t < WINDOW_MS;
    // The round closes at its window end, never earlier, in both runs.
    for (const run of [a, b]) {
      if (run.open[i] !== beforeClose) {
        throw new Error(
          `the round was ${run.open[i] ? "open" : "closed"} at +${t} ms (window ${WINDOW_MS} ms)`,
        );
      }
    }
    if (!beforeClose && !sameChoice) continue;
    for (const [seat, seen] of a.obs[i] ?? new Map<number, string>()) {
      const other = b.obs[i]?.get(seat);
      if (seen !== other) {
        throw new Error(
          `seat ${seat} observed a difference at +${t} ms (${beforeClose ? "round open" : "after the close"}):\n${seen}\n${other}`,
        );
      }
      if (beforeClose && a.targetResolved[i] !== b.targetResolved[i] && a.bidders.includes(seat)) {
        coverage.bidderObserved += 1;
      }
    }
    if (beforeClose && a.targetResolved[i] !== b.targetResolved[i]) coverage.openDiffering += 1;
    if (beforeClose && (a.allIn[i] || b.allIn[i])) coverage.allInOpen += 1;
    if (!beforeClose && a.target?.by !== b.target?.by) coverage.closedTimeoutVsBid += 1;
    if (!beforeClose && a.target?.by === "player" && b.target?.by === "player") {
      coverage.closedOtherTime += 1;
    }
  }
}

const at = fc.oneof(
  fc.constantFrom(0, 1, WINDOW_MS - 1, WINDOW_MS, WINDOW_MS + 1),
  fc.integer({ min: 0, max: WINDOW_MS - 1 }),
);
const act = fc.record({
  at,
  pick: fc.oneof(fc.constantFrom<"zero" | "loan">("zero", "loan"), fc.nat(1_000_000)),
});

const caseArb: fc.Arbitrary<Case> = fc
  .record({
    players: fc.constantFrom<PlayerCount>(3, 4, 5),
    seed: fc.integer({ min: 1, max: 2 ** 40 }),
    human: fc.integer({ min: -2, max: 4 }),
    round: fc.constantFrom<RoundKind>("deliveryBid", "runoffBid"),
    target: fc.nat(4),
    others: fc.array(fc.option(act, { freq: 4 }), { minLength: 1, maxLength: 4 }),
    plans: fc.oneof(
      // Anything against anything: another time, amount, or no bid at all.
      fc.tuple(fc.option(act), fc.option(act)),
      // The same choice at another time.
      fc.tuple(act, at).map(([x, later]): [Act, Act] => [x, { ...x, at: later }]),
      // A $0 bid against the timeout default ($0, R-AUC-2).
      fc
        .integer({ min: 0, max: WINDOW_MS - 1 })
        .map((t): [Act, null] => [{ at: t, pick: "zero" }, null]),
    ),
  })
  .map(({ players, seed, human, round, target, others, plans }) => ({
    players,
    seed,
    // At most one human seat (no deadline but in sealed rounds), as in a real game; often none.
    kinds: Array.from({ length: players }, (_, s): SeatKind => (s === human ? "human" : "agent")),
    round,
    target,
    others,
    a: plans[0],
    b: plans[1],
  }));

describe("sealed status: non-interference over the server (R-AUC-7)", () => {
  it("another seat's bid, its timing, its amount or its timeout change nothing others observe, bidders included, until the round's fixed close", () => {
    fc.assert(fc.property(caseArb, check), {
      numRuns: 60,
      examples: [
        // 3 players, all agents: one bidder bids $0 at once, the other times out; the round
        // closes at the window end in both runs, and nothing differs, the close included.
        [
          {
            players: 3,
            seed: 7_340_918_273_650,
            kinds: ["agent", "agent", "agent"],
            round: "deliveryBid",
            target: 0,
            others: [null],
            a: { at: 1, pick: "zero" },
            b: null,
          },
        ],
        // Before the fixed close this was the counterexample of commit 7bd1e82: two submissions
        // at the same instant, the round closing on one or the other. Now neither closes it.
        [
          {
            players: 4,
            seed: 1,
            kinds: ["human", "agent", "agent", "agent"],
            round: "deliveryBid",
            target: 2,
            others: [{ at: WINDOW_MS - 1, pick: "zero" }],
            a: { at: 0, pick: "zero" },
            b: { at: WINDOW_MS - 1, pick: "zero" },
          },
        ],
        // Every other bidder bids at once; T bids in one run only: with close-on-last-bid its
        // bid would close the round, telling the others it had not bid before.
        [
          {
            players: 3,
            seed: 7_340_918_273_650,
            kinds: ["agent", "agent", "agent"],
            round: "deliveryBid",
            target: 1,
            others: [{ at: 0, pick: "zero" }],
            a: { at: 5, pick: 7 },
            b: null,
          },
        ],
      ],
    });
    expect(coverage.cases).toBeGreaterThan(40);
    expect(coverage.openDiffering).toBeGreaterThan(0);
    expect(coverage.bidderObserved).toBeGreaterThan(0);
    expect(coverage.allInOpen).toBeGreaterThan(0);
    expect(coverage.closedTimeoutVsBid).toBeGreaterThan(0);
    expect(coverage.closedOtherTime).toBeGreaterThan(0);
    expect(coverage.runoffs).toBeGreaterThan(0);
    expect(coverage.humanBidders).toBeGreaterThan(0);
  });

  it("each seat's seq counts only its own visible events, without gaps", () => {
    const opened = openRound({
      players: 4,
      seed: 99,
      kinds: ["agent", "agent", "agent", "agent"],
      round: "deliveryBid",
      target: 0,
      others: [],
      a: null,
      b: null,
    });
    assert(opened, "a delivery auction");
    const { server, clock } = opened;
    clock.advance(10 * WINDOW_MS);
    for (const { seat } of server.seatList()) {
      const events = allEvents(server, seat);
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
      expect(server.stateFor(seat).seq).toBe(events.length);
      expect(server.eventsFor(seat, events.length + 5)).toEqual({
        events: [],
        seq: events.length,
        more: false,
      });
    }
    server.close();
  });
});

// --- over HTTP ------------------------------------------------------------------------------------

interface Wire {
  close: () => Promise<void>;
  get: (seat: number, path: string) => Promise<string>;
  post: (seat: number, id: number, choice: Choice) => Promise<string>;
  /** Opens a stream; `text()` is everything received so far. */
  stream: (seat: number, path: string) => { text: () => string };
}

async function wire(game: GameServer): Promise<Wire> {
  const { server, port } = await listen(
    createHandler({ game: () => game, heartbeatMs: 3_600_000 }),
    { port: 0 },
  );
  const base = `http://127.0.0.1:${port}`;
  const auth = (seat: number) => ({ Authorization: `Bearer ${tokenFor(seat)}` });
  return {
    close: () => stop(server),
    get: async (seat, path) => (await fetch(`${base}${path}`, { headers: auth(seat) })).text(),
    post: async (seat, id, choice) =>
      (
        await fetch(`${base}/api/decisions/${id}`, {
          method: "POST",
          headers: { ...auth(seat), "Content-Type": "application/json" },
          body: JSON.stringify({ choice }),
        })
      ).text(),
    stream: (seat, path) => {
      let text = "";
      const req = request(`${base}${path}`, { headers: auth(seat) }, (res: IncomingMessage) => {
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("error", () => {});
      });
      req.on("error", () => {});
      req.end();
      return { text: () => text };
    },
  };
}

/** Lets pending I/O (stream writes, socket reads) settle. */
const settle = () => new Promise((r) => setTimeout(r, 60));

describe("sealed status: non-interference over HTTP (R-AUC-7)", () => {
  async function scenario(target: "bid" | "timeout" | "late"): Promise<string[]> {
    // Seat 1 is the human (no deadline but the round's bid window). It bids last in every run.
    const kinds: SeatKind[] = ["agent", "human", "agent"];
    const clock = new ManualClock();
    const { server } = createServer(setup({ players: 3, seed: 21, kinds }), {
      clock,
      durability: "normal",
    });
    const rng = new Rng(21);
    playUntil(server, rng, () =>
      allOpen(server).some((o) => o.seat === 1 && o.decision.kind === "deliveryBid"),
    );
    const round = allOpen(server).filter((o) => o.decision.kind === "deliveryBid");
    const human = round.find((o) => o.seat === 1);
    const agent = round.find((o) => o.seat !== 1);
    assert(human && agent, "the human and one agent bid; the third seat sells");
    const seller = [0, 1, 2].find((s) => !round.some((o) => o.seat === s));
    assert(seller !== undefined, "a seller");
    const t0 = clock.now();
    const w = await wire(server);
    try {
      const observers = [seller, human.seat];
      const streams = observers.map((s) =>
        w.stream(s, `/api/stream?after=${server.stateFor(s).seq}`),
      );
      const out: string[] = [];
      const observe = async (label: string) => {
        await settle();
        for (const [i, s] of observers.entries()) {
          out.push(
            `${label} seat ${s}`,
            // The game id is random per game file, so the twin runs differ in it by design.
            (await w.get(s, "/api/state")).replace(server.id, "the game"),
            await w.get(s, "/api/events?after=0"),
            await w.post(s, agent.decision.id, { kind: "deliveryBid", amount: 0 }),
            streams[i]?.text() ?? "",
          );
        }
      };
      const agentBids = async () => {
        const reply = await w.post(agent.seat, agent.decision.id, {
          kind: "deliveryBid",
          amount: 0,
        });
        expect(JSON.parse(reply).status).toBe("accepted");
      };
      await observe("open");
      clock.advanceTo(t0 + 1_000);
      if (target === "bid") await agentBids();
      await observe("after the agent's bid");
      // The human's bid is the last: the round stays open until its window end.
      clock.advanceTo(t0 + 2_000);
      const mine = await w.post(human.seat, human.decision.id, { kind: "deliveryBid", amount: 0 });
      expect(JSON.parse(mine).status).toBe("accepted");
      await observe("after the human's bid");
      clock.advanceTo(t0 + WINDOW_MS - 1);
      if (target === "late") await agentBids();
      await observe("just before the window end");
      clock.advanceTo(t0 + WINDOW_MS); // the fixed close
      await observe("after the close");
      return out;
    } finally {
      await w.close();
      server.close();
    }
  }

  it("the seller's and the other bidder's state, events, replies and stream are byte for byte the same, the close included", async () => {
    const bid = await scenario("bid");
    const timeout = await scenario("timeout");
    const late = await scenario("late");
    // Nothing differs at all between a $0 bid early, a $0 bid late and a timeout, the reveal
    // included: not even the human bidder, whose bid was the last, can tell.
    expect(timeout).toEqual(bid);
    expect(late).toEqual(bid);
    // Before the close the streams carried nothing after the retry hint, the human's own bid
    // aside; the reveal came through at the window end.
    const streams = bid.filter((_, i) => i % 5 === 4);
    const quiet = "retry: 2000\n\n";
    expect([...streams.slice(0, 5), streams[6]]).toEqual(Array(6).fill(quiet));
    expect(streams[5]).toContain("bidEscrowed");
    expect(streams[7]).not.toContain("bidsRevealed");
    expect(streams[8]).toContain("bidsRevealed");
    expect(streams[9]).toContain("bidsRevealed");
  });
});
