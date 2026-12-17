// The options layer: from a player's view and one of its open decisions, a compact menu of concrete
// candidate moves, each of which expands into a complete, legal engine choice. A small model picks
// an option id (and optionally a few simple parameters such as a price or an amount); it never
// writes lot arrangements, loan counts or payment orders itself.
//
// Grammar (option ids; `P<n>` names seat n, colours are red/yellow/green/blue/white):
//   turn:   end | loan | repay | factory-<color> | warehouse | produce[-<c1>+<c2>...]
//           | buy-P<n>[-<color>] | harbor-buy[-<color>] | reprice-factory | reprice-harbor
//           | sail-ocean | sail-P<n> | sail-P<n>-buy | sail-bank | load-bank | deliver
//           | bank-goods-<I|II|III> | bank-cash-<I|II|III>
//   deliveryBid / runoffBid:  bid (params amount)
//   sellerDecision:           accept[-P<n>] | buyout
//   returnPlacement:          keep | place
//   bankPlacement:            default
//   seizure:                  default | seize-<k>
// Parameters (all optional; omitted ones take the stated default):
//   count     how many (loans, repayments, containers to buy or bid)
//   color     restrict a purchase to one colour
//   price     one sale price for every container of the district concerned
//   prices    sale price per colour, e.g. {"red": 3}
//   resale    harbor price for bought containers
//   amount    a bid in dollars; bid  the dollars of a Bank bid
// Loans needed to pay are always computed and attached automatically.

import {
  type BankLotIndex,
  type Choice,
  COLORS,
  type Color,
  type ColorCounts,
  emptyCounts,
  emptyFactoryLots,
  emptyHarborLots,
  FACTORY_LOT_PRICES,
  type FactoryLots,
  HARBOR_LOT_PRICES,
  type HarborLots,
  LOAN_AMOUNT,
  type LotOffer,
  loansNeededFor,
  type OwnDecision,
  type PlayerView,
  type PublicPlayer,
  type SellerOffer,
  sumCounts,
  type TileContainers,
  type TurnMoves,
} from "@container/engine";

export type Params = Readonly<Record<string, unknown>>;

export type Expansion = { ok: true; choice: Choice } | { ok: false; reason: string };

export interface MenuOption {
  id: string;
  /** One line for the prompt. */
  text: string;
  /** The parameters it accepts, for the prompt; empty if none. */
  params: string;
  expand(params: Params): Expansion;
}

export interface Menu {
  decisionId: number;
  kind: OwnDecision["kind"];
  options: MenuOption[];
  /** The decision's timeout default, as the server would apply it. */
  fallback: Choice;
}

export const LOT_NAMES = ["I", "II", "III"] as const;
const FACTORY_PRICES: readonly number[] = FACTORY_LOT_PRICES;
const HARBOR_PRICES: readonly number[] = HARBOR_LOT_PRICES;
const DEFAULT_FACTORY_PRICE = 2;
const DEFAULT_HARBOR_PRICE = 4;
const MAX_SEIZURE_OPTIONS = 6;

// --- small helpers -------------------------------------------------------------------------------

function ok(choice: Choice): Expansion {
  return { ok: true, choice };
}

function fail(reason: string): Expansion {
  return { ok: false, reason };
}

function isColor(value: unknown): value is Color {
  return typeof value === "string" && (COLORS as readonly string[]).includes(value);
}

/** An integer parameter within [min, max], the default when absent, or an error message. */
export function intParam(
  params: Params,
  name: string,
  min: number,
  max: number,
  fallback: number,
): number | string {
  const raw = params[name];
  if (raw === undefined || raw === null) return fallback;
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw.replace("$", "")) : raw;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return `${name} must be a whole number between ${min} and ${max}`;
  }
  if (value < min || value > max) return `${name} must be between ${min} and ${max}, got ${value}`;
  return value;
}

/** "Up to n" counts: a whole number of at least 1, clamped to `max`; `max` when absent. */
function upTo(params: Params, name: string, max: number): number | string {
  const value = intParam(params, name, 1, Number.MAX_SAFE_INTEGER, max);
  return typeof value === "string" ? value : Math.min(value, max);
}

/** A colour parameter, undefined when absent, or an error message. */
function colorParam(params: Params, name: string): Color | undefined | { error: string } {
  const raw = params[name];
  if (raw === undefined || raw === null || raw === "") return undefined;
  const value = typeof raw === "string" ? raw.toLowerCase() : raw;
  return isColor(value) ? value : { error: `${name} must be one of ${COLORS.join(", ")}` };
}

