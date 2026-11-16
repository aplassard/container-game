// The agent loop: read the state, take the oldest own open decision, let the model pick a menu
// option (through the durable `choose` tool), and fall back to the decision's default before the
// server deadline. The server is the authority: the loop re-reads the state before and after every
// model run, watches it during the run, drops decisions the server reports resolved, and never
// waits on a stale run.
//
// Time: deadlines are server times. Time left is computed from the server's clock (the `Date`
// header of /api/state) and then counted on the local MONOTONIC clock, so a skewed or jumping
// local wall clock changes nothing.

import type { Choice, OwnDecision, PlayerView, ScoringCard } from "@container/engine";
import {
  type ApiClient,
  FatalApiError,
  type ServerDecision,
  type ServerEvent,
  type StateResponse,
  type SubmitResult,
  sleep,
  TransientError,
  withRetry,
} from "./api.js";
import type { ChooseResult, RunOutcome } from "./durable.js";
import type { Logger } from "./log.js";
import { buildMenu, expandPick, type Menu } from "./options.js";
import { decisionPrompt } from "./prompt.js";

/** What the loop needs from the durable model side (the Pi Durable `Brain`, or a test double). */
export interface DecisionBrain {
  ask(
    decisionId: number,
    attempt: number,
    content: string,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<RunOutcome>;
  abortDecision(decisionId: number): Promise<void>;
  mappedDecisions(): Promise<number[]>;
  /** Starts running (resuming) durable work; called once stale runs have been swept. */
  resume(): void;
}

export type DiePoint =
  | "before-model"
  | "in-model"
  | "tool-before-post"
  | "tool-after-post"
  | "after-run"
  | "between-decisions"
  | "long-poll";

export interface AgentSettings {
  /** Fall back this long before a decision's deadline. */
  marginMs: number;
  /** Model runs per decision before falling back (a run without a move counts as one). */
  maxAttempts: number;
  /** Invalid or rejected picks per decision before the tool gives up (the loop then falls back). */
  maxInvalidPicks: number;
  /** Thinking time for a decision without a deadline. */
  noDeadlineMs: number;
  /** Long-poll wait while nothing is ours to decide. */
  pollWaitMs: number;
  /** While the model thinks, re-read the state this often and stop if the decision is gone. */
  watchMs: number;
}

export const DEFAULT_SETTINGS: AgentSettings = {
  marginMs: 10_000,
  maxAttempts: 3,
  maxInvalidPicks: 3,
  noDeadlineMs: 60_000,
  pollWaitMs: 25_000,
  watchMs: 3_000,
};

/** How a decision ended, from this agent's point of view. */
export type ResolvedBy = "model" | "fallback" | "direct" | "elsewhere";

export interface DecisionRecord {
  decisionId: number;
  kind: OwnDecision["kind"];
  by: ResolvedBy;
  /** Model runs started. */
  attempts: number;
  /** Invalid / rejected picks. */
  invalid: number;
  ms: number;
  option: string | null;
}

interface DecisionState {
  invalid: number;
  option: string | null;
  acceptedByTool: boolean;
}

export class AgentLoop {
  private brain: DecisionBrain | undefined;
  private card: ScoringCard | undefined;
  private eventSeq = 0;
  private eventsLoaded = false;
  private readonly recent: ServerEvent[] = [];
  private readonly menus = new Map<
    number,
    { menu: Menu; view: PlayerView; decision: OwnDecision }
  >();
  private readonly perDecision = new Map<number, DecisionState>();
  private readonly gaveUp = new Set<number>();
  private handled = 0;
  private marginWarned = false;
  readonly records: DecisionRecord[] = [];

  constructor(
    private readonly api: ApiClient,
    private readonly log: Logger,
    private readonly settings: AgentSettings,
    private readonly die: (point: DiePoint) => void = () => {},
    /** Monotonic milliseconds (never the wall clock); injectable for tests. */
    private readonly mono: () => number = () => performance.now(),
  ) {}

  attach(brain: DecisionBrain): void {
    this.brain = brain;
  }

  /** The scoring card, once known (for the system section). */
  scoringCard(): ScoringCard | undefined {
    return this.card;
  }

  /** The menu the loop built for a decision (the faux model reads it). */
  menuFor(decisionId: number): { menu: Menu; view: PlayerView; decision: OwnDecision } | undefined {
    return this.menus.get(decisionId);
  }

