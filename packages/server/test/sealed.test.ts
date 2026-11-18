// Sealed status over the server (R-AUC-7, owner decision 2026-11-18; specs/README.md obligation 8):
// while a sealed round (the delivery bids, or the runoff) is open, nothing a seat other than the
// bidder can observe depends on whether, when or how that bidder bids, or on whether it times out,
// except the loans it takes with its bid: those are public at once, like every loan card (pg. 16,
// R-RULE-13, owner decision 2026-11-18), even though a loan suggests that the player is bidding.
//
// So every observation is first normalised by taking out exactly T's loans of the round: its
// public `loanTaken` events (the later events' seqs, the seat's seq and the seq of each `accepted`
// reply to its own submissions shift back accordingly), the wake-ups that carried nothing else,
// and the loans in T's public loan count. That the seat saw exactly the loans T
// took (by its stored resolution) is asserted while normalising: a loan kept from the others, or
// shown twice, fails. Everything else must then be the same.
//
// Each case plays one random game to a delivery auction twice, on two servers with manual clocks,
// and runs the same schedule for every seat but one target bidder T, whose behaviour differs
// between the two runs: it bids at another time, another amount or with loans, never, or times out
// instead of bidding $0. At every point in time of either schedule, every other seat's
// observations are recorded: its state (as JSON, so its seq too), its whole event list (with its
// seqs and times), how often its subscriptions (long-polls, streams) were woken, the replies to its
// own submissions, and a probe submission for T's decision id. They must be the same in both runs
// at every point where the round is open in both, and at every point at all when T's resolution is
// the same choice and the round closed at the same moment (for example a $0 bid against a timeout).
//
// "The same moment" is the action that closed the round: the deadline timers of a point in time, or
// one seat's submission. Several submissions can share a point in time; they are applied one by one,
// so the round can close on different ones in the two runs. The closing moment is observable by
// design (R-AUC-7, docs/API.md "Known limits"): the bidder whose submission closes the round learns
// from its own reply that it was the last, and the other bidders whether theirs closed it. So when
// the round closes at the same point in time but on different submissions, only the seats with no
// decision in the round (the seller, and in a runoff the bidders not in it) are compared after the
// close: they must not learn who was last. Except when another bidder's submission at that point
// in time took a loan: the loan is public at once (owner decision 2026-11-18), in its own commit
// unless that submission closed the round, so the seats outside the round can tell from their
// wake-ups (one commit or two) whether that borrower was last, hence whether T bid before it.
// That follows from the loan being public at its own moment while the round is still open
// (docs/API.md "Known limits"), so such cases are not compared after the close. T's own loans are
// taken out by the normalisation instead, wake-ups included (a wake-up that carried nothing but
// T's loans is not counted).
//
// The last test does the same over HTTP, byte for byte: the state and events bodies and the SSE
// stream of the seller and of the other bidder.

import type { IncomingMessage } from "node:http";
import { request } from "node:http";
import type { Choice, PlayerCount } from "@container/engine";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chooseFor, type Seat } from "../../engine/test/driver.js";
import { ManualClock } from "../src/clock.js";
import { type GameServer, resolutionLogOf } from "../src/game-server.js";
import { createHandler, listen, stop } from "../src/http.js";
import type { EventsPage, OpenDecision, SeatKind, SeatState, ServedEvent } from "../src/types.js";
import {
  AGENT_MS,
  allOpen,
  assert,
  createServer,
  playUntil,
  Rng,
  setup,
  tokenFor,
} from "./helpers.js";

type RoundKind = "deliveryBid" | "runoffBid";

