// The one module that touches Pi Durable (experimental API, pinned at 1.5.2): the harness on the
// agent's own SQLite file, the model provider (OpenRouter or the scripted faux model), the
// replay-safe `choose` tool, and one durable conversation per decision.
//
// Bounded context: every decision gets a FRESH conversation (created with the decision's id in the
// same commit as the decision -> conversation mapping), so the model sees only the system section,
// one user message and at most a few tool rounds, however long the game runs. Continuity comes
// from the per-decision message itself (full public view + recent events), not from a growing
// transcript. Storage grows by one small conversation per decision; the mapping keeps the newest
// entries only.
//
// Exactly-once from the agent side: the first input of a decision carries
// `requestId = String(decisionId)` (retries `${id}#n`), so a restarted process that submits again
// finds the existing submission; the `choose` tool is `replay: "safe"` because the server dedupes
// by decision id, and a rerun first re-reads the state.

import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import {
  type AssistantMessage,
  createModels,
  createProvider,
  envApiKeyAuth,
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Message,
  type Models,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  type Conversation,
  type ConversationId,
  configure,
  createRegistry,
  defineDoc,
  defineExtension,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  section,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, opt, str, unknown } from "@earendil-works/pi-schema";
import type { Logger } from "./log.js";
import type { ReasoningLevel } from "./reasoning.js";

export const OPENROUTER_PROVIDER = "openrouter";
/** A non-OpenRouter OpenAI-compatible endpoint (only with --allow-custom-base-url, e.g. a mock). */
export const CUSTOM_PROVIDER = "custom-endpoint";
export const OPENROUTER_HOST = "openrouter.ai";
export const FAUX_PROVIDER = "container-faux";

/** USD per million tokens, from OpenRouter's public model list (used for the cost estimate). */
export interface ModelPrices {
  input: number;
  output: number;
  cacheRead: number;
}

export type ModelConfig =
  | {
      kind: "openrouter";
      modelId: string;
      /**
       * The OpenRouter API, or (only when the config allowed it explicitly) another
       * OpenAI-compatible endpoint. OPENROUTER_API_KEY is only ever sent to the OpenRouter host;
       * another endpoint gets CONTAINER_AGENT_CUSTOM_API_KEY, and none of OpenRouter's own
       * request fields.
       */
      baseUrl: string;
      /**
       * OpenRouter's reasoning effort (`off`: none). Only `off` on another endpoint, which gets
       * none of OpenRouter's request fields (the config refuses anything else there).
       */
      reasoning: ReasoningLevel;
      /** The output limit, reasoning tokens included. */
      maxTokens: number;
      prices: ModelPrices;
      requestTimeoutMs: number;
    }
  | { kind: "faux"; respond: FauxResponder };

/** What the faux model sees: the decision prompt and the tool results since. */
export interface FauxTurn {
  prompt: string;
  /** Text of the tool results after the last user message (empty on the first turn). */
  toolResults: { text: string; isError: boolean }[];
  /** Aborted when the harness stops the request (abort or close). */
  signal: AbortSignal | undefined;
}

export type FauxReply =
  | { kind: "choose"; option: string; params?: Record<string, unknown> }
  | { kind: "text"; text: string }
  | { kind: "raw"; message: AssistantMessage };

export type FauxResponder = (turn: FauxTurn) => FauxReply | Promise<FauxReply>;

export interface ChooseResult {
  text: string;
  /** End the run: the decision is settled (accepted, already resolved, or gone). */
  terminate: boolean;
}

/** Called by the `choose` tool. Must be idempotent: it may rerun after a crash. */
export type ChooseHandler = (
  decisionId: number,
  option: unknown,
  params: unknown,
  signal: AbortSignal,
) => Promise<ChooseResult>;

export interface BrainOptions {
  dbPath: string;
  model: ModelConfig;
  log: Logger;
  onChoose: ChooseHandler;
  /** The system section, rendered before each request (the scoring card is known after start). */
  system: () => string;
  /** Tool rounds per run (a wrong option costs one). */
  maxTurns: number;
}

export type RunOutcome =
  | { status: "done" }
  | { status: "unanswered"; reason: string }
  | { status: "timeout" };

