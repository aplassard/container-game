// Default (pg. 17, R-RULE-12c/12d): for each loan whose interest the defaulter cannot pay at the
// loan limit, the Bank seizes 1 container from the first location in SEIZURE_ORDER where the
// defaulter has one, re-evaluated after each seizure. Containers on the container bid tile are in
// none of those locations and are not seizable (R-RULE-12d, R-BANK-2); reserve tokens are not
// containers. The seized containers are ONE payment into the Bank container lots (pg. 17
// "Distribute the seized containers among the Bank's container lots, following the rules on
// pg. 14"; R-RULE-12h). With nothing left to seize, the rest of the unpaid interest is forgiven for
// this turn (pg. 17, R-RULE-12i). The defaulter keeps their loans.
//
// The player on the defaulter's right picks the container within a location and the colour order
// of the payment (pg. 17, R-RULE-1). That is a `seizure` decision, opened only when the choice is
// real, that is, when more than one outcome is possible (R-PROTO-8); otherwise the one outcome is
// applied at once.

import { payContainersToBank } from "./bank.js";
import { playerAt, playerOnRight } from "./board.js";
import { countsOf } from "./counts.js";
import { seizableCounts } from "./invariants.js";
import { cloneJson, countsEqual } from "./lots.js";
import { COLORS, SEIZURE_ORDER } from "./rules.js";
import type {
  Color,
  ColorCounts,
  GameEventBody,
  GameState,
  PlayerId,
  PlayerState,
  SeizedContainer,
  SeizedFrom,
  SeizureChoice,
  SeizureDecision,
  SeizureLocation,
} from "./types.js";

/**
 * Where each of up to `unpaid` seizures takes its container: each the first location in pg. 17
 * order still holding one after the earlier seizures. Shorter than `unpaid` when the defaulter
 * runs out of seizable containers. Depends only on counts.
 */
export function seizureLocations(player: PlayerState, unpaid: number): SeizureLocation[] {
  const left = seizableCounts(player);
  const locations: SeizureLocation[] = [];
  for (let i = 0; i < unpaid; i++) {
    const location = SEIZURE_ORDER.find((l) => left[l] > 0);
    if (!location) break;
    locations.push(location);
    left[location] -= 1;
  }
  return locations;
}

export function isDistrict(location: SeizureLocation): location is "harbor" | "factory" {
  return location === "harbor" || location === "factory";
}

const LOCATION_NAMES: Record<SeizureLocation, string> = {
  scoringArea: "scoring area",
  ship: "ship",
  holdingArea: "holding area",
  harbor: "harbor district",
  factory: "factory district",
};

/** The containers of a location without lots, or the lots of a district (live references). */
function counts(player: PlayerState, location: SeizureLocation): ColorCounts[] {
  switch (location) {
    case "scoringArea":
      return [player.scoringArea];
    case "ship":
      return [player.ship.cargo];
    case "holdingArea":
      return [player.holdingArea];
    case "harbor":
      return player.harborLots;
    case "factory":
      return player.factoryLots;
  }
}

/**
 * Every distinct container the location offers: in a district by lot (cheapest lot first), then
 * colour order; elsewhere by colour order. The first is the timeout default (R-PROTO-8).
 */
export function containerOptions(
  player: PlayerState,
  location: SeizureLocation,
): SeizedContainer[] {
  const lots = counts(player, location);
  const district = isDistrict(location);
  return lots.flatMap((lot, i) =>
    COLORS.filter((color) => lot[color] > 0).map((color) => ({ color, lot: district ? i : null })),
  );
}

/** Why `container` cannot be seized from `location` of `player`, or null. */
function checkContainer(
  player: PlayerState,
  location: SeizureLocation,
  container: SeizedContainer,
  path: string,
): string | null {
  const where = `player ${player.id}'s ${LOCATION_NAMES[location]}`;
  const lots = counts(player, location);
  if (isDistrict(location)) {
    if (container.lot === null) {
      return `${path}.lot must name the lot (0-${lots.length - 1}) of ${where} to seize from`;
    }
    if (container.lot >= lots.length) {
      return `${path}.lot must be 0-${lots.length - 1} for ${where}, got ${container.lot}`;
    }
  } else if (container.lot !== null) {
    return `${path}.lot must be null: ${where} has no lots`;
  }
  const lot = lots[container.lot ?? 0];
  if (!lot || lot[container.color] < 1) {
    const inLot = container.lot === null ? "" : ` in lot ${container.lot}`;
    return `${path}: ${where} has no ${container.color} container${inLot} left to seize`;
  }
  return null;
}

function remove(player: PlayerState, location: SeizureLocation, container: SeizedContainer): void {
  const lot = counts(player, location)[container.lot ?? 0];
  if (!lot || lot[container.color] < 1) throw new Error("seizing a container that is not there");
  lot[container.color] -= 1;
}

/** The planned seizure: who defaults, where each container comes from. */
export interface SeizurePlan {
  defaulter: PlayerId;
  locations: SeizureLocation[];
}

/** Why `choice` is not a legal resolution of the planned seizure, or null. */
export function checkSeizureChoice(
  state: GameState,
  plan: SeizurePlan,
  choice: SeizureChoice,
): string | null {
  const { locations } = plan;
  if (choice.containers.length !== locations.length) {
    return `seize exactly ${locations.length} container(s), from: ${locations.map((l) => LOCATION_NAMES[l]).join(", ")} (pg. 17 order), got ${choice.containers.length}`;
  }
  const board = cloneJson(playerAt(state, plan.defaulter));
  for (const [i, container] of choice.containers.entries()) {
    const location = locations[i] as SeizureLocation;
    const problem = checkContainer(board, location, container, `containers[${i}]`);
    if (problem) return problem;
    remove(board, location, container);
  }
  const seized = countsOf(choice.containers.map((c) => c.color));
  if (!countsEqual(seized, countsOf(choice.paymentOrder))) {
    return `paymentOrder must list the seized colours once each (${choice.containers.map((c) => c.color).join(", ")}), got [${choice.paymentOrder.join(", ")}]`;
  }
  return null;
}

