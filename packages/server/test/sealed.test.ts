// Sealed status over the server (R-AUC-7, owner decisions 2026-11-18; specs/README.md obligation
// 8): while a sealed round (the delivery bids, or the runoff) is open, nothing any other seat can
// observe, the other bidders included, depends on whether, when or how a bidder bids, or on
// whether it times out, except the loans it takes with its bid: those are public at once, like
// every loan card (pg. 16, R-RULE-13, owner decision 2026-11-18). A round closes only at its fixed
// close time, its bid window end, never earlier, even with every bid in: so not even a bidder can
// tell from the close that another one had not bid yet.
//
// So every observation is first normalised by taking out exactly T's loans of the round: its
// public `loanTaken` events (the later events' seqs, the seat's seq and the seq of each `accepted`
// reply to its own submissions shift back accordingly), the wake-ups that carried nothing else,
// and the loans in T's public loan count. That the seat saw exactly the loans T took (by its
// stored resolution) is asserted while normalising: a loan kept from the others, or shown twice,
// fails. Everything else must then be the same.
//
// Each case plays one random game to a delivery auction twice, on two servers with manual clocks,
// and runs the same schedule for every seat but one target bidder T, whose behaviour differs
// between the two runs: it bids at another time, another amount or with loans, never, or times out
// instead of bidding $0. At every point in time of either schedule, every other seat's
// observations are recorded: its state (as JSON, so its seq and the round's `closesAt` too), its
// whole event list (with its seqs and times), how often its subscriptions (long-polls, streams)
// were woken, the replies to its own submissions, and probe submissions for T's decision and for
// the round's close. They must be the same in both runs at every point before the window end, and
// at every point at all when T's resolution is the same choice in both (for example a $0 bid
// against a timeout, or the same bid at another time). Every round must still be open at every
// point before its window end and closed at every point from it on.
//
// Before the fixed close (PR #20), a round closed on its last bid, and the property had to skip
// what the close told: after a close by different submissions only the seats outside the round
// were compared, and not even those when another bidder's loan came at that point in time (its own
// commit, or shared with the close: one wake-up or two). Both exceptions are gone: the round's
// close is the timers' alone.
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
import type { EventsPage, OpenDecision, SeatKind, SeatState, ServedEvent } from "../src/types.js";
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
  /**
   * How the servers' manual clocks order timers due at the same time (default: as scheduled). The
   * `Clock` contract leaves it open, so the property must hold either way.
   */
  ties?: "scheduled" | "reversed";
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
  /** Per point in time: the loans T had taken with its resolution so far. */
  targetLoans: number[];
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
    borrower: typeof act.pick === "number" && act.pick % 2 === 0,
    gameEndTriggered: view.turn.gameEndTriggered,
  };
  return chooseFor(decision, s, new Rng(typeof act.pick === "number" ? act.pick : 0));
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
    { durability: "normal", clock: new ManualClock(undefined, { ties: c.ties ?? "scheduled" }) },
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
    // loans' own moment, which is public by design. (With the fixed close, a bid's loans never
    // share a commit with anything else.)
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
    const ids = round.map((o) => o.decision.id);
    const run: Run = {
      obs: [],
      open: [],
      targetResolved: [],
      allIn: [],
      targetLoans: [],
      target: null,
      bidders: round.map((o) => o.seat),
      humanBids: round.some((o) => c.kinds[o.seat] === "human"),
    };
    const roundOpen = () => server.stateFor(0).view.delivery?.closesAt === closesAt;
    for (const t of times) {
      clock.advanceTo(t0 + t);
      tally();
      const replies = new Map<number, unknown[]>();
      for (const s of schedule.filter((x) => x.at === t).sort((x, y) => x.seat - y.seat)) {
        const reply = server.submit(s.seat, s.id, s.choice);
        replies.set(s.seat, [...(replies.get(s.seat) ?? []), reply]);
        tally();
      }
      const log = resolutionLogOf(server);
      const resolved = log.find((r) => r.decisionId === target.decision.id);
      const choice = resolved?.choice;
      const loans =
        typeof choice === "object" && choice !== null && "loans" in choice
          ? Number(choice.loans ?? 0)
          : 0;
      const point = new Map<number, string>();
      for (const s of observers) {
        const probe = server.submit(s, target.decision.id, { kind: c.round, amount: 0 });
        const closeProbe = server.submit(s, closeId, { kind: "roundClose" });
        const seen = {
          // The game id is random per game file, so the twin runs differ in it by design.
          state: { ...server.stateFor(s), gameId: "the game" },
          events: allEvents(server, s),
          replies: replies.get(s) ?? [],
        };
        withoutTargetLoans(seen, s, target.seat, base.get(s) ?? 0, loans);
        const { state, events, replies: own } = seen;
        point.set(
          s,
          JSON.stringify({ state, events, woken: wakes.get(s), replies: own, probe, closeProbe }),
        );
      }
      run.obs.push(point);
      run.open.push(roundOpen());
      run.targetResolved.push(resolved !== undefined);
      run.allIn.push(ids.every((id) => log.some((r) => r.decisionId === id)));
      run.targetLoans.push(loans);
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
  if (/"loans":[1-9]/.test(`${a.target?.choice}${b.target?.choice}`)) coverage.loans += 1;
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
    if (beforeClose && a.targetLoans[i] !== b.targetLoans[i]) coverage.openLoanDiffering += 1;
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
    ties: fc.constantFrom<"scheduled" | "reversed">("scheduled", "reversed"),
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
  .map(({ players, seed, human, round, ties, target, others, plans }) => ({
    players,
    seed,
    ties,
    // At most one human seat (no deadline but in sealed rounds), as in a real game; often none.
    kinds: Array.from({ length: players }, (_, s): SeatKind => (s === human ? "human" : "agent")),
    round,
    target,
    others,
    a: plans[0],
    b: plans[1],
  }));

describe("sealed status: non-interference over the server (R-AUC-7)", () => {
  it("another seat's bid, its timing, its amount or its timeout change nothing others observe, bidders included, until the round's fixed close, but its loans", () => {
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
        // CI counterexample of PR #20: the target's same choice, with a loan, at +1 ms and at
        // +0 ms. In run b its loan is committed before seat 2's own bid at +0 ms, so seat 2's
        // `accepted` reply counts it in its seq; the normalisation takes it out there too.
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
        // From the review of PR #20: the target's loan bid at once against no bid at all.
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
        // From PR #20, where the last bid closed the round: the same loan bid last (the round
        // closed with it, its loan and the reveal in one wake-up) or at once. Now neither closes
        // anything: everyone, the other bidder included, observes the same, the close included.
        [
          {
            players: 3,
            seed: 545_678_682_392,
            kinds: ["agent", "agent", "human"],
            round: "deliveryBid",
            target: 3,
            others: [null],
            a: { at: WINDOW_MS - 1, pick: "loan" },
            b: { at: 0, pick: "loan" },
          },
        ],
        // From PR #20 (its `loanAtClose` exclusion): another bidder's loan just before the
        // window end, the target's bid after it or at once. With close-on-last-bid the seller was
        // woken twice or once and learnt who was last; the fixed close needs no exclusion.
        [
          {
            players: 3,
            seed: 1,
            kinds: ["human", "agent", "agent"],
            round: "deliveryBid",
            target: 1,
            others: [{ at: WINDOW_MS - 1, pick: "loan" }, null],
            a: { at: WINDOW_MS - 1, pick: 0 },
            b: { at: 0, pick: 0 },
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
  /** The agent bidder's seat (the same in every scenario: the game and the schedule are). */
  let agentSeat = -1;

  async function scenario(target: "bid" | "timeout" | "late" | "loan"): Promise<string[]> {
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
      const agentBids = async () => {
        const me = server.stateFor(agent.seat).view;
        const loans = target === "loan" ? 1 : 0;
        expect(me.players[agent.seat]?.loans).toBeLessThan(2);
        const reply = await w.post(agent.seat, agent.decision.id, {
          kind: "deliveryBid",
          amount: loans > 0 ? me.you.cash + 10 * loans : 0,
          loans,
        });
        expect(JSON.parse(reply).status).toBe("accepted");
      };
      await observe("open");
      clock.advanceTo(t0 + 1_000);
      if (target === "bid" || target === "loan") await agentBids();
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

  it("a bid with a loan differs before the close only by that loan, public at once", async () => {
    const bid = await scenario("bid");
    const loan = await scenario("loan");
    // The loan is public at once (owner decision 2026-11-18), nothing else of the bid is. Until
    // the close, each body of the loan run is the bid run's plus exactly that loan: one more
    // `loanTaken` event (the later seqs shift by one), one more loan in the state, one more
    // stream frame; the probe replies are the same. The close reveals the amounts, which differ.
    const per = 10; // 2 observers x (label, state, events, probe, stream)
    expect(loan.slice(0, per)).toEqual(bid.slice(0, per));
    const isLoan = (e: ServedEvent) =>
      e.type === "loanTaken" && e.player === agentSeat && e.count === 1 && !e.forced;
    for (let i = per; i < 4 * per; i += 5) {
      const [label, state, events, probe, stream] = loan.slice(i, i + 5);
      const [label0, state0, events0, probe0, stream0] = bid.slice(i, i + 5);
      expect([label, probe]).toEqual([label0, probe0]);
      const page = JSON.parse(events ?? "") as EventsPage;
      const page0 = JSON.parse(events0 ?? "") as EventsPage;
      // The observer's seq when the round opened (its first observation).
      const opened = (JSON.parse(loan[i % per === 0 ? 2 : 7] ?? "") as EventsPage).seq;
      const loans = page.events.filter((e) => isLoan(e) && e.seq > opened);
      expect(loans).toHaveLength(1);
      const at = loans[0]?.seq ?? 0;
      const shift = (seq: number) => (seq > at ? seq - 1 : seq);
      const rest = page.events
        .filter((e) => e.seq !== at)
        .map((e) => ({ ...e, seq: shift(e.seq) }));
      expect({ ...page, events: rest, seq: page.seq - 1 }).toEqual(page0);
      const seen = JSON.parse(state ?? "") as SeatState;
      const board = seen.view.players[agentSeat];
      assert(board, "the agent's board");
      board.loans -= 1;
      expect({ ...seen, seq: seen.seq - 1 }).toEqual(JSON.parse(state0 ?? ""));
      // The stream: the same frames but for the loan's, later ids shifted back by one.
      const frames = (stream ?? "").split("\n\n").filter((f) => f !== "");
      const loanFrames = frames.filter(
        (f) => f.includes('"type":"loanTaken"') && f.includes(`id: ${at}\n`),
      );
      expect(loanFrames).toHaveLength(1);
      const others = frames
        .filter((f) => !loanFrames.includes(f))
        .map((f) => {
          const id = /^id: (\d+)$/m.exec(f);
          if (!id) return f;
          const n = Number(id[1]);
          return f
            .replace(`id: ${n}`, `id: ${shift(n)}`)
            .replace(`"seq":${n},`, `"seq":${shift(n)},`);
        });
      expect(others.map((f) => `${f}\n\n`).join("")).toBe(stream0);
    }
    // The close reveals the bid, with its amount and loan: from then on the runs differ.
    expect(loan.slice(4 * per)).not.toEqual(bid.slice(4 * per));
  });
});
