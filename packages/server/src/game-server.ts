// The authoritative game server, without HTTP: the decision / submit / timeout protocol of
// specs/ActionSubmit.tla over the pure engine, persisted in SQLite (specs/README.md "Implementation
// obligations", R-PROTO-1..8).
//
// Single writer. Every state change is `apply`: one synchronous IMMEDIATE transaction that marks
// the decision row resolved (a compare-and-set on its status), appends the resolution to the log,
// appends the events with their global seq and audience, and inserts the newly opened decisions
// with their deadlines. The in-memory state is replaced only after COMMIT; if anything throws
// before, nothing is persisted and memory is unchanged. All mutations (submissions and deadline
// timeouts) run synchronously on the one JS thread and refuse re-entry, so they are serialized:
// a submission racing a timeout yields exactly one resolution, the loser seeing it as
// `already_resolved` (submission) or a no-op (timeout).
//
// Boot (`open`) rebuilds the state by replaying the resolution log from `createGame(config)`,
// checks that the replay reproduces every persisted event and the decision table exactly (else it
// throws), then re-arms every open decision's deadline from the table; overdue ones fire at once.
//
// Sealed rounds close at a fixed time (R-AUC-7, owner decision 2026-11-18): a round's bid
// decisions and its `roundClose` all get the round's bid window end as their deadline, whoever
// owns them, the human included. At that time the missed bids time out first (lower ids), then
// the close, in one batch. The window end is in the decision table, so a restart re-arms it, and
// a window that ended while the server was down closes at boot. Games created before the fixed
// close (no `fixed_close_from` in their meta) replay under the engine's `closeOnLastBid`; the
// first boot by this build records the next resolution number there, from which their auctions
// open with a fixed close too.
//
// Idle seats (R-RULE-37, owner decision 2026-11-21): the engine counts a seat's missed turns from
// who resolved each decision, so `apply` and the replay pass it the logged `resolved_by`. Games
// created before that decision (no `idle_seats_from` in their meta) may have played on past a
// point where the rule would end them; their logged resolutions replay under the engine's
// `idleSeatsPlayOn`, and the first boot by this build records the next resolution number there,
// from which idle seats count as stranded (so a stalled old game ends at its next turn boundary).
// Both switches are written only once the open is accepted: an open refused for a game file that
// does not match (`expect`) leaves the database as it was.
//
// Secrets: the seed lives only in the meta table; tokens only as SHA-256 hashes. No method returns
// the seed, the PRNG state, another seat's secrets, or a stored resolution to anyone but its owner.
//
// Sequence numbers: the event log has a global seq, but a seat is only ever shown its own sequence
// (1, 2, 3, ... over the events it may see, without gaps). A global number would let a seat count
// the events it cannot see: during a sealed round, that would tell it that another bidder has bid
// (R-AUC-7). With per-seat numbers, an event private to another seat changes nothing a seat can
// observe: not its seq, its events, its long-polls or its stream.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  type Choice,
  checkInvariants,
  createGame,
  type Decision,
  type DecisionKind,
  defaultChoice,
  type GameConfig,
  type GameEvent,
  type GameState,
  type PlayerId,
  resolve,
  validate,
  validateConfig,
  viewFor,
} from "@container/engine";
import { type Clock, SystemClock, type Timer } from "./clock.js";
import {
  blob,
  CommitError,
  createSchema,
  type Durability,
  int,
  intOrNull,
  openDatabase,
  type Row,
  restrictMode,
  SCHEMA_VERSION,
  text,
  textOrNull,
  transaction,
} from "./db.js";
import { type Logger, silentLogger } from "./log.js";
import { hashToken, MIN_TOKEN_LENGTH, matchToken } from "./tokens.js";
import {
  bidWindowOf,
  type Deadlines,
  type EventsPage,
  type GameSetup,
  type OpenDecision,
  type ResolutionRecord,
  type ResolvedBy,
  type SeatInfo,
  type SeatKind,
  type SeatState,
  type ServedEvent,
  type StoredResolution,
  type SubmitResult,
} from "./types.js";

/** Points inside `apply` where a test can inject a failure (a crash). */
export type ApplyStage =
  | "decision"
  | "resolution"
  | "events"
  | "opened"
  | "beforeCommit"
  | "commit"
  | "afterCommit";

export interface ServerOptions {
  clock?: Clock;
  logger?: Logger;
  /** SQLite `synchronous`: "full" (default) survives power loss; "normal" an application crash. */
  durability?: Durability;
  /**
   * Testing only: `apply` is called at each stage of a resolution (throwing at "commit" is
   * reported as a failed COMMIT); `create` inside the creating transaction, before its COMMIT.
   */
  faults?: { apply?: (stage: ApplyStage, decisionId: number) => void; create?: () => void };
  /**
   * Called once when the instance becomes unusable: memory may be out of step with the file (a
   * failure after or during COMMIT), or a deadline timeout keeps failing. The process should exit
   * and be restarted; reopening replays the file.
   */
  onBroken?: (reason: string) => void;
  /**
   * Testing only: behave as builds before the fixed close of sealed rounds (R-AUC-7, owner
   * decision 2026-11-18) did, to make the databases they wrote: `create` records no
   * `fixed_close_from` and stores the deadlines as given, and neither `create` nor `open`
   * upgrades such a game, so its sealed rounds close on their last bid.
   */
  closeOnLastBid?: boolean;
  /**
   * Testing only: behave as builds before idle seats counted as stranded (R-RULE-37, owner
   * decision 2026-11-21) did: `create` records no `idle_seats_from`, and neither `create` nor
   * `open` upgrades such a game, so its game end ignores no seat. `closeOnLastBid` implies it
   * (those builds were earlier still).
   */
  beforeIdleSeats?: boolean;
  /**
   * `open` only: the setup the caller expects (a launcher's game file). On any mismatch the open
   * fails before a deadline is re-armed or fired, naming the fields but no values.
   */
  expect?: GameSetup;
}

/** The largest serialized choice accepted (the HTTP body limit is 64 KiB too). */
export const MAX_CHOICE_BYTES = 64 * 1024;
/** Events per page of `eventsFor`. */
export const EVENTS_PAGE_SIZE = 1000;
const MAX_NAME_LENGTH = 64;
/** A failing deadline timeout is retried after min(2^k s, 60 s), at most this many times. */
export const MAX_TIMEOUT_FAILURES = 8;
const TIMEOUT_RETRY_MAX_MS = 60_000;
/** The reply to a submission for a sealed round's `roundClose`: no one submits it. */
export const ROUND_CLOSE_REASON =
  "the round closes by itself at its fixed close time (delivery.closesAt); there is nothing to submit";
