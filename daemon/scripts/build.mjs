/**
 * Build del daemon con la versión horneada en el binario.
 *
 * `bun build --compile` NO propaga process.env del momento del build al
 * binario: sin --define, el ejecutable reportaría el package.json previo al
 * bump de semantic-release (CI construye ANTES de publicar la release) y el
 * updater haría rollback ("la API responde como vX, no como vY").
 * Por eso BUNDECK_VERSION se inyecta con --define (reemplazo textual).
 * En dev (bun run src/server.ts) se sigue leyendo el env / package.json en vivo.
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
 * Provision de device-claim horneada en el binario (`--define`, reemplazo
 * textual como BUNDECK_VERSION). Vacía en dev: el relay la exige solo si
 * configura claim con provisión; `RELAY_PROVISION_TOKEN` en runtime tiene
 * prioridad (ver `resolveProvisionToken` en `src/remote/public-relay.ts`).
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
    // soporta `--target <valor>` además de `--target=<valor>`
    else if (a === "--target" && argv[i + 1]) bunTarget = argv[++i];
  }
}
// Mapeo target BunDeck (darwin-arm64) -> target bun (bun-darwin-arm64).
// Si ya viene como bun-*, se respeta literal.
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