  private state(signal: AbortSignal, until?: number): Promise<StateResponse> {
    return withRetry(() => this.api.state(signal), {
      signal,
      now: this.mono,
      ...(until === undefined ? {} : { until }),
      onRetry: (error, attempt) => {
        if (attempt % 5 === 0) this.log.warn("server unreachable, retrying", { error });
      },
    });
  }

  private remember(view: PlayerView, decision: OwnDecision): Menu {
    const menu = buildMenu(view, decision);
    this.menus.set(decision.id, { menu, view, decision });
    if (this.menus.size > 16) {
      const oldest = Math.min(...this.menus.keys());
      this.menus.delete(oldest);
    }
    return menu;
  }

  private decisionState(id: number): DecisionState {
    let s = this.perDecision.get(id);
    if (!s) {
      s = { invalid: 0, option: null, acceptedByTool: false };
      this.perDecision.set(id, s);
      if (this.perDecision.size > 32) this.perDecision.delete(Math.min(...this.perDecision.keys()));
    }
    return s;
  }

  /**
   * The `choose` tool. Idempotent: it re-reads the state, does nothing for a decision that is no
   * longer open, and relies on the server's dedupe by decision id for the POST.
   */
  async choose(
    decisionId: number,
    option: unknown,
    params: unknown,
    signal: AbortSignal,
  ): Promise<ChooseResult> {
    this.die("tool-before-post");
    let st: StateResponse;
    try {
      st = await this.state(signal, this.mono() + 20_000);
    } catch {
      return { text: "The game server is unreachable; your move was not made.", terminate: true };
    }
    const decision = st.decisions.find((d) => d.id === decisionId);
    if (!decision)
      return { text: "This decision is already resolved. Nothing more to do.", terminate: true };
    const ds = this.decisionState(decisionId);
    const menu = this.remember(st.view, decision);
    const expanded = expandPick(menu, option, params);
    if (!expanded.ok) {
      ds.invalid += 1;
      this.log.info("invalid pick", {
        decision: decisionId,
        option: String(option),
        params: JSON.stringify(params ?? null).slice(0, 200),
        reason: expanded.reason,
      });
      return {
        text: `Not accepted: ${expanded.reason}. Call choose again with a listed option id.`,
        terminate: ds.invalid >= this.settings.maxInvalidPicks,
      };
    }
    let result: SubmitResult;
    try {
      result = await this.submitWithRetry(
        decisionId,
        expanded.choice,
        signal,
        this.mono() + 20_000,
      );
    } catch {
      return {
        text: "The game server is unreachable; your move may not have been made.",
        terminate: true,
      };
    }
    this.die("tool-after-post");
    switch (result.status) {
      case "accepted":
        ds.option = typeof option === "string" ? option : null;
        ds.acceptedByTool = true;
        return { text: "Accepted. Your move is done.", terminate: true };
      case "already_resolved":
        return { text: "This decision was already resolved. Nothing more to do.", terminate: true };
      case "not_owner":
        return { text: "This decision is not yours. Nothing more to do.", terminate: true };
      case "rejected":
        ds.invalid += 1;
        this.log.warn("server rejected an expanded option", {
          decision: decisionId,
          option: String(option),
          reason: result.reason,
        });
        return {
          text: `The server rejected that move: ${result.reason}. Pick another option.`,
          terminate: ds.invalid >= this.settings.maxInvalidPicks,
        };
    }
  }

  private submitWithRetry(
    decisionId: number,
    choice: Choice,
    signal: AbortSignal,
    until: number,
  ): Promise<SubmitResult> {
    return withRetry(() => this.api.submit(decisionId, choice, signal), {
      signal,
      until,
      now: this.mono,
    });
  }

  /**
   * Follows the caller's events: pages through `more` at once, and long-polls `waitMs` when
   * caught up. Events are context for the prompt only; decisions always come from /api/state (the
   * first decision of a game opens without an event).
   */
  private async pollEvents(waitMs: number, signal: AbortSignal): Promise<void> {
    try {
      for (let page = 0; page < 50; page++) {
        const first = !this.eventsLoaded;
        const res = await this.api.events(this.eventSeq, first || page > 0 ? 0 : waitMs, signal);
        this.eventsLoaded = true;
        for (const e of res.events) this.recent.push(e);
        if (this.recent.length > 40) this.recent.splice(0, this.recent.length - 40);
        this.eventSeq = Math.max(this.eventSeq, res.seq);
        if (!res.more) return;
      }
    } catch (error) {
      if (signal.aborted || error instanceof FatalApiError) throw error;
      // Transient: back off a little, the main loop re-reads the state.
      await sleep(waitMs > 0 ? 1_000 : 100, signal);
    }
  }