/** The key of the test-only accessor of the resolution log (not exported from the package). */
const RESOLUTION_LOG = Symbol("resolutionLog");

interface DecisionRow {
  id: number;
  owner: PlayerId;
  kind: DecisionKind;
  status: "open" | "resolved";
  deadlineAt: number | null;
  choiceJson: string | null;
  resolvedBy: ResolvedBy | null;
}

interface SeatRow extends SeatInfo {
  hash: Buffer;
}

interface Statements {
  decision: StatementSync;
  resolveDecision: StatementSync;
  insertResolution: StatementSync;
  insertEvent: StatementSync;
  insertDecision: StatementSync;
  eventsAfter: StatementSync;
  resolutionsAfter: StatementSync;
}

/** Thrown by every method once the server is closed, or broken by a failure after a commit. */
export class ServerClosedError extends Error {
  constructor(message = "the game server is closed") {
    super(message);
    this.name = "ServerClosedError";
  }
}

/** Thrown by `open` when the database does not replay to what it recorded. */
export class ReplayMismatchError extends Error {
  constructor(message: string) {
    super(`game database replay mismatch: ${message}`);
    this.name = "ReplayMismatchError";
  }
}

export class GameServer {
  private state: GameState;
  private lastSeq: number;
  private resolutionCount: number;
  /**
   * Per seat: the global seqs of the events that seat may see, in order. A seat's own sequence
   * number for an event is its position here plus one; its high-water mark is the length.
   */
  private readonly visible: number[][];
  /** Open decision id → deadline (epoch ms) or null. */
  private readonly deadlines = new Map<number, number | null>();
  private readonly timers = new Map<number, Timer>();
  private readonly listeners = new Map<PlayerId, Set<() => void>>();
  /** Seats with visible events not yet woken for, and the depth of `batch`. */
  private readonly pendingWake = new Set<PlayerId>();
  private batching = 0;
  private readonly stmts: Statements;
  private busy = false;
  /** Consecutive failed timeout attempts per decision. */
  private readonly timeoutFailures = new Map<number, number>();
  private closed = false;
  private broken = false;

  private constructor(
    private readonly db: DatabaseSync,
    private readonly gameId: string,
    private readonly config: GameConfig,
    private readonly deadlineConfig: Deadlines,
    private readonly seats: readonly SeatRow[],
    replayed: { state: GameState; lastSeq: number; resolutions: number },
    private readonly clock: Clock,
    private readonly log: Logger,
    private readonly faults: ServerOptions["faults"],
    private readonly onBroken: ServerOptions["onBroken"],
  ) {
    this.state = replayed.state;
    this.lastSeq = replayed.lastSeq;
    this.resolutionCount = replayed.resolutions;
    this.stmts = {
      decision: db.prepare(
        "SELECT id, owner, kind, status, deadline_at, choice_json, resolved_by FROM decisions WHERE id = ?",
      ),
      // The compare-and-set: only an open row is resolved (R-PROTO-5).
      resolveDecision: db.prepare(
        "UPDATE decisions SET status = 'resolved', choice_json = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'open'",
      ),
      insertResolution: db.prepare(
        "INSERT INTO resolutions (n, decision_id, choice_json, resolved_by, at) VALUES (?, ?, ?, ?, ?)",
      ),
      insertEvent: db.prepare(
        "INSERT INTO events (seq, resolution, at, audience, json) VALUES (?, ?, ?, ?, ?)",
      ),
      insertDecision: db.prepare(
        "INSERT INTO decisions (id, owner, kind, opened_seq, deadline_at, status) VALUES (?, ?, ?, ?, ?, 'open')",
      ),
      eventsAfter: db.prepare(
        "SELECT seq, at, json FROM events WHERE seq > ? AND (audience IS NULL OR audience = ?) ORDER BY seq LIMIT ?",
      ),
      resolutionsAfter: db.prepare(
        "SELECT n, decision_id, choice_json, resolved_by, at FROM resolutions WHERE n > ? ORDER BY n",
      ),
    };
    this.visible = seats.map(() => []);
    for (const r of db.prepare("SELECT seq, audience FROM events ORDER BY seq").all()) {
      this.see(int(r, "seq"), intOrNull(r, "audience"));
    }
  }

  /** Records that global event `seq` is visible to its audience (every seat if null). */
  private see(seq: number, audience: PlayerId | null): void {
    for (const s of this.seats) {
      if (audience === null || audience === s.seat) this.visible[s.seat]?.push(seq);
    }
  }

  /** `seat`'s high-water mark: its own sequence number of the last event it may see (0: none). */
  private highWater(seat: PlayerId): number {
    return this.visible[seat]?.length ?? 0;
  }

  // ---------------------------------------------------------------------------------------------
  // Creation and boot

  /** Creates a new game in a new database file. Refuses to overwrite an existing file. */
  static create(dbPath: string, setup: GameSetup, options: ServerOptions = {}): GameServer {
    checkSetup(setup);
    if (dbPath !== ":memory:" && existsSync(dbPath)) {
      throw new Error("refusing to create a game over an existing database file");
    }
    const clock = options.clock ?? new SystemClock();
    // Created under a temporary name and renamed only once committed and closed, so a crash
    // during creation never leaves a half-made file at `dbPath` (a stale temporary is replaced).
    const memory = dbPath === ":memory:";
    const tmp = memory ? dbPath : `${dbPath}.creating`;
    if (!memory) removeDatabaseFiles(tmp);
    let db = openDatabase(tmp, options.durability ?? "full");
    try {
      const state = createGame(setup.config);
      const now = clock.now();
      transaction(db, () => {
        createSchema(db);
        const meta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
        meta.run("schema", SCHEMA_VERSION);
        meta.run("game_id", randomUUID());
        meta.run("config", JSON.stringify(setup.config));
        const legacy = options.closeOnLastBid === true;
        const deadlines = legacy ? setup.deadlines : normalDeadlines(setup.deadlines);
        meta.run("deadlines", JSON.stringify(deadlines));
        meta.run("created_at", String(now));
        meta.run("setup_digest", setupDigest(setup.config));
        // Every auction of this game closes its sealed rounds at a fixed time (R-AUC-7).
        if (!legacy) meta.run("fixed_close_from", "1");
        // Its idle seats count as stranded from the start (R-RULE-37).
        if (!beforeIdleSeats(options)) meta.run("idle_seats_from", "1");
        const seat = db.prepare(
          "INSERT INTO seats (seat, name, kind, token_hash) VALUES (?, ?, ?, ?)",
        );
        for (const s of setup.seats) seat.run(s.seat, s.name, s.kind, hashToken(s.token));
        const decision = db.prepare(
          "INSERT INTO decisions (id, owner, kind, opened_seq, deadline_at, status) VALUES (?, ?, ?, 0, ?, 'open')",
        );
        for (const d of state.openDecisions) {
          const kind = setup.seats.find((s) => s.seat === d.player)?.kind ?? "agent";
          decision.run(d.id, d.player, d.kind, deadlineFor(kind, setup.deadlines, now));
        }
        // (A new game opens no sealed round.)
        options.faults?.create?.();
      });
      if (!memory) {
        db.close();
        renameSync(tmp, dbPath);
        removeDatabaseFiles(tmp);
        db = openDatabase(dbPath, options.durability ?? "full");
      }
    } catch (error) {
      if (db.isOpen) db.close();
      if (!memory) removeDatabaseFiles(tmp);
      throw error;
    }
    return GameServer.boot(db, clock, options, "created", dbPath);
  }