/** Per-colour prices from `price` / `prices`, each within `allowed`; or an error message. */
function priceParams(
  params: Params,
  allowed: readonly number[],
): { all: number | undefined; byColor: Partial<Record<Color, number>> } | string {
  const lo = allowed[0] ?? 0;
  const hi = allowed[allowed.length - 1] ?? 0;
  const all = params.price === undefined ? undefined : intParam(params, "price", lo, hi, lo);
  if (typeof all === "string") return all;
  const byColor: Partial<Record<Color, number>> = {};
  let raw = params.prices;
  // Small models sometimes send the object as a JSON string, or a bare number.
  if (typeof raw === "string") {
    const text: string = raw;
    try {
      raw = JSON.parse(text);
    } catch {
      // "$2,$2": one price for all is fine; different prices need a colour each.
      const numbers = [...new Set(text.match(/\d+/g) ?? [])];
      if (numbers.length !== 1) return 'use price for one price, or prices like {"red": 3}';
      raw = Number(numbers[0]);
    }
  }
  if (typeof raw === "number" && all === undefined) {
    const one = intParam({ price: raw }, "price", lo, hi, lo);
    return typeof one === "string" ? one : { all: one, byColor: {} };
  }
  if (Array.isArray(raw)) {
    // [{"color": "red", "price": 3}] is accepted too.
    const entries: [string, unknown][] = [];
    for (const item of raw) {
      if (typeof item !== "object" || item === null) return 'prices must look like {"red": 3}';
      const rec = item as Record<string, unknown>;
      entries.push([String(rec.color ?? ""), rec.price]);
    }
    raw = Object.fromEntries(entries);
  }
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== "object") return 'prices must look like {"red": 3}';
    for (const [key, value] of Object.entries(raw)) {
      const color = key.toLowerCase();
      if (!isColor(color)) return `prices: unknown colour ${key}`;
      const price = intParam({ p: value }, "p", lo, hi, lo);
      if (typeof price === "string") return `prices.${color} must be between $${lo} and $${hi}`;
      byColor[color] = price;
    }
  }
  return { all, byColor };
}