  /** Runs until the game is finished ("finished") or `signal` aborts ("stopped"). */
  async run(signal: AbortSignal): Promise<"finished" | "stopped"> {
    try {
      let first = true;
      while (!signal.aborted) {
        const st = await this.state(signal);
        this.card = st.view.you.scoringCard;
        if (st.phase === "finished") {
          this.log.info("game finished", { rank: st.scores?.players[st.you]?.rank });
          return "finished";
        }
        if (first) {
          first = false;
          // Stop runs of decisions resolved while this process was down BEFORE the scheduler
          // resumes them, so none of them makes a paid model call.
          await this.sweepStale(st);
          this.brain?.resume();
        }
        const mine = st.decisions.filter((d) => !this.gaveUp.has(d.id)).sort((a, b) => a.id - b.id);
        const next = mine[0];
        if (next) {
          if (this.handled > 0) this.die("between-decisions");
          await this.pollEvents(0, signal);
          await this.handle(next, st, signal);
          this.handled += 1;
          continue;
        }
        this.die("long-poll");
        await this.pollEvents(this.settings.pollWaitMs, signal);
      }
      return "stopped";
    } catch (error) {
      if (signal.aborted) return "stopped";
      throw error;
    }
  }

  /** After a restart: stop runs of every mapped decision the server no longer has open. */
  private async sweepStale(st: StateResponse): Promise<void> {
    if (!this.brain) return;
    const open = new Set(st.decisions.map((d) => d.id));
    const mapped = await this.brain.mappedDecisions();
    for (const id of mapped) {
      if (!open.has(id)) await this.brain.abortDecision(id);
    }
  }

  /** Server time left until an ISO deadline, or null for none. */
  private msUntil(deadline: string | null, st: StateResponse): number | null {
    if (deadline === null) return null;
    const at = Date.parse(deadline);
    if (Number.isNaN(at)) return null;
    if (!st.clock) {
      // No Date header (not the real server): the local wall clock is the only estimate.
      return at - Date.now();
    }
    // The header has second resolution (truncated), so the server may be up to 1 s further on.
    const serverNow = st.clock.server + 1_000 + (this.mono() - st.clock.mono);
    return at - serverNow;
  }

  /** Re-reads the state every `watchMs` until `stop`; calls `onGone` once the decision is closed. */
  private async watchDecision(id: number, stop: AbortSignal, onGone: () => void): Promise<void> {
    while (!stop.aborted) {
      try {
        await sleep(this.settings.watchMs, stop);
      } catch {
        return;
      }
      try {
        const st = await this.api.state(stop);
        if (!st.decisions.some((d) => d.id === id)) {
          onGone();
          return;
        }
      } catch {
        // Transient trouble or stopped: keep watching until stopped.
      }
    }
  }

