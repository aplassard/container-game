// Runtime shape checks for untrusted turn choices. Choices arrive as JSON from agents and the
// browser, so nothing about them is trusted: `parseTurnChoice` either returns a well-formed,
// normalized TurnChoice or a reason naming the offending field. It expects plain data (see
// `snapshot` in untrusted.ts) and never throws on it. Untrusted fragments in a reason are always
// quoted through `describe`, so reasons stay short.
//
// Shape only: whether the move is legal in the current state is the actions' business.

import { emptyCounts, emptyFactoryLots, emptyHarborLots } from "./counts.js";
import {
  COLORS,
  MAX_FACTORIES,
  MAX_WAREHOUSES,
  STORAGE_PER_FACTORY,
  STORAGE_PER_WAREHOUSE,
} from "./rules.js";
import type {
  AnchorPurchase,
  BankLotIndex,
  BankPlacementChoice,
  CallBankChoice,
  Color,
  ColorCounts,
  DeliveryBidChoice,
  FactoryLots,
  HarborLots,
  ReturnPlacementChoice,
  RoundCloseChoice,
  RunoffBidChoice,
  SailChoice,
  SeizedContainer,
  SeizureChoice,
  SellerChoice,
  TileContainers,
  TurnChoice,
} from "./types.js";
import { describe } from "./untrusted.js";

/**
 * No count, id or loan number in a well-formed choice is anywhere near this; larger values are
 * shape errors, so the rules never see absurd numbers.
 */
export const MAX_CHOICE_NUMBER = 1000;

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

class ShapeError extends Error {}

function fail(path: string, problem: string): never {
  throw new ShapeError(`${path} ${problem}`);
}

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object with only the `allowed` keys, all of `required` present. */
function fields(value: unknown, path: string, allowed: readonly string[]): Fields {
  if (!isFields(value)) fail(path, "must be an object");
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      fail(path, `has an unexpected field ${describe(key)} (allowed: ${allowed.join(", ")})`);
    }
  }
  return value;
}

function required(obj: Fields, key: string, path: string): unknown {
  if (!Object.hasOwn(obj, key) || obj[key] === undefined) fail(`${path}.${key}`, "is missing");
  return obj[key];
}

function count(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail(path, `must be a whole number, got ${describe(value)}`);
  }
  if (value < 0) fail(path, `must not be negative, got ${value}`);
  if (value > MAX_CHOICE_NUMBER) fail(path, `is too large (${value})`);
  // -0 is an integer; store it as 0 so that states survive a JSON round trip exactly.
  return value === 0 ? 0 : value;
}

function color(value: unknown, path: string): Color {
  if (typeof value !== "string" || !(COLORS as readonly string[]).includes(value)) {
    fail(path, `must be one of ${COLORS.join(", ")}, got ${describe(value)}`);
  }
  return value as Color;
}

/** A colour multiset; omitted colours count 0. */
function colorCounts(value: unknown, path: string): ColorCounts {
  const obj = fields(value, path, COLORS);
  const counts = emptyCounts();
  for (const c of COLORS) {
    if (Object.hasOwn(obj, c)) counts[c] = count(obj[c], `${path}.${c}`);
  }
  return counts;
}

function lots(value: unknown, path: string, length: number): ColorCounts[] {
  if (!Array.isArray(value)) fail(path, `must be an array of ${length} lots`);
  if (value.length !== length) fail(path, `must have exactly ${length} lots, got ${value.length}`);
  return Array.from({ length }, (_, i) => {
    if (!Object.hasOwn(value, i)) fail(path, `has a hole at index ${i}`);
    return colorCounts(value[i], `${path}[${i}]`);
  });
}

function factoryLots(value: unknown, path: string): FactoryLots {
  return lots(value, path, 4) as FactoryLots;
}

function harborLots(value: unknown, path: string): HarborLots {
  return lots(value, path, 5) as HarborLots;
}

function playerId(value: unknown, path: string): number {
  return count(value, path);
}

/**
 * The optional `loans` count of a choice that pays (R-AUC-6, R-RULE-23). `loans` is allowed only
 * on choices that make a payment (see WithLoans): every other parser lists no such field, so it is
 * an unexpected field there. `{ loans }` when above 0, else nothing, so `loans: 0` and an omitted
 * field normalize to the same choice.
 */