function countsText(counts: ColorCounts): string {
  const parts = COLORS.filter((c) => counts[c] > 0).map((c) => `${counts[c]} ${c}`);
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

function lotTotals(lots: readonly ColorCounts[]): ColorCounts {
  const totals = emptyCounts();
  for (const lot of lots) for (const c of COLORS) totals[c] += lot[c];
  return totals;
}

function loansField(loans: number): { loans?: number } {
  return loans > 0 ? { loans } : {};
}

/**
 * The new arrangement of a district: `keep` stays where it is, `add` goes at its colour's price
 * (`byColor`, else `all`, else `addDefault(color)`); with `all` or a colour in `byColor`, the kept
 * containers of that colour move to that price too.
 */
function arrange<T extends ColorCounts[]>(
  empty: T,
  prices: readonly number[],
  keep: readonly ColorCounts[],
  add: ColorCounts,
  pricing: { all: number | undefined; byColor: Partial<Record<Color, number>> },
  addDefault: (color: Color) => number,
): T {
  const lots = empty;
  const put = (color: Color, price: number, n: number): void => {
    const index = prices.indexOf(price);
    const lot = lots[index];
    if (!lot) throw new Error(`no lot priced $${price}`);
    lot[color] += n;
  };
  for (const color of COLORS) {
    const forced = pricing.byColor[color] ?? pricing.all;
    keep.forEach((lot, i) => {
      const n = lot[color];
      if (n > 0) put(color, forced ?? prices[i] ?? 0, n);
    });
    if (add[color] > 0) put(color, forced ?? addDefault(color), add[color]);
  }
  return lots;
}

/** One container on offer, flattened from lot offers. */
interface Unit {
  lot: number;
  price: number;
  color: Color;
}

function units(offer: SellerOffer, color: Color | undefined): Unit[] {
  const out: Unit[] = [];
  for (const lot of [...offer.lots].sort((a: LotOffer, b: LotOffer) => a.price - b.price)) {
    for (const c of COLORS) {
      if (color !== undefined && c !== color) continue;
      for (let i = 0; i < lot.containers[c]; i++)
        out.push({ lot: lot.lot, price: lot.price, color: c });
    }
  }
  return out;
}

/** Cheapest-first, at most `max` containers and within `budget`. */
function pickUnits(all: readonly Unit[], max: number, budget: number): Unit[] {
  const picked: Unit[] = [];
  let spent = 0;
  for (const u of all) {
    if (picked.length >= max) break;
    if (spent + u.price > budget) break;
    picked.push(u);
    spent += u.price;
  }
  return picked;
}

function unitsToLots<T extends ColorCounts[]>(empty: T, picked: readonly Unit[]): T {
  for (const u of picked) {
    const lot = empty[u.lot];
    if (lot) lot[u.color] += 1;
  }
  return empty;
}

function unitsText(picked: readonly Unit[]): string {
  const groups = new Map<string, number>();
  for (const u of picked) {
    const key = `${u.color} @$${u.price}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const total = picked.reduce((s, u) => s + u.price, 0);
  return `${[...groups].map(([k, n]) => `${n} ${k}`).join(", ")} = $${total}`;
}

function loansNote(loans: number): string {
  return loans > 0 ? ` (takes ${loans} loan${loans > 1 ? "s" : ""})` : "";
}

/** A colour -> count map parameter (an object, a JSON string, or [{"color","count"}]). */
export function countsParam(params: Params, name: string): ColorCounts | undefined | string {
  let raw = params[name];
  if (raw === undefined || raw === null || raw === "") return undefined;
  const shape = `${name} must look like {"red": 2, "blue": 1}`;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return shape;
    }
  }
  if (Array.isArray(raw)) {
    const entries: [string, unknown][] = [];
    for (const item of raw) {
      if (typeof item !== "object" || item === null) return shape;
      const rec = item as Record<string, unknown>;
      entries.push([String(rec.color ?? ""), rec.count ?? rec.n ?? 1]);
    }
    raw = Object.fromEntries(entries);
  }
  if (typeof raw !== "object" || raw === null) return shape;
  const out = emptyCounts();
  for (const [key, value] of Object.entries(raw)) {
    const color = key.toLowerCase();
    if (!isColor(color)) return `${name}: unknown colour ${key}`;
    const n = intParam({ n: value }, "n", 0, 99, 0);
    if (typeof n === "string") return `${name}.${color} must be a whole number of containers`;
    out[color] += n;
  }
  return out;
}

/**
 * The containers a purchase takes from `offer`: with `take` ({"red": 2, "blue": 1}) exactly those,
 * cheapest first within each colour; otherwise cheapest first overall (optionally one `color`),
 * up to `count`. `maxPrice` excludes dearer lots. Within `space` and `budget`, or an error.
 */
function selectUnits(
  offer: SellerOffer,
  params: Params,
  fixed: Color | undefined,
  space: number,
  budget: number,
  where: string,
): Unit[] | string {
  const maxPrice =
    params.maxPrice === undefined ? undefined : intParam(params, "maxPrice", 1, 6, 6);
  if (typeof maxPrice === "string") return maxPrice;
  const cheapEnough = (u: Unit): boolean => maxPrice === undefined || u.price <= maxPrice;
  const take = countsParam(params, "take");
  if (typeof take === "string") return take;
  if (take !== undefined) {
    if (fixed !== undefined && COLORS.some((c) => c !== fixed && take[c] > 0)) {
      return `this option buys ${fixed} only; use the option without a colour to take other colours`;
    }
    const picked: Unit[] = [];
    for (const color of COLORS) {
      const want = take[color];
      if (want === 0) continue;
      const have = units(offer, color).filter(cheapEnough);
      if (have.length < want) {
        return `${where} has only ${have.length} ${color}${maxPrice === undefined ? "" : ` at $${maxPrice} or less`}, you asked for ${want}`;
      }
      picked.push(...have.slice(0, want));
    }
    if (picked.length === 0) return "take names no container";
    if (picked.length > space)
      return `room for ${space} container(s) only, take asks for ${picked.length}`;
    const cost = picked.reduce((sum, u) => sum + u.price, 0);
    if (cost > budget)
      return `that costs $${cost}; you can spend at most $${budget} (cash plus loans)`;
    return picked;
  }
  const colorP = colorParam(params, "color");
  if (typeof colorP === "object") return colorP.error;
  const count = upTo(params, "count", space);
  if (typeof count === "string") return count;
  const picked = pickUnits(units(offer, fixed ?? colorP).filter(cheapEnough), count, budget);
  if (picked.length === 0) return `nothing affordable to buy from ${where}`;
  return picked;
}

/** Default resale price in the harbor: cost + $2, within $2..$6. */
function defaultResale(cost: number): number {
  return Math.min(6, Math.max(2, cost + 2));
}

// --- turn ----------------------------------------------------------------------------------------

function turnOptions(view: PlayerView, moves: TurnMoves): MenuOption[] {
  const me = view.players[view.you.player] as PublicPlayer;
  const cash = moves.cash;
  const budget = moves.budget;
  const options: MenuOption[] = [];
  const add = (id: string, text: string, params: string, expand: MenuOption["expand"]): void => {
    options.push({ id, text, params, expand });
  };

  // Regular actions first: they are what moves the game.
  const produce = moves.produce;
  if (produce) {
    const single = produce.sets.length === 1;
    for (const set of produce.sets) {
      const id = single ? "produce" : `produce-${set.join("+") || "none"}`;
      const what = set.length > 0 ? set.join(" + ") : "nothing (factory storage full)";
      add(
        id,
        `Produce ${what}; pay $${produce.wage} wage to P${produce.wageTo}${loansNote(produce.loansNeeded)}. New containers go at $${DEFAULT_FACTORY_PRICE} unless priced.`,
        'price ($1-4, all) or prices {"red": 3}',
        (params) => {
          const pricing = priceParams(params, FACTORY_PRICES);
          if (typeof pricing === "string") return fail(pricing);
          const added = emptyCounts();
          for (const c of set) added[c] += 1;
          const factoryLots = arrange(
            emptyFactoryLots(),
            FACTORY_PRICES,
            me.factoryLots,
            added,
            pricing,
            () => DEFAULT_FACTORY_PRICE,
          ) as FactoryLots;
          return ok({
            kind: "produce",
            colors: [...set],
            factoryLots,
            ...loansField(produce.loansNeeded),
          });
        },
      );
    }
  }

  const fp = moves.factoryPurchase;
  if (fp) {
    for (const seller of fp.sellers) {
      const buyFrom =
        (fixed: Color | undefined) =>
        (params: Params): Expansion => {
          const picked = selectUnits(
            seller,
            params,
            fixed,
            fp.harborSpace,
            budget,
            `P${seller.player}'s factory`,
          );
          if (typeof picked === "string") return fail(picked);
          // `resale`: one harbor price for all, or per colour ({"red": 5}); default cost + $2.
          const resaleRaw = params.resale;
          const resaleObject =
            typeof resaleRaw === "object" ||
            (typeof resaleRaw === "string" && resaleRaw.trim().startsWith("{"));
          const pricing = priceParams(
            resaleObject
              ? { prices: resaleRaw }
              : resaleRaw === undefined
                ? {}
                : { price: resaleRaw },
            HARBOR_PRICES,
          );
          if (typeof pricing === "string") return fail(pricing.replace(/prices?/, "resale"));
          const bought = unitsToLots(emptyFactoryLots(), picked) as FactoryLots;
          const price = picked.reduce((sum, u) => sum + u.price, 0);
          // Kept containers stay put; each bought one goes at its resale price.
          const harborLots = structuredClone(me.harborLots);
          for (const u of picked) {
            const p = pricing.byColor[u.color] ?? pricing.all ?? defaultResale(u.price);
            (harborLots[HARBOR_PRICES.indexOf(p)] as ColorCounts)[u.color] += 1;
          }
          return ok({
            kind: "factoryPurchase",
            from: seller.player,
            bought,
            harborLots: harborLots as HarborLots,
            ...loansField(loansNeededFor(cash, price)),
          });
        };
      const preview = pickUnits(units(seller, undefined), fp.harborSpace, budget);
      const cost = preview.reduce((s, u) => s + u.price, 0);
      add(
        `buy-P${seller.player}`,
        `Factory Purchase from P${seller.player}, cheapest first: ${unitsText(preview)}${loansNote(loansNeededFor(cash, cost))}; they go to your harbor at cost+$2.`,
        'take {"red":2,...}, or count/color; maxPrice; resale $2-6 or {"red":5}',
        buyFrom(undefined),
      );
      const colors = COLORS.filter((c) => units(seller, c).length > 0);
      if (colors.length > 1) {
        for (const c of colors) {
          const p = pickUnits(units(seller, c), fp.harborSpace, budget);
          if (p.length === 0) continue;
          add(
            `buy-P${seller.player}-${c}`,
            `Factory Purchase of ${c} only from P${seller.player}: ${unitsText(p)}.`,
            "count, maxPrice, resale",
            buyFrom(c),
          );
        }
      }
    }
  }

  const hp = moves.harborPurchase;
  if (hp) {
    const buy =
      (fixed: Color | undefined) =>
      (params: Params): Expansion => {
        const picked = selectUnits(
          hp.seller,
          params,
          fixed,
          hp.shipSpace,
          budget,
          `P${hp.seller.player}'s harbor`,
        );
        if (typeof picked === "string") return fail(picked);
        const price = picked.reduce((sum, u) => sum + u.price, 0);
        return ok({
          kind: "harborPurchase",
          bought: unitsToLots(emptyHarborLots(), picked) as HarborLots,
          ...loansField(loansNeededFor(cash, price)),
        });
      };
    const preview = pickUnits(units(hp.seller, undefined), hp.shipSpace, budget);
    add(
      "harbor-buy",
      `Harbor Purchase at P${hp.seller.player}'s harbor onto your ship, cheapest first: ${unitsText(preview)}.`,
      'take {"red":2,...}, or count/color; maxPrice',
      buy(undefined),
    );
  }

  const sail = moves.sail;
  if (sail) {
    if (sail.island) {
      add(
        "deliver",
        `Sail to Container Island and auction your cargo (${countsText(me.ship.cargo)}); the others bid, you earn the winning bid twice (or buy it out). Ends your turn.`,
        "",
        () => ok({ kind: "sail", to: "island" }),
      );
    }
    if (sail.ocean)
      add("sail-ocean", "Sail to the open sea (needed before going anywhere else).", "", () =>
        ok({ kind: "sail", to: "ocean" }),
      );
    for (const harbor of sail.harbors) {
      add(`sail-P${harbor.player}`, `Sail to P${harbor.player}'s harbor without buying.`, "", () =>
        ok({ kind: "sail", to: { harbor: harbor.player } }),
      );
      const preview = pickUnits(units(harbor, undefined), sail.shipSpace, budget);
      if (preview.length > 0) {
        add(
          `sail-P${harbor.player}-buy`,
          `Sail to P${harbor.player}'s harbor and buy (free with the sail), cheapest first: ${unitsText(preview)}.`,
          'take {"red":2,...}, or count/color; maxPrice',
          (params) => {
            const picked = selectUnits(
              harbor,
              params,
              undefined,
              sail.shipSpace,
              budget,
              `P${harbor.player}'s harbor`,
            );
            if (typeof picked === "string") return fail(picked);
            const price = picked.reduce((s, u) => s + u.price, 0);
            return ok({
              kind: "sail",
              to: { harbor: harbor.player },
              purchase: {
                bought: unitsToLots(emptyHarborLots(), picked) as HarborLots,
                ...loansField(loansNeededFor(cash, price)),
              },
            });
          },
        );
      }
    }
    const bank = moves.bankLoad ?? sail.bank;
    if (bank) {
      const order = cardOrder(view);
      const load = emptyCounts();
      let left = bank.maxLoad;
      for (const c of order) {
        const n = Math.min(left, bank.holdingArea[c]);
        load[c] += n;
        left -= n;
      }
      add(
        moves.bankLoad ? "load-bank" : "sail-bank",
        moves.bankLoad
          ? `Load ${countsText(load)} from your Bank holding area while docked (one action, no cash).`
          : `Sail to the Off-Shore Bank${bank.maxLoad > 0 ? ` and load ${countsText(load)} from your holding area` : ""}.`,
        bank.maxLoad > 0
          ? `load {"red":1,...} (default: best for your card, up to ${bank.maxLoad})`
          : "",
        (params) => {
          const asked = countsParam(params, "load");
          if (typeof asked === "string") return fail(asked);
          const chosen = asked ?? load;
          for (const c of COLORS) {
            if (chosen[c] > bank.holdingArea[c]) {
              return fail(
                `your holding area has ${bank.holdingArea[c]} ${c}, load asks for ${chosen[c]}`,
              );
            }
          }
          if (sumCounts(chosen) > bank.maxLoad) {
            return fail(
              `your ship has room for ${bank.maxLoad}, load asks for ${sumCounts(chosen)}`,
            );
          }
          if (moves.bankLoad) {
            if (!sumCounts(chosen)) return fail("Load at least one container.");
            return ok({ kind: "harborPurchase", load: { ...chosen } });
          }
          return ok(
            sumCounts(chosen) > 0
              ? { kind: "sail", to: "bank", load: { ...chosen } }
              : { kind: "sail", to: "bank" },
          );
        },
      );
    }
  }

  const build = moves.build;
  if (build.factory) {
    const f = build.factory;
    for (const color of f.colors) {
      add(
        `factory-${color}`,
        `Build a ${color} factory for $${f.cost}${loansNote(f.loansNeeded)}.`,
        "",
        () => ok({ kind: "build", building: "factory", color, ...loansField(f.loansNeeded) }),
      );
    }
  }
  if (build.warehouse) {
    const w = build.warehouse;
    add(
      "warehouse",
      `Build a warehouse for $${w.cost}${loansNote(w.loansNeeded)} (+1 harbor storage).`,
      "",
      () => ok({ kind: "build", building: "warehouse", ...loansField(w.loansNeeded) }),
    );
  }

  const callBank = moves.callBank;
  if (callBank) {
    for (const lot of callBank.lots) {
      const name = LOT_NAMES[lot.lot];
      const against =
        lot.holder === null ? "start the auction" : `outbid P${lot.holder}'s ${lot.currentBid}`;
      if (lot.lotKind === "container") {
        add(
          `bank-goods-${name}`,
          `Call Bank on container lot ${name} (${countsText(lot.containers)}): ${against}, bid $${lot.minBid}+ cash.`,
          `bid ($${lot.minBid}-${budget})`,
          (params) => {
            const bid = intParam(params, "bid", lot.minBid, budget, lot.minBid);
            if (typeof bid === "string") return fail(bid);
            return ok({
              kind: "callBank",
              lotKind: "container",
              lot: lot.lot,
              cash: bid,
              ...loansField(loansNeededFor(cash, bid)),
            });
          },
        );
      } else {
        const biddable = callBank.biddable;
        add(
          `bank-cash-${name}`,
          `Call Bank on cash lot ${name} ($${lot.cash}): ${against}, bid ${lot.minBid}+ of your factory/harbor containers (cheapest first).`,
          `count (${lot.minBid}-${biddable.count}), or give {"red":1,...} to name them`,
          (params) => {
            const give = countsParam(params, "give");
            if (typeof give === "string") return fail(give);
            if (give !== undefined) {
              const n = sumCounts(give);
              if (n < lot.minBid || n > biddable.count) {
                return fail(
                  `give ${n} container(s); the bid must be ${lot.minBid}-${biddable.count}`,
                );
              }
              const picked = pickNamedContainers(biddable.factory, biddable.harbor, give);
              if (typeof picked === "string") return fail(picked);
              return ok({
                kind: "callBank",
                lotKind: "cash",
                lot: lot.lot as BankLotIndex,
                containers: picked,
              });
            }
            const count = intParam(params, "count", lot.minBid, biddable.count, lot.minBid);
            if (typeof count === "string") return fail(count);
            return ok({
              kind: "callBank",
              lotKind: "cash",
              lot: lot.lot as BankLotIndex,
              containers: pickOwnContainers(biddable.factory, biddable.harbor, count),
            });
          },
        );
      }
    }
  }

  const factoryCount = sumCounts(lotTotals(me.factoryLots));
  if (moves.reprice.includes("factory") && factoryCount > 0) {
    add(
      "reprice-factory",
      "Reprice your factory containers (default: all at $2).",
      'price ($1-4, all) or prices {"red": 3}',
      (params) => {
        const pricing = priceParams(params, FACTORY_PRICES);
        if (typeof pricing === "string") return fail(pricing);
        if (pricing.all === undefined && Object.keys(pricing.byColor).length === 0)
          pricing.all = DEFAULT_FACTORY_PRICE;
        return ok({
          kind: "reprice",
          district: "factory",
          lots: arrange(
            emptyFactoryLots(),
            FACTORY_PRICES,
            me.factoryLots,
            emptyCounts(),
            pricing,
            () => 0,
          ) as FactoryLots,
        });
      },
    );
  }
  const harborCount = sumCounts(lotTotals(me.harborLots));
  if (moves.reprice.includes("harbor") && harborCount > 0) {
    add(
      "reprice-harbor",
      `Reprice your harbor containers (default: all at $${DEFAULT_HARBOR_PRICE}).`,
      'price ($2-6, all) or prices {"red": 5}',
      (params) => {
        const pricing = priceParams(params, HARBOR_PRICES);
        if (typeof pricing === "string") return fail(pricing);
        if (pricing.all === undefined && Object.keys(pricing.byColor).length === 0)
          pricing.all = DEFAULT_HARBOR_PRICE;
        return ok({
          kind: "reprice",
          district: "harbor",
          lots: arrange(
            emptyHarborLots(),
            HARBOR_PRICES,
            me.harborLots,
            emptyCounts(),
            pricing,
            () => 0,
          ) as HarborLots,
        });
      },
    );
  }

  // Free actions and ending the turn.
  const take = moves.takeLoan;
  if (take) {
    add(
      "loan",
      `Take a $${LOAN_AMOUNT} loan (free action; $1 interest per loan each turn, -$11 each at game end).`,
      `count (1-${take.max})`,
      (params) => {
        const count = intParam(params, "count", 1, take.max, 1);
        return typeof count === "string" ? fail(count) : ok({ kind: "takeLoan", count });
      },
    );
  }
  const repay = moves.repayLoan;
  if (repay) {
    add(
      "repay",
      `Repay a loan for $${LOAN_AMOUNT} (free action).`,
      `count (1-${repay.max})`,
      (params) => {
        const count = intParam(params, "count", 1, repay.max, 1);
        return typeof count === "string" ? fail(count) : ok({ kind: "repayLoan", count });
      },
    );
  }
  add(
    "end",
    moves.actionsLeft > 0
      ? `End your turn now (${moves.actionsLeft} action(s) unused).`
      : "End your turn.",
    "",
    () => ok({ kind: "endTurn" }),
  );
  return options;
}

