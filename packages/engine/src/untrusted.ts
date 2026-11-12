// Safe handling of untrusted values (decision ids and choices arrive as JSON from agents and the
// browser, and a JavaScript caller can pass anything). Nothing here throws: hostile values (deep
// nesting, huge strings, Proxies, throwing getters, BigInts) become a rejection reason of bounded
// length.

/** Untrusted fragments quoted in a reason are cut to this many characters. */
const QUOTE_LIMIT = 40;
/** A choice nests at most 4 levels (choice > purchase > bought > lot); this leaves headroom. */
const MAX_DEPTH = 8;
/** A well-formed choice has well under 100 values. */
const MAX_NODES = 2000;

/** A short description of any value, for a rejection reason. Never throws, never long. */
export function describe(value: unknown): string {
  try {
    switch (typeof value) {
      case "string": {
        const cut = value.length > QUOTE_LIMIT ? `${value.slice(0, QUOTE_LIMIT)}...` : value;
        return JSON.stringify(cut);
      }
      case "number":
        return Object.is(value, -0) ? "-0" : String(value);
      case "boolean":
      case "undefined":
        return String(value);
      case "object":
        if (value === null) return "null";
        return Array.isArray(value) ? "an array" : "an object";
      default:
        return `a ${typeof value}`;
    }
  } catch {
    return "a malformed value";
  }
}

/** The decision id if it is a safe non-negative integer, otherwise why not. */
export function decisionIdProblem(id: unknown): string | null {
  if (typeof id === "number" && Number.isSafeInteger(id) && id >= 0) return null;
  return `decision id must be a non-negative whole number, got ${describe(id)}`;
}

export type Snapshot = { ok: true; value: unknown } | { ok: false; reason: string };

class SnapshotError extends Error {}

/**
 * A plain-data copy of an untrusted choice, made by reading each own enumerable property once.
 * Normalizes -0 to 0 and drops undefined object properties (as JSON does). Rejects arrays with
 * holes, non-JSON values, too-deep or too-large values, and anything that throws while being read.
 */
export function snapshot(value: unknown): Snapshot {
  const budget = { nodes: 0 };
  // A missing choice is a shape problem, reported by the shape check.
  if (value === undefined) return { ok: true, value };
  try {
    return { ok: true, value: copy(value, 0, budget, "choice") };
  } catch (error) {
    if (error instanceof SnapshotError) return { ok: false, reason: error.message };
    return { ok: false, reason: "malformed choice" };
  }
}

/** `.key` for a short identifier, otherwise a capped, quoted `[...]`. */
function keyPath(key: string): string {
  return /^[A-Za-z_$][\w$]{0,39}$/.test(key) ? `.${key}` : `[${describe(key)}]`;
}

function copy(value: unknown, depth: number, budget: { nodes: number }, path: string): unknown {
  budget.nodes += 1;
  if (budget.nodes > MAX_NODES) throw new SnapshotError("choice is too large");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return value === 0 ? 0 : value;
  if (typeof value !== "object") {
    throw new SnapshotError(`${path} is ${describe(value)}, which is not a JSON value`);
  }
  if (depth >= MAX_DEPTH) throw new SnapshotError("choice is nested too deeply");
  if (Array.isArray(value)) {
    const length = value.length;
    if (!Number.isSafeInteger(length) || length > MAX_NODES) {
      throw new SnapshotError("choice is too large");
    }
    const items: unknown[] = [];
    for (let i = 0; i < length; i++) {
      if (!Object.hasOwn(value, i)) throw new SnapshotError(`${path} has a hole at index ${i}`);
      items.push(copy(value[i], depth + 1, budget, `${path}[${i}]`));
    }
    return items;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new SnapshotError(`${path} must be a plain object`);
  }
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const item = (value as Record<string, unknown>)[key];
    if (item === undefined) continue;
    Object.defineProperty(result, key, {
      value: copy(item, depth + 1, budget, `${path}${keyPath(key)}`),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}