/**
 * A submission `at` ms after the round opened: $0, all the cash in hand plus one loan (if one is
 * still available, else all the cash), or a random legal choice from `pick`.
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
  /** T's submission in each run; null: none (an agent then times out at the deadline). */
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
  /** Per point in time: the loans T had taken with its resolution so far. */
  targetLoans: number[];
  /** T's stored resolution (JSON) and how, or null. */
  target: { choice: string; by: string } | null;
  /**
   * The moment the round closed: the point in time's index and the action that closed it (the
   * deadline timers, or a seat's submission), or null.
   */
  closedAt: string | null;
  /** Whether another bidder's submission at the point in time the round closed took a loan. */
  loanAtClose: boolean;
  /** The seats with a decision in the round. */
  bidders: number[];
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

/** Whether `e` is a loan the target took with its bid in the round (after the seat's seq `base`). */
function isTargetLoan(e: ServedEvent, target: number, base: number): boolean {
  return e.type === "loanTaken" && e.player === target && !e.forced && e.seq > base;
}

/**
 * `seen`, everything seat `seat` observed, without the `loans` loans that the target `target` took
 * with its bid (public at once, owner decision 2026-11-18): drops its `loanTaken` events after the
 * seat's seq `base` (when the round opened), shifts the later seqs, the seat's seq and the seq of
 * its `accepted` replies back, and takes the loans out of the target's public loan count. Throws
 * unless the dropped events are exactly those loans. (Wake-ups are counted without the target's
 * loans as they happen: see `play`.)
 *
 * An `accepted` reply carries the seat's seq after its own commit, which counts every public event
 * committed before it, so also the target's public loan when the target bid first (PR #20's CI
 * counterexample below: the same choice at +0 ms, before the observer's own bid, and at +1 ms).
 */
function withoutTargetLoans(
  seen: { state: SeatState; events: ServedEvent[]; replies: unknown[] },
  seat: number,
  target: number,
  base: number,
  loans: number,
): void {
  const dropped = seen.events.filter((e) => isTargetLoan(e, target, base));
  const count = dropped.reduce((n, e) => n + (e.type === "loanTaken" ? e.count : 0), 0);
  if (count !== loans) {
    throw new Error(`seat ${seat} saw ${count} loans of seat ${target}'s bid, not its ${loans}`);
  }
  const before = (seq: number) => dropped.filter((d) => d.seq <= seq).length;
  seen.replies = seen.replies.map((r) =>
    typeof r === "object" && r !== null && "status" in r && r.status === "accepted" && "seq" in r
      ? { ...r, seq: Number(r.seq) - before(Number(r.seq)) }
      : r,
  );
  seen.events = seen.events
    .filter((e) => !dropped.includes(e))
    .map((e) => ({ ...e, seq: e.seq - dropped.filter((d) => d.seq < e.seq).length }));
  seen.state = { ...seen.state, seq: seen.state.seq - dropped.length };
  const shown = seen.state.view.players[target];
  assert(shown, "the target's board");
  shown.loans -= loans;
}