export interface UsageTotals {
  input: number;
  /** Output tokens, reasoning tokens included (OpenRouter's `completion_tokens`). */
  output: number;
  /** The part of `output` that was reasoning, as the provider reported it. */
  reasoning: number;
  cacheRead: number;
  cost: number;
}

type DecisionMap = {
  /** decision id -> conversation id, newest last. */
  entries: { decision: number; conversation: ConversationId }[];
};

const DecisionMapDoc = defineDoc<DecisionMap>({
  kind: "container.decisions",
  version: 1,
  scope: "session",
  initial: () => ({ entries: [] }),
  checkpointWhen: () => true,
});

const DecisionOfDoc = defineDoc<{ decision: number }>({
  kind: "container.decision",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ decision: -1 }),
  checkpointWhen: () => true,
});

const MAP_LIMIT = 64;

function textOf(message: Message): string {
  const content = message.content;
  if (typeof content === "string") return content;
  return content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

function fauxModels(respond: FauxResponder): { models: Models; modelId: string } {
  const faux = fauxProvider({
    provider: FAUX_PROVIDER,
    models: [{ id: "scripted", reasoning: false }],
  });
  const factory: FauxResponseFactory = async (context, streamOptions) => {
    faux.appendResponses([factory]); // an endless queue
    const messages = context.messages;
    let lastUser = -1;
    messages.forEach((m, i) => {
      if (m.role === "user") lastUser = i;
    });
    const prompt = lastUser >= 0 ? textOf(messages[lastUser] as Message) : "";
    const toolResults = messages
      .slice(lastUser + 1)
      .filter((m) => m.role === "toolResult")
      .map((m) => ({ text: textOf(m), isError: m.role === "toolResult" && m.isError }));
    const reply = await respond({ prompt, toolResults, signal: streamOptions?.signal });
    if (reply.kind === "raw") return reply.message;
    if (reply.kind === "text") return fauxAssistantMessage([fauxText(reply.text)]);
    const args: Record<string, unknown> = { option: reply.option };
    if (reply.params && Object.keys(reply.params).length > 0) args.params = reply.params;
    return fauxAssistantMessage([fauxToolCall("choose", args as never)], { stopReason: "toolUse" });
  };
  faux.setResponses([factory]);
  const models = createModels();
  models.setProvider(faux.provider);
  return { models, modelId: "scripted" };
}

/** Whether `baseUrl` is the OpenRouter API (https, host openrouter.ai). */
export function isOpenRouter(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" && url.hostname === OPENROUTER_HOST;
  } catch {
    return false;
  }
}

function remoteModels(config: Extract<ModelConfig, { kind: "openrouter" }>): {
  models: Models;
  provider: string;
} {
  const openRouter = isOpenRouter(config.baseUrl);
  if (!openRouter && config.reasoning !== "off") {
    // loadConfig refuses this; a direct caller gets the same answer rather than a silent "off".
    throw new Error("reasoning levels other than off are only supported on OpenRouter");
  }
  const id = openRouter ? OPENROUTER_PROVIDER : CUSTOM_PROVIDER;
  const provider = createProvider({
    id,
    name: openRouter ? "OpenRouter" : "Custom endpoint",
    baseUrl: config.baseUrl,
    auth: {
      apiKey: openRouter
        ? envApiKeyAuth("OpenRouter", ["OPENROUTER_API_KEY"])
        : envApiKeyAuth("Custom endpoint", ["CONTAINER_AGENT_CUSTOM_API_KEY"]),
    },
    models: [
      {
        id: config.modelId,
        name: config.modelId,
        api: "openai-completions",
        provider: id,
        baseUrl: config.baseUrl,
        reasoning: false,
        input: ["text"],
        cost: {
          input: config.prices.input,
          output: config.prices.output,
          cacheRead: config.prices.cacheRead,
          cacheWrite: 0,
        },
        contextWindow: 1_048_576,
        // pi-ai sends this as the request's output limit (max_completion_tokens).
        maxTokens: config.maxTokens,
      },
    ],
    api: openAICompletionsApi(),
  });
  const models = createModels();
  models.setProvider(provider);
  return { models, provider: id };
}

