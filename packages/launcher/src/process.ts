// The real SpawnFn: a Node child with its stdout and stderr appended to its own log file.
//
// Children run in their own process group (so a Ctrl-C in the terminal reaches only the launcher,
// which stops them in order), and each preloads `parent-watch.js`, which stops the child if the
// launcher dies without stopping it (SIGKILL, a crash): children never outlive the launcher.

import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ChildHandle, ChildSpec, ExitInfo, SpawnFn } from "./supervisor.js";

export const PARENT_WATCH = fileURLToPath(new URL("./parent-watch.js", import.meta.url));

/** The node arguments that run `script` with the parent watch preloaded. */
export function nodeArgs(script: string, args: readonly string[]): string[] {
  return ["--import", pathToFileURL(PARENT_WATCH).href, script, ...args];
}

export const spawnChild: SpawnFn = (spec: ChildSpec, attempt: number): ChildHandle => {
  const fd = openSync(spec.logPath, "a", 0o600);
  try {
    // A marker so a reader can tell the runs apart; JSON like the children's own lines.
    writeSync(
      fd,
      `${JSON.stringify({ launcher: "start", attempt, at: new Date().toISOString() })}\n`,
    );
    const child = spawn(spec.command, [...spec.args], {
      env: { ...spec.env },
      stdio: ["ignore", fd, fd],
      detached: true,
    });
    const exited = new Promise<ExitInfo>((resolve) => {
      let done = false;
      const finish = (info: ExitInfo): void => {
        if (done) return;
        done = true;
        resolve(info);
      };
      child.once("exit", (code, signal) => finish({ code, signal }));
      // Could not be started at all (e.g. the executable vanished): a restartable failure.
      child.once("error", () => {
        if (child.pid === undefined) finish({ code: 127, signal: null });
      });
    });
    return {
      pid: child.pid,
      kill: (signal) => {
        if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      },
      exited,
    };
  } finally {
    closeSync(fd);
  }
};