/** The choice `act` stands for, from the bidder's own state (the same in both runs). */
function choiceFor(
  server: GameServer,
  seat: number,
  decision: OpenDecision,
  kind: RoundKind,
  act: Act,
): Choice {
  if (act.pick === "zero") return { kind, amount: 0 };
  const { view } = server.stateFor(seat);
  const me = view.players[seat];
  assert(me, "own board");
  if (act.pick === "loan") {
    const loans = me.loans < 2 ? 1 : 0;
    return { kind, amount: view.you.cash + 10 * loans, loans };
  }
  const s: Seat = {
    me,
    borrower: act.pick % 2 === 0,
    gameEndTriggered: view.turn.gameEndTriggered,
  };
  return chooseFor(decision, s, new Rng(act.pick));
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
    // Every bid $0: a tie of all bidders, so all of them run off (R-RULE-5a).
    for (const o of allOpen(server)) {
      server.submit(o.seat, o.decision.id, { kind: "deliveryBid", amount: 0 });
    }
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
    const target = round[c.target % round.length];
    assert(target, "a target bidder");
    const schedule: { at: number; seat: number; id: number; choice: Choice }[] = [];
    round
      .filter((o) => o !== target)
      .forEach((o, i) => {
        const act = c.others[i % c.others.length] ?? null;
        if (act) {
          const choice = choiceFor(server, o.seat, o.decision, c.round, act);
          schedule.push({ at: act.at, seat: o.seat, id: o.decision.id, choice });
        }
      });
    if (plan) {
      const choice = choiceFor(server, target.seat, target.decision, c.round, plan);
      schedule.push({ at: plan.at, seat: target.seat, id: target.decision.id, choice });
    }
    const observers = server
      .seatList()
      .map((s) => s.seat)
      .filter((s) => s !== target.seat);
    const base = new Map(observers.map((s) => [s, server.stateFor(s).seq]));
    const woken = new Map<number, number>(observers.map((s) => [s, 0]));
    for (const s of observers) server.subscribe(s, () => woken.set(s, (woken.get(s) ?? 0) + 1));
    // The wake-ups that carried something besides the target's loans, tallied after each action
    // (a deadline batch, or one submission). A wake-up that carried only those loans is the
    // loans' own moment, which is public by design; when the loans come in the same commit as
    // other events (the target's loan bid closes the round), that wake-up counts like any other.
    const wakes = new Map<number, number>(observers.map((s) => [s, 0]));
    const tallied = new Map<number, number>(observers.map((s) => [s, 0]));
    const heard = new Map(base);
    const tally = () => {
      for (const s of observers) {
        const now = woken.get(s) ?? 0;
        const before = tallied.get(s) ?? 0;
        if (now === before) continue;
        const fresh = allEvents(server, s).filter((e) => e.seq > (heard.get(s) ?? 0));
        const onlyLoans =
          fresh.length > 0 && fresh.every((e) => isTargetLoan(e, target.seat, base.get(s) ?? 0));
        if (!onlyLoans) wakes.set(s, (wakes.get(s) ?? 0) + now - before);
        tallied.set(s, now);
        heard.set(s, server.stateFor(s).seq);
      }
    };
    const run: Run = {
      obs: [],
      open: [],
      targetResolved: [],
      targetLoans: [],
      target: null,
      closedAt: null,
      loanAtClose: false,
      bidders: round.map((o) => o.seat),
    };
    const roundOpen = () => allOpen(server).some((o) => o.decision.kind === c.round);
    const closing = (moment: string) => {
      if (run.closedAt === null && !roundOpen()) run.closedAt = moment;
    };
    for (const [i, t] of times.entries()) {
      clock.advanceTo(t0 + t);
      tally();
      closing(`${i}:timers`);
      const replies = new Map<number, unknown[]>();
      for (const s of schedule.filter((x) => x.at === t).sort((x, y) => x.seat - y.seat)) {
        const reply = server.submit(s.seat, s.id, s.choice);
        replies.set(s.seat, [...(replies.get(s.seat) ?? []), reply]);
        tally();
        closing(`${i}:seat ${s.seat}`);
      }
      const resolved = resolutionLogOf(server).find((r) => r.decisionId === target.decision.id);
      const choice = resolved?.choice;
      const loans =
        typeof choice === "object" && choice !== null && "loans" in choice
          ? Number(choice.loans ?? 0)
          : 0;
      const point = new Map<number, string>();
      for (const s of observers) {
        const probe = server.submit(s, target.decision.id, { kind: c.round, amount: 0 });
        const seen = {
          // The game id is random per game file, so the twin runs differ in it by design.
          state: { ...server.stateFor(s), gameId: "the game" },
          events: allEvents(server, s),
          replies: replies.get(s) ?? [],
        };
        withoutTargetLoans(seen, s, target.seat, base.get(s) ?? 0, loans);
        const { state, events, replies: own } = seen;
        point.set(s, JSON.stringify({ state, events, woken: wakes.get(s), replies: own, probe }));
      }
      run.obs.push(point);
      run.open.push(roundOpen());
      run.targetResolved.push(resolved !== undefined);
      run.targetLoans.push(loans);
    }
    const closePoint = run.closedAt === null ? -1 : Number(run.closedAt.split(":")[0]);
    run.loanAtClose = schedule.some(
      (x) =>
        x.seat !== target.seat &&
        x.at === times[closePoint] &&
        "loans" in x.choice &&
        (x.choice.loans ?? 0) > 0,
    );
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
  /** Points compared after the close where T bid in one run and timed out in the other. */
  closedTimeoutVsBid: 0,
  /** Observations of seats outside the round compared after a close by different actions. */
  closedOtherAction: 0,
  /** Cases that examined a runoff round. */
  runoffs: 0,
  /** Cases where T took a loan with its bid in one of the runs. */
  loans: 0,
  /** Points compared while open where T had taken loans in one run only. */
  openLoanDiffering: 0,
};