/**
 * The request body as sent: pi-ai's, plus the one tool forced (standard OpenAI fields) and, on
 * OpenRouter only, the reasoning setting. `off` is `reasoning: { enabled: false }`: the default
 * model reasons unless told not to, which cost 0.4-1.3k hidden tokens and seconds per answer.
 * Another level is `reasoning: { effort }`. The output limit is pi-ai's (the model's maxTokens).
 *
 * The level goes in here rather than through pi-ai's own thinking levels (a model with
 * `reasoning: true`) so that `off` sends exactly what it always did: pi-ai changes other fields for
 * a reasoning model. Its response parsing does not depend on that flag: reasoning deltas become
 * thinking blocks, the tool call is parsed as usual, and `completion_tokens` (reasoning included)
 * is what is counted and priced.
 *
 * The one exception to the forced tool: an Anthropic model with reasoning on. Anthropic models
 * turn extended thinking off, without a word, when a tool is forced or any tool is required, so
 * the level would do nothing. They get `tool_choice: "auto"` and choose the tool themselves; a
 * reply without the tool is retried with a note, like any reply that makes no move.
 */
export function providerPayload(
  payload: unknown,
  provider: string,
  reasoning: ReasoningLevel,
): Record<string, unknown> | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const body = payload as Record<string, unknown>;
  const openRouter = provider === OPENROUTER_PROVIDER;
  const thinksOnlyUnforced =
    openRouter &&
    reasoning !== "off" &&
    typeof body.model === "string" &&
    body.model.startsWith("anthropic/");
  return {
    ...body,
    ...(openRouter
      ? { reasoning: reasoning === "off" ? { enabled: false } : { effort: reasoning } }
      : {}),
    tool_choice: thinksOnlyUnforced ? "auto" : { type: "function", function: { name: "choose" } },
    parallel_tool_calls: false,
  };
}

export class Brain {
  private constructor(
    private readonly harness: Harness,
    private readonly model: { provider: string; modelId: string },
    private readonly options: BrainOptions,
  ) {}

