/**
 * Daemon build with the version baked into the binary.
 *
 * `bun build --compile` does NOT propagate process.env from build time into the
 * binary: without --define, the executable would report the package.json from before the
 * semantic-release bump (CI builds BEFORE publishing the release) and the
 * updater would roll back ("the API responds as vX, not as vY").
 * That's why BUNDECK_VERSION is injected with --define (textual replacement).
 * In dev (bun run src/server.ts) the env / package.json is still read live.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const daemonDir = join(dir, "..");
const rootPkg = JSON.parse(readFileSync(join(daemonDir, "..", "package.json"), "utf8"));
const version = process.env.BUNDECK_VERSION || rootPkg.version;
/**
 * Provisioning for device-claim baked into the binary (`--define`, textual
 * replacement like BUNDECK_VERSION). Empty in dev: the relay requires it only if
 * it configures claim with provisioning; `RELAY_PROVISION_TOKEN` at runtime has
 * priority (see `resolveProvisionToken` in `src/remote/public-relay.ts`).
 */
const provision = process.env.BUNDECK_RELAY_PROVISION_TOKEN || process.env.RELAY_PROVISION_TOKEN || "";
const defineEscape = (s) =>
  String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r");
const win = process.argv.includes("--win");
let bunTarget = process.env.BUNDECK_BUN_TARGET || "";
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--target=")) bunTarget = a.slice("--target=".length);
    // supports `--target <value>` in addition to `--target=<value>`
    else if (a === "--target" && argv[i + 1]) bunTarget = argv[++i];
  }
}
// Mapeo target BunDeck (darwin-arm64) -> target bun (bun-darwin-arm64).
// If it already comes as bun-*, leave it literal.
if (bunTarget && !bunTarget.startsWith("bun-")) {
  const map = {
    "windows-x64": "bun-windows-x64",
    "linux-x64": "bun-linux-x64",
    "linux-arm64": "bun-linux-arm64",
    "darwin-x64": "bun-darwin-x64",
    "darwin-arm64": "bun-darwin-arm64",
  };
  bunTarget = map[bunTarget] || bunTarget;
}

const args = ["build", "--compile"];
if (win) args.push("--windows-hide-console");
if (bunTarget) args.push("--target", bunTarget);
args.push(
  "src/server.ts",
  "--outfile",
  "bundeck-daemon",
  "--define",
  `process.env.BUNDECK_VERSION="${version}"`,
  "--define",
  `process.env.BUNDECK_RELAY_PROVISION_TOKEN="${defineEscape(provision)}"`,
);

console.log(`📌 daemon ${version} (${win ? "win" : "unix"}${bunTarget ? `, target ${bunTarget}` : ""})`);
const r = spawnSync("bun", args, { cwd: daemonDir, stdio: "inherit", env: process.env });
process.exit(r.status ?? 1);
