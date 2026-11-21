// The in-browser demo client: the engine runs in the page and simple bots play the other seats.
// It serves exactly what the server would — `viewFor` and `eventsFor` for the human seat — so
// the UI is developed against the redacted shapes. Demo / dev / test only; never used by the
// real launcher.
//
// Like the server, it closes a sealed delivery round at a fixed time, its bid window end
// (`bidWindowMs` after it opened), never earlier: then every bid still open, the human's
// included, takes its default ($0), and the round's `roundClose` is resolved (R-AUC-7).

import {
  type Choice,
  createGame,
  type Decision,
  defaultChoice,
  eventsFor,
  type GameConfig,
  type GameLength,
  type GameState,
  type PlayerCount,
  type PlayerId,
  type PlayerView,
  type ResolvedBy,
  resolve,
  type Validation,
  validate,
  viewFor,
  visibleTo,
} from "@container/engine";
import type {
  EventsPage,
  GameClient,
  OpenDecision,
  SeatInfo,
  SeqEvent,
  ServedView,
  StateSnapshot,
  SubmitResult,
} from "../client/api.js";
import { botChoice } from "./bot.js";
import { Rng } from "./rng.js";

export const BOT_NAMES = ["Marlow", "Odessa", "Kestrel", "Bramble", "Tamsin"] as const;

export interface LocalClientOptions {
  seed: number;
  players: PlayerCount;
  length?: GameLength;
  /** The seat the page plays as. */
  human?: PlayerId;
  /** When true the human seat is played by a bot too (spectating / auto-pass). */
  autoplayHuman?: boolean;
  /** Pause before each bot move, in ms. 0 plays as fast as possible (still asynchronously). */
  botDelayMs?: number;
  /** Seconds a bot "has" for a decision, for the deadline display. */
  botDeadlineMs?: number;
  /** Injected clock for tests. */
  now?: () => number;
  /** Start without the bot timer (fixtures step the game themselves, then call `resume`). */
  paused?: boolean;
  /** How long a sealed delivery round stays open, for every seat (default 15 s). */
  bidWindowMs?: number;
}

/** The demo's bid window when none is given. */
export const DEMO_BID_WINDOW_MS = 15_000;

type Waiter = () => void;

/** Events per page, as the server serves them. */
export const PAGE_LIMIT = 1000;

export class LocalClient implements GameClient {
  readonly mode = "demo" as const;
  readonly human: PlayerId;
  private state: GameState;
  private readonly log: SeqEvent[] = [];
  private readonly rng: Rng;
  private waiters = new Set<Waiter>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private paused = false;
  private botDelayMs: number;
  private autoplay: boolean;
  private readonly seats: SeatInfo[];
  private readonly now: () => number;
  private readonly botDeadlineMs: number;
  private readonly opened = new Map<number, number>();
  private readonly listeners = new Set<() => void>();
  private readonly bidWindowMs: number;
  /** The decisions of sealed rounds with a fixed close: they share the round's window end. */
  private readonly sealed = new Set<number>();
  private readonly closeTimers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(options: LocalClientOptions) {
    const config: GameConfig = {
      players: options.players,
      length: options.length ?? "short",
      seed: options.seed,
    };
    this.state = createGame(config);
    this.human = options.human ?? 0;
    this.autoplay = options.autoplayHuman ?? false;
    this.botDelayMs = options.botDelayMs ?? 700;
    this.botDeadlineMs = options.botDeadlineMs ?? 90_000;
    this.bidWindowMs = options.bidWindowMs ?? DEMO_BID_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
    this.rng = new Rng(options.seed ^ 0x5eed);
    this.seats = this.state.players.map((p) => ({
      seat: p.id,
      name: p.id === this.human ? "You" : (BOT_NAMES[p.id] ?? `Bot ${p.id}`),
      kind: p.id === this.human ? "human" : "agent",
    }));
    this.paused = options.paused ?? false;
    this.markOpened();
    this.schedule();
  }

  /** Starts the bot timer of a client created with `paused`. */
  resume(): void {
    this.paused = false;
    this.reschedule();
  }