  /** Opens an existing game: replays and verifies it, then re-arms its deadlines. */
  static open(dbPath: string, options: ServerOptions = {}): GameServer {
    if (dbPath === ":memory:" || !existsSync(dbPath)) {
      throw new Error("no game database at the given path");
    }
    const db = openDatabase(dbPath, options.durability ?? "full");
    return GameServer.boot(db, options.clock ?? new SystemClock(), options, "opened", dbPath);
  }

  private static boot(
    db: DatabaseSync,
    clock: Clock,
    options: ServerOptions,
    how: "created" | "opened",
    path: string,
  ): GameServer {
    const log = options.logger ?? silentLogger;
    let server: GameServer;
    /**
     * Meta switches to record for a game saved by an earlier build. They are written only once
     * the open is accepted (after the `expect` check, before any deadline is re-armed), so a
     * refused open leaves the database as it was.
     */
    const upgrades: [key: string, value: string][] = [];
    try {
      const meta = new Map(
        db
          .prepare("SELECT key, value FROM meta")
          .all()
          .map((r) => [text(r, "key"), text(r, "value")]),
      );
      if (meta.get("schema") !== SCHEMA_VERSION) {
        throw new Error("not a game database of this server version");
      }
      const config = JSON.parse(meta.get("config") ?? "null") as GameConfig;
      if (meta.get("setup_digest") !== setupDigest(config)) {
        throw new ReplayMismatchError("the game config does not match its setup digest");
      }
      const deadlines = normalDeadlines(JSON.parse(meta.get("deadlines") ?? "null") as Deadlines);
      const gameId = meta.get("game_id") ?? "";
      const fixedCloseFrom = resolutionFrom(meta, "fixed_close_from");
      const idleSeatsFrom = resolutionFrom(meta, "idle_seats_from");
      const seats = db
        .prepare("SELECT seat, name, kind, token_hash FROM seats ORDER BY seat")
        .all()
        .map(
          (r): SeatRow => ({
            seat: int(r, "seat"),
            name: text(r, "name"),
            kind: text(r, "kind") as SeatKind,
            hash: blob(r, "token_hash"),
          }),
        );
      const replayed = replay(db, config, fixedCloseFrom, idleSeatsFrom);
      // A switch is recorded at a boot, for the next resolution: never beyond the log's end
      // (a later value would bring back the old rule for resolutions not yet made).
      if (fixedCloseFrom !== null && fixedCloseFrom > replayed.resolutions + 1) {
        throw new ReplayMismatchError("fixed_close_from is beyond the resolution log");
      }
      if (idleSeatsFrom !== null && idleSeatsFrom > replayed.resolutions + 1) {
        throw new ReplayMismatchError("idle_seats_from is beyond the resolution log");
      }
      if (fixedCloseFrom === null && options.closeOnLastBid !== true) {
        // A game saved before the fixed close: its replayed auctions closed on their last bid;
        // from the next resolution on, new auctions close at a fixed time.
        upgrades.push(["fixed_close_from", String(replayed.resolutions + 1)]);
        delete replayed.state.closeOnLastBid;
      }
      if (idleSeatsFrom === null && !beforeIdleSeats(options)) {
        // A game saved before idle seats counted as stranded: its replayed turn boundaries ended
        // nothing for them; from the next resolution on, they do (R-RULE-37).
        upgrades.push(["idle_seats_from", String(replayed.resolutions + 1)]);
        delete replayed.state.idleSeatsPlayOn;
      }
      server = new GameServer(
        db,
        gameId,
        config,
        deadlines,
        seats,
        replayed,
        clock,
        log,
        options.faults,
        options.onBroken,
      );
    } catch (error) {
      db.close();
      throw error;
    }
    log.info(`game ${how}`, {
      gameId: server.gameId,
      players: server.config.players,
      length: server.config.length,
      resolutions: server.resolutionCount,
      open: server.state.openDecisions.length,
      phase: server.state.phase,
    });
    if (options.expect) {
      const mismatches = server.setupMismatches(options.expect);
      if (mismatches.length > 0) {
        server.close();
        throw new Error(`the game file does not match the database: ${mismatches.join(", ")}`);
      }
    }
    if (upgrades.length > 0) {
      try {
        transaction(db, () => {
          const insert = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
          for (const [key, value] of upgrades) insert.run(key, value);
        });
      } catch (error) {
        server.close();
        throw error;
      }
    }
    server.rearm();
    restrictMode(path);
    return server;
  }

  /** Arms every open decision's deadline from the table; overdue ones fire now, earliest first. */
  private rearm(): void {
    const rows = this.db
      .prepare("SELECT id, deadline_at FROM decisions WHERE status = 'open' ORDER BY id")
      .all();
    const overdue: { id: number; at: number }[] = [];
    const now = this.clock.now();
    for (const r of rows) {
      const id = int(r, "id");
      const at = intOrNull(r, "deadline_at");
      this.deadlines.set(id, at);
      if (at === null) continue;
      if (at <= now) overdue.push({ id, at });
      else this.arm(id, at);
    }
    overdue.sort((a, b) => a.at - b.at || a.id - b.id);
    if (overdue.length > 0)
      this.log.info("overdue deadlines fire at boot", { count: overdue.length });
    for (const { id } of overdue) this.onDeadline(id);
  }

  private arm(id: number, at: number): void {
    this.timers.get(id)?.cancel();
    this.timers.set(
      id,
      this.clock.schedule(at, () => this.onDeadline(id)),
    );
  }

