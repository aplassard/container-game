// Seat tokens: only a SHA-256 hash of each is stored, and a presented token is compared against
// every seat's hash in constant time (no early exit on the first match or mismatch).

import { createHash, timingSafeEqual } from "node:crypto";

/** The shortest token accepted at game creation. */
export const MIN_TOKEN_LENGTH = 16;
/** Longer presented tokens are refused without hashing. */
export const MAX_TOKEN_LENGTH = 512;

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/**
 * The seat whose stored hash matches `token`, or null. Every hash is compared, whatever matches,
 * so the time taken does not depend on which seat (if any) the token belongs to.
 */
export function matchToken(
  token: unknown,
  hashes: readonly { seat: number; hash: Buffer }[],
): number | null {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return null;
  }
  const presented = hashToken(token);
  let found: number | null = null;
  for (const { seat, hash } of hashes) {
    const equal = hash.length === presented.length && timingSafeEqual(hash, presented);
    if (equal && found === null) found = seat;
  }
  return found;
}
