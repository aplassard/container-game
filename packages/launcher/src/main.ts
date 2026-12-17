#!/usr/bin/env node
// `npm start -- [options]`: starts one game of Container (see USAGE in config.ts).
// Exit codes: 0 stopped normally, 1 the game could not be served, 2 bad arguments or game dir.

import { parseOptions, USAGE, UsageError } from "./config.js";
import { run } from "./launcher.js";
import { runSetup } from "./setup.js";

// Everything this launcher and its children create (game file, databases, logs) is owner-only.
process.umask(0o077);

async function main(): Promise<number> {
  let options: ReturnType<typeof parseOptions>;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`container: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  let requests = 0;
  let force: (() => void) | null = null;
  let resolveStop: (reason: string) => void = () => {};
  const stopSignal = new Promise<string>((resolve) => {
    resolveStop = resolve;
  });
  const onSignal = (signal: NodeJS.Signals): void => {
    requests += 1;
    if (requests === 1) resolveStop(signal);
    else force?.();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
  try {
    const launch = options.setup ? runSetup : run;
    return await launch(options, {
      io: {
        out: (line) => process.stdout.write(`${line}\n`),
        env: process.env,
        cwd: process.cwd(),
      },
      stopSignal,
      onForce: (kill) => {
        force = kill;
      },
    });
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`container: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(
      `container: ${error instanceof Error ? error.message : "unexpected failure"}\n`,
    );
    return 1;
  }
}

main().then(
  (code) => process.exit(code),
  () => process.exit(1),
);