  private onDeadline(id: number): void {
    this.timers.delete(id);
    if (this.closed || this.broken) return;
    const at = this.deadlines.get(id);
    if (at === undefined || at === null) return; // resolved meanwhile, or no deadline
    if (this.clock.now() < at) {
      this.arm(id, at);
      return;
    }
    // Every deadline that has passed fires in this batch, in (deadline, id) order whichever timer
    // woke us: the clock does not order timers due at the same time, and a sealed round's bids
    // must time out before its roundClose, which shares their deadline and has a higher id
    // (R-AUC-7, R-AUC-8). The seats are woken once, after all of them: were each timeout its own
    // wake-up, a seat whose own bid timed out could tell from being woken twice that another
    // bidder was still open at the deadline. Decisions whose timeout failed wait for their own
    // retry timer; `id` itself may be such a retry, and then takes its place in the order.
    this.batch(() => {
      const tried = new Set<number>();
      for (;;) {
        let next = this.dueDeadline(tried);
        if (!tried.has(id) && (next === null || this.firesBefore(id, next))) next = id;
        if (next === null || this.closed || this.broken) break;
        tried.add(next);
        this.timers.get(next)?.cancel();
        this.timers.delete(next);
        this.fireTimeout(next);
      }
    });
  }

  /** Whether open decision `a`'s deadline comes before `b`'s (then the lower id). */
  private firesBefore(a: number, b: number): boolean {
    const at = this.deadlines.get(a) ?? Number.POSITIVE_INFINITY;
    const bt = this.deadlines.get(b) ?? Number.POSITIVE_INFINITY;
    return at < bt || (at === bt && a < b);
  }

  /** The open decision whose deadline passed first (then the lowest id), not in `skip`. */
  private dueDeadline(skip: ReadonlySet<number>): number | null {
    const now = this.clock.now();
    let best: { id: number; at: number } | null = null;
    for (const [id, at] of this.deadlines) {
      if (at === null || at > now || skip.has(id) || this.timeoutFailures.has(id)) continue;
      if (!best || at < best.at || (at === best.at && id < best.id)) best = { id, at };
    }
    return best?.id ?? null;
  }

  /** Runs `body`, holding back the seats' wake-ups until it is done. */
  private batch(body: () => void): void {
    this.batching += 1;
    try {
      body();
    } finally {
      this.batching -= 1;
      if (this.batching === 0) this.wake();
    }
  }

  /** Wakes the seats with new visible events since the last wake-up. */
  private wake(): void {
    const seats = [...this.pendingWake];
    this.pendingWake.clear();
    for (const seat of seats) this.notify(seat);
  }

  /** One deadline timeout, retried with backoff if it fails. */
  private fireTimeout(id: number): void {
    try {
      this.timeout(id);
      this.timeoutFailures.delete(id);
    } catch (error) {
      if (this.closed || this.broken) return;
      const failures = (this.timeoutFailures.get(id) ?? 0) + 1;
      this.timeoutFailures.set(id, failures);
      this.log.error("deadline timeout failed", {
        decision: id,
        failures,
        error: errorName(error),
      });
      if (failures >= MAX_TIMEOUT_FAILURES) {
        this.markBroken("a deadline timeout keeps failing");
        return;
      }
      // Retry with capped exponential backoff, without a restart (a transient fault may clear).
      const delay = Math.min(2 ** (failures - 1) * 1000, TIMEOUT_RETRY_MAX_MS);
      this.retryAt(id, this.clock.now() + delay);
    }
  }

  /** Arms a retry of `id`'s timeout at `at` (its deadline has passed, so it fires then). */
  private retryAt(id: number, at: number): void {
    this.timers.get(id)?.cancel();
    this.timers.set(
      id,
      this.clock.schedule(at, () => this.onDeadline(id)),
    );
  }

