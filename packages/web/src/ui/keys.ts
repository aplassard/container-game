/** Stable React keys for `n` identical items (tokens, cards, empty slots). */
export function keys(n: number, prefix: string): string[] {
  return Array.from({ length: Math.max(0, n) }, (_, i) => `${prefix}${i}`);
}
