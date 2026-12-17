// `prestart`: makes `npm start` work in a fresh clone after `npm ci`. Builds every workspace when a
// package's build output is missing or older than its sources; otherwise does nothing (fast).
// Plain JavaScript on purpose: it runs before anything is compiled.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/** Packages, their build output, and the inputs that output is built from. */
const packages = [
  { dir: "packages/engine", out: "dist", inputs: ["src", "package.json"] },
  { dir: "packages/server", out: "dist", inputs: ["src", "package.json"] },
  { dir: "packages/bots", out: "dist", inputs: ["src", "package.json"] },
  { dir: "packages/agent", out: "dist", inputs: ["src", "package.json"] },
  {
    dir: "packages/web",
    out: "dist",
    inputs: ["src", "index.html", "public", "vite.config.ts", "package.json"],
  },
  { dir: "packages/launcher", out: "dist", inputs: ["src", "package.json"] },
];

/** The newest file mtime under `path` (null if it does not exist). */
function scan(path) {
  if (!existsSync(path)) return null;
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  let best = null;
  for (const entry of readdirSync(path)) {
    const t = scan(join(path, entry));
    if (t !== null) best = best === null ? t : Math.max(best, t);
  }
  return best;
}

const stale = [];
for (const p of packages) {
  const out = scan(join(root, p.dir, p.out));
  if (out === null) {
    stale.push(`${p.dir} (not built)`);
    continue;
  }
  const inputs = p.inputs.map((i) => scan(join(root, p.dir, i))).filter((t) => t !== null);
  if (inputs.some((t) => t > out)) stale.push(`${p.dir} (sources changed)`);
}

if (stale.length > 0) {
  process.stdout.write(`Building the game first: ${stale.join(", ")} ...\n`);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npm, ["run", "build"], { cwd: root, stdio: "inherit" });
  if (result.status !== 0) {
    process.stderr.write("The build failed; fix it (npm run build) and start again.\n");
    process.exit(result.status ?? 1);
  }
}
