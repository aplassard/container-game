// A test and smoke-test game server (not the real server: no persistence, no web UI) following
// docs/API.md implementing the agent-facing API (S/API-CONTRACT.md / docs/API.md) over
// the REAL engine: bearer tokens per seat, per-seat views, long-polled events filtered by
// visibility, POST /api/decisions/:id with the contract's check order (ownership, already resolved,
// legality, apply) and dedupe by decision id, deadlines that apply the engine default "by timeout".
// It records every submission so tests can assert at-most-once acceptance per decision.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type Choice,
  createGame,
  type Decision,
  defaultChoice,
  type GameConfig,
  type GameEvent,
  type GameState,
  resolve,
  validate,
  viewFor,
  visibleTo,
} from "@container/engine";

export interface Submission {
  decisionId: number;
  seat: number;
  status: "accepted" | "already_resolved" | "rejected" | "not_owner";
  at: number;
}

interface Resolution {
  owner: number;
  choice: Choice;
  by: "player" | "timeout";
}

export interface StubOptions {
  config: GameConfig;
  /** Seats driven from outside (agents); the others are played by `autoplay`. */
  agentSeats: number[];
  deadlineMs: number;
  /**
   * How long a sealed delivery round stays open: it closes then (its `roundClose`), never
   * earlier, and its bids, every seat's, share that deadline (R-AUC-7). Default
   * min(deadlineMs, 500) so that test games stay fast.
   */
  bidWindowMs?: number;
  /** The server's clock runs this far ahead of the local one (negative: behind), as seen in its
   * deadlines and its `Date` header: to test clock skew between server and agent. */
  clockOffsetMs?: number;
  /** Plays a non-agent seat's decision (in-process), or null to leave it open. */
  autoplay?: ((state: GameState, decision: Decision) => Choice | null) | undefined;
  autoplayDelayMs?: number;
  /** Called before a submission is handled; a test can resolve the decision by timeout here. */
  beforeSubmit?: (decisionId: number, seat: number) => void;
  /** Answer a legal submission with 422 anyway (to test the rejected path). */
  forceReject?: (decisionId: number, seat: number) => boolean;
}