  /** Whether the human seat owes a decision of this kind right now. */
  humanOwes(kind: string): boolean {
    return this.state.openDecisions.some((d) => d.player === this.human && d.kind === kind);
  }

  /** Whether the human seat is currently auto-played. */
  get autoplaying(): boolean {
    return this.autoplay;
  }

  get delay(): number {
    return this.botDelayMs;
  }

  setBotDelay(ms: number): void {
    this.botDelayMs = Math.max(0, ms);
    this.reschedule();
    this.emitChange();
  }

  setAutoplay(on: boolean): void {
    this.autoplay = on;
    this.reschedule();
    this.emitChange();
  }

  /** Notified when demo settings change (for the demo controls). */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(): void {
    for (const l of this.listeners) l();
  }

  get finished(): boolean {
    return this.state.phase === "finished";
  }

  private visible(): SeqEvent[] {
    return eventsFor(this.state, this.log, this.human) as SeqEvent[];
  }

  private highWater(): number {
    const visible = this.visible();
    return visible.length > 0 ? (visible[visible.length - 1]?.seq ?? 0) : 0;
  }

  private markOpened(): void {
    const fresh = this.state.openDecisions.filter((d) => !this.opened.has(d.id));
    const round = fresh.find((d) => d.kind === "roundClose");
    for (const d of fresh) {
      this.opened.set(d.id, this.now());
      if (round && (d.kind === "deliveryBid" || d.kind === "runoffBid" || d === round)) {
        this.sealed.add(d.id);
      }
    }
    if (round && !this.closed) {
      const id = round.id;
      this.closeTimers.set(
        id,
        setTimeout(() => {
          this.closeTimers.delete(id);
          if (!this.closed) this.closeRound(id);
        }, this.bidWindowMs),
      );
    }
  }

  /**
   * The fixed close of the sealed round `closeId` (R-AUC-7): every bid of the round still open
   * takes its default ($0, as a missed deadline would), then the round closes. Nothing if the
   * round is closed already.
   */
  private closeRound(closeId: number): void {
    if (!this.state.openDecisions.some((d) => d.id === closeId)) return;
    for (const d of [...this.state.openDecisions]) {
      if (d.kind === "deliveryBid" || d.kind === "runoffBid") {
        this.apply(d, defaultChoice(this.state, d.id), "timeout");
      }
    }
    const close = this.state.openDecisions.find((d) => d.id === closeId);
    if (close) this.apply(close, { kind: "roundClose" }, "timeout");
    this.reschedule();
  }

  async getState(): Promise<StateSnapshot> {
    const view = viewFor(this.state, this.human, (id) => this.deadlineOf(id));
    // The human has no deadline, but in a sealed round: there, the round's close (R-AUC-7).
    const decisions: OpenDecision[] = view.decisions.map((d) => ({
      ...d,
      deadline: this.sealed.has(d.id) ? this.deadlineOf(d.id) : null,
    }));
    // Like the server: bot (agent) decisions carry the time at which they would time out.
    const served: ServedView = {
      ...view,
      waitingFor: view.waitingFor.map((w) => ({ ...w, deadline: this.deadlineOf(w.id) })),
    };
    const snapshot: StateSnapshot = {
      gameId: `demo-${this.state.config.seed}`,
      you: this.human,
      seats: this.seats.map((s) => ({ ...s })),
      seq: this.highWater(),
      phase: this.state.phase,
      view: served,
      decisions,
    };
    if (view.phase === "finished") snapshot.scores = view.scores;
    return structuredClone(snapshot);
  }

  /** When a bot's open decision would time out (demo display only). */
  deadlineOf(decisionId: number): string | null {
    const at = this.opened.get(decisionId);
    if (at === undefined) return null;
    const length = this.sealed.has(decisionId) ? this.bidWindowMs : this.botDeadlineMs;
    return new Date(at + length).toISOString();
  }

