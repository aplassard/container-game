// Local launcher UI. The setup capability and each game's seat token live on
// separate loopback origins. Only the launcher accepts an OpenRouter key.
import { randomBytes } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { isBotKind } from "@container/bots";
import {
  GAME_DB,
  GAME_FILE,
  type Options,
  type PiSeat,
  parseGameFile,
  parseOptions,
  parsePiSeats,
  REASONING_LEVELS,
  UsageError,
} from "./config.js";
import { openBrowser, PATHS, type RunDeps, run } from "./launcher.js";
import { DEFAULT_PI_MODEL, openRouterModels } from "./models.js";
import { choosePort, HOST } from "./ports.js";

type Fields = Record<string, unknown>;

// Only files in the launcher's own timestamp directories are selectable.
// Never send the game file, credentials, seed, or arbitrary paths to the UI.
export function savedGames(cwd: string) {
  const root = join(cwd, ".container-game");
  try {
    if (!lstatSync(root).isDirectory()) return [];
    return readdirSync(root)
      .sort()
      .reverse()
      .flatMap((id) => {
        if (!/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ(?:-\d+)?$/.test(id)) return [];
        const dir = join(root, id);
        try {
          if (
            !lstatSync(dir).isDirectory() ||
            ![GAME_FILE, GAME_DB].every((file) => lstatSync(join(dir, file)).isFile())
          )
            return [];
          const game = parseGameFile(readFileSync(join(dir, GAME_FILE), "utf8"));
          return [
            {
              id,
              names: game.seats.map((s) => s.name),
              length: game.config.length,
              piSeats:
                game.agents?.piSeats ??
                game.seats.slice(1).flatMap(({ seat }) =>
                  !game.agents?.opponents || game.agents.opponents[seat - 1] === "pi"
                    ? [
                        {
                          seat,
                          model: DEFAULT_PI_MODEL,
                          reasoning: game.agents?.reasoning ?? "off",
                          scripted: false,
                        },
                      ]
                    : [],
                ),
            },
          ];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

// Translate only known fields. The browser has no control over paths, ports,
// environment variables or arbitrary launcher flags.
export function setupOptions(fields: Fields, cwd: string): Options {
  const args = ["--port=0"];
  let piSeats: PiSeat[] | undefined;
  if (fields.resume !== undefined) {
    const saved = savedGames(cwd).find((s) => s.id === fields.resume);
    if (!saved) throw new UsageError("This saved game is unavailable.");
    if (fields.piSeats !== undefined)
      parsePiSeats(
        fields.piSeats,
        saved.piSeats.map((p) => p.seat),
      );
    args.push(`--resume=${join(cwd, ".container-game", saved.id)}`);
  } else {
    const { opponents } = fields;
    if (!Array.isArray(opponents) || !opponents.every((o) => o === "pi" || isBotKind(o)))
      throw new UsageError("Select a strategy for each opponent.");
    args.push(`--opponents=${opponents.join(",")}`);
    if (fields.piSeats !== undefined) {
      piSeats = parsePiSeats(
        fields.piSeats,
        opponents.flatMap((kind, i) => (kind === "pi" ? [i + 1] : [])),
      );
      // Timers are shared across a game. Allow enough time for the slowest Pi.
      const level =
        REASONING_LEVELS.findLast((level) =>
          piSeats?.some((p) => !p.scripted && p.reasoning === level),
        ) ?? "off";
      args.push(`--agent-reasoning=${level}`);
    }
    for (const [key, flag] of Object.entries({
      name: "human-name",
      length: "length",
      reasoning: "agent-reasoning",
      rollouts: "monte-carlo-rollouts",
      seed: "seed",
      bidWindowMs: "bid-window-ms",
      agentDeadlineMs: "agent-deadline-ms",
      humanDeadlineMs: "human-deadline-ms",
    })) {
      if (key === "reasoning" && piSeats) continue;
      const field = fields[key];
      if (field === undefined || field === "") continue;
      if (typeof field !== "string" && typeof field !== "number")
        throw new UsageError("Check your game settings.");
      args.push(`--${flag}=${field}`);
    }
  }
  if (fields.scripted === true) args.push("--fake-agents");
  const options = parseOptions(args);
  if (piSeats?.length) options.piSeats = piSeats;
  return options;
}

function apiKey(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[!-~]{1,512}$/.test(value))
    throw new UsageError("Check the OpenRouter key for spaces or invalid characters.");
  return value;
}

async function body(req: IncomingMessage): Promise<Fields> {
  if (req.headers["content-type"] !== "application/json") throw new UsageError("Expected JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 8192) throw new UsageError("Request too large.");
    chunks.push(part);
  }
  const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new UsageError("Invalid settings.");
  return data as Fields;
}

const types: Record<string, string> = {
  js: "text/javascript",
  css: "text/css",
  wasm: "application/wasm",
  woff2: "font/woff2",
  woff: "font/woff",
};

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

interface Active {
  id: string;
  url: string | null;
  stop: (reason: string) => void;
  done: Promise<void>;
}

export async function runSetup(options: Options, deps: RunDeps): Promise<number> {
  const { io } = deps;
  const port = await choosePort(options.port, options.portFallForward);
  const host = `${HOST}:${port}`;
  const origin = `http://${host}`;
  const token = randomBytes(32).toString("hex");
  const web = (deps.paths ?? PATHS).web;
  let active: Active | null = null;
  let closing = false;
  let catalog: ReturnType<typeof openRouterModels> | undefined;

  function start(fields: Fields): Promise<string> {
    if (active || closing)
      throw new UsageError("A game is already running. Return to setup to close it.");
    const game = setupOptions(fields, io.cwd);
    const key = apiKey(fields.apiKey);
    const env = { ...io.env };
    if (key) env.OPENROUTER_API_KEY = key;
    const piAccess = new Map<number, { scripted: boolean; apiKey?: string }>();
    if (Array.isArray(fields.piSeats)) {
      for (const row of fields.piSeats) {
        const override = apiKey(row.apiKey);
        piAccess.set(row.seat, {
          scripted: row.scripted,
          ...(override ? { apiKey: override } : {}),
        });
      }
    }
    let stop!: (reason: string) => void;
    const stopSignal = new Promise<string>((resolve) => {
      stop = resolve;
    });
    const current: Active = {
      id: randomBytes(12).toString("hex"),
      url: null,
      stop,
      done: Promise.resolve(),
    };
    active = current;
    return new Promise<string>((resolve, reject) => {
      current.done = run(game, {
        ...deps,
        io: { ...io, env },
        piAccess,
        stopSignal,
        onReady: (url) => {
          const link = new URL(url);
          link.searchParams.set("setup", String(port));
          current.url = link.href;
          resolve(link.href);
        },
      })
        .then(() => {
          if (!current.url)
            reject(new UsageError("Could not start the game. Check the launcher terminal."));
        })
        .catch((error: unknown) => {
          reject(error);
        })
        .finally(() => {
          if (active === current) active = null;
          // Release the supervisor closures holding this game's environment.
          deps.onForce?.(() => {});
        });
    });
  }

  async function stopActive(reason: string) {
    if (active) {
      active.stop(reason);
      await active.done;
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    );
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin))
      return send(res, 403, { error: "Forbidden" });
    const path = req.url ?? "";
    if (req.method === "GET") {
      if (path === "/") {
        res.writeHead(302, { Location: "/setup" });
        res.end();
        return;
      }
      if (path === "/setup" || path === "/challenge") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(readFileSync(join(web, "index.html")));
        return;
      }
      const asset = /^\/assets\/([a-zA-Z0-9_-]+\.(js|css|woff2?|wasm))$/.exec(path);
      if (asset?.[1] && asset[2]) {
        const file = readFileSync(join(web, "assets", asset[1]));
        // Workers inherit their own script response policy. Only the isolated
        // guest worker needs WebAssembly compilation, never the setup document.
        if (asset[1].startsWith("guest-") && asset[2] === "js")
          res.setHeader(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'",
          );
        res.writeHead(200, { "Content-Type": types[asset[2]] ?? "application/octet-stream" });
        res.end(file);
        return;
      }
    }
    if (req.headers.authorization !== `Bearer ${token}`)
      return send(res, 401, { error: "Open the latest setup link from the terminal." });
    if (req.method === "GET" && path === "/api/models") {
      try {
        catalog ??= openRouterModels();
        return send(res, 200, await catalog);
      } catch {
        catalog = undefined;
        return send(res, 503, { error: "The OpenRouter catalog is unavailable." });
      }
    }
    if (req.method === "GET" && path === "/api/setup") {
      return send(res, 200, {
        defaultModel: DEFAULT_PI_MODEL,
        hasKey: Boolean(io.env.OPENROUTER_API_KEY?.trim()),
        saved: savedGames(io.cwd),
        active: active ? { id: active.id, url: active.url } : null,
      });
    }
    if (req.method !== "POST" || req.headers.origin !== origin)
      return send(res, 403, { error: "Forbidden" });
    const fields = await body(req);
    if (path === "/api/start") return send(res, 200, { url: await start(fields) });
    if (path === "/api/stop" && active && active.id === fields.id) {
      await stopActive("saved from browser");
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: "No matching game." });
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      send(res, 400, {
        error: error instanceof UsageError ? error.message : "Unable to process these settings.",
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });
  const link = `${origin}/setup#token=${token}`;
  io.out(
    `\n  Container · Open this private link to set up a game\n\n    ${link}\n\n  Press Ctrl-C to stop.\n`,
  );
  if (options.open) openBrowser(link);
  const reason = await deps.stopSignal;
  closing = true;
  server.close();
  server.closeAllConnections();
  await stopActive(reason);
  return 0;
}
