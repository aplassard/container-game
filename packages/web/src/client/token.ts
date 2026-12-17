// The seat token arrives in the URL fragment (`#token=…`) so it never reaches server logs. It is
// kept in sessionStorage for reloads of the same tab and stripped from the address bar at once.

const KEY = "container.token";

/**
 * Splits a fragment like `token=abc&x=1` without URLSearchParams, which would read `+` as a space
 * (base64 tokens may contain `+`). Only percent-escapes are decoded.
 */
function splitFragment(hash: string): { key: string; value: string; raw: string }[] {
  return hash
    .replace(/^#/, "")
    .split("&")
    .filter((part) => part !== "")
    .map((raw) => {
      const eq = raw.indexOf("=");
      const key = eq < 0 ? raw : raw.slice(0, eq);
      const encoded = eq < 0 ? "" : raw.slice(eq + 1);
      let value = encoded;
      try {
        value = decodeURIComponent(encoded);
      } catch {
        // Not valid percent-encoding: take it as it is.
      }
      return { key, value, raw };
    });
}

export function takeToken(
  location: Location,
  history: History,
  storage: Storage | null,
  storageKey = KEY,
): string | null {
  const parts = splitFragment(location.hash);
  const tokenParts = parts.filter((p) => p.key === "token");
  if (tokenParts.length > 0) {
    // Strip every `token=` from the address bar, even an empty one.
    const rest = parts
      .filter((p) => p.key !== "token")
      .map((p) => p.raw)
      .join("&");
    history.replaceState(
      null,
      "",
      `${location.pathname}${location.search}${rest ? `#${rest}` : ""}`,
    );
  }
  const fromHash = tokenParts.find((p) => p.value !== "")?.value ?? null;
  if (fromHash) {
    try {
      storage?.setItem(storageKey, fromHash);
    } catch {
      // Storage may be unavailable (private mode); the token still works for this page.
    }
    return fromHash;
  }
  try {
    return storage?.getItem(storageKey) ?? null;
  } catch {
    return null;
  }
}
