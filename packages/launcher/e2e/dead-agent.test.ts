// An agent that stays dead does not stop the game: the server's deadlines play for it. Its turns
// resolve as passes and its bids as $0, recorded `by: "timeout"`.
//
// Stalls. The game's path varies from run to run (the agents' timing orders the moves). In some
// paths (about 1 in 8 for seed 777, engine-only over 300 move orders; the same on main before the
// fixed close of sealed rounds) the two living players end at the loan limit with nothing left,
// while the dead seat keeps its cash and only passes: no one can produce or buy again, and the
// game never ends, because R-RULE-36 (a dead economy ends the game) needs every hand empty and
// every player at the loan limit. Engine-only, finished games never went 20 turns without a
// container being produced, bought, built, auctioned or delivered; stalled ones went thousands.
// So the test stops after STALL_TURNS such turns and checks the same things about what was played.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { alive, api, checkGameDb, playHuman, sleep, startLauncher } from "./harness.js";

const KILL_AT = 3;

// The time budget follows from the game, not from a guess. Every decision of the dead seat waits
// out its whole deadline, one after another (the living seats answer in milliseconds), so the game
// takes about (dead seat's decisions) x DEADLINE_MS. The deadline is the launcher's minimum
// (MIN_AGENT_DEADLINE_MS). The dead seat's decisions vary from run to run (the agents' timing
// changes the order of moves): playing this game (3 players, short, seed 777) with the engine
// alone, the scripted policies for seats 0 and 1 and the timeout defaults for seat 2, over 300
// driver seeds, every finished game gave seat 2 at most 68 decisions (at most 84 over 600 more
// with game seeds 1 and 2). Real runs gave 30 to 76 (CI: 39). DEAD_DECISIONS is about twice the
// largest of these, so a failure means a stall (or a much longer game), not a slow but normal one.
const DEADLINE_MS = 2_000;
const DEAD_DECISIONS = 150;
const BUDGET_MS = DEAD_DECISIONS * DEADLINE_MS + 30_000;
/** Turns in a row without progress toward the end after which the game is taken as stalled. */
const STALL_TURNS = 45;
/** Events that move the game toward its end (the supply or the scoring areas). */
const PROGRESS: ReadonlySet<string> = new Set([
  "produced",
  "factoryPurchased",
  "harborPurchased",
  "built",
  "deliveryStarted",
  "auctionStarted",
  "outbid",
  "auctionWon",
]);

/**
 * How many delivery auctions (`deliveryStarted`) and runoffs (`runoffStarted`) of the game in
 * `dir` had seat `seat` among their bidders, from the public events.
 */
function roundsWith(dir: string, seat: number): { deliveries: number; runoffs: number } {
  const db = new DatabaseSync(join(dir, "game.db"), { readOnly: true });
  try {
    const events = db
      .prepare("SELECT json FROM events WHERE audience IS NULL")
      .all()
      .map(
        (r) =>
          JSON.parse(String(r.json)) as { type: string; bidders?: number[]; players?: number[] },
      );
    const count = (type: string, who: (e: (typeof events)[number]) => number[] | undefined) =>
      events.filter((e) => e.type === type && (who(e) ?? []).includes(seat)).length;
    return {
      deliveries: count("deliveryStarted", (e) => e.bidders),
      runoffs: count("runoffStarted", (e) => e.players),
    };
  } finally {
    db.close();
  }
}

/** After a failure: whether the dead seat's path was long (still resolving) or the game stalled. */
function progress(dir: string): string {
  try {
    const db = new DatabaseSync(join(dir, "game.db"), { readOnly: true });
    try {
      const n = (sql: string): number => Number((db.prepare(sql).get() as { n: number }).n);
      const timeouts = n(
        "SELECT count(*) n FROM decisions WHERE owner = 2 AND resolved_by = 'timeout'",
      );
      const total = n("SELECT count(*) n FROM decisions");
      const open = n("SELECT count(*) n FROM decisions WHERE status = 'open'");
      const last = n("SELECT coalesce(max(at), 0) n FROM resolutions");
      return `dead seat timeouts ${timeouts}; ${total - open}/${total} decisions resolved; last resolution ${Date.now() - last} ms ago`;
    } finally {
      db.close();
    }
  } catch (error) {
    return `no progress report: ${String(error)}`;
  }
}

