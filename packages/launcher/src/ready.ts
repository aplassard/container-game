// Is the server on the port ours? A 200 from /api/health alone is not proof: if another local
// process took the port between the launcher's probe and the server's bind, our server fails to
// start and the impostor answers. Agents (which send their seat tokens) and the human's link are
// released only when our own server process, in this run, has logged that it listens on the port
// AND the port answers health.

import { closeSync, openSync, readSync, statSync } from "node:fs";

/** The server log's size now: where this run's lines start. */
export function logOffset(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** Whether the log, from `offset` on, has the server's `listening` line for `port`. */
export function loggedListening(path: string, offset: number, port: number): boolean {
  let text = "";
  try {
    const fd = openSync(path, "r");
    try {
      const size = statSync(path).size;
      if (size <= offset) return false;
      const buf = Buffer.alloc(Math.min(size - offset, 1 << 20));
      const n = readSync(fd, buf, 0, buf.length, offset);
      text = buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
  for (const line of text.split("\n")) {
    try {
      const o = JSON.parse(line) as { msg?: unknown; port?: unknown };
      if (o.msg === "listening" && o.port === port) return true;
    } catch {
      // not a JSON line (e.g. a crash trace)
    }
  }
  return false;
}

export async function healthy(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2_000) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Calls `call` (which sends a seat token) only while `ready()` says our own server is up in this
 * run; otherwise resolves null without sending anything. After a server restart, nothing is sent
 * until the new run has logged that it listens.
 */
export async function ifReady<T>(
  ready: () => Promise<boolean>,
  call: () => Promise<T>,
): Promise<T | null> {
  return (await ready()) ? call() : null;
}

/** Our server process is running, has logged listening on `port` in this run, and answers. */
export async function serverReady(check: {
  base: string;
  port: number;
  logPath: string;
  offset: number;
  running: () => boolean;
}): Promise<boolean> {
  if (!check.running()) return false;
  if (!loggedListening(check.logPath, check.offset, check.port)) return false;
  return (await healthy(check.base)) && check.running();
}