/** Colours in the order of the viewer's scoring card value, best first. */
export function cardOrder(view: PlayerView): Color[] {
  const card = view.you.scoringCard;
  return [card.ten, card.twoValue, card.six, card.four, card.two];
}

/** Exactly the named containers from the districts, cheapest lot first, factory before harbor. */
function pickNamedContainers(
  factory: FactoryLots,
  harbor: HarborLots,
  want: ColorCounts,
): TileContainers | string {
  const out: TileContainers = { factory: emptyFactoryLots(), harbor: emptyHarborLots() };
  for (const c of COLORS) {
    let left = want[c];
    const take = (from: readonly ColorCounts[], to: ColorCounts[]): void => {
      from.forEach((lot, i) => {
        const n = Math.min(left, lot[c]);
        if (n > 0) {
          (to[i] as ColorCounts)[c] += n;
          left -= n;
        }
      });
    };
    take(factory, out.factory);
    take(harbor, out.harbor);
    if (left > 0) return `you have only ${want[c] - left} ${c} in your factory and harbor`;
  }
  return out;
}

/** `count` containers from the districts, cheapest lot first, factory before harbor. */
function pickOwnContainers(
  factory: FactoryLots,
  harbor: HarborLots,
  count: number,
): TileContainers {
  const out: TileContainers = { factory: emptyFactoryLots(), harbor: emptyHarborLots() };
  let left = count;
  const take = (from: readonly ColorCounts[], to: ColorCounts[]): void => {
    from.forEach((lot, i) => {
      for (const c of COLORS) {
        const n = Math.min(left, lot[c]);
        if (n > 0) {
          (to[i] as ColorCounts)[c] += n;
          left -= n;
        }
      }
    });
  };
  take(factory, out.factory);
  take(harbor, out.harbor);
  return out;
}

