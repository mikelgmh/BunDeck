/**
 * open-launcher.ts — opens the GPUI status mini-window (launcher/) in dev mode.
 *
 * - Launches the already-compiled binary (release > debug) detached and exits 0.
 * - Never breaks the flow: if there is no binary, it says how to compile it and exits 0.
 * - Does nothing in CI, with NO_LAUNCHER=1, or on Linux without a display.
 * - Intended for `bun run dev:launcher:open` inside `bun run dev` and dev.sh.
 */
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";

const root = path.join(import.meta.dir, "..");

function skipped(reason: string): void {
  console.log(`[launcher] omitido: ${reason}`);
}

const ci = process.env.CI === "true" || process.env.CI === "1";
if (ci) {
  skipped("CI=true");
  process.exit(0);
}
if (process.env.NO_LAUNCHER === "1") {
  skipped("NO_LAUNCHER=1");
  process.exit(0);
}
if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  skipped("sin display en linux");
  process.exit(0);
}

const exe = process.platform === "win32" ? "bundeck-launcher.exe" : "bundeck-launcher";
const candidates = ["release", "debug"].map((p) =>
  path.join(root, "launcher", "target", p, exe),
);
const binary = candidates.find((c) => existsSync(c));

if (!binary) {
  console.log("[launcher] sin compilar: `cd launcher && cargo run --bin bundeck-launcher` para la primera vez (luego `bun run dev` ya la abre sola).");
  process.exit(0);
}

const child = spawn(binary, [], {
  detached: true,
  stdio: "ignore",
  windowsHide: true,
  // Dev mode: the launcher must probe Astro (:4321) first. `bun run dev`
  // does not export DEV_MODE to the root process, so it is propagated here by default.
  env: { ...process.env, DEV_MODE: process.env.DEV_MODE ?? "true" },
});
child.unref();
console.log(`[launcher] ventana de estado abierta (${binary})`);
process.exit(0);