  /** Marks the instance unusable, ends waits and timers, and tells the owner (`onBroken`). */
  private markBroken(reason: string): void {
    if (this.broken) return;
    this.broken = true;
    for (const t of this.timers.values()) t.cancel();
    this.timers.clear();
    this.log.error("game server broken: reopen to recover", { problem: reason });
    const all = [...this.listeners.values()].flatMap((set) => [...set]);
    for (const listener of all) {
      try {
        listener();
      } catch {
        // broken anyway
      }
    }
    try {
      this.onBroken?.(reason);
    } catch {
      // the owner's handler must not hide the state
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Authentication and submission

  /** The seat `token` belongs to, or null. Constant time over all seats. */
  authenticate(token: unknown): PlayerId | null {
    this.usable();
    return matchToken(token, this.seats);
  }

  /**
   * Handles a submission of `choice` for decision `decisionId` by `seat`, with the checks of
   * R-PROTO-2 in order: ownership, already resolved, legality, apply.
   */
  submit(seat: PlayerId, decisionId: unknown, choice: unknown): SubmitResult {
    return this.exclusive(() => {
      // 1. Ownership. An unknown id and another seat's id give the same answer.
      if (typeof decisionId !== "number" || !Number.isSafeInteger(decisionId)) {
        return { status: "not_owner" };
      }
      const row = this.decisionRow(decisionId);
      if (!row || row.owner !== seat) return { status: "not_owner" };
      // 2. Already resolved: echo the stored resolution to its owner, whatever was resubmitted.
      if (row.status === "resolved") return { status: "already_resolved", resolution: stored(row) };
      // A sealed round's close is the server's, at its fixed time: the same reply always, so it
      // tells the seller nothing about the round's bids (R-AUC-7).
      if (row.kind === "roundClose") return { status: "rejected", reason: ROUND_CLOSE_REASON };
      // 3. Legality, on a plain-JSON snapshot of the choice (what is validated is what is stored).
      const plain = snapshot(choice);
      if (!plain.ok) return { status: "rejected", reason: plain.reason };
      const verdict = validate(this.state, decisionId, plain.value);
      if (!verdict.ok) return { status: "rejected", reason: verdict.reason };
      // 4. Apply.
      this.apply(this.openDecision(decisionId), plain.value as Choice, "player");
      return { status: "accepted", seq: this.highWater(seat) };
    });
  }

  /**
   * The deadline transaction (R-PROTO-5): if `decisionId` is still open and its deadline has
   * passed, resolves it with the engine's default choice, `by: "timeout"`; otherwise does nothing.
   * Returns whether it resolved the decision. The timers call it; tests may too.
   */
  timeout(decisionId: number): boolean {
    return this.exclusive(() => {
      const row = this.decisionRow(decisionId);
      if (row?.status !== "open" || row.deadlineAt === null) return false;
      if (this.clock.now() < row.deadlineAt) return false;
      if (row.kind === "roundClose") this.timeOutRoundBids();
      const choice = defaultChoice(this.state, decisionId);
      this.apply(this.openDecision(decisionId), choice, "timeout");
      return true;
    });
  }

  /**
   * Before a sealed round's close: times out, in id order, every bid of the round still open whose
   * deadline has passed (they share the close's). Normally the batch has done so already; this
   * covers a bid whose own timeout failed and waits for its retry, so the close never fails, and
   * is never late, only because a bid was missed (R-AUC-7).
   */
  private timeOutRoundBids(): void {
    const now = this.clock.now();
    const bids = this.state.openDecisions
      .filter((d) => d.kind === "deliveryBid" || d.kind === "runoffBid")
      .sort((a, b) => a.id - b.id);
    for (const d of bids) {
      const at = this.deadlines.get(d.id);
      if (at === undefined || at === null || now < at) continue;
      this.apply(d, defaultChoice(this.state, d.id), "timeout");
      this.timeoutFailures.delete(d.id);
    }
  }

  /**
   * Resolves an open decision: the one transaction of obligation 3. Throws (persisting nothing,
   * changing nothing in memory) if the engine, the invariants or the database fail.
   */
  private apply(decision: Decision, choice: Choice, by: ResolvedBy): void {
    const before = this.state;
    const result = resolve(before, decision.id, choice, by);
    checkInvariants(result.state);
    const still = new Set(result.state.openDecisions.map((d) => d.id));
    for (const d of before.openDecisions) {
      if (d.id !== decision.id && !still.has(d.id)) {
        throw new Error(`decision ${d.id} closed without its own resolution`);
      }
    }
    const was = new Set(before.openDecisions.map((d) => d.id));
    const opened = result.state.openDecisions.filter((d) => !was.has(d.id));
    const now = this.clock.now();
    const n = this.resolutionCount + 1;
    const choiceJson = JSON.stringify(choice);
    const fault = (stage: ApplyStage): void => this.faults?.apply?.(stage, decision.id);
    const firstSeq = this.lastSeq + 1;
    const openedAt = new Map<number, number>();
    const deadlineOf = new Map<number, number | null>();

    const body = (): void => {
      const changed = this.stmts.resolveDecision.run(choiceJson, by, now, decision.id);
      if (Number(changed.changes) !== 1) throw new Error(`decision ${decision.id} is not open`);
      fault("decision");
      this.stmts.insertResolution.run(n, decision.id, choiceJson, by, now);
      fault("resolution");
      result.events.forEach((event, i) => {
        const seq = firstSeq + i;
        if (event.type === "decisionOpened") openedAt.set(event.decision.id, seq);
        this.stmts.insertEvent.run(seq, n, now, audienceOf(event), JSON.stringify(event));
      });
      fault("events");
      const lastSeq = firstSeq + result.events.length - 1;
      // A sealed round opened here closes at a fixed time, its bid window end: the deadline of
      // its roundClose and of every bid of the round, whoever owns it (R-AUC-7).
      const sealed = opened.some((d) => d.kind === "roundClose");
      const windowEnd = now + bidWindowOf(this.deadlineConfig);
      for (const d of opened) {
        const deadline =
          sealed && SEALED_ROUND_KINDS.has(d.kind)
            ? windowEnd
            : deadlineFor(this.kindOf(d.player), this.deadlineConfig, now);
        deadlineOf.set(d.id, deadline);
        this.stmts.insertDecision.run(
          d.id,
          d.player,
          d.kind,
          openedAt.get(d.id) ?? lastSeq,
          deadline,
        );
      }
      fault("opened");
      fault("beforeCommit");
    };
    try {
      transaction(this.db, body, () => fault("commit"));
    } catch (error) {
      // A failed COMMIT may or may not have reached the disk: memory can no longer be trusted.
      if (error instanceof CommitError) this.markBroken("COMMIT failed");
      throw error;
    }

    // Committed. From here on the database is ahead of memory until the assignments below are
    // done; a failure in between leaves this instance unusable (reopen to recover).
    try {
      fault("afterCommit");
    } catch (error) {
      this.markBroken("failure after COMMIT");
      throw error;
    }
    this.state = result.state;
    this.resolutionCount = n;
    this.lastSeq = firstSeq + result.events.length - 1;
    const woke: PlayerId[] = [];
    result.events.forEach((event, i) => {
      const audience = audienceOf(event);
      this.see(firstSeq + i, audience);
      for (const s of this.seats) {
        if ((audience === null || audience === s.seat) && !woke.includes(s.seat)) woke.push(s.seat);
      }
    });
    this.deadlines.delete(decision.id);
    this.timers.get(decision.id)?.cancel();
    this.timers.delete(decision.id);
    for (const [id, at] of deadlineOf) {
      this.deadlines.set(id, at);
      if (at !== null) this.arm(id, at);
    }
    this.log.debug("decision resolved", { decision: decision.id, kind: decision.kind, n });
    if (this.state.phase === "finished" && before.phase !== "finished") {
      this.log.info("game finished", { gameId: this.gameId, resolutions: n });
    }
    for (const seat of woke) this.pendingWake.add(seat);
    if (this.batching === 0) this.wake();
  }

  // ---------------------------------------------------------------------------------------------
  // Reads

  /** What `seat` may know now (`GET /api/state`). */
  stateFor(seat: PlayerId): SeatState {
    this.usable();
    const view = viewFor(this.state, this.seatIndex(seat), (id) =>
      isoOrNull(this.deadlines.get(id) ?? null),
    );
    const decisions = view.decisions.map(
      (d): OpenDecision => ({ ...d, deadline: isoOrNull(this.deadlines.get(d.id) ?? null) }),
    );
    const out: SeatState = {
      gameId: this.gameId,
      you: seat,
      seats: this.seatList(),
      seq: this.highWater(seat),
      phase: view.phase,
      view,
      decisions,
    };
    if (view.phase === "finished") out.scores = view.scores;
    return out;
  }

  /**
   * The events `seat` may see after its own sequence number `after`, at most one page
   * (`GET /api/events`). Each is numbered in the seat's own sequence.
   */
  eventsFor(seat: PlayerId, after: number, limit = EVENTS_PAGE_SIZE): EventsPage {
    this.usable();
    this.seatIndex(seat);
    if (!Number.isSafeInteger(after) || after < 0) {
      throw new RangeError("after must be a non-negative integer");
    }
    const seen = this.visible[seat] ?? [];
    if (after >= seen.length) return { events: [], seq: seen.length, more: false };
    // The global seq of the seat's event number `after` (0 before its first one).
    const from = after === 0 ? 0 : (seen[after - 1] ?? 0);
    const size = Math.max(1, Math.min(EVENTS_PAGE_SIZE, Math.floor(limit)));
    const rows = this.stmts.eventsAfter.all(from, seat, size + 1);
    const more = rows.length > size;
    const events = rows.slice(0, size).map(
      (r, i): ServedEvent => ({
        seq: after + i + 1,
        at: new Date(int(r, "at")).toISOString(),
        ...(JSON.parse(text(r, "json")) as GameEvent),
      }),
    );
    const last = events.at(-1);
    return { events, seq: last ? last.seq : seen.length, more };
  }

  /**
   * Like `eventsFor`, but when nothing is visible after `after` it waits up to `timeoutMs` for the
   * next commit that gives `seat` a visible event (never woken by events it cannot see). Resolves
   * with an empty page on timeout, on `signal` abort, or when the server closes.
   */
  waitForEvents(
    seat: PlayerId,
    after: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<EventsPage> {
    const page = this.eventsFor(seat, after);
    if (page.events.length > 0 || timeoutMs <= 0 || signal?.aborted) return Promise.resolve(page);
    return new Promise((done) => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        unsubscribe();
        timer.cancel();
        signal?.removeEventListener("abort", finish);
        if (this.closed || this.broken) done({ events: [], seq: page.seq, more: false });
        else done(this.eventsFor(seat, after));
      };
      const unsubscribe = this.subscribe(seat, finish);
      const timer = this.clock.schedule(this.clock.now() + timeoutMs, finish);
      signal?.addEventListener("abort", finish);
    });
  }

  /**
   * Calls `listener` after each commit that gives `seat` new visible events, and once when the
   * server closes. Returns the unsubscribe function. Listeners must not call back into the server
   * synchronously (it refuses re-entry); they are told that something changed, then read.
   */
  subscribe(seat: PlayerId, listener: () => void): () => void {
    this.usable();
    this.seatIndex(seat);
    let set = this.listeners.get(seat);
    if (!set) {
      set = new Set();
      this.listeners.set(seat, set);
    }
    set.add(listener);
    return () => {
      this.listeners.get(seat)?.delete(listener);
    };
  }

  private notify(seat: PlayerId): void {
    for (const listener of [...(this.listeners.get(seat) ?? [])]) {
      try {
        listener();
      } catch (error) {
        this.log.warn("event listener failed", { error: errorName(error) });
      }
    }
  }

  /**
   * How `setup` differs from the game in this database, by field name only (never a value):
   * an empty list means it matches. Used when a launcher reopens a game from its game file.
   */
  setupMismatches(setup: GameSetup): string[] {
    this.usable();
    const out: string[] = [];
    const c = setup.config;
    if (c?.players !== this.config.players) out.push("config.players");
    if (c?.length !== this.config.length) out.push("config.length");
    if (c?.seed !== this.config.seed) out.push("config.seed");
    if (setup.deadlines?.agentMs !== this.deadlineConfig.agentMs) out.push("deadlines.agentMs");
    if ((setup.deadlines?.humanMs ?? null) !== this.deadlineConfig.humanMs) {
      out.push("deadlines.humanMs");
    }
    if (
      typeof setup.deadlines?.agentMs === "number" &&
      bidWindowOf(setup.deadlines) !== bidWindowOf(this.deadlineConfig)
    ) {
      out.push("deadlines.bidWindowMs");
    }
    const seats = Array.isArray(setup.seats) ? setup.seats : [];
    if (seats.length !== this.seats.length) out.push("seats");
    for (const s of this.seats) {
      const given = seats.find((x) => x?.seat === s.seat);
      if (!given || given.name !== s.name || given.kind !== s.kind) out.push(`seats[${s.seat}]`);
      else if (typeof given.token !== "string" || matchToken(given.token, [s]) !== s.seat) {
        out.push(`seats[${s.seat}].token`);
      }
    }
    return out;
  }

  /** The seats as everyone may see them. */
  seatList(): SeatInfo[] {
    return this.seats.map((s) => ({ seat: s.seat, name: s.name, kind: s.kind }));
  }

  /** The game's public id (random, unrelated to the seed). */
  get id(): string {
    return this.gameId;
  }

  /** The game's phase. */
  get phase(): GameState["phase"] {
    return this.state.phase;
  }

  /** Number of live subscriptions (long-polls and streams), for diagnostics. */
  get subscriberCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }

  /** Whether the instance can still be used. */
  get isOpen(): boolean {
    return !this.closed && !this.broken;
  }

  /** See `resolutionLogOf`. */
  [RESOLUTION_LOG](after = 0): ResolutionRecord[] {
    this.usable();
    return this.stmts.resolutionsAfter.all(after).map((r) => ({
      n: int(r, "n"),
      decisionId: int(r, "decision_id"),
      choice: JSON.parse(text(r, "choice_json")) as Choice,
      by: text(r, "resolved_by") as ResolvedBy,
      at: int(r, "at"),
    }));
  }

  /** Cancels the timers, ends waits and subscriptions, and closes the database. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.timers.values()) t.cancel();
    this.timers.clear();
    const all = [...this.listeners.values()].flatMap((s) => [...s]);
    this.listeners.clear();
    for (const listener of all) {
      try {
        listener();
      } catch {
        // closing anyway
      }
    }
    this.db.close();
    this.log.info("game closed", { gameId: this.gameId });
  }

  // ---------------------------------------------------------------------------------------------
  // Helpers

  private exclusive<T>(body: () => T): T {
    this.usable();
    if (this.busy) throw new Error("re-entrant call into the game server");
    this.busy = true;
    try {
      return body();
    } finally {
      this.busy = false;
    }
  }

  private usable(): void {
    if (this.closed) throw new ServerClosedError();
    if (this.broken) throw new ServerClosedError("the game server must be reopened");
  }

  private seatIndex(seat: PlayerId): PlayerId {
    if (!this.seats.some((s) => s.seat === seat)) throw new RangeError("no such seat");
    return seat;
  }

  private kindOf(seat: PlayerId): SeatKind {
    const s = this.seats.find((x) => x.seat === seat);
    if (!s) throw new Error(`no seat ${seat}`);
    return s.kind;
  }

  private decisionRow(id: number): DecisionRow | null {
    const r = this.stmts.decision.get(id);
    if (!r) return null;
    return {
      id: int(r, "id"),
      owner: int(r, "owner"),
      kind: text(r, "kind") as DecisionKind,
      status: text(r, "status") as DecisionRow["status"],
      deadlineAt: intOrNull(r, "deadline_at"),
      choiceJson: textOrNull(r, "choice_json"),
      resolvedBy: textOrNull(r, "resolved_by") as ResolvedBy | null,
    };
  }

  private openDecision(id: number): Decision {
    const d = this.state.openDecisions.find((x) => x.id === id);
    if (!d) throw new Error(`decision ${id} is open in the table but not in the state`);
    return d;
  }
}

// -----------------------------------------------------------------------------------------------

/**
 * Test and diagnostics only (not exported from the package index): the resolution log after
 * entry `after`. It holds every choice, sealed bids included, so it must never reach a client.
 */
export function resolutionLogOf(server: GameServer, after = 0): ResolutionRecord[] {
  return server[RESOLUTION_LOG](after);
}

/** SHA-256 of the freshly created engine state: ties the stored config (and seed) to the game. */
function setupDigest(config: GameConfig): string {
  try {
    return createHash("sha256")
      .update(JSON.stringify(createGame(config)))
      .digest("hex");
  } catch {
    return "invalid";
  }
}

/** Removes a database file with its WAL and shared-memory files, if present. */
function removeDatabaseFiles(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    rmSync(`${path}${suffix}`, { force: true });
}

function checkSetup(setup: GameSetup): void {
  const { config, seats, deadlines } = setup;
  try {
    validateConfig(config);
  } catch {
    // The engine's message may quote the seed; never pass it on.
    throw new RangeError("invalid game config (players 3-5, a known length, a safe-integer seed)");
  }
  if (seats.length !== config.players) throw new RangeError("one seat per player is required");
  const tokens = new Set<string>();
  seats.forEach((s, i) => {
    if (s.seat !== i) throw new RangeError("seats must be listed in order 0..players-1");
    if (typeof s.name !== "string" || s.name.trim() === "" || s.name.length > MAX_NAME_LENGTH) {
      throw new RangeError(`seat ${i}: name must be 1-${MAX_NAME_LENGTH} characters`);
    }
    if (s.kind !== "human" && s.kind !== "agent") {
      throw new RangeError(`seat ${i}: kind must be human or agent`);
    }
    if (typeof s.token !== "string" || s.token.length < MIN_TOKEN_LENGTH) {
      throw new RangeError(`seat ${i}: token must be at least ${MIN_TOKEN_LENGTH} characters`);
    }
    tokens.add(s.token);
  });
  if (tokens.size !== seats.length) throw new RangeError("seat tokens must be distinct");
  const positive = (n: unknown): boolean =>
    typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  if (!positive(deadlines.agentMs)) throw new RangeError("agentMs must be a positive integer");
  if (deadlines.humanMs !== null && !positive(deadlines.humanMs)) {
    throw new RangeError("humanMs must be a positive integer or null");
  }
  if (deadlines.bidWindowMs !== undefined && !positive(deadlines.bidWindowMs)) {
    throw new RangeError("bidWindowMs must be a positive integer");
  }
}

/** `deadlines` with its bid window filled in (the default when missing). */
function normalDeadlines(deadlines: Deadlines): Deadlines {
  return {
    agentMs: deadlines.agentMs,
    humanMs: deadlines.humanMs,
    bidWindowMs: bidWindowOf(deadlines),
  };
}

/** The decisions of a sealed round, all of which close at its bid window end (R-AUC-7). */
const SEALED_ROUND_KINDS: ReadonlySet<DecisionKind> = new Set([
  "deliveryBid",
  "runoffBid",
  "roundClose",
]);

function deadlineFor(kind: SeatKind, deadlines: Deadlines, now: number): number | null {
  if (kind === "agent") return now + deadlines.agentMs;
  return deadlines.humanMs === null ? null : now + deadlines.humanMs;
}

function audienceOf(event: GameEvent): PlayerId | null {
  return event.visibility.to === "all" ? null : event.visibility.player;
}

function stored(row: DecisionRow): StoredResolution {
  if (row.choiceJson === null || row.resolvedBy === null) {
    throw new Error(`decision ${row.id} is resolved without a stored resolution`);
  }
  return { choice: JSON.parse(row.choiceJson) as Choice, by: row.resolvedBy };
}

function isoOrNull(at: number | null): string | null {
  return at === null ? null : new Date(at).toISOString();
}

/** A plain-JSON copy of an untrusted choice, or why there is none. */
function snapshot(choice: unknown): { ok: true; value: unknown } | { ok: false; reason: string } {
  let json: string | undefined;
  try {
    json = JSON.stringify(choice);
  } catch {
    return { ok: false, reason: "malformed choice" };
  }
  if (json === undefined) return { ok: false, reason: "malformed choice" };
  if (Buffer.byteLength(json, "utf8") > MAX_CHOICE_BYTES) {
    return { ok: false, reason: "choice too large" };
  }
  return { ok: true, value: JSON.parse(json) as unknown };
}

/** Whether `options` make the server behave as a build before R-RULE-37 (testing only). */
function beforeIdleSeats(options: ServerOptions): boolean {
  return options.beforeIdleSeats === true || options.closeOnLastBid === true;
}

/**
 * The resolution number a meta switch (`fixed_close_from`, `idle_seats_from`) records, or null
 * when the game has none (it was saved before that switch existed). Throws ReplayMismatchError
 * for anything but a plain positive integer.
 */
function resolutionFrom(meta: ReadonlyMap<string, string>, key: string): number | null {
  const from = meta.get(key);
  if (from === undefined) return null;
  const n = Number(from);
  if (!Number.isSafeInteger(n) || n < 1 || String(n) !== from) {
    throw new ReplayMismatchError(`${key} is not a resolution number`);
  }
  return n;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Whether a persisted event is the replayed `event`: byte for byte, with one exception. Builds
 * before R-RULE-36 was decided wrote `gameFinished` without `reason`, and every game they finished
 * ended by the supply; such an event matches a replayed `gameFinished` whose reason is
 * `supplyExhausted` and that is otherwise identical. A stored event without `reason` never matches
 * a `deadEconomy` end: those builds never ended a game that way.
 */
export function matchesStoredEvent(storedJson: string, event: GameEvent): boolean {
  if (storedJson === JSON.stringify(event)) return true;
  // Builds before the owner's decision of 2026-11-18 (R-AUC-7) revealed a round's bids without
  // the loans taken with them (those loans were public `loanTaken` events at once).
  if (event.type === "bidsRevealed") {
    const bids = event.bids.map(({ loans: _, ...bid }) => bid);
    return storedJson === JSON.stringify({ ...event, bids });
  }
  if (event.type === "runoffRevealed") {
    const bids = event.bids.map(({ loans: _, ...bid }) => bid);
    return storedJson === JSON.stringify({ ...event, bids });
  }
  if (event.type !== "gameFinished" || event.reason !== "supplyExhausted") return false;
  const { reason: _, ...withoutReason } = event;
  return storedJson === JSON.stringify(withoutReason);
}

/** The sealed-bid events that builds before 2026-11-18 made public (R-AUC-7). */
const ONCE_PUBLIC: ReadonlySet<GameEvent["type"]> = new Set([
  "decisionResolved",
  "bidPlaced",
  "runoffBidPlaced",
]);

/**
 * Whether a persisted event row (its audience and JSON) is the replayed `event`, emitted by the
 * resolution of a decision of kind `kind`: `matchesStoredEvent` with the same audience, with two
 * more exceptions, both only for the resolution of a `deliveryBid` or `runoffBid` decision and
 * otherwise identical JSON:
 * - builds before the owner's decision of 2026-11-18 on who has bid (R-AUC-7) made the events of a
 *   sealed bid public; now they are private to the bidder. So a stored public event matches a
 *   replayed event private to bidder p when it is that decision's `decisionResolved`, its
 *   `bidPlaced` (initial round) or `runoffBidPlaced` (runoff), about p. Such old events stay
 *   public when served: they were public already;
 * - the build of that decision (main 6dbd2e4) made the loans taken with a sealed bid private to
 *   the bidder until the reveal; the owner then decided they are public at once (2026-11-18,
 *   R-AUC-7). So a stored `loanTaken` private to p matches a replayed public, non-forced
 *   `loanTaken` of p. Such an old event stays private when served (its loans are in p's public
 *   loan count, and in the round's reveal event, either way).
 */
export function matchesStoredRow(
  stored: { audience: PlayerId | null; json: string },
  event: GameEvent,
  kind: DecisionKind,
): boolean {
  if (stored.audience === audienceOf(event)) return matchesStoredEvent(stored.json, event);
  if (kind !== "deliveryBid" && kind !== "runoffBid") return false;
  if (stored.audience !== null && event.visibility.to === "all") {
    if (event.type !== "loanTaken" || event.forced || event.player !== stored.audience) {
      return false;
    }
    const visibility = { to: "player", player: event.player };
    return stored.json === JSON.stringify({ ...event, visibility });
  }
  if (stored.audience !== null || event.visibility.to !== "player") return false;
  const bidder = event.visibility.player;
  const sealedKind =
    (kind === "deliveryBid" && event.type !== "runoffBidPlaced") ||
    (kind === "runoffBid" && event.type !== "bidPlaced");
  if (!sealedKind || !ONCE_PUBLIC.has(event.type)) return false;
  if (!("player" in event) || event.player !== bidder) return false;
  return stored.json === JSON.stringify({ ...event, visibility: { to: "all" } });
}

/**
 * Rebuilds the state from `createGame(config)` and the resolution log, each resolution applied by
 * whoever made it (`resolved_by`), checking it against the persisted events and decision table.
 * Throws ReplayMismatchError on any difference. Resolutions before `fixedCloseFrom` (all of them
 * when it is null: a game saved before the fixed close) are replayed under the engine's
 * `closeOnLastBid`, and those before `idleSeatsFrom` (likewise) under its `idleSeatsPlayOn`, as
 * they were made.
 */
function replay(
  db: DatabaseSync,
  config: GameConfig,
  fixedCloseFrom: number | null,
  idleSeatsFrom: number | null,
): { state: GameState; lastSeq: number; resolutions: number } {
  let state = createGame(config);
  if (fixedCloseFrom === null || fixedCloseFrom > 1) state.closeOnLastBid = true;
  if (idleSeatsFrom === null || idleSeatsFrom > 1) state.idleSeatsPlayOn = true;
  const initial = new Set(state.openDecisions.map((d) => d.id));
  const resolutions = db
    .prepare("SELECT n, decision_id, choice_json, resolved_by FROM resolutions ORDER BY n")
    .all();
  const eventRows = db
    .prepare("SELECT seq, resolution, audience, json FROM events ORDER BY seq")
    .all();
  const decisionRows = new Map<number, Row>(
    db
      .prepare(
        "SELECT id, owner, kind, opened_seq, status, choice_json, resolved_by FROM decisions",
      )
      .all()
      .map((r) => [int(r, "id"), r]),
  );
  const fail = (message: string): never => {
    throw new ReplayMismatchError(message);
  };
  const opened = new Map<number, Decision>(state.openDecisions.map((d) => [d.id, d]));
  let e = 0;
  for (const [i, r] of resolutions.entries()) {
    const n = int(r, "n");
    const id = int(r, "decision_id");
    if (n !== i + 1) fail(`resolution log gap at ${i + 1}`);
    if (n === fixedCloseFrom) delete state.closeOnLastBid;
    if (n === idleSeatsFrom) delete state.idleSeatsPlayOn;
    if (!state.openDecisions.some((d) => d.id === id)) fail(`resolution ${n}: ${id} is not open`);
    const choice = JSON.parse(text(r, "choice_json")) as unknown;
    const by = text(r, "resolved_by") as ResolvedBy;
    const row = decisionRows.get(id);
    if (
      !row ||
      text(row, "status") !== "resolved" ||
      textOrNull(row, "choice_json") !== text(r, "choice_json") ||
      textOrNull(row, "resolved_by") !== text(r, "resolved_by")
    ) {
      fail(`decision ${id} does not match its resolution`);
    }
    const kind = state.openDecisions.find((d) => d.id === id)?.kind ?? "turn";
    let result: ReturnType<typeof resolve>;
    try {
      result = resolve(state, id, choice, by);
    } catch {
      throw new ReplayMismatchError(`resolution ${n} does not apply`);
    }
    for (const event of result.events) {
      const stored = eventRows[e];
      if (
        !stored ||
        int(stored, "seq") !== e + 1 ||
        int(stored, "resolution") !== n ||
        !matchesStoredRow(
          { audience: intOrNull(stored, "audience"), json: text(stored, "json") },
          event,
          kind,
        )
      ) {
        fail(`event ${e + 1} differs from the replay`);
      }
      if (event.type === "decisionOpened") opened.set(event.decision.id, event.decision);
      e += 1;
    }
    state = result.state;
  }
  if (e !== eventRows.length) fail(`${eventRows.length - e} persisted events beyond the replay`);
  // The next resolution is made under the fixed close (the caller refuses a `fixedCloseFrom`
  // beyond it), and with idle seats stranded if `idleSeatsFrom` is set (likewise).
  if (fixedCloseFrom !== null) delete state.closeOnLastBid;
  if (idleSeatsFrom !== null) delete state.idleSeatsPlayOn;
  // The decision table: exactly the decisions ever opened, open ones exactly the state's.
  const open = new Set(state.openDecisions.map((d) => d.id));
  for (const d of state.openDecisions) opened.set(d.id, d);
  if (decisionRows.size !== opened.size) fail("decision table size differs from the replay");
  for (const [id, d] of opened) {
    const row = decisionRows.get(id);
    if (!row || int(row, "owner") !== d.player || text(row, "kind") !== d.kind) {
      fail(`decision ${id} differs from the replay`);
    }
    if (open.has(id) !== (text(row ?? {}, "status") === "open")) {
      fail(`decision ${id} open status differs from the replay`);
    }
    if (initial.has(id) && int(row ?? {}, "opened_seq") !== 0) fail(`decision ${id} opened_seq`);
  }
  try {
    checkInvariants(state);
  } catch {
    fail("the replayed state breaks an invariant");
  }
  return { state, lastSeq: eventRows.length, resolutions: resolutions.length };
}
