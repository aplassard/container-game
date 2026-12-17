// One game: the data directory, the server, one process per agent seat, the human's link.

import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ROLLOUTS } from "@container/bots";
import {
  AGENT_DEFAULT_MARGIN_MS,
  agentDbName,
  agentMargin,
  createGameFile,
  defaultBidWindowMs,
  defaultDataDir,
  GAME_DB,
  GAME_FILE,
  type GameFile,
  gameReasoning,
  loadGame,
  type Opponent,
  type Options,
  reasoningWarnings,
  shortestAgentTimeMs,
  UsageError,
  writeNewGame,
} from "./config.js";
import { type AgentSeatEnv, agentEnv, botEnv, serverEnv } from "./env.js";
import { choosePort, HOST } from "./ports.js";
import { nodeArgs, spawnChild } from "./process.js";
import { ifReady, logOffset, serverReady } from "./ready.js";
import { FailureStreak } from "./streak.js";
import {
  DEFAULT_POLICY,
  type SpawnFn,
  Supervisor,
  type SupervisorEvent,
  systemClock,
} from "./supervisor.js";

/** The repository root, from this file's place in packages/launcher/dist. */
export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export interface Paths {
  server: string;
  agent: string;
  bot: string;
  web: string;
}

export const PATHS: Paths = {
  server: join(ROOT, "packages/server/dist/main.js"),
  agent: join(ROOT, "packages/agent/dist/main.js"),
  bot: join(ROOT, "packages/agent/dist/bot-main.js"),
  web: join(ROOT, "packages/web/dist"),
};