function loansField(obj: Fields, path: string): { loans?: number } {
  if (!Object.hasOwn(obj, "loans")) return {};
  const loans = count(obj.loans, `${path}.loans`);
  return loans > 0 ? { loans } : {};
}

/** A free-action loan count: at least 1. */
function loanCount(obj: Fields): number {
  const n = count(required(obj, "count", "choice"), "choice.count");
  if (n < 1) fail("choice.count", "must be at least 1");
  return n;
}

const BUILD_FIELDS = ["kind", "building", "color", "loans"];

function parseBuild(obj: Fields): TurnChoice {
  fields(obj, "choice", BUILD_FIELDS);
  const loans = loansField(obj, "choice");
  const building = required(obj, "building", "choice");
  if (building === "factory") {
    return {
      kind: "build",
      building,
      color: color(required(obj, "color", "choice"), "choice.color"),
      ...loans,
    };
  }
  if (building === "warehouse") {
    if (Object.hasOwn(obj, "color")) fail("choice.color", "is only for building a factory");
    return { kind: "build", building, ...loans };
  }
  return fail("choice.building", `must be "factory" or "warehouse", got ${describe(building)}`);
}

function parseProduce(obj: Fields): TurnChoice {
  fields(obj, "choice", ["kind", "colors", "factoryLots", "loans"]);
  const loans = loansField(obj, "choice");
  const raw = required(obj, "colors", "choice");
  if (!Array.isArray(raw)) fail("choice.colors", "must be an array of colours");
  if (raw.length > COLORS.length) fail("choice.colors", `has more than ${COLORS.length} entries`);
  const colors: Color[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) fail("choice.colors", `has a hole at index ${i}`);
    colors.push(color(raw[i], `choice.colors[${i}]`));
  }
  const repeated = colors.find((c, i) => colors.indexOf(c) !== i);
  if (repeated) fail("choice.colors", `lists ${repeated} twice: each factory produces 1 container`);
  return {
    kind: "produce",
    // Order is irrelevant; normalize to the fixed colour order (R-PROTO-8).
    colors: COLORS.filter((c) => colors.includes(c)),
    factoryLots: factoryLots(required(obj, "factoryLots", "choice"), "choice.factoryLots"),
    ...loans,
  };
}

function parseFactoryPurchase(obj: Fields): TurnChoice {
  fields(obj, "choice", ["kind", "from", "bought", "harborLots", "loans"]);
  const loans = loansField(obj, "choice");
  return {
    kind: "factoryPurchase",
    from: playerId(required(obj, "from", "choice"), "choice.from"),
    bought: factoryLots(required(obj, "bought", "choice"), "choice.bought"),
    harborLots: harborLots(required(obj, "harborLots", "choice"), "choice.harborLots"),
    ...loans,
  };
}

function parseHarborPurchase(obj: Fields): TurnChoice {
  if (Object.hasOwn(obj, "load")) {
    fields(obj, "choice", ["kind", "load"]);
    return { kind: "harborPurchase", load: colorCounts(obj.load, "choice.load") };
  }
  fields(obj, "choice", ["kind", "bought", "loans"]);
  const loans = loansField(obj, "choice");
  return {
    kind: "harborPurchase",
    bought: harborLots(required(obj, "bought", "choice"), "choice.bought"),
    ...loans,
  };
}

function parseReprice(obj: Fields): TurnChoice {
  fields(obj, "choice", ["kind", "district", "lots"]);
  const district = required(obj, "district", "choice");
  const raw = required(obj, "lots", "choice");
  if (district === "factory") {
    return { kind: "reprice", district, lots: factoryLots(raw, "choice.lots") };
  }
  if (district === "harbor") {
    return { kind: "reprice", district, lots: harborLots(raw, "choice.lots") };
  }
  return fail("choice.district", `must be "factory" or "harbor", got ${describe(district)}`);
}

