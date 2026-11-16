// Finding a port for the server. The server keeps the same port across its restarts (agents and
// the browser hold the URL), so the launcher picks a concrete port once, up front.

import { createServer } from "node:net";

export const HOST = "127.0.0.1";

/** Resolves to the bound port if `port` can be listened on now (0: any free port), else null. */
export function probePort(port: number, host = HOST): Promise<number | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(null));
    server.listen({ port, host, exclusive: true }, () => {
      const address = server.address();
      const bound = typeof address === "object" && address ? address.port : null;
      server.close(() => resolve(bound));
    });
  });
}

/**
 * `port` itself, or with `fallForward` the first free port among the next `tries` ones; 0 asks
 * the system. Throws when none is free.
 */
export async function choosePort(port: number, fallForward: boolean, tries = 20): Promise<number> {
  const last = fallForward ? Math.min(65_535, port + tries) : port;
  for (let p = port; p <= last; p++) {
    const bound = await probePort(p);
    if (bound !== null) return bound;
    if (port === 0) break;
  }
  throw new Error(
    fallForward
      ? `no free port in ${port}-${last}; pass --port <n> or --port 0`
      : `port ${port} is in use; pick another with --port, or --port 0 for any free one`,
  );
}