function check(c: Case): void {
  const acts = [...c.others, c.a, c.b].filter((x): x is Act => x !== null);
  const times = [
    ...new Set([
      0,
      AGENT_MS - 1,
      AGENT_MS,
      AGENT_MS + 1,
      2 * AGENT_MS + 1,
      ...acts.map((x) => x.at),
    ]),
  ].sort((x, y) => x - y);
  const a = play(c, c.a, times);
  const b = play(c, c.b, times);
  if (!a || !b) return; // the game ended before any delivery auction
  coverage.cases += 1;
  if (c.round === "runoffBid") coverage.runoffs += 1;
  if (/"loans":[1-9]/.test(`${a.target?.choice}${b.target?.choice}`)) {
    coverage.loans += 1;
  }
  const sameChoice = a.target !== null && b.target !== null && a.target.choice === b.target.choice;
  const same = sameChoice && a.closedAt === b.closedAt;
  // The same choice, closed at the same point in time, but by different actions, none of that
  // point in time with a loan (whether the borrower was last is observable, see the header).
  const samePoint =
    sameChoice &&
    a.closedAt !== null &&
    a.closedAt.split(":")[0] === b.closedAt?.split(":")[0] &&
    !a.loanAtClose &&
    !b.loanAtClose;
  for (const [i, t] of times.entries()) {
    const bothOpen = a.open[i] === true && b.open[i] === true;
    const outsiders = !bothOpen && !same && samePoint;
    if (!bothOpen && !same && !outsiders) continue;
    for (const [seat, seen] of a.obs[i] ?? new Map<number, string>()) {
      if (outsiders && a.bidders.includes(seat)) continue;
      if (outsiders) coverage.closedOtherAction += 1;
      const other = b.obs[i]?.get(seat);
      if (seen !== other) {
        throw new Error(
          `seat ${seat} observed a difference at +${t} ms (${bothOpen ? "round open" : "after the close"}):\n${seen}\n${other}`,
        );
      }
    }
    if (bothOpen && a.targetResolved[i] !== b.targetResolved[i]) coverage.openDiffering += 1;
    if (bothOpen && a.targetLoans[i] !== b.targetLoans[i]) coverage.openLoanDiffering += 1;
    if (!bothOpen && same && a.target?.by !== b.target?.by) coverage.closedTimeoutVsBid += 1;
  }
}

const at = fc.oneof(
  fc.constantFrom(0, 1, AGENT_MS - 1, AGENT_MS, AGENT_MS + 1),
  fc.integer({ min: 0, max: 2 * AGENT_MS }),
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
      // Anything against anything: another time, amount, loans, or no bid at all.
      fc.tuple(fc.option(act), fc.option(act)),
      // The same choice at another time.
      fc.tuple(act, at).map(([x, later]): [Act, Act] => [x, { ...x, at: later }]),
      // A $0 bid against the timeout default ($0, R-AUC-2).
      fc
        .integer({ min: 0, max: AGENT_MS - 1 })
        .map((t): [Act, null] => [{ at: t, pick: "zero" }, null]),
    ),
  })
  .map(({ players, seed, human, round, target, others, plans }) => ({
    players,
    seed,
    // At most one human seat (no deadline), as in a real game; often none.
    kinds: Array.from({ length: players }, (_, s): SeatKind => (s === human ? "human" : "agent")),
    round,
    target,
    others,
    a: plans[0],
    b: plans[1],
  }));

