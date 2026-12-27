// Single source of version: root package.json (canonical).
// In a compiled binary the version is BAKED with --define at build time
// (see cli/scripts/build.mjs): `bun build --compile` does not propagate the build
// env into the binary. In dev it is read live. BUNDECK_VERSION at
// runtime overrides it in both cases.
import rootPkg from "../../package.json";

export function getVersion(): string {
  const env = process.env.BUNDECK_VERSION;
  if (env) return env;
  const v = (rootPkg as { version?: string } | undefined)?.version;
  return v || "dev";
}
