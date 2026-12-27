// Single source of version: root package.json (canonical).
// In a compiled binary the version is BAKED with --define at build time
// (see daemon/scripts/build.mjs): `bun build --compile` does not propagate the build env
// to the binary, so without --define it would report the package.json
// prior to the semantic-release bump and the updater would roll back.
// In dev it is read live. BUNDECK_VERSION at runtime overrides it
// in both cases (useful for one-off overrides, not for the build).
import rootPkg from "../../package.json";

export function getVersion(): string {
  const env = process.env.BUNDECK_VERSION;
  if (env) return env;
  const v = (rootPkg as { version?: string } | undefined)?.version;
  return v || "dev";
}

// Update channel: 'beta' until launch criteria (see UPDATE_SYSTEM.md).
// Configurable via BUNDECK_UPDATE_CHANNEL;
// any non-empty value is respected, 'stable' reserved for launch.
export function getUpdateChannel(): string {
  const env = (process.env.BUNDECK_UPDATE_CHANNEL || '').trim();
  return env || 'beta';
}

/**
 * Is the user asking for the version and exit? (`--version` / `-V`).
 * Takes the full `process.argv` (or a slice): ignores the exe/script.
 * Testable without starting servers or touching the DB.
 */
export function isVersionFlag(argv: readonly string[]): boolean {
  return argv.some((a) => a === '--version' || a === '-V');
}

/** `--version` line: version + channel (cheap, no I/O). */
export function formatVersionLine(
  name = 'bundeck-daemon',
  version: string = getVersion(),
  channel: string = getUpdateChannel(),
): string {
  return `${name} ${version} (channel: ${channel})`;
}