describe("sealed status: non-interference over the server (R-AUC-7)", () => {
  it("another seat's bid, its timing or its timeout change nothing others observe while the round is open, but its loans", () => {
    fc.assert(fc.property(caseArb, check), {
      numRuns: 60,
      examples: [
        // 3 players, all agents: one bidder bids $0 at once, the other times out; the remaining
        // bidder (seat order) closes the round at the deadline in both runs.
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
        // Two submissions at the same instant: in run a the other bidder's bid closes the round,
        // in run b the target's (later in seat order) does. Same point in time, different closing
        // moments: seat 1 may tell them apart after the close (its own bid was the last, or not).
        [
          {
            players: 4,
            seed: 1,
            kinds: ["human", "agent", "agent", "agent"],
            round: "deliveryBid",
            target: 2,
            others: [{ at: 89_999, pick: "zero" }],
            a: { at: 0, pick: "zero" },
            b: { at: 89_999, pick: "zero" },
          },
        ],
        // CI counterexample of PR #20: the target's same choice, with a loan, at +1 ms and at
        // +0 ms. In run b its loan is committed before seat 2's own bid at +0 ms, so seat 2's
        // `accepted` reply counts it in its seq; the normalisation must take it out there too.
        [
          {
            players: 5,
            seed: 1,
            kinds: ["human", "agent", "agent", "agent", "agent"],
            round: "deliveryBid",
            target: 0,
            others: [{ at: 0, pick: 0 }, null],
            a: { at: 1, pick: 18766 },
            b: { at: 0, pick: 18766 },
          },
        ],
        // From the review of PR #20: the target's loan bid at once against no bid at all; seat 2's
        // own `accepted` reply at +0 ms comes after the loan (its seq counts it).
        [
          {
            players: 4,
            seed: 1,
            kinds: ["human", "agent", "agent", "agent"],
            round: "deliveryBid",
            target: 0,
            others: [null, { at: 0, pick: 0 }],
            a: { at: 0, pick: "loan" },
            b: null,
          },
        ],
        // From the review of PR #20: the same loan bid closes the round in run a (after the other
        // bidder's timeout; its loan and the reveal come in one wake-up) and comes alone at +0 ms
        // in run b (the timeout closes the round). Beyond the loan's own moment, the seller must
        // not learn which was last.
        [
          {
            players: 3,
            seed: 545_678_682_392,
            kinds: ["agent", "agent", "human"],
            round: "deliveryBid",
            target: 3,
            others: [null],
            a: { at: 90_000, pick: "loan" },
            b: { at: 0, pick: "loan" },
          },
        ],
        // Found while checking that fix with more runs: seat 0's loan at +89,999 ms is its own
        // commit when the target bids after it (run a), and shares the closing commit when the
        // target bid at once (run b). The seller is woken twice or once: it learns who was last.
        [
          {
            players: 3,
            seed: 1,
            kinds: ["human", "agent", "agent"],
            round: "deliveryBid",
            target: 1,
            others: [{ at: 89_999, pick: "loan" }, null],
            a: { at: 89_999, pick: 0 },
            b: { at: 0, pick: 0 },
          },
        ],
      ],
    });
    expect(coverage.cases).toBeGreaterThan(40);
    expect(coverage.openDiffering).toBeGreaterThan(0);
    expect(coverage.closedTimeoutVsBid).toBeGreaterThan(0);
    expect(coverage.closedOtherAction).toBeGreaterThan(0);
    expect(coverage.runoffs).toBeGreaterThan(0);
    expect(coverage.loans).toBeGreaterThan(0);
    expect(coverage.openLoanDiffering).toBeGreaterThan(0);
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
    clock.advance(10 * AGENT_MS);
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
  /** The agent bidder's seat (the same in every scenario: the game and the schedule are). */
  let agentSeat = -1;

  async function scenario(target: "bid" | "timeout" | "loan"): Promise<string[]> {
    // Seat 1 is the human (no deadline), so the round closes when it bids, in both runs.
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
    agentSeat = agent.seat;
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
      await observe("open");
      clock.advanceTo(t0 + 1_000);
      if (target !== "timeout") {
        const me = server.stateFor(agent.seat).view;
        const loans = target === "loan" ? 1 : 0;
        expect(me.players[agent.seat]?.loans).toBeLessThan(2);
        const reply = await w.post(agent.seat, agent.decision.id, {
          kind: "deliveryBid",
          amount: target === "loan" ? me.you.cash + 10 * loans : 0,
          loans,
        });
        expect(JSON.parse(reply).status).toBe("accepted");
      }
      await observe("after the agent's bid");
      clock.advanceTo(t0 + AGENT_MS + 1); // the agent's deadline passes
      await observe("after its deadline");
      // The human closes the round.
      await w.post(human.seat, human.decision.id, { kind: "deliveryBid", amount: 0 });
      await observe("after the close");
      return out;
    } finally {
      await w.close();
      server.close();
    }
  }

  it("the seller's and the other bidder's state, events, replies and stream are byte for byte the same", async () => {
    const bid = await scenario("bid");
    const timeout = await scenario("timeout");
    const loan = await scenario("loan");
    // Nothing differs at all between a $0 bid and a timeout, the reveal included.
    expect(timeout).toEqual(bid);
    // A bid with a loan: the loan is public at once (owner decision 2026-11-18), nothing else
    // of the bid is. Before the close, each body of the loan run is the bid run's plus exactly
    // that loan: one more `loanTaken` event (the later seqs shift by one), one more loan in the
    // state, one more stream frame; the probe replies are the same.
    const quarter = loan.length / 4;
    expect(loan.slice(0, quarter)).toEqual(bid.slice(0, quarter));
    const isLoan = (e: ServedEvent) =>
      e.type === "loanTaken" && e.player === agentSeat && e.count === 1 && !e.forced;
    for (let i = quarter; i < 3 * quarter; i += 5) {
      const [label, state, events, probe, stream] = loan.slice(i, i + 5);
      const [label0, state0, events0, probe0, stream0] = bid.slice(i, i + 5);
      expect([label, probe]).toEqual([label0, probe0]);
      const page = JSON.parse(events ?? "") as EventsPage;
      const page0 = JSON.parse(events0 ?? "") as EventsPage;
      const loans = page.events.filter((e) => isLoan(e) && e.seq > page0.seq);
      expect(loans).toHaveLength(1);
      const at = loans[0]?.seq ?? 0;
      const rest = page.events
        .filter((e) => e.seq !== at)
        .map((e) => ({ ...e, seq: e.seq > at ? e.seq - 1 : e.seq }));
      expect({ ...page, events: rest, seq: page.seq - 1 }).toEqual(page0);
      const seen = JSON.parse(state ?? "") as SeatState;
      const board = seen.view.players[agentSeat];
      assert(board, "the agent's board");
      board.loans -= 1;
      expect({ ...seen, seq: seen.seq - 1 }).toEqual(JSON.parse(state0 ?? ""));
      const frames = (stream ?? "").split("\n\n").filter((f) => f !== "");
      expect(frames.slice(0, 1)).toEqual(["retry: 2000"]);
      expect(frames.slice(1)).toHaveLength(1);
      expect(frames[1]).toContain('"type":"loanTaken"');
      expect(stream0).toBe("retry: 2000\n\n");
    }
    expect(loan).not.toEqual(bid);
    // Before the close the streams carried nothing after the retry hint; the reveal came through.
    const streams = bid.filter((_, i) => i % 5 === 4);
    expect(streams.slice(0, 6)).toEqual(Array(6).fill("retry: 2000\n\n"));
    expect(streams[6]).toContain("bidsRevealed");
  });
});
