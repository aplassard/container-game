// Preloaded into every child (`node --import parent-watch.js <script>`): if the launcher that
// started this process dies without stopping it, the process is re-parented; this notices and
// stops it with SIGTERM (a clean shutdown: the server closes its database, an agent its own), then
// exits hard if that takes too long. The timers are unref'd: they never keep a process alive.

const launcher = process.ppid;
const POLL_MS = 250;
const GRACE_MS = 5_000;

const poll = setInterval(() => {
  if (process.ppid === launcher) return;
  clearInterval(poll);
  setTimeout(() => process.exit(1), GRACE_MS).unref();
  process.kill(process.pid, "SIGTERM");
}, POLL_MS);
poll.unref();

export {};