  static async open(options: BrainOptions): Promise<Brain> {
    const { log } = options;
    let models: Models;
    let model: { provider: string; modelId: string };
    if (options.model.kind === "faux") {
      const faux = fauxModels(options.model.respond);
      models = faux.models;
      model = { provider: FAUX_PROVIDER, modelId: faux.modelId };
    } else {
      const remote = remoteModels(options.model);
      models = remote.models;
      model = { provider: remote.provider, modelId: options.model.modelId };
    }
    const requestTimeoutMs =
      options.model.kind === "openrouter" ? options.model.requestTimeoutMs : 30_000;

    const choose = defineTool({
      name: "choose",
      description:
        "Make your move: pick one option id from the Options list of the current decision. params is optional and only changes the option's defaults.",
      parameters: obj({ option: str(), params: opt(unknown()) }),
      // Safe to rerun after a crash: the server dedupes by decision id, and the handler re-reads
      // the state first.
      replay: "safe",
      execute: async (args, api, context) => {
        const mapped = await api.snapshot(DecisionOfDoc, api.conversationId, context);
        const decision = mapped?.decision ?? -1;
        // The task's own signal: an aborted run or a closing harness stops the HTTP retries.
        const signal = context.abortSignal ?? new AbortController().signal;
        const result = await options.onChoose(decision, args.option, args.params, signal);
        return {
          output: [{ type: "text", text: result.text }],
          ...(result.terminate ? { control: { terminate: true } } : {}),
        };
      },
    });

    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "container",
        sections: [section("rules", () => options.system(), { tag: false })],
        tools: [choose],
        hooks: [
          hook(GenerationTask, {
            beforeProviderRequest: (request) => {
              if (options.model.kind === "faux") return undefined;
              const payload = providerPayload(
                request.payload,
                model.provider,
                options.model.reasoning,
              );
              return payload === undefined ? undefined : { payload };
            },
          }),
        ],
      }),
    );

    const storage = await openNodeSqliteStorage(options.dbPath);
    const harness = await Harness.open(
      storage,
      {
        models,
        registry,
        identity: { attribution: null },
        settings: {
          afterFailedRun: "continue",
          retry: { maxRetries: 1, baseDelayMs: 500 },
          stream: { timeoutMs: requestTimeoutMs, maxRetries: 0 },
          compaction: { enabled: false },
          contextRetentionMs: 0,
          documentRetentionMs: 60_000,
          restartLimit: 3,
        },
        onReport: (report) =>
          log.warn("durable report", {
            kind: report.kind,
            reason: "reason" in report ? report.reason : undefined,
          }),
      },
      BACKGROUND_CONTEXT,
    );
    return new Brain(harness, model, options);
  }

  /** Starts the task scheduler: resumes whatever a previous process left running. */
  resume(): void {
    this.harness.resume();
  }

  /** The decision's conversation, created (and mapped) on first use, found again after a restart. */
  async conversationFor(decisionId: number): Promise<Conversation> {
    const id = await this.harness.commit(async (tx) => {
      const map = await tx.doc(DecisionMapDoc);
      const found = map.entries.find((e) => e.decision === decisionId);
      if (found) return found.conversation;
      const record = await tx.createConversation({ ownership: { kind: "ownerless" } });
      await configure(tx, record.id, {
        model: this.model,
        thinkingLevel: "off",
        maxTurns: this.options.maxTurns,
      });
      (await tx.doc(DecisionOfDoc, record.id)).decision = decisionId;
      map.entries.push({ decision: decisionId, conversation: record.id });
      if (map.entries.length > MAP_LIMIT) map.entries.splice(0, map.entries.length - MAP_LIMIT);
      return record.id;
    }, BACKGROUND_CONTEXT);
    const conversation = await this.harness.conversation(id, BACKGROUND_CONTEXT);
    if (!conversation) throw new Error(`conversation for decision ${decisionId} is missing`);
    return conversation;
  }

  /** Mapped decisions (newest last), to sweep stale runs after a restart. */
  async mappedDecisions(): Promise<number[]> {
    const map = await this.harness.snapshot(DecisionMapDoc, BACKGROUND_CONTEXT);
    return (map?.entries ?? []).map((e) => e.decision);
  }

  /**
   * Hands `content` to the model for `decisionId` (attempt n > 1 is a retry with a note) and waits
   * until the run settles, `timeoutMs` passes ("timeout"), or `signal` aborts (throws). Idempotent per
   * (decision, attempt): resubmitting finds the existing submission.
   */
  async ask(
    decisionId: number,
    attempt: number,
    content: string,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<RunOutcome> {
    const conversation = await this.conversationFor(decisionId);
    const requestId = attempt === 1 ? String(decisionId) : `${decisionId}#${attempt}`;
    const submission = await conversation.submit(
      { type: "input", content, requestId },
      BACKGROUND_CONTEXT,
    );
    const timer = AbortSignal.timeout(Math.max(1, Math.round(timeoutMs)));
    const waitSignal = AbortSignal.any([signal, timer]);
    try {
      const settled = await submission.wait(withAbortSignal(waitSignal, BACKGROUND_CONTEXT));
      if (settled.status === "done") return { status: "done" };
      return {
        status: "unanswered",
        reason: settled.status === "unanswered" ? settled.reason : "unknown",
      };
    } catch (error) {
      if (timer.aborted && !signal.aborted) return { status: "timeout" };
      throw error;
    }
  }

  /** Stops any run for `decisionId` (a stale or overdue decision). */
  async abortDecision(decisionId: number): Promise<void> {
    const map = await this.harness.snapshot(DecisionMapDoc, BACKGROUND_CONTEXT);
    const entry = map?.entries.find((e) => e.decision === decisionId);
    if (!entry) return;
    const conversation = await this.harness.conversation(entry.conversation, BACKGROUND_CONTEXT);
    await conversation?.abort(BACKGROUND_CONTEXT);
  }

  async usage(): Promise<UsageTotals> {
    const usage = await this.harness.usage(BACKGROUND_CONTEXT);
    const totals: UsageTotals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cost: 0 };
    for (const u of Object.values(usage.models)) {
      totals.input += u.input;
      totals.output += u.output;
      totals.reasoning += u.reasoning ?? 0;
      totals.cacheRead += u.cacheRead;
      totals.cost += u.cost.total;
    }
    return totals;
  }

  async close(): Promise<void> {
    await this.harness.close(BACKGROUND_CONTEXT);
  }

  /** Settles when the harness has closed: "failed" after a storage error (the process should exit 1). */
  ended(): Promise<"failed" | "closed"> {
    return this.harness.closed.then((end) => (end.kind === "failed" ? "failed" : "closed"));
  }
}

export type { Context };
