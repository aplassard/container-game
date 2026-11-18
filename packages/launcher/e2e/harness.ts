// Full-stack test harness: the built launcher as a real process (which starts the real server and
// agent processes), a scripted human that plays seat 0 over HTTP, and checks on the stored game.

import { type ChildProcess, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { buildMenu, expandPick, Rng, scriptedPick } from "@container/agent";
import type { OwnDecision } from "@container/engine";
import { GameServer, type GameSetup, ManualClock, type SeatState } from "@container/server";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const MAIN = join(ROOT, "packages/launcher/dist/main.js");

for (const built of [
  MAIN,
  join(ROOT, "packages/server/dist/main.js"),
  join(ROOT, "packages/agent/dist/main.js"),
  join(ROOT, "packages/web/dist/index.html"),
]) {
  if (!existsSync(built)) throw new Error(`${built} is missing: run npm run build first`);
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Where tests put their games: CONTAINER_E2E_DIR (CI uploads it on failure) or the OS temp. */
export function e2eRoot(): string {
  const root = process.env.CONTAINER_E2E_DIR;
  if (!root) return tmpdir();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
}

const temps: string[] = [];
export function tempDir(): string {
  const dir = mkdtempSync(join(e2eRoot(), "launcher-e2e-"));
  temps.push(dir);
  return dir;
}

/**
 * After each test (e2e/setup.ts): a passing test's directories are removed; a failing test's
 * game directory and logs are kept, and their paths printed, for the post-mortem.
 */
export function settleTemps(failed: boolean): void {
  for (const d of temps.splice(0)) {
    if (failed) console.log(`kept the failed test's files: ${d}`);
    else rmSync(d, { recursive: true, force: true });
  }
}

export interface GameFile {
  config: { players: number; length: string; seed: number };
  seats: { seat: number; name: string; kind: string; token: string }[];
  deadlines: { agentMs: number; humanMs: number | null };
}

export interface RunFile {
  launcher: number;
  port: number;
  children: Record<string, number>;
}

export class Launcher {
  out = "";
  private exitCode: Promise<number | null>;
  constructor(
    readonly proc: ChildProcess,
    readonly dir: string,
  ) {
    proc.stdout?.setEncoding("utf8").on("data", (d: string) => {
      this.out += d;
    });
    proc.stderr?.setEncoding("utf8").on("data", (d: string) => {
      this.out += d;
    });
    this.exitCode = new Promise((resolve) => proc.once("exit", (code) => resolve(code)));
  }

  /** Waits until the launcher prints the human's link; returns it. */
  async url(timeoutMs = 30_000): Promise<string> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const m = /http:\/\/127\.0\.0\.1:(\d+)\/#token=([0-9a-f]+)/.exec(this.out);
      if (m) return m[0];
      if (this.proc.exitCode !== null) throw new Error(`launcher exited early:\n${this.out}`);
      if (Date.now() > end) throw new Error(`no URL in time:\n${this.out}`);
      await sleep(50);
    }
  }

  get base(): string {
    const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(this.out);
    if (!m) throw new Error("no URL yet");
    return m[0];
  }

  game(): GameFile {
    return JSON.parse(readFileSync(join(this.dir, "game.json"), "utf8")) as GameFile;
  }

  run(): RunFile | null {
    try {
      return JSON.parse(readFileSync(join(this.dir, "run.json"), "utf8")) as RunFile;
    } catch {
      return null;
    }
  }

  async waitFor(re: RegExp, timeoutMs = 30_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (!re.test(this.out)) {
      if (Date.now() > end) throw new Error(`no ${re} in time:\n${this.out}`);
      await sleep(50);
    }
  }

  exited(): Promise<number | null> {
    return this.exitCode;
  }

  async stop(signal: NodeJS.Signals = "SIGINT"): Promise<number | null> {
    if (this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill(signal);
    return this.exitCode;
  }
}

export function startLauncher(
  args: readonly string[],
  options: { dir?: string; env?: NodeJS.ProcessEnv; resume?: boolean } = {},
): Launcher {
  const dir = options.dir ?? join(tempDir(), "game");
  const argv = options.resume
    ? ["--resume", dir, "--port", "0", ...args]
    : ["--data", dir, "--port", "0", ...args];
  const proc = spawn(process.execPath, [MAIN, ...argv], {
    cwd: ROOT,
    env: options.env ?? { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Launcher(proc, dir);
}

/**
 * True once process `pid` is alive and catches SIGTERM, i.e. has installed its SIGTERM handler
 * (Linux: bit 15 of `SigCgt` in /proc/<pid>/status). A process SIGTERMed before that is killed by
 * the signal instead of stopping cleanly. Where /proc is missing, whether it is alive.
 */
export function catchesSigterm(pid: number): boolean {
  if (!alive(pid)) return false;
  let status: string;
  try {
    status = readFileSync(`/proc/${pid}/status`, "utf8");
  } catch {
    return true;
  }
  const mask = /^SigCgt:\s*([0-9a-f]+)$/im.exec(status)?.[1];
  return mask !== undefined && (BigInt(`0x${mask}`) & (1n << 14n)) !== 0n;
}

/** True while `pid` exists (and is not a zombie). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return !/^\d+ \(.*\) Z/.test(stat);
  } catch {
    return true;
  }
}

export async function waitGone(pids: number[], timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (pids.some(alive)) {
    if (Date.now() > end) throw new Error(`still running: ${pids.filter(alive).join(", ")}`);
    await sleep(50);
  }
}

/** A child's environment, from /proc (Linux). */
export function environOf(pid: number): Record<string, string> {
  const raw = readFileSync(`/proc/${pid}/environ`, "utf8");
  const env: Record<string, string> = {};
  for (const entry of raw.split("\0")) {
    if (!entry) continue;
    const eq = entry.indexOf("=");
    env[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return env;
}

export function cmdlineOf(pid: number): string {
  return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
}

export async function api<T>(
  base: string,
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: T } | null> {
  try {
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(30_000),
    });
    return { status: res.status, body: (await res.json()) as T };
  } catch {
    return null; // the server is restarting: the caller retries
  }
}

export interface HumanOptions {
  /** Waits this long before each of its own submissions (paces the game). */
  paceMs?: number;
  /** Called between steps; e.g. to kill processes mid-game. */
  onStep?: (state: SeatState) => Promise<void> | void;
  /** Stop playing (without finishing) when this returns true. */
  until?: (state: SeatState) => boolean;
  timeoutMs?: number;
  seed?: number;
}

export interface HumanResult {
  state: SeatState;
  submitted: number;
  retries: number;
  gameIds: Set<string>;
}

/**
 * Plays seat 0 over HTTP with the agents' scripted policy (from its own view only), riding out
 * server restarts, until the game is finished (or `until`).
 */
export async function playHuman(
  base: string,
  token: string,
  options: HumanOptions = {},
): Promise<HumanResult> {
  const rng = new Rng(options.seed ?? 99);
  const end = Date.now() + (options.timeoutMs ?? 90_000);
  let submitted = 0;
  let retries = 0;
  let lastSeq = 0;
  const gameIds = new Set<string>();
  for (;;) {
    if (Date.now() > end) throw new Error("the human's game did not finish in time");
    const got = await api<SeatState>(base, token, "/api/state");
    if (got?.status !== 200) {
      retries += 1;
      await sleep(100);
      continue;
    }
    const state = got.body;
    gameIds.add(state.gameId);
    if (state.seq < lastSeq) throw new Error(`seq went back: ${state.seq} < ${lastSeq}`);
    lastSeq = state.seq;
    await options.onStep?.(state);
    if (state.phase === "finished") return { state, submitted, retries, gameIds };
    if (options.until?.(state)) return { state, submitted, retries, gameIds };
    const decision = state.decisions[0];
    if (!decision) {
      await api(base, token, `/api/events?after=${state.seq}&waitMs=1000`);
      continue;
    }
    if (options.paceMs) await sleep(options.paceMs);
    const own: OwnDecision = decision;
    const menu = buildMenu(state.view, own);
    const pick = scriptedPick(state.view, own, menu, rng);
    const e = expandPick(menu, pick.option, pick.params);
    let choice = e.ok ? e.choice : menu.fallback;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await api<{ status: string }>(base, token, `/api/decisions/${decision.id}`, {
        method: "POST",
        body: { choice },
      });
      if (res?.status === 422) {
        choice = menu.fallback;
        continue;
      }
      if (res) submitted += 1;
      break;
    }
  }
}

export interface DbReport {
  decisions: number;
  open: number;
  resolutions: number;
  distinctResolved: number;
  mismatched: number;
  events: number;
  rows: { id: number; owner: number; kind: string; resolved_by: string; choice_json: string }[];
}

/**
 * Inspects a stopped game's database read-only, then reopens a copy with the server's own
 * `GameServer.open`, which replays the resolution log and verifies every event, the decision
 * table and the engine invariants (it throws on any mismatch).
 */
export function checkGameDb(dir: string, game: GameFile): DbReport {
  const db = new DatabaseSync(join(dir, "game.db"), { readOnly: true });
  try {
    const one = (sql: string): number =>
      Number((db.prepare(sql).get() as Record<string, number>).n);
    const report: DbReport = {
      decisions: one("SELECT count(*) n FROM decisions"),
      open: one("SELECT count(*) n FROM decisions WHERE status = 'open'"),
      resolutions: one("SELECT count(*) n FROM resolutions"),
      distinctResolved: one("SELECT count(DISTINCT decision_id) n FROM resolutions"),
      mismatched: one(
        "SELECT count(*) n FROM decisions d JOIN resolutions r ON r.decision_id = d.id " +
          "WHERE d.choice_json <> r.choice_json OR d.resolved_by <> r.resolved_by",
      ),
      events: one("SELECT count(*) n FROM events"),
      rows: db
        .prepare(
          "SELECT id, owner, kind, resolved_by, choice_json FROM decisions WHERE status = 'resolved' ORDER BY id",
        )
        .all() as DbReport["rows"],
    };
    const copy = join(tempDir(), "replay.db");
    copyFileSync(join(dir, "game.db"), copy);
    for (const ext of ["-wal", "-shm"]) {
      if (existsSync(join(dir, `game.db${ext}`))) {
        copyFileSync(join(dir, `game.db${ext}`), `${copy}${ext}`);
      }
    }
    const replayed = GameServer.open(copy, {
      clock: new ManualClock(),
      expect: game as unknown as GameSetup,
    });
    replayed.close();
    return report;
  } finally {
    db.close();
  }
}
