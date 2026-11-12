import { describe, expect, it } from "vitest";
import { createGame, resolve, UNAVAILABLE_MOVES, validate } from "../src/index.js";
import {
  counts,
  deepFreeze,
  expectRejected,
  factory,
  fixture,
  harbor,
  openId,
  player,
  structuredCloneJson,
} from "./fixtures.js";

describe("validate: decisions", () => {
  it("rejects unknown and malformed decision ids", () => {
    const state = fixture();
    expectRejected(state, { kind: "endTurn" }, "decision 1 is not open", 1);
    for (const id of [-1, 0.5, "0", null, {}, Number.NaN, 2 ** 53]) {
      expectRejected(
        state,
        { kind: "endTurn" },
        "decision id must be a non-negative whole number",
        id,
      );
    }
    expect(validate(state, undefined, { kind: "endTurn" })).toEqual({
      ok: false,
      reason: "decision id must be a non-negative whole number, got undefined",
    });
  });

  it("rejects decision kinds this engine version never opens", () => {
    const state = fixture();
    state.openDecisions = [{ id: 0, kind: "deliveryBid", player: 1 }];
    expectRejected(
      state,
      { kind: "deliveryBid", amount: 0 },
      "deliveryBid decisions are not available",
    );
  });

  it("rejects a choice of another decision kind", () => {
    const state = fixture();
    expectRejected(
      state,
      { kind: "deliveryBid", amount: 3 },
      "resolves a deliveryBid decision, but decision 0 is a turn decision",
    );
    expectRejected(
      state,
      { kind: "seller", action: "accept" },
      "resolves a sellerDecision decision",
    );
    expectRejected(
      state,
      { kind: "bankPlacement", paymentOrder: [] },
      "resolves a bankPlacement decision",
    );
  });
});

describe("the scope gate", () => {
  it("has one entry per unavailable move", () => {
    expect(UNAVAILABLE_MOVES).toHaveLength(5);
  });

  it("rejects Call Bank, loans and sailing to Container Island as not available", () => {
    const state = fixture();
    expectRejected(
      state,
      { kind: "callBank", lotKind: "container", lot: 0, cash: 1 },
      "Call Bank is not available",
    );
    expectRejected(state, { kind: "takeLoan", count: 1 }, "taking a loan is not available");
    expectRejected(state, { kind: "repayLoan", count: 1 }, "repaying a loan is not available");
    player(state, 0).ship.location = "ocean";
    expectRejected(
      state,
      { kind: "sail", to: "island" },
      "Container Island (delivery auctions) is not available",
    );
  });

  it("rejects loans riding along with a move, and accepts loans: 0", () => {
    const state = fixture();
    expectRejected(
      state,
      { kind: "build", building: "warehouse", loans: 1 },
      "taking loans with a move is not available",
    );
    expectRejected(
      state,
      { kind: "sail", to: { harbor: 1 }, purchase: { bought: harbor(), loans: 2 } },
      "taking loans with a move is not available",
    );
    expect(validate(state, 0, { kind: "build", building: "warehouse", loans: 0 })).toEqual({
      ok: true,
    });
    expectRejected(
      state,
      { kind: "build", building: "warehouse", loans: -1 },
      "must not be negative",
    );
    expectRejected(state, { kind: "build", building: "warehouse", loans: 0.5 }, "whole number");
  });
});