/** Applies a legal seizure choice: takes the containers and pays them to the Bank as one payment. */
export function applySeizure(
  draft: GameState,
  plan: SeizurePlan,
  choice: SeizureChoice,
): GameEventBody[] {
  const player = playerAt(draft, plan.defaulter);
  const containers: SeizedFrom[] = choice.containers.map((c, i) => {
    const location = plan.locations[i] as SeizureLocation;
    remove(player, location, c);
    return { location, color: c.color, lot: c.lot };
  });
  const placements = payContainersToBank(draft.bank, choice.paymentOrder);
  return [
    {
      type: "containersSeized",
      player: plan.defaulter,
      decidedBy: playerOnRight(draft, plan.defaulter),
      containers,
      placements,
    },
  ];
}

/** Colours in the fixed colour order (R-PROTO-8). */
function inColorOrder(colors: readonly Color[]): Color[] {
  return [...colors].sort((a, b) => COLORS.indexOf(a) - COLORS.indexOf(b));
}

/**
 * The timeout default (R-PROTO-8): each container the first option of its location (cheapest lot,
 * then colour order), paid in colour order.
 */
export function defaultSeizure(state: GameState, plan: SeizurePlan): SeizureChoice {
  const board = cloneJson(playerAt(state, plan.defaulter));
  const containers = plan.locations.map((location) => {
    const [first] = containerOptions(board, location);
    if (!first) throw new Error(`nothing to seize from the ${location}`);
    remove(board, location, first);
    return first;
  });
  return {
    kind: "seizure",
    containers,
    paymentOrder: inColorOrder(containers.map((c) => c.color)),
  };
}

/** Distinct orders of a multiset of colours. */
function orders(colors: readonly Color[]): Color[][] {
  if (colors.length <= 1) return [[...colors]];
  const out: Color[][] = [];
  for (const color of COLORS.filter((c) => colors.includes(c))) {
    const rest = [...colors];
    rest.splice(rest.indexOf(color), 1);
    for (const tail of orders(rest)) out.push([color, ...tail]);
  }
  return out;
}

/** Every legal seizure choice for the plan (at most a few hundred: districts hold few containers). */
export function seizureChoices(state: GameState, plan: SeizurePlan): SeizureChoice[] {
  const picks: SeizedContainer[][] = [];
  const walk = (board: PlayerState, i: number, taken: SeizedContainer[]): void => {
    const location = plan.locations[i];
    if (!location) {
      picks.push(taken);
      return;
    }
    for (const option of containerOptions(board, location)) {
      const next = cloneJson(board);
      remove(next, location, option);
      walk(next, i + 1, [...taken, option]);
    }
  };
  walk(playerAt(state, plan.defaulter), 0, []);
  return picks.flatMap((containers) =>
    orders(containers.map((c) => c.color)).map((paymentOrder) => ({
      kind: "seizure" as const,
      containers,
      paymentOrder,
    })),
  );
}

/** What a choice changes: the containers taken (as a multiset) and the colour paid into each lot. */
function outcomeKey(state: GameState, plan: SeizurePlan, choice: SeizureChoice): string {
  const taken = choice.containers.map((c, i) => `${plan.locations[i]}:${c.lot}:${c.color}`).sort();
  const bank = cloneJson(state.bank);
  const placed = payContainersToBank(bank, choice.paymentOrder).map((p) => `${p.lot}:${p.color}`);
  return `${taken.join()}|${placed.sort().join()}`;
}

/** Whether the player on the right has a real choice: more than one possible outcome (R-PROTO-8). */
export function seizureHasChoice(state: GameState, plan: SeizurePlan): boolean {
  const outcomes = new Set(seizureChoices(state, plan).map((c) => outcomeKey(state, plan, c)));
  return outcomes.size > 1;
}

/**
 * Starts a default of `unpaid` dollars for the active player: seizes what it can, forgives the
 * rest, and either applies a forced seizure at once or opens the `seizure` decision for the player
 * on the right (R-PROTO-7: the turn then waits in the interest step).
 */
export function startDefault(
  draft: GameState,
  defaulter: PlayerId,
  unpaid: number,
): GameEventBody[] {
  const locations = seizureLocations(playerAt(draft, defaulter), unpaid);
  const events: GameEventBody[] = [{ type: "defaulted", player: defaulter, unpaid }];
  if (locations.length < unpaid) {
    events.push({ type: "interestForgiven", player: defaulter, amount: unpaid - locations.length });
  }
  if (locations.length === 0) return events;
  const plan = { defaulter, locations };
  if (!seizureHasChoice(draft, plan)) {
    events.push(...applySeizure(draft, plan, defaultSeizure(draft, plan)));
    return events;
  }
  const decision: SeizureDecision = {
    id: draft.nextDecisionId,
    kind: "seizure",
    player: playerOnRight(draft, defaulter),
    defaulter,
    locations,
  };
  draft.nextDecisionId += 1;
  draft.openDecisions.push(decision);
  events.push({ type: "decisionOpened", decision: cloneJson(decision) });
  return events;
}