  async getEvents(after: number, waitMs: number, signal?: AbortSignal): Promise<EventsPage> {
    const page = (): EventsPage => {
      // Pages of at most PAGE_LIMIT events, like the server.
      const all = this.visible().filter((e) => e.seq > after);
      const events = all.slice(0, PAGE_LIMIT);
      const more = all.length > events.length;
      const seq = more ? (events[events.length - 1]?.seq ?? after) : this.highWater();
      return { events: structuredClone(events), seq, more };
    };
    const first = page();
    if (first.events.length > 0 || waitMs <= 0) return first;
    return new Promise<EventsPage>((resolvePage) => {
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (timeout) clearTimeout(timeout);
        this.waiters.delete(check);
        signal?.removeEventListener("abort", done);
        resolvePage(page());
      };
      const check = () => {
        if (page().events.length > 0) done();
      };
      this.waiters.add(check);
      timeout = setTimeout(done, waitMs);
      signal?.addEventListener("abort", done);
    });
  }

  private apply(decision: Decision, choice: Choice, by: ResolvedBy = "player"): void {
    const { state, events } = resolve(this.state, decision.id, choice, by);
    this.state = state;
    const at = new Date(this.now()).toISOString();
    // Like the server, the seat's own sequence: only the events it may see are numbered, so the
    // seq never tells it how many events it may not see (a bot's sealed bid, R-AUC-7).
    for (const event of events) {
      if (visibleTo(event, this.human)) this.log.push({ ...event, seq: this.log.length + 1, at });
    }
    this.markOpened();
    for (const w of [...this.waiters]) w();
  }

  async submit(decisionId: number, choice: Choice): Promise<SubmitResult> {
    const decision = this.state.openDecisions.find((d) => d.id === decisionId);
    if (!decision || decision.player !== this.human || decision.kind === "roundClose") {
      // Unknown, resolved or someone else's: as the server, never reveal which.
      return { status: "not_owner" };
    }
    const check = validate(this.state, decisionId, choice);
    if (!check.ok) return { status: "rejected", reason: check.reason };
    this.apply(decision, choice);
    this.reschedule();
    return { status: "accepted", seq: this.highWater() };
  }

  /** The next decision a bot should take, if any (never a round's close: that is the clock's). */
  private nextBotDecision(): Decision | null {
    const open = this.state.openDecisions.filter(
      (d) => (d.player !== this.human || this.autoplay) && d.kind !== "roundClose",
    );
    if (open.length === 0) return null;
    return open[this.rng.int(open.length)] ?? null;
  }

  private reschedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.schedule();
  }

  private schedule(): void {
    if (this.closed || this.paused || this.timer || this.state.phase === "finished") return;
    if (!this.nextBotDecision()) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.playBot();
      this.schedule();
    }, this.botDelayMs);
  }

  /**
   * Plays one bot decision now; with none open but a sealed round whose bids are all in, closes
   * that round at once, as if its window had ended (tests and fixtures step the game this way).
   * Returns false when there is nothing to do.
   */
  step(): boolean {
    if (this.playBot()) return true;
    const close = this.state.openDecisions.find((d) => d.kind === "roundClose");
    const bids = this.state.openDecisions.some(
      (d) => d.kind === "deliveryBid" || d.kind === "runoffBid",
    );
    if (!close || bids) return false;
    this.closeRound(close.id);
    return true;
  }

  /** Plays one bot decision now. Returns false when no bot decision is open. */
  private playBot(): boolean {
    const decision = this.nextBotDecision();
    if (!decision) return false;
    const view = viewFor(this.state, decision.player);
    const own = view.decisions.find((d) => d.id === decision.id);
    if (!own) throw new Error(`no moves for decision ${decision.id}`);
    this.apply(decision, botChoice(view, own, this.rng));
    return true;
  }

  /**
   * Test hooks (demo client only): any seat's view, and whether a choice would be accepted, without
   * applying it.
   */
  viewOf(seat: PlayerId): PlayerView {
    return viewFor(this.state, seat);
  }

  check(decisionId: number, choice: Choice): Validation {
    return validate(this.state, decisionId, choice);
  }

  /** Resolves any seat's open decision (tests only); throws if illegal. */
  force(decisionId: number, choice: Choice): void {
    const decision = this.state.openDecisions.find((d) => d.id === decisionId);
    if (!decision) throw new Error(`decision ${decisionId} is not open`);
    this.apply(decision, choice);
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const t of this.closeTimers.values()) clearTimeout(t);
    this.closeTimers.clear();
    for (const w of [...this.waiters]) w();
  }
}