function parseSail(obj: Fields): SailChoice {
  const to = required(obj, "to", "choice");
  if (to === "ocean" || to === "island") {
    fields(obj, "choice", ["kind", "to"]);
    return { kind: "sail", to };
  }
  if (to === "bank") {
    fields(obj, "choice", ["kind", "to", "load"]);
    // An absent load loads nothing (pg. 11: "you may load").
    const load = Object.hasOwn(obj, "load") ? colorCounts(obj.load, "choice.load") : emptyCounts();
    return { kind: "sail", to, load };
  }
  if (isFields(to)) {
    fields(obj, "choice", ["kind", "to", "purchase"]);
    const harbor = playerId(
      required(fields(to, "choice.to", ["harbor"]), "harbor", "choice.to"),
      "choice.to.harbor",
    );
    if (!Object.hasOwn(obj, "purchase")) return { kind: "sail", to: { harbor } };
    return { kind: "sail", to: { harbor }, purchase: parseAnchorPurchase(obj.purchase) };
  }
  return fail(
    "choice.to",
    `must be "ocean", "island", "bank" or {"harbor": <player>}, got ${describe(to)}`,
  );
}

function parseAnchorPurchase(value: unknown): AnchorPurchase {
  const obj = fields(value, "choice.purchase", ["bought", "loans"]);
  const loans = loansField(obj, "choice.purchase");
  return {
    bought: harborLots(required(obj, "bought", "choice.purchase"), "choice.purchase.bought"),
    ...loans,
  };
}

function bankLot(value: unknown, path: string): BankLotIndex {
  if (value !== 0 && value !== 1 && value !== 2) {
    fail(path, `must be 0, 1 or 2 (Bank lot I, II or III), got ${describe(value)}`);
  }
  return value;
}

/**
 * Containers by district and lot; an omitted district holds none. The largest legal value is
 * both districts in full: depth 3 (containers > district > lot > count) and 1 + 2 + 9 * 6 = 57
 * values, so a whole Call Bank container bid or returnPlacement choice is at most depth 4 and about
 * 62 values, far inside the snapshot caps (untrusted.ts: depth 8, 2000 values).
 */
function tileContainers(value: unknown, path: string): TileContainers {
  const obj = fields(value, path, ["factory", "harbor"]);
  return {
    factory: Object.hasOwn(obj, "factory")
      ? factoryLots(obj.factory, `${path}.factory`)
      : emptyFactoryLots(),
    harbor: Object.hasOwn(obj, "harbor")
      ? harborLots(obj.harbor, `${path}.harbor`)
      : emptyHarborLots(),
  };
}

/**
 * `{ kind: "callBank", lotKind: "container", lot, cash, loans? }` (a cash bid on a Bank container
 * lot) or `{ kind: "callBank", lotKind: "cash", lot, containers: { factory?, harbor? } }` (a
 * container bid on a Bank cash lot, by origin district and lot), pg. 12-13.
 */
function parseCallBank(obj: Fields): CallBankChoice {
  const lotKind = required(obj, "lotKind", "choice");
  if (lotKind === "container") {
    fields(obj, "choice", ["kind", "lotKind", "lot", "cash", "loans"]);
    return {
      kind: "callBank",
      lotKind,
      lot: bankLot(required(obj, "lot", "choice"), "choice.lot"),
      cash: count(required(obj, "cash", "choice"), "choice.cash"),
      ...loansField(obj, "choice"),
    };
  }
  if (lotKind === "cash") {
    fields(obj, "choice", ["kind", "lotKind", "lot", "containers"]);
    return {
      kind: "callBank",
      lotKind,
      lot: bankLot(required(obj, "lot", "choice"), "choice.lot"),
      containers: tileContainers(required(obj, "containers", "choice"), "choice.containers"),
    };
  }
  return fail(
    "choice.lotKind",
    `must be "container" (bid cash for a container lot) or "cash" (bid containers for a cash lot), got ${describe(lotKind)}`,
  );
}

const PARSERS: Record<string, (obj: Fields) => TurnChoice> = {
  callBank: parseCallBank,
  build: parseBuild,
  produce: parseProduce,
  factoryPurchase: parseFactoryPurchase,
  harborPurchase: parseHarborPurchase,
  reprice: parseReprice,
  sail: parseSail,
  takeLoan: (obj) => {
    fields(obj, "choice", ["kind", "count"]);
    return { kind: "takeLoan", count: loanCount(obj) };
  },
  repayLoan: (obj) => {
    fields(obj, "choice", ["kind", "count"]);
    return { kind: "repayLoan", count: loanCount(obj) };
  },
  endTurn: (obj) => {
    fields(obj, "choice", ["kind"]);
    return { kind: "endTurn" };
  },
};

