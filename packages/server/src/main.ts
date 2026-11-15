// Process entry point. node:sqlite prints an ExperimentalWarning on first use; that one warning is
// filtered (every other warning is still printed) before the server code is loaded.

process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message)) return;
  process.stderr.write(`${warning.name}: ${warning.message}\n`);
});

// Files this process creates (the game database and its WAL) are owner-only: they hold the seed.
process.umask(0o077);

const { main } = await import("./cli.js");
await main(process.argv.slice(2));