describe("validate: choice shapes", () => {
  const state = fixture();
  const cases: [string, unknown, string][] = [
    ["a non-object", "endTurn", "must be an object"],
    ["an array", [], "must be an object"],
    ["null", null, "must be an object"],
    ["no kind", {}, "choice.kind is missing"],
    ["an unknown kind", { kind: "teleport" }, 'unknown turn choice kind "teleport"'],
    ["a numeric kind", { kind: 3 }, "unknown turn choice kind 3"],
    ["an inherited kind", { kind: "toString" }, "unknown turn choice kind"],
    ["an extra field", { kind: "endTurn", reasoning: "x" }, 'unexpected field "reasoning"'],
    [
      "an unknown colour",
      { kind: "build", building: "factory", color: "purple" },
      "choice.color must be one of",
    ],
    ["a missing colour", { kind: "build", building: "factory" }, "choice.color is missing"],
    [
      "a colour on a warehouse",
      { kind: "build", building: "warehouse", color: "red" },
      "only for building a factory",
    ],
    ["an unknown building", { kind: "build", building: "castle" }, "choice.building must be"],
    [
      "colors not an array",
      { kind: "produce", colors: "red", factoryLots: factory() },
      "choice.colors must be an array",
    ],
    [
      "a repeated colour",
      { kind: "produce", colors: ["red", "red"], factoryLots: factory() },
      "lists red twice",
    ],
    [
      "too few lots",
      { kind: "produce", colors: [], factoryLots: [counts(), counts()] },
      "exactly 4 lots, got 2",
    ],
    [
      "too many lots",
      { kind: "reprice", district: "harbor", lots: [...harbor(), counts()] },
      "exactly 5 lots, got 6",
    ],
    [
      "a negative count",
      { kind: "reprice", district: "factory", lots: factory({ 0: { red: -1 } }) },
      "must not be negative",
    ],
    [
      "a fractional count",
      { kind: "reprice", district: "factory", lots: factory({ 0: { red: 0.5 } }) },
      "whole number",
    ],
    [
      "a huge count",
      { kind: "reprice", district: "factory", lots: factory({ 0: { red: 1e12 } }) },
      "too large",
    ],
    [
      "an infinite count",
      { kind: "reprice", district: "factory", lots: factory({ 0: { red: Infinity } }) },
      "whole number",
    ],
    [
      "a string count",
      {
        kind: "reprice",
        district: "factory",
        lots: factory({ 0: { red: "1" as unknown as number } }),
      },
      "whole number",
    ],
    [
      "an unknown colour key",
      { kind: "reprice", district: "factory", lots: [{ purple: 1 }, {}, {}, {}] },
      'unexpected field "purple"',
    ],
    [
      "a lot that is not an object",
      { kind: "reprice", district: "factory", lots: [1, {}, {}, {}] },
      "lots[0] must be an object",
    ],
    [
      "an unknown district",
      { kind: "reprice", district: "ship", lots: factory() },
      "choice.district must be",
    ],
    ["an unknown destination", { kind: "sail", to: "moon" }, "choice.to must be"],
    [
      "a harbor with a bad id",
      { kind: "sail", to: { harbor: "1" } },
      "choice.to.harbor must be a whole number",
    ],
    [
      "a harbor with an extra field",
      { kind: "sail", to: { harbor: 1, x: 1 } },
      'unexpected field "x"',
    ],
    [
      "a Bank sail with a malformed load",
      { kind: "sail", to: "bank", load: [] },
      "choice.load must be an object",
    ],
    [
      "a purchase on an ocean sail",
      { kind: "sail", to: "ocean", purchase: {} },
      'unexpected field "purchase"',
    ],
    [
      "a purchase without bought",
      { kind: "sail", to: { harbor: 1 }, purchase: {} },
      "choice.purchase.bought is missing",
    ],
    [
      "a purchase seller with a negative id",
      { kind: "factoryPurchase", from: -1, bought: factory(), harborLots: harbor() },
      "must not be negative",
    ],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name}`, () => {
      expectRejected(state, choice, reason);
    });
  }
});

describe("resolve", () => {
  it("never mutates its input (deep-frozen) and shares nothing with the caller's choice", () => {
    const state = deepFreeze(fixture());
    const choice = { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) };
    const result = resolve(state, 0, choice);
    choice.factoryLots[1].red = 99;
    expect(player(result.state, 0).factoryLots[1].red).toBe(2);
    const produced = result.events.find((e) => e.type === "produced");
    if (produced?.type !== "produced") throw new Error("no produced event");
    produced.factoryLots[1].red = 77;
    expect(player(result.state, 0).factoryLots[1].red).toBe(2);
  });

  it("is deterministic", () => {
    const state = fixture();
    const choice = { kind: "sail", to: { harbor: 2 } };
    expect(resolve(state, 0, choice)).toEqual(resolve(structuredCloneJson(state), 0, choice));
  });

  it("tags every event as public and records no choice in decisionResolved", () => {
    const { events } = resolve(fixture(), 0, { kind: "build", building: "warehouse" });
    for (const e of events) expect(e.visibility).toEqual({ to: "all" });
    expect(events[0]).toEqual({
      type: "decisionResolved",
      decisionId: 0,
      player: 0,
      visibility: { to: "all" },
    });
  });

  it("works from createGame", () => {
    const state = createGame({ players: 4, length: "short", seed: 3 });
    const next = resolve(state, openId(state), { kind: "endTurn" }).state;
    expect(next.turn.activePlayer).toBe((state.firstPlayer + 1) % 4);
  });
});