  private async handle(
    decision: ServerDecision,
    st: StateResponse,
    signal: AbortSignal,
  ): Promise<void> {
    const start = this.mono();
    const menu = this.remember(st.view, decision);
    const ds = this.decisionState(decision.id);
    // All on the monotonic clock from here on.
    const left = this.msUntil(decision.deadline, st);
    // The margin never takes more than half the time left: with deadlines shorter than the
    // configured margin the model still gets half of the time instead of none.
    let margin = this.settings.marginMs;
    if (left !== null && left > 0 && margin > left / 2) {
      margin = left / 2;
      if (!this.marginWarned) {
        this.marginWarned = true;
        this.log.warn("deadline shorter than twice the safety margin; using half the time left", {
          marginMs: this.settings.marginMs,
          leftMs: Math.round(left),
        });
      }
    }
    const fallbackAt = left === null ? start + this.settings.noDeadlineMs : start + left - margin;
    const record = (by: ResolvedBy, attempts: number): void => {
      const r: DecisionRecord = {
        decisionId: decision.id,
        kind: decision.kind,
        by,
        attempts,
        invalid: ds.invalid,
        ms: Math.round(this.mono() - start),
        option: ds.option,
      };
      this.records.push(r);
      if (this.records.length > 1000) this.records.shift();
      this.log.info("decision done", { ...r });
    };

    // A single option needs no model.
    const only = menu.options.length === 1 ? menu.options[0] : undefined;
    if (only) {
      const expanded = only.expand({});
      const choice = expanded.ok ? expanded.choice : menu.fallback;
      await this.post(decision.id, choice, signal, fallbackAt + margin);
      ds.option = only.id;
      record("direct", 0);
      return;
    }

    let attempts = 0;
    let note: string | undefined;
    // Less than a second to think is not worth a model call: submit the default at once.
    if (this.brain && fallbackAt - this.mono() >= 1_000) {
      for (let attempt = 1; attempt <= this.settings.maxAttempts; attempt++) {
        if (this.mono() >= fallbackAt) break;
        attempts = attempt;
        const content = decisionPrompt({
          view: st.view,
          menu,
          secondsLeft: Math.max(1, Math.round((fallbackAt - this.mono()) / 1000)),
          recentEvents: this.recent.slice(-15),
          ...(note === undefined ? {} : { note }),
        });
        this.die("before-model");
        let outcome: RunOutcome;
        // Watch the server while the model thinks: a decision resolved meanwhile (by timeout, or
        // by an earlier run's replayed tool) stops the wait and the run at once.
        const stopWatch = new AbortController();
        const gone = new AbortController();
        const watcher = this.watchDecision(decision.id, stopWatch.signal, () => gone.abort());
        try {
          outcome = await this.brain.ask(
            decision.id,
            attempt,
            content,
            Math.max(1, fallbackAt - this.mono()),
            AbortSignal.any([signal, gone.signal]),
          );
        } catch (error) {
          if (signal.aborted) throw error;
          if (!gone.signal.aborted)
            this.log.warn("model run failed", { decision: decision.id, error });
          outcome = { status: "unanswered", reason: gone.signal.aborted ? "resolved" : "error" };
        } finally {
          stopWatch.abort();
          await watcher;
        }
        if (gone.signal.aborted) {
          this.brain.abortDecision(decision.id).catch((error: unknown) => {
            this.log.warn("abort failed", { decision: decision.id, error });
          });
        }
        this.die("after-run");
        const after = await this.state(signal);
        if (!after.decisions.some((d) => d.id === decision.id)) {
          record(ds.acceptedByTool ? "model" : "elsewhere", attempts);
          return;
        }
        if (outcome.status === "timeout") break;
        if (ds.invalid >= this.settings.maxInvalidPicks) break;
        note =
          outcome.status === "done"
            ? "Your previous reply made no move. Call the choose tool with one option id."
            : "Your previous attempt failed. Call the choose tool with one option id.";
      }
    }

    // Fall back to the decision's default (what the server's timeout would apply), then stop the
    // decision's run in the background: an abort waits for the model call to wind down, and the
    // deadline must not wait for that. The next decision has its own conversation.
    const result = await this.post(decision.id, menu.fallback, signal, fallbackAt + margin);
    this.brain?.abortDecision(decision.id).catch((error: unknown) => {
      this.log.warn("abort failed", { decision: decision.id, error });
    });
    record(
      result === "accepted" ? "fallback" : ds.acceptedByTool ? "model" : "elsewhere",
      attempts,
    );
  }

  /** POSTs a choice the agent made itself; never throws on server trouble. */
  private async post(
    decisionId: number,
    choice: Choice,
    signal: AbortSignal,
    until: number,
  ): Promise<SubmitResult["status"] | "unreachable"> {
    try {
      const result = await this.submitWithRetry(
        decisionId,
        choice,
        signal,
        Math.max(until, this.mono() + 5_000),
      );
      if (result.status === "rejected") {
        // Only a bug on this side gets here (the fallback is the engine default, and 400 / 413 /
        // 415 map to "rejected"). Leave the decision to the server's deadline, which every agent
        // decision has, and move on: the loop skips decisions in `gaveUp`.
        this.log.error("fallback rejected; leaving the decision to the server timeout", {
          decision: decisionId,
          reason: result.reason,
        });
        this.gaveUp.add(decisionId);
      }
      return result.status;
    } catch (error) {
      if (signal.aborted || error instanceof FatalApiError) throw error;
      if (!(error instanceof TransientError)) throw error;
      // Never crash on server trouble: the main loop re-reads the state (retrying until the server
      // is back) and handles the decision again if it is still open; else the timeout applied.
      this.log.warn("could not submit; will re-read the state", { decision: decisionId });
      return "unreachable";
    }
  }
}
