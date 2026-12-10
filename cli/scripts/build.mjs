/**
 * Build del CLI con la versión horneada en el binario.
 * Mismo motivo que daemon/scripts/build.mjs: `bun build --compile` no
 * propaga process.env del build al binario, así que BUNDECK_VERSION
 * se inyecta con --define. Sin esto,
 * `bundeck-cli update` compararía con una versión
 * obsoleta (package.json previo al bump de semantic-release).
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const cliDir = join(dir, "..");
const rootPkg = JSON.parse(readFileSync(join(cliDir, "..", "package.json"), "utf8"));
const version = process.env.BUNDECK_VERSION || rootPkg.version;

let bunTarget = process.env.BUNDECK_BUN_TARGET || "";
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--target=")) bunTarget = a.slice("--target=".length);
  else if (a === "--target" && process.argv[i + 1]) bunTarget = process.argv[++i];
}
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

const args = [
  "build",
  "--compile",
  ...(bunTarget ? ["--target", bunTarget] : []),
  "src/cli.ts",
  "--outfile",
  "bundeck-cli",
  "--define",
  `process.env.BUNDECK_VERSION="${version}"`,
];

console.log(`📌 cli ${version}${bunTarget ? ` (target ${bunTarget})` : ""}`);
const r = spawnSync("bun", args, { cwd: cliDir, stdio: "inherit", env: process.env });
process.exit(r.status ?? 1);