// --- the other decisions -------------------------------------------------------------------------

function bidOption(
  kind: "deliveryBid" | "runoffBid",
  moves: { cash: number; maxAmount: number },
): MenuOption {
  return {
    id: "bid",
    text: `Sealed ${kind === "runoffBid" ? "runoff (extra) " : ""}bid of $0-$${moves.maxAmount}; amounts above your $${moves.cash} cash take loans automatically.`,
    params: `amount (0-${moves.maxAmount})`,
    expand: (params) => {
      const amount = intParam(params, "amount", 0, moves.maxAmount, 0);
      if (typeof amount === "string") return fail(amount);
      return ok({ kind, amount, ...loansField(loansNeededFor(moves.cash, amount)) });
    },
  };
}

function decisionOptions(view: PlayerView, decision: OwnDecision): MenuOption[] {
  switch (decision.kind) {
    case "turn":
      return turnOptions(view, decision.moves);
    case "deliveryBid":
    case "runoffBid":
      return [
        bidOption(decision.kind, decision.moves),
        {
          id: "pass",
          text: "Bid $0.",
          params: "",
          expand: () => ok({ kind: decision.kind, amount: 0 }),
        },
      ];
    case "sellerDecision": {
      const m = decision.moves;
      const options: MenuOption[] = [];
      if (m.accept.winnerRequired) {
        for (const w of m.accept.winners) {
          options.push({
            id: `accept-P${w}`,
            text: `Accept P${w}'s $${m.price}: you get $${m.price * 2}, P${w} gets the cargo.`,
            params: "",
            expand: () => ok({ kind: "seller", action: "accept", winner: w }),
          });
        }
      } else {
        const w = m.finalists[0];
        options.push({
          id: "accept",
          text: `Accept P${w ?? "?"}'s $${m.price}: you get $${m.price * 2} (bid + equal subsidy), they get the cargo.`,
          params: "",
          expand: () => ok({ kind: "seller", action: "accept" }),
        });
      }
      const buyout = m.buyout;
      if (buyout) {
        options.push({
          id: "buyout",
          text: `Buy out: pay $${buyout.price} to the Bank${loansNote(buyout.loansNeeded)} and score the cargo (${countsText(m.cargo)}) yourself.`,
          params: "",
          expand: () => ok({ kind: "seller", action: "buyout", ...loansField(buyout.loansNeeded) }),
        });
      }
      return options;
    }
    case "returnPlacement": {
      const m = decision.moves;
      return [
        {
          id: "keep",
          text: "Leave the returned containers where they came from.",
          params: "",
          expand: () => ok(m.default),
        },
        {
          id: "place",
          text: "Put the returned containers at new prices.",
          params: "factoryPrice ($1-4), harborPrice ($2-6)",
          expand: (params) => {
            const fpPrice = intParam(params, "factoryPrice", 1, 4, DEFAULT_FACTORY_PRICE);
            if (typeof fpPrice === "string") return fail(fpPrice);
            const hpPrice = intParam(params, "harborPrice", 2, 6, DEFAULT_HARBOR_PRICE);
            if (typeof hpPrice === "string") return fail(hpPrice);
            const factory = emptyFactoryLots();
            const harbor = emptyHarborLots();
            const f = lotTotals(m.returned.factory);
            const h = lotTotals(m.returned.harbor);
            for (const c of COLORS) {
              (factory[FACTORY_PRICES.indexOf(fpPrice)] as ColorCounts)[c] += f[c];
              (harbor[HARBOR_PRICES.indexOf(hpPrice)] as ColorCounts)[c] += h[c];
            }
            return ok({ kind: "returnPlacement", placement: { factory, harbor } });
          },
        },
      ];
    }
    case "bankPlacement":
      return [
        {
          id: "default",
          text: `Pay your bid containers into the Bank lots in colour order (${decision.moves.default.paymentOrder.join(", ")}).`,
          params: "",
          expand: () => ok(decision.moves.default),
        },
      ];
    case "seizure": {
      const m = decision.moves;
      const options: MenuOption[] = [
        {
          id: "default",
          text: "Seize the default containers.",
          params: "",
          expand: () => ok(m.default),
        },
      ];
      const seen = new Set([JSON.stringify(m.default)]);
      for (const choice of m.choices) {
        if (options.length > MAX_SEIZURE_OPTIONS) break;
        const key = JSON.stringify(choice);
        if (seen.has(key)) continue;
        seen.add(key);
        const what = choice.containers.map((c) => c.color).join(", ");
        options.push({
          id: `seize-${options.length}`,
          text: `Seize ${what}; pay in order ${choice.paymentOrder.join(", ")}.`,
          params: "",
          expand: () => ok(choice),
        });
      }
      return options;
    }
  }
}

