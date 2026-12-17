// Local opponents need only the server's seat API. They never load Pi or open a model database.
import {
  type BotKind,
  botChoice,
  DEFAULT_ROLLOUTS,
  isBotKind,
  MAX_ROLLOUTS,
  Rng,
} from "@container/bots";
import type { Choice } from "@container/engine";
import { type ApiClient, createHttpApi, FatalApiError, withRetry } from "./api.js";
import { createLogger } from "./log.js";

const token = process.env.CONTAINER_PLAYER_TOKEN;
const serverUrl = process.env.CONTAINER_SERVER_URL;
const kind = process.argv[2];
const rollouts = Number(process.argv[3] ?? DEFAULT_ROLLOUTS);
const log = createLogger({
  name: process.env.CONTAINER_AGENT_NAME ?? "bot",
  level: "info",
  secrets: [token ?? ""],
});
const controller = new AbortController();
const { signal } = controller;
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());

async function play(api: ApiClient, strategy: BotKind): Promise<void> {
  log.info("bot started", { strategy, ...(strategy === "monte-carlo" ? { rollouts } : {}) });
  while (!signal.aborted) {
    const state = await withRetry(() => api.state(signal), { signal });
    if (state.phase === "finished") {
      log.info("game finished");
      return;
    }
    const decision = state.decisions[0];
    if (!decision) {
      // Always re-read state after a poll, including after a server restart.
      await withRetry(() => api.events(state.seq, 25000, signal), { signal });
      continue;
    }
    // Replays start with the same random stream, independent of the secret deal seed.
    const rng = new Rng(state.you * 104729 + decision.id);
    // The launcher and server run on the same host. Leave time to submit,
    // including when we join a sealed round already close to its deadline.
    const remaining =
      decision.deadline === null ? Infinity : Date.parse(decision.deadline) - Date.now();
    const until = performance.now() + Math.min(500, remaining - 150);
    const choice = botChoice(state.view, decision, rng, strategy, {
      rollouts,
      stop: () => performance.now() >= until,
    });
    const submit = (move: Choice) =>
      withRetry(() => api.submit(decision.id, move, signal), { signal });
    let result = await submit(choice);
    if (result.status === "rejected") {
      log.warn("move rejected, submitting default", { decision: decision.id });
      result = await submit(
        decision.kind === "turn" ? { kind: "endTurn" } : decision.moves.default,
      );
    }
    if (result.status === "not_owner" || result.status === "rejected") {
      throw new FatalApiError(
        result.status === "not_owner" ? 403 : 422,
        "server refused bot decision",
      );
    }
    log.info("decision done", {
      decision: decision.id,
      kind: decision.kind,
      status: result.status,
    });
  }
}

if (!token || !serverUrl || !isBotKind(kind)) {
  log.error("expected server URL, seat token and bot strategy");
  process.exitCode = 2;
} else if (!Number.isInteger(rollouts) || rollouts < 1 || rollouts > MAX_ROLLOUTS) {
  log.error("invalid rollout count");
  process.exitCode = 2;
} else {
  try {
    await play(createHttpApi({ baseUrl: serverUrl, token }), kind);
  } catch (error) {
    if (!signal.aborted) {
      log.error("bot failed", { error });
      process.exitCode = error instanceof FatalApiError ? 2 : 1;
    }
  }
}