function parsed<T>(parse: () => T): Parsed<T> {
  try {
    return { ok: true, value: parse() };
  } catch (error) {
    if (error instanceof ShapeError) return { ok: false, reason: error.message };
    throw error;
  }
}

export function parseTurnChoice(raw: unknown): Parsed<TurnChoice> {
  return parsed(() => {
    if (!isFields(raw)) fail("choice", "must be an object");
    const kind = required(raw, "kind", "choice");
    const parser = typeof kind === "string" && Object.hasOwn(PARSERS, kind) ? PARSERS[kind] : null;
    if (!parser) throw new ShapeError(`unknown turn choice kind ${describe(kind)}`);
    return parser(raw);
  });
}

/**
 * No default seizes more containers than this (one per loan, R-RULE-12a). A legal seizure choice
 * is therefore at most depth 3 (choice > containers > container) and 1 + 2 + 2 * 3 + 1 + 2 = 12
 * values, far inside the snapshot caps (untrusted.ts: depth 8, 2000 values).
 */
const MAX_SEIZED = 2;

/**
 * No container bid is larger than the biggest factory plus harbor storage (pg. 5 C, F): 13. A
 * legal bankPlacement choice is therefore at most depth 2 (choice > paymentOrder) and
 * 1 + 1 + 1 + 13 = 16 values, far inside the snapshot caps (untrusted.ts: depth 8, 2000 values).
 */
const MAX_BID_CONTAINERS =
  MAX_FACTORIES * STORAGE_PER_FACTORY + MAX_WAREHOUSES * STORAGE_PER_WAREHOUSE;

/** A list of at most `max` entries, with no holes. */
function shortList(value: unknown, path: string, what: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(path, `must be an array of ${what}`);
  if (value.length > max) fail(path, `has more than ${max} entries`);
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) fail(path, `has a hole at index ${i}`);
  }
  return value;
}

/** `{ kind: "seizure", containers: [{ color, lot }], paymentOrder: [colour] }`; `lot` may be null. */
export function parseSeizureChoice(raw: unknown): Parsed<SeizureChoice> {
  return parsed(() => {
    const obj = fields(raw, "choice", ["kind", "containers", "paymentOrder"]);
    if (required(obj, "kind", "choice") !== "seizure") fail("choice.kind", 'must be "seizure"');
    const list = shortList(
      required(obj, "containers", "choice"),
      "choice.containers",
      "{color, lot}",
      MAX_SEIZED,
    );
    const containers = list.map((item, i): SeizedContainer => {
      const path = `choice.containers[${i}]`;
      const c = fields(item, path, ["color", "lot"]);
      const lot = Object.hasOwn(c, "lot") && c.lot !== null ? count(c.lot, `${path}.lot`) : null;
      return { color: color(required(c, "color", path), `${path}.color`), lot };
    });
    const order = shortList(
      required(obj, "paymentOrder", "choice"),
      "choice.paymentOrder",
      "colours",
      MAX_SEIZED,
    );
    const paymentOrder = order.map((c, i) => color(c, `choice.paymentOrder[${i}]`));
    return { kind: "seizure" as const, containers, paymentOrder };
  });
}

/** `{ kind: "returnPlacement", placement: { factory?, harbor? } }`. */
export function parseReturnPlacementChoice(raw: unknown): Parsed<ReturnPlacementChoice> {
  return parsed(() => {
    const obj = fields(raw, "choice", ["kind", "placement"]);
    if (required(obj, "kind", "choice") !== "returnPlacement") {
      fail("choice.kind", 'must be "returnPlacement"');
    }
    const placement = tileContainers(required(obj, "placement", "choice"), "choice.placement");
    return { kind: "returnPlacement" as const, placement };
  });
}