function fallbackOf(decision: OwnDecision): Choice {
  return decision.kind === "turn" ? { kind: "endTurn" } : decision.moves.default;
}

/** The menu for one of the viewer's own open decisions. Pure. */
export function buildMenu(view: PlayerView, decision: OwnDecision): Menu {
  return {
    decisionId: decision.id,
    kind: decision.kind,
    options: decisionOptions(view, decision),
    fallback: fallbackOf(decision),
  };
}

/** Expands a model's pick, with a helpful reason when it does not name a valid option. */
export function expandPick(menu: Menu, optionId: unknown, params: unknown): Expansion {
  // Small models sometimes wrap the id in quotes or backticks.
  const id = typeof optionId === "string" ? optionId.trim().replace(/^["'`]+|["'`]+$/g, "") : "";
  let option = menu.options.find((o) => o.id === id);
  let extra: Params = {};
  // "<option>-<colour>" for an option that takes a colour (e.g. buy-P2-blue when only buy-P2 is
  // listed) means that option restricted to the colour.
  const colored = /^(.+)-(red|yellow|green|blue|white)$/.exec(id);
  if (!option && colored) {
    const base = menu.options.find((o) => o.id === colored[1] && o.params.includes("color"));
    if (base) {
      option = base;
      extra = { color: colored[2] };
    }
  }
  if (!option) {
    return fail(
      `unknown option ${JSON.stringify(optionId)}; choose one of: ${menu.options.map((o) => o.id).join(", ")}`,
    );
  }
  const p: Params =
    typeof params === "object" && params !== null && !Array.isArray(params)
      ? { ...(params as Params), ...extra }
      : extra;
  try {
    return option.expand(p);
  } catch (error) {
    return fail(`could not use ${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
