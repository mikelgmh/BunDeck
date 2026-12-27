import { join } from 'path';
import { existsSync } from 'fs';

function parsePort(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Centralized ports — avoids WS vs Frontend collision (original bug: both on 3002)
// API: 3001, WS: 3003, Frontend: 3002 (LAN-accessible even with Electrobun)
export const API_PORT = parsePort(
  process.argv.find(arg => arg.startsWith('--port='))?.split('=')[1] || process.env.PORT,
  3001
);
export const WS_PORT = parsePort(process.env.WS_PORT, 3003);
export const FRONTEND_PORT = parsePort(
  process.argv.find(arg => arg.startsWith('--web-port='))?.split('=')[1] || process.env.FRONTEND_PORT,
  3002
);

export const DEV_MODE = process.env.DEV_MODE === 'true';
export const ELECTROBUN_MODE = process.env.ELECTROBUN === 'true' || !!process.env.ELECTROBUN_DATA_DIR;

// Canonical BUNDECK_* env (no legacy fallbacks).
function envCompat(name: string): string | undefined {
  return process.env[`BUNDECK_${name}`];
}

// Bind of the daemon's Bun.serve instances (API, WS and embedded frontend).
// Secure by default: loopback only. For LAN (panel QR, mobile):
//   - Persistent opt-in (recommended): setting `network.lan_enabled=1`
//     in the DB (Settings → Remote access). Requires a daemon restart.
//   - Env opt-in (dev / one-off override):
//     BUNDECK_BIND=0.0.0.0 (or BUNDECK_BIND_LAN=1)
// dev.sh sets BUNDECK_BIND_LAN=1 when spawning in dev. The Rust launcher NO LONGER
// forces it: on installed builds the env is inherited (normally absent → loopback)
// and the DB setting rules.
// To force loopback even when LAN is on: BUNDECK_BIND=127.0.0.1 (or BUNDECK_BIND_LAN=0).
// Only accepted: '127.0.0.1', 'localhost', '::1', '0.0.0.0' (or BUNDECK_ALLOW_ANY_BIND=1
// for a specific IP). Everything else degrades to loopback with a warning (fail-closed:
// a typo like BUNDECK_BIND=0.0.0 must never open LAN).
export const LAN_ENABLED_SETTING_KEY = 'network.lan_enabled';

export function parseLanEnabled(value: unknown): boolean {
  if (value == null) return false;
  const v = String(value).trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

function resolveBindHost(): string {
  const explicit = envCompat('BIND')?.trim();
  if (explicit) {
    const norm = explicit.toLowerCase();
    if (norm === '127.0.0.1' || norm === 'localhost' || norm === '::1' || norm === '0.0.0.0') return explicit;
    if (envCompat('ALLOW_ANY_BIND') === '1') return explicit;
    console.warn(`[config] BUNDECK_BIND="${explicit}" no reconocido: usando 127.0.0.1 (loopback). Valores válidos: 127.0.0.1, ::1, 0.0.0.0.`);
    return '127.0.0.1';
  }
  const lan = envCompat('BIND_LAN');
  if (lan === '1' || lan === 'true') return '0.0.0.0';
  return '127.0.0.1';
}
export const BIND_HOST = resolveBindHost();
if (process.env.BUNDECK_LOG_BIND === '1' || process.env.DEV_MODE === 'true') {
  console.log(`[config] BIND_HOST=${BIND_HOST}`);
}

/**
 * Effective host after reading the DB (the setting wins over the default,
 * an explicit env wins over everything).
 *
 * Order:
 *  1. Explicit, valid BUNDECK_BIND → that value (or any IP with
 *     BUNDECK_ALLOW_ANY_BIND=1).
 *  2. BUNDECK_BIND_LAN=0/false → forced loopback (explicit opt-out).
 *  3. BUNDECK_BIND_LAN=1/true → 0.0.0.0 (env opt-in, e.g. dev.sh).
 *  4. Setting `network.lan_enabled` in the DB → 0.0.0.0 if enabled.
 *  5. Loopback.
 *
 * `getSetting` is `(k) => string | null` (DatabaseService satisfies it).
 * Without `getSetting` it is equivalent to `BIND_HOST` (env only, for compat/tests).
 */
export function effectiveBindHost(
  getSetting?: (key: string) => string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env['BUNDECK_BIND']?.trim();
  if (explicit) {
    const norm = explicit.toLowerCase();
    if (norm === '127.0.0.1' || norm === 'localhost' || norm === '::1' || norm === '0.0.0.0') return explicit;
    if (env['BUNDECK_ALLOW_ANY_BIND'] === '1') return explicit;
    console.warn(`[config] BUNDECK_BIND="${explicit}" no reconocido: usando 127.0.0.1 (loopback). Valores válidos: 127.0.0.1, ::1, 0.0.0.0.`);
    return '127.0.0.1';
  }
  const lanEnv = env['BUNDECK_BIND_LAN'];
  if (lanEnv === '0' || lanEnv === 'false') return '127.0.0.1';
  if (lanEnv === '1' || lanEnv === 'true') return '0.0.0.0';
  if (getSetting) {
    try {
      if (parseLanEnabled(getSetting(LAN_ENABLED_SETTING_KEY))) return '0.0.0.0';
    } catch { /* when in doubt: loopback */ }
    return '127.0.0.1';
  }
  return BIND_HOST;
}

// Absolute data dir — compatible with Bun --compile and Electrobun.
//
// Canonical: %APPDATA%/BunDeck/data (installed).
// In dev (<repo>/data) the path derives from the checkout.
// Pre-rebrand migration: if the canonical dir still has no db.sqlite but there is
// %APPDATA%/LibreDeck/data/db.sqlite (installations from before the rename), that
// dir is reused so as not to start with a silent empty DB.
function libreDeckLegacyDataDir(): string | null {
  try {
    let base: string | undefined;
    if (process.platform === 'win32') base = process.env.APPDATA || process.env.LOCALAPPDATA;
    else base = process.env.HOME ? join(process.env.HOME, '.local', 'share') : undefined;
    if (!base) return null;
    const dir = join(base, 'LibreDeck', 'data');
    return dir;
  } catch { return null; }
}

export function resolveDataDir(): string {
  const custom = envCompat('DATA_DIR');
  if (custom) return custom;
  if (process.env.ELECTROBUN_DATA_DIR) return join(process.env.ELECTROBUN_DATA_DIR, 'bundeck');
  // Electrobun: Utils.getDataPath() unavailable here, fallback to APPDATA
  const execPath = process.execPath || '';
  const isInstalled = execPath.includes('Program Files') || execPath.includes('Program Files (x86)') || execPath.includes('bundeck');
  if (isInstalled) {
    // Unix (macOS/Linux): no APPDATA; use ~/.local/share/BunDeck/data
    // (same as launcher/src/updater.rs::user_data_dir). It used to fall back to
    // process.cwd()/BunDeck/data, which from Finder is /BunDeck/data
    // (no permission) and the daemon died on startup of the .app.
    if (process.platform !== 'win32') {
      const home = process.env.HOME;
      if (home) {
        const canonical = join(home, '.local', 'share', 'BunDeck', 'data');
        try {
          const legacy = libreDeckLegacyDataDir();
          if (
            legacy &&
            !existsSync(join(canonical, 'db.sqlite')) &&
            existsSync(join(legacy, 'db.sqlite'))
          ) return legacy;
        } catch { /* no fs: canonical */ }
        return canonical;
      }
      // No HOME: last resort, cwd (better than /BunDeck/data).
      return join(process.cwd(), 'BunDeck', 'data');
    }
    const base = process.env.APPDATA || process.env.LOCALAPPDATA || process.cwd();
    const canonical = join(base, 'BunDeck', 'data');
    // Only if the canonical dir lacks a DB and the legacy one has data: reusing
    // the legacy one avoids the "silent empty DB" after the rebrand.
    try {
      const legacy = libreDeckLegacyDataDir();
      if (
        legacy &&
        !existsSync(join(canonical, 'db.sqlite')) &&
        existsSync(join(legacy, 'db.sqlite'))
      ) return legacy;
    } catch { /* no fs: canonical */ }
    return canonical;
  }
  // Dev: daemon/src -> ../../data (projectRoot/data) absolute, not relative
  return join(import.meta.dir, '..', '..', 'data');
}

export const config = {
  apiPort: API_PORT,
  wsPort: WS_PORT,
  frontendPort: FRONTEND_PORT,
  devMode: DEV_MODE,
  electrobunMode: ELECTROBUN_MODE,
} as const;