/** `{ kind: "bankPlacement", paymentOrder: [colour] }`. */
export function parseBankPlacementChoice(raw: unknown): Parsed<BankPlacementChoice> {
  return parsed(() => {
    const obj = fields(raw, "choice", ["kind", "paymentOrder"]);
    if (required(obj, "kind", "choice") !== "bankPlacement") {
      fail("choice.kind", 'must be "bankPlacement"');
    }
    const order = shortList(
      required(obj, "paymentOrder", "choice"),
      "choice.paymentOrder",
      "colours",
      MAX_BID_CONTAINERS,
    );
    const paymentOrder = order.map((c, i) => color(c, `choice.paymentOrder[${i}]`));
    return { kind: "bankPlacement" as const, paymentOrder };
  });
}

/**
 * The largest sealed delivery amount that is well-formed. A bid is limited by the bidder's cash
 * (a rules check), not by MAX_CHOICE_NUMBER: cash in hand can exceed $1000 late in a game, since
 * every accepted delivery adds a subsidy (pg. 16). This bound only keeps the arithmetic on
 * amounts exact.
 */
export const MAX_BID_AMOUNT = 1_000_000_000;

/** A whole-dollar sealed amount >= 0 (pg. 15-16, R-RULE-5a/5h; bluff cards omitted, R-RULE-16). */
function bidAmount(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail(path, `must be a whole number of dollars, got ${describe(value)}`);
  }
  if (value < 0) fail(path, `must not be negative, got ${value}`);
  if (value > MAX_BID_AMOUNT) fail(path, `is too large (${value})`);
  return value === 0 ? 0 : value;
}

/** `{ kind: "deliveryBid" | "runoffBid", amount, loans? }` (R-AUC-1, R-AUC-6). */
function parseSealed<K extends "deliveryBid" | "runoffBid">(
  raw: unknown,
  kind: K,
): { kind: K; amount: number; loans?: number } {
  const obj = fields(raw, "choice", ["kind", "amount", "loans"]);
  if (required(obj, "kind", "choice") !== kind) fail("choice.kind", `must be "${kind}"`);
  const amount = bidAmount(required(obj, "amount", "choice"), "choice.amount");
  return { kind, amount, ...loansField(obj, "choice") };
}

export function parseDeliveryBidChoice(raw: unknown): Parsed<DeliveryBidChoice> {
  return parsed(() => parseSealed(raw, "deliveryBid"));
}

export function parseRunoffBidChoice(raw: unknown): Parsed<RunoffBidChoice> {
  return parsed(() => parseSealed(raw, "runoffBid"));
}

/** `{ kind: "roundClose" }`: the fixed close of a sealed round (R-AUC-7). */
export function parseRoundCloseChoice(raw: unknown): Parsed<RoundCloseChoice> {
  return parsed((): RoundCloseChoice => {
    const obj = fields(raw, "choice", ["kind"]);
    if (required(obj, "kind", "choice") !== "roundClose")
      fail("choice.kind", 'must be "roundClose"');
    return { kind: "roundClose" };
  });
}

/**
 * `{ kind: "seller", action: "accept", winner?, loans? }` or
 * `{ kind: "seller", action: "buyout", loans? }` (pg. 15-16, R-RULE-5d). Loans may ride on either
 * action (R-AUC-6): a loan may be requested at any time, even during delivery auctions (pg. 16).
 */
export function parseSellerChoice(raw: unknown): Parsed<SellerChoice> {
  return parsed((): SellerChoice => {
    if (!isFields(raw)) fail("choice", "must be an object");
    if (required(raw, "kind", "choice") !== "seller") fail("choice.kind", 'must be "seller"');
    const action = required(raw, "action", "choice");
    if (action === "accept") {
      const obj = fields(raw, "choice", ["kind", "action", "winner", "loans"]);
      const loans = loansField(obj, "choice");
      if (!Object.hasOwn(obj, "winner")) return { kind: "seller", action, ...loans };
      return { kind: "seller", action, winner: playerId(obj.winner, "choice.winner"), ...loans };
    }
    if (action === "buyout") {
      const obj = fields(raw, "choice", ["kind", "action", "loans"]);
      return { kind: "seller", action, ...loansField(obj, "choice") };
    }
    return fail(
      "choice.action",
      `must be "accept" (take the winning bid and the subsidy) or "buyout" (pay the winning bid to the Bank and keep the containers), got ${describe(action)}`,
    );
  });
}