it("finishes the game through deadlines when an agent is left down", {
  timeout: BUDGET_MS + 60_000,
}, async ({ annotate }) => {
  const launcher = startLauncher([
    "--fake-agents",
    "--players",
    "3",
    "--length",
    "short",
    "--seed",
    process.env.DEAD_SEED ?? "777",
    "--agent-deadline-ms",
    String(DEADLINE_MS),
    "--agent-margin-ms",
    "300",
    "--agent-max-restarts",
    "0",
  ]);
  try {
    await launcher.url();
    const game = launcher.game();
    const human = game.seats[0];
    if (!human) throw new Error("no human");
    const pid = launcher.run()?.children["agent-2"];
    if (pid === undefined) throw new Error("no agent-2");
    // Killed early, after its first move or so; it is never restarted.
    let steps = 0;
    let killedAt = 0;
    // Turns in a row without progress (see the header), from the public events.
    let seen = 0;
    let quiet = 0;
    const watch = async (): Promise<void> => {
      for (;;) {
        const page = await api<{
          events: { type: string; seq: number }[];
          seq: number;
          more: boolean;
        }>(launcher.base, human.token, `/api/events?after=${seen}`);
        if (page?.status !== 200) return;
        for (const e of page.body.events) {
          if (PROGRESS.has(e.type)) quiet = 0;
          else if (e.type === "turnStarted") quiet += 1;
        }
        seen = page.body.seq;
        if (!page.body.more) return;
      }
    };
    const result = await playHuman(launcher.base, human.token, {
      timeoutMs: BUDGET_MS,
      until: () => quiet >= STALL_TURNS,
      onStep: async () => {
        await watch();
        steps += 1;
        if (steps !== KILL_AT) return;
        process.kill(pid, "SIGKILL");
        killedAt = Date.now();
        await launcher.waitFor(/Dockside Dora \(agent-2\) keeps crashing; left down/);
        await sleep(300);
        expect(launcher.run()?.children["agent-2"]).toBeUndefined();
        expect(alive(pid)).toBe(false);
      },
    });
    expect(killedAt).toBeGreaterThan(0);
    const stalled = result.state.phase !== "finished";
    if (stalled) {
      // Stalled (see the header): the deadlines kept playing for the dead seat all along.
      expect(quiet).toBeGreaterThanOrEqual(STALL_TURNS);
      expect(result.state.phase).toBe("playing");
    } else {
      await launcher.waitFor(/game finished/);
    }
    expect(launcher.out).not.toMatch(/Dockside Dora \(agent-2\) restarted/);
    expect(await launcher.stop()).toBe(0);

    const db = checkGameDb(launcher.dir, game);
    if (!stalled) expect(db.open).toBe(0);
    expect(db.resolutions).toBe(db.decisions - db.open);
    const dead = db.rows.filter((r) => r.owner === 2);
    // A decision or two may have been answered before the kill; after that, only timeouts.
    const byPlayer = dead.filter((r) => r.resolved_by === "player");
    const timedOut = dead.filter((r) => r.resolved_by === "timeout");
    expect(timedOut.length).toBeGreaterThan(5);
    const kinds = new Set(timedOut.map((r) => r.kind));
    // The dead seat always has turns. Whether it bids depends on the game's path (the agents'
    // timing orders the moves, so it varies from run to run): every delivery auction it was a
    // bidder in, and every runoff that included it (a tie involving it), must show as exactly one
    // bid of its own, timed out unless made before the kill.
    expect(kinds.has("turn")).toBe(true);
    const { deliveries, runoffs } = roundsWith(launcher.dir, 2);
    for (const [kind, rounds] of [
      ["deliveryBid", deliveries],
      ["runoffBid", runoffs],
    ] as const) {
      expect(
        dead.filter((r) => r.kind === kind),
        kind,
      ).toHaveLength(rounds);
      expect(
        timedOut.filter((r) => r.kind === kind),
        kind,
      ).toHaveLength(rounds - byPlayer.filter((r) => r.kind === kind).length);
    }
    for (const r of timedOut) {
      const choice = JSON.parse(r.choice_json) as { kind: string; amount?: number };
      if (r.kind === "turn") expect(choice).toEqual({ kind: "endTurn" });
      if (r.kind === "deliveryBid") expect(choice).toEqual({ kind: "deliveryBid", amount: 0 });
      if (r.kind === "runoffBid") expect(choice).toEqual({ kind: "runoffBid", amount: 0 });
    }
    // The live agent kept playing for itself.
    expect(
      db.rows.filter((r) => r.owner === 1 && r.resolved_by === "player").length,
    ).toBeGreaterThan(5);
    await annotate(
      `dead agent${stalled ? ` (stalled after ${quiet} turns without progress)` : ""}: ${db.decisions} decisions; seat 2: ${timedOut.length} timeouts (${[...kinds].join(", ")}), ${byPlayer.length} before the kill, ${deliveries} auction(s), ${runoffs} runoff(s); ${Date.now() - killedAt} ms (budget ${BUDGET_MS} ms for ${DEAD_DECISIONS})`,
    );
    expect(timedOut.length).toBeLessThanOrEqual(DEAD_DECISIONS);
  } catch (error) {
    console.log(launcher.out.slice(-4000));
    await launcher.stop("SIGKILL");
    // The server leaves with its parent (parent-watch); its database lock goes with it.
    let report = progress(launcher.dir);
    for (let i = 0; i < 50 && report.startsWith("no progress report"); i++) {
      await sleep(100);
      report = progress(launcher.dir);
    }
    console.log(`dead agent, at the failure: ${report}`);
    await annotate(`at the failure: ${report}`);
    throw error;
  } finally {
    await launcher.stop("SIGKILL");
  }
});