export interface Io {
  out(line: string): void;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

const LOCK = "launcher.lock";
const RUN_FILE = "run.json";
const HEALTH_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 5_000;
/** After this long of a server that keeps failing, say so once and stop a line per attempt. */
const SERVER_QUIET_AFTER_MS = 60_000;

function time(): string {
  return new Date().toTimeString().slice(0, 8);
}

function seconds(ms: number): string {
  return ms % 1000 === 0 ? `${ms / 1000} s` : `${(ms / 1000).toFixed(1)} s`;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** One launcher per game directory (a second server would fail on the locked database). */
function takeLock(dir: string): () => void {
  const path = join(dir, LOCK);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number(readFileSync(path, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) {
        throw new UsageError(`another launcher (pid ${pid}) is running the game in ${dir}`);
      }
      rmSync(path, { force: true }); // stale: its launcher is gone
    }
  }
  throw new UsageError(`cannot lock ${dir}`);
}

interface ScoreLine {
  player: number;
  total: number;
}

async function seatState(
  base: string,
  token: string,
): Promise<{
  phase: string;
  view?: { endReason?: string };
  scores?: { players: ScoreLine[]; winners: number[] };
} | null> {
  try {
    const res = await fetch(`${base}/api/state`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return (await res.json()) as { phase: string };
  } catch {
    return null;
  }
}

/**
 * Why a game ended early, for the "game finished" line: a dead economy (R-RULE-36), or one of the
 * seats still playing, the others having stopped taking their turns (R-RULE-37). Nothing for the
 * normal end by the supply.
 */
export function endNote(reason: string | undefined): string {
  if (reason === "deadEconomy") return " early: no one could act any more";
  if (reason === "idleSeats") {
    return " early: a player stopped taking turns, and no one else could act any more";
  }
  return "";
}

/**
 * The banner's warnings about deadlines too short for the game's reasoning level, only when the
 * language model plays (`live`): the scripted stand-ins answer at once whatever the level.
 */
export function reasoningNotes(game: GameFile, live: boolean): string[] {
  const warnings = live ? reasoningWarnings(game) : [];
  if (warnings.length === 0) return [];
  return [
    ...warnings.map((w) => `  !! Note: ${w}.`),
    "  !! The agents will fall back to a pass or a $0 bid more often, still paying for the",
    "  !! reasoning. A game keeps its deadlines: start a new one with a longer",
    "  !! --agent-deadline-ms / --bid-window-ms, or leave them out for the level's defaults.",
    "",
  ];
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // printing the link is enough
  }
}

export interface RunDeps {
  io: Io;
  spawn?: SpawnFn;
  /** Session-only choices, keyed by the actual seat number. Never written to game.json. */
  piAccess?: ReadonlyMap<number, { scripted: boolean; apiKey?: string }>;
  paths?: Paths;
  /** Called once the server and seats are ready to play. */
  onReady?: (url: string) => void;
  /** Resolves when the launcher should stop (SIGINT / SIGTERM). */
  stopSignal: Promise<string>;
  /** Called on a second stop request: kill everything now. */
  onForce?: (kill: () => void) => void;
}

/** Runs one game until stopped. Resolves to the process exit code. */
export async function run(options: Options, deps: RunDeps): Promise<number> {
  const { io } = deps;
  const paths = deps.paths ?? PATHS;
  for (const [what, path] of Object.entries(paths)) {
    if (!existsSync(path)) {
      throw new UsageError(`the ${what} is not built (${path} is missing); run: npm run build`);
    }
  }

  const saved = options.resume === null ? null : loadGame(options.resume);
  const game = saved?.game ?? createGameFile(options);
  const opponents = game.agents?.opponents;
  const piSeats = game.seats.slice(1).filter((s) => !opponents || opponents[s.seat - 1] === "pi");
  const liveSeats = new Set<number>();
  for (const { seat } of piSeats) {
    const settings = game.agents?.piSeats?.find((p) => p.seat === seat);
    const access = deps.piAccess?.get(seat);
    if (options.fakeAgents || (access?.scripted ?? settings?.scripted)) continue;
    if (access?.apiKey || io.env.OPENROUTER_API_KEY?.trim()) liveSeats.add(seat);
    else if (opponents || access)
      throw new UsageError(
        `Pi needs OPENROUTER_API_KEY for opponent ${seat}. Enter a key or use a scripted stand-in (--fake-agents).`,
      );
  }
  const hasPi = piSeats.length > 0;

  // The port first: a busy port is the user's to fix, and must not leave a game directory behind.
  let port: number;
  try {
    port = await choosePort(options.port, options.portFallForward);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }

  // Only Pi and its scripted stand-in use the model fallback timer.
  const { marginMs, adjusted } = hasPi
    ? agentMargin(shortestAgentTimeMs(game.deadlines), options.agentMarginMs)
    : { marginMs: null, adjusted: false };
  const dir = saved?.dir ?? writeNewGame(options.data ?? defaultDataDir(io.cwd, new Date()), game);
  const releaseLock = takeLock(dir);
  try {
    return await play(options, deps, paths, dir, game, port, {
      marginMs,
      adjusted,
      liveSeats,
      hasPi,
    });
  } finally {
    releaseLock();
  }
}

/** A local bot never receives provider settings, model credentials or a database path. */
export function opponentProcess(
  paths: Paths,
  parent: NodeJS.ProcessEnv,
  opponent: Opponent,
  seat: AgentSeatEnv & { seat: number },
  rollouts = DEFAULT_ROLLOUTS,
) {
  if (opponent !== "pi") {
    const args = opponent === "monte-carlo" ? [opponent, String(rollouts)] : [opponent];
    return { args: nodeArgs(paths.bot, args), env: botEnv(parent, seat) };
  }
  return {
    args: nodeArgs(paths.agent, seat.live ? [] : ["--faux", "--faux-seed", String(seat.seat)]),
    env: agentEnv(parent, seat),
  };
}

function opponentDescription(explicit: boolean, hasPi: boolean, live: boolean): string {
  if (!hasPi) return "Local bots";
  if (explicit) return live ? "Pi uses the language model" : "Pi uses SCRIPTED STAND-INS";
  return live ? "played by the language model" : "SCRIPTED STAND-INS (not the language model)";
}

async function play(
  options: Options,
  deps: RunDeps,
  paths: Paths,
  dir: string,
  game: GameFile,
  port: number,
  pi: { marginMs: number | null; adjusted: boolean; liveSeats: Set<number>; hasPi: boolean },
): Promise<number> {
  const { io } = deps;
  const opponents = game.agents?.opponents;
  const { marginMs, adjusted: marginAdjusted, liveSeats, hasPi } = pi;
  const live = liveSeats.size > 0;
  const base = `http://${HOST}:${port}`;
  const human = game.seats[0];
  if (!human) throw new UsageError("the game has no seats");
  const agents = game.seats.slice(1);
  const reasoning = gameReasoning(game);
  const nameOf = new Map<string, string>([["server", "server"]]);
  for (const s of agents) nameOf.set(`agent-${s.seat}`, `${s.name} (agent-${s.seat})`);

  let stopping = false;
  const serverStreak = new FailureStreak(SERVER_QUIET_AFTER_MS, DEFAULT_POLICY.stableMs);
  const serverLog = join(dir, "server.log");
  /** Where the current server run's lines start in its log. */
  let serverLogOffset = logOffset(serverLog);
  const runFile = join(dir, RUN_FILE);
  const supervisor: Supervisor = new Supervisor(
    deps.spawn ?? spawnChild,
    systemClock,
    { ...DEFAULT_POLICY, maxRestarts: options.agentMaxRestarts },
    (event) => {
      if (event.type === "spawn" && event.kind === "server") serverLogOffset = logOffset(serverLog);
      report(event);
      writeRunFile();
    },
    async () => (await ifReady(ready, () => seatState(base, human.token)))?.phase === "finished",
  );
  const writeRunFile = (): void => {
    const body = { launcher: process.pid, port, children: supervisor.pids() };
    try {
      writeFileSync(`${runFile}.tmp`, `${JSON.stringify(body)}\n`, { mode: 0o600 });
      renameSync(`${runFile}.tmp`, runFile);
    } catch {
      // informational only
    }
  };
  const report = (event: SupervisorEvent): void => {
    const who = nameOf.get(event.name) ?? event.name;
    if (event.type === "spawn") {
      const loud = event.kind !== "server" || serverStreak.started(Date.now());
      if (event.start > 1 && loud) io.out(`[${time()}] ${who} restarted`);
      return;
    }
    if (stopping || event.status === "stopped") return;
    const how = event.signal ? `signal ${event.signal}` : `exit ${event.code}`;
    const log = event.kind === "server" ? "server.log" : `${event.name}.log`;
    switch (event.status) {
      case "waiting":
        if (event.kind === "server") {
          const verdict = serverStreak.failed(Date.now());
          if (verdict === "quiet") break;
          if (verdict === "announce") {
            io.out(
              `[${time()}] !! the server has failed to stay up for over a minute; see ${join(dir, log)}. ` +
                "The game is safe on disk; the launcher keeps retrying every few seconds without " +
                "printing each attempt. Ctrl-C to stop, then resume with --resume.",
            );
            break;
          }
        }
        io.out(
          `[${time()}] ${who} stopped (${how}); restarting in ${seconds(event.restartInMs ?? 0)}`,
        );
        break;
      case "failed":
        io.out(
          event.kind === "server"
            ? `[${time()}] !! the server refused to start (${how}); see ${join(dir, log)}`
            : `[${time()}] !! ${who} stopped with a configuration error and will not be restarted; ` +
                `the server plays its moves when its deadlines pass. See ${join(dir, log)}`,
        );
        break;
      case "gave-up":
        io.out(
          `[${time()}] !! ${who} keeps crashing; left down. The server plays its moves when its ` +
            `deadlines pass (a pass, a $0 bid). See ${join(dir, log)}`,
        );
        break;
      default:
        break;
    }
  };

  const node = process.execPath;
  supervisor.add({
    name: "server",
    kind: "server",
    command: node,
    args: nodeArgs(paths.server, [
      "--game",
      join(dir, GAME_FILE),
      "--db",
      join(dir, GAME_DB),
      "--port",
      String(port),
      "--static",
      paths.web,
    ]),
    env: serverEnv(io.env),
    logPath: serverLog,
  });

  let stopReason: string | null = null;
  void deps.stopSignal.then((reason) => {
    stopReason = reason;
  });
  deps.onForce?.(() => supervisor.killAll());

  const shutdown = async (code: number): Promise<number> => {
    stopping = true;
    await supervisor.stop(STOP_GRACE_MS);
    rmSync(runFile, { force: true });
    return code;
  };

  // Wait for the server (it replays the database when resuming).
  const healthDeadline = Date.now() + HEALTH_TIMEOUT_MS;
  const ready = (): Promise<boolean> =>
    serverReady({
      base,
      port,
      logPath: serverLog,
      offset: serverLogOffset,
      running: () => supervisor.status("server") === "running",
    });
  while (!(await ready())) {
    if (stopReason !== null) return shutdown(0);
    if (supervisor.status("server") === "failed") return shutdown(1);
    if (Date.now() > healthDeadline) {
      io.out(`!! the server did not come up in time; see ${join(dir, "server.log")}`);
      return shutdown(1);
    }
    await sleep(100);
  }

  for (const seat of agents) {
    const settings = game.agents?.piSeats?.find((p) => p.seat === seat.seat);
    const key = deps.piAccess?.get(seat.seat)?.apiKey;
    supervisor.add({
      name: `agent-${seat.seat}`,
      kind: "agent",
      command: node,
      ...opponentProcess(
        paths,
        key ? { ...io.env, OPENROUTER_API_KEY: key } : io.env,
        opponents?.[seat.seat - 1] ?? "pi",
        {
          serverUrl: base,
          seat: seat.seat,
          token: seat.token,
          dbPath: join(dir, agentDbName(seat.seat)),
          name: seat.name,
          live: liveSeats.has(seat.seat),
          marginMs,
          reasoning: settings?.reasoning ?? reasoning,
          ...(settings ? { model: settings.model } : {}),
        },
        game.agents?.monteCarloRollouts,
      ),
      logPath: join(dir, `agent-${seat.seat}.log`),
    });
  }

  const url = `${base}/#token=${human.token}`;
  const shown = relative(io.cwd, dir) || ".";
  const where = shown.startsWith("..") ? dir : shown;
  const lines = [
    "",
    "  ┌─ Container ─────────────────────────────────────────────",
    `  │  ${options.resume ? "Resumed" : "New game"}: ${game.config.players} players, ${game.config.length} length`,
    `  │  You:        ${human.name}`,
    `  │  Opponents:  ${agents.map((s) => s.name).join(", ")}`,
    `  │              ${opponentDescription(Boolean(opponents), hasPi, live)}; ${seconds(game.deadlines.agentMs)} per move`,
    ...(opponents?.includes("monte-carlo")
      ? [
          `  │  Monte Carlo: up to ${game.agents?.monteCarloRollouts ?? DEFAULT_ROLLOUTS} rollouts per candidate`,
        ]
      : []),
    ...(game.agents?.piSeats
      ? game.agents.piSeats.map(
          (p) =>
            `  │  Opponent ${p.seat}: ${liveSeats.has(p.seat) ? `${p.model} · reasoning ${p.reasoning}` : "scripted Pi"}`,
        )
      : hasPi
        ? [
            `  │  Reasoning:  ${reasoning}${reasoning === "off" ? "" : live ? " (slower and dearer moves; see the README)" : " (unused by the scripted stand-ins)"}`,
          ]
        : []),
    `  │  Bids:       each sealed round closes ${seconds(game.deadlines.bidWindowMs ?? defaultBidWindowMs(game.deadlines.agentMs))} after it opens, for everyone`,
    `  │  Data:       ${where}`,
    `  │  Resume:     npm start -- --resume ${where}`,
    "  │  Stop:       Ctrl-C",
    "  └─────────────────────────────────────────────────────────",
    "",
    "  Open this link to play (it carries your seat's key; keep it to yourself):",
    "",
    `    ${url}`,
    "",
  ];
  if (!live && !opponents) {
    lines.push(
      options.fakeAgents
        ? "  Note: --fake-agents: your opponents are scripted stand-ins, not the language model."
        : "  !! OPENROUTER_API_KEY is not set, so your opponents are SCRIPTED STAND-INS, not the\n" +
            "  !! language model. Set the key and start again to play against the model.",
      "",
    );
  }
  if (marginAdjusted && marginMs !== null) {
    lines.push(
      `  Note: agents fall back ${seconds(marginMs)} before their ${seconds(shortestAgentTimeMs(game.deadlines))} deadline (their default ${seconds(AGENT_DEFAULT_MARGIN_MS)} would not fit).`,
      "",
    );
  }
  lines.push(...reasoningNotes(game, live));
  for (const line of lines) io.out(line);
  deps.onReady?.(url);
  if (options.open) openBrowser(url);

  // Watch for the end of the game (as the human seat sees it) until stopped.
  let finished = false;
  while (stopReason === null) {
    if (supervisor.status("server") === "failed") return shutdown(1);
    if (!finished) {
      const state = await ifReady(ready, () => seatState(base, human.token));
      if (state?.phase === "finished") {
        finished = true;
        const scores = state.scores;
        io.out(`[${time()}] game finished${endNote(state.view?.endReason)}`);
        if (scores) {
          const ranked = [...scores.players].sort((a, b) => b.total - a.total);
          for (const p of ranked) {
            const name = game.seats[p.player]?.name ?? `seat ${p.player}`;
            const crown = scores.winners.includes(p.player) ? "  <- winner" : "";
            io.out(`    ${name.padEnd(16)} ${String(p.total).padStart(4)}${crown}`);
          }
        }
        io.out("  The board stays up for you to look at; Ctrl-C to quit.");
      }
    }
    await Promise.race([sleep(1_000), deps.stopSignal]);
  }
  io.out(`\n[${time()}] stopping (${stopReason}) ...`);
  const code = await shutdown(0);
  io.out(`[${time()}] stopped. Resume with: npm start -- --resume ${where}`);
  return code;
}