export class StubServer {
  state: GameState;
  readonly tokens: string[];
  readonly submissions: Submission[] = [];
  readonly resolutions = new Map<number, Resolution>();
  private readonly owners = new Map<number, number>();
  /** The decisions of a sealed round with a fixed close: they share its deadline. */
  private readonly sealed = new Set<number>();
  private readonly openedAt = new Map<number, number>();
  private readonly events: (GameEvent & { seq: number; at: string })[] = [];
  private seq = 0;
  private server: Server | null = null;
  private port = 0;
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private waiters: (() => void)[] = [];
  private autoplayTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(readonly options: StubOptions) {
    this.state = createGame(options.config);
    this.tokens = Array.from(
      { length: options.config.players },
      (_, i) => `tok-${i}-${Math.random().toString(36).slice(2)}`,
    );
    this.trackOpened();
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.stopped = false;
    const server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500).end();
      });
    });
    await new Promise<void>((done) => server.listen(this.port, "127.0.0.1", () => done()));
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
    // Re-arm deadlines (overdue ones fire at once), as the real server does on boot.
    for (const d of this.state.openDecisions) this.arm(d);
    this.scheduleAutoplay();
  }

  /** Stops listening and every timer (a server crash); `start()` brings it back on the same port. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    if (this.autoplayTimer) clearTimeout(this.autoplayTimer);
    this.autoplayTimer = null;
    const server = this.server;
    this.server = null;
    for (const w of this.waiters) w();
    this.waiters = [];
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }

  acceptedFor(decisionId: number): Submission[] {
    return this.submissions.filter((s) => s.decisionId === decisionId && s.status === "accepted");
  }

  /** Resolves an open decision by timeout now (as if its deadline passed). */
  timeout(decisionId: number): boolean {
    const decision = this.state.openDecisions.find((d) => d.id === decisionId);
    if (!decision) return false;
    const choice = defaultChoice(this.state, decisionId);
    // A round's close waits for its bids' timeouts (the real server orders them by id).
    if (!validate(this.state, decisionId, choice).ok) return false;
    this.apply(decision, choice, "timeout");
    return true;
  }

  private trackOpened(): void {
    const now = this.serverNow();
    const fresh = this.state.openDecisions.filter((d) => !this.owners.has(d.id));
    const round = fresh.some((d) => d.kind === "roundClose");
    for (const d of fresh) {
      this.owners.set(d.id, d.player);
      this.openedAt.set(d.id, now);
      if (round && ["deliveryBid", "runoffBid", "roundClose"].includes(d.kind))
        this.sealed.add(d.id);
      if (this.server) this.arm(d);
    }
  }

  private deadlineOf(id: number): number | null {
    if (this.sealed.has(id)) {
      const window = this.options.bidWindowMs ?? Math.min(this.options.deadlineMs, 500);
      return (this.openedAt.get(id) ?? this.serverNow()) + window;
    }
    const owner = this.owners.get(id);
    if (owner === undefined || !this.options.agentSeats.includes(owner)) return null;
    return (this.openedAt.get(id) ?? this.serverNow()) + this.options.deadlineMs;
  }

  private arm(d: Decision): void {
    const at = this.deadlineOf(d.id);
    if (at === null || this.timers.has(d.id)) return;
    const timer = setTimeout(
      () => {
        this.timers.delete(d.id);
        // Compare-and-set: only if still open.
        if (!this.stopped && !this.timeout(d.id) && this.owners.has(d.id)) {
          if (this.state.openDecisions.some((x) => x.id === d.id)) this.arm(d);
        }
      },
      Math.max(0, at - this.serverNow()),
    );
    this.timers.set(d.id, timer);
  }

  private apply(decision: Decision, choice: Choice, by: "player" | "timeout"): void {
    const result = resolve(this.state, decision.id, choice, by);
    this.state = result.state;
    this.resolutions.set(decision.id, { owner: decision.player, choice, by });
    const t = this.timers.get(decision.id);
    if (t) clearTimeout(t);
    this.timers.delete(decision.id);
    const at = new Date().toISOString();
    for (const e of result.events) this.events.push({ ...e, seq: ++this.seq, at });
    this.trackOpened();
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
    this.scheduleAutoplay();
  }

  private scheduleAutoplay(): void {
    const autoplay = this.options.autoplay;
    if (!autoplay || this.stopped || this.autoplayTimer) return;
    this.autoplayTimer = setTimeout(() => {
      this.autoplayTimer = null;
      if (this.stopped) return;
      const d = this.state.openDecisions.find(
        (x) => !this.options.agentSeats.includes(x.player) && x.kind !== "roundClose",
      );
      if (!d) return;
      const choice = autoplay(this.state, d);
      if (choice) this.apply(d, choice, "player");
    }, this.options.autoplayDelayMs ?? 0);
  }

  /** The events `seat` can see, numbered in its own sequence (docs/API.md: 1, 2, 3, ...). */
  private seen(seat: number): (GameEvent & { seq: number; at: string })[] {
    return this.events.filter((e) => visibleTo(e, seat)).map((e, i) => ({ ...e, seq: i + 1 }));
  }

  /** The seq of the last event `seat` can see, in its own sequence (never a global count). */
  private highWater(seat: number): number {
    return this.seen(seat).length;
  }

  private seatOf(req: IncomingMessage): number | null {
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const seat = this.tokens.indexOf(token);
    return seat >= 0 ? seat : null;
  }

  private serverNow(): number {
    return Date.now() + (this.options.clockOffsetMs ?? 0);
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    res
      .writeHead(status, {
        "content-type": "application/json",
        date: new Date(this.serverNow()).toUTCString(),
      })
      .end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://stub");
    if (url.pathname === "/api/health") return this.send(res, 200, { ok: true });
    const seat = this.seatOf(req);
    if (seat === null) return this.send(res, 401, { error: "unauthorized" });
    if (req.method === "GET" && url.pathname === "/api/state") {
      const view = viewFor(this.state, seat, (id) => {
        const at = this.deadlineOf(id);
        return at === null ? null : new Date(at).toISOString();
      });
      const decisions = view.decisions.map((d) => {
        const at = this.deadlineOf(d.id);
        return { ...d, deadline: at === null ? null : new Date(at).toISOString() };
      });
      return this.send(res, 200, {
        gameId: "stub",
        you: seat,
        seats: this.tokens.map((_, i) => ({
          seat: i,
          name: `P${i}`,
          kind: this.options.agentSeats.includes(i) ? "agent" : "human",
        })),
        seq: this.highWater(seat),
        phase: this.state.phase,
        view,
        decisions,
        ...(view.phase === "finished" ? { scores: view.scores } : {}),
      });
    }
    if (req.method === "GET" && url.pathname === "/api/events") {
      const after = Number(url.searchParams.get("after") ?? 0);
      const waitMs = Math.min(25_000, Number(url.searchParams.get("waitMs") ?? 0));
      const visible = (): (GameEvent & { seq: number })[] =>
        this.seen(seat).filter((e) => e.seq > after);
      if (visible().length === 0 && waitMs > 0 && !this.stopped) {
        await new Promise<void>((done) => {
          const timer = setTimeout(done, waitMs);
          this.waiters.push(() => {
            clearTimeout(timer);
            done();
          });
        });
      }
      const all = visible();
      const events = all.slice(0, 1000);
      const last = events[events.length - 1];
      return this.send(res, 200, {
        events,
        seq: last ? last.seq : this.highWater(seat),
        more: all.length > events.length,
      });
    }
    const match = /^\/api\/decisions\/(\d+)$/.exec(url.pathname);
    if (req.method === "POST" && match) {
      const id = Number(match[1]);
      if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return this.send(res, 415, { error: "unsupported media type" });
      }
      let body: unknown;
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += (chunk as Buffer).length;
          if (size > 64 * 1024) return this.send(res, 413, { error: "body too large" });
          chunks.push(chunk as Buffer);
        }
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return this.send(res, 400, { error: "malformed JSON" });
      }
      this.options.beforeSubmit?.(id, seat);
      const record = (status: Submission["status"]): void => {
        this.submissions.push({ decisionId: id, seat, status, at: Date.now() });
      };
      const owner = this.owners.get(id);
      if (owner !== seat) {
        record("not_owner");
        return this.send(res, 403, { status: "not_owner" });
      }
      const stored = this.resolutions.get(id);
      if (!stored && this.state.openDecisions.some((d) => d.id === id && d.kind === "roundClose")) {
        record("rejected");
        return this.send(res, 422, { status: "rejected", reason: "the round closes by itself" });
      }
      if (stored) {
        record("already_resolved");
        return this.send(res, 200, {
          status: "already_resolved",
          resolution: { choice: stored.choice, by: stored.by },
        });
      }
      const choice =
        typeof body === "object" && body !== null
          ? (body as { choice?: unknown }).choice
          : undefined;
      if (this.options.forceReject?.(id, seat)) {
        record("rejected");
        return this.send(res, 422, {
          status: "rejected",
          reason: "the table is not ready for that move (test)",
        });
      }
      const v = validate(this.state, id, choice);
      if (!v.ok) {
        record("rejected");
        return this.send(res, 422, { status: "rejected", reason: v.reason });
      }
      const decision = this.state.openDecisions.find((d) => d.id === id);
      if (!decision) return this.send(res, 500, {});
      this.apply(decision, choice as Choice, "player");
      record("accepted");
      return this.send(res, 200, { status: "accepted", seq: this.highWater(seat) });
    }
    return this.send(res, 404, { error: "not found" });
  }
}
