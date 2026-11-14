// The seat token arrives in the URL fragment (`#token=…`) so it never reaches server logs. It is
// kept in sessionStorage for reloads of the same tab and stripped from the address bar at once.

const KEY = "container.token";

export function takeToken(
  location: Location,
  history: History,
  storage: Storage | null,
): string | null {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  const fromHash = params.get("token");
  if (fromHash) {
    try {
      storage?.setItem(KEY, fromHash);
    } catch {
      // Storage may be unavailable (private mode); the token still works for this page.
    }
    params.delete("token");
    const rest = params.toString();
    history.replaceState(
      null,
      "",
      `${location.pathname}${location.search}${rest ? `#${rest}` : ""}`,
    );
    return fromHash;
  }
  try {
    return storage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}
