// The server's failure streak, for the launcher's output. A server that keeps failing (a database
// that no longer replays, a port someone else holds) is retried forever with the backoff cap, but
// a line per attempt would bury the terminal: after `quietAfterMs` of failing it says so once,
// clearly, and goes quiet until a run lasts `stableMs` again.

export type StreakVerdict = "report" | "announce" | "quiet";

export class FailureStreak {
  private since: number | null = null;
  private quiet = false;
  private startedAt = 0;

  constructor(
    private readonly quietAfterMs = 60_000,
    private readonly stableMs = 10_000,
  ) {}

  /** The process was (re)started at `now`. Returns whether to report that. */
  started(now: number): boolean {
    this.startedAt = now;
    return !this.quiet;
  }

  /** The process stopped unexpectedly at `now`. */
  failed(now: number): StreakVerdict {
    if (now - this.startedAt >= this.stableMs) {
      this.since = null;
      this.quiet = false;
    }
    this.since ??= now;
    if (this.quiet) return "quiet";
    if (now - this.since >= this.quietAfterMs) {
      this.quiet = true;
      return "announce";
    }
    return "report";
  }
}
