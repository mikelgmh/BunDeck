/**
 * system-autostart.ts — persistent startup preferences.
 *
 * FULL FLOW (read before touching):
 * 1. The web (SettingsDialog → useAutostart) does GET/POST
 *    `/api/v1/settings?key=system.autostart` (daemon/src/api/system.ts).
 *    The POST broadcasts WS `settings.changed` (topic `settings`).
 * 2. The value lives in the `settings` table via `DatabaseService`
 *    (daemon/src/db.ts; `false` seed in `defaultSettings`). Never raw SQL
 *    outside DatabaseService.
 * 3. The Rust launcher (launcher/src/autostart.rs) reads that same setting
 *    in its poll every 2s and applies the OS autostart:
 *    Windows HKCU…\Run, Linux ~/.config/autostart/*.desktop,
 *    macOS ~/Library/LaunchAgents/*.plist.
 *    In dev (DEV_MODE=true) it only logs it; it does not touch the system.
 *
 * `system.start_minimized` (`true` seed): when the launcher starts via
 * autostart (or with the `--minimized` flag registered in the OS), it does not show the
 * window: anchor + tray only. The web edits it just like `system.autostart`;
 * the daemon only stores the preference; it never touches the OS.
 *
 * The daemon does NOT touch the OS autostart: it only stores the preference.
 * The launcher owns the OS side; the web is just the switch.
 */

import type { DatabaseService } from './db';

/** Canonical key in the `settings` table. */
export const AUTOSTART_KEY = 'system.autostart';
/** Start the panel minimized (tray only) when starting via autostart. */
export const START_MINIMIZED_KEY = 'system.start_minimized';

/**
 * Normalizes any representation to boolean.
 * Accepts booleans, numbers and usual strings ('true', '1', 'on',
 * 'yes', 'enabled'). Everything else (including null/undefined) is false.
 */
export function parseAutostart(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    // The web stores JSON.stringify(bool) → "true"/"false"; the launcher and
    // older seeds may use "1"/"0".
    try {
      const parsed: unknown = JSON.parse(v);
      if (typeof parsed === 'boolean') return parsed;
      if (typeof parsed === 'number') return parsed !== 0;
    } catch {
      // It was not JSON: continue with the textual comparison below.
    }
    return v === '1' || v === 'true' || v === 'on' || v === 'yes' || v === 'enabled';
  }
  return false;
}

/** Canonical serialization to store in `settings` (always a string). */
export function formatAutostart(enabled: boolean): string {
  return enabled ? 'true' : 'false';
}

/** Reads the preference (false if absent or unreadable). */
export function readAutostart(db: Pick<DatabaseService, 'getSetting'>): boolean {
  try {
    return parseAutostart(db.getSetting(AUTOSTART_KEY));
  } catch {
    return false;
  }
}

/** Stores the preference normalized to 'true'/'false'. */
export function writeAutostart(db: Pick<DatabaseService, 'setSetting'>, enabled: boolean): void {
  db.setSetting(AUTOSTART_KEY, formatAutostart(enabled));
}

/** Reads `system.start_minimized` (true if absent: default ON). */
export function readStartMinimized(db: Pick<DatabaseService, 'getSetting'>): boolean {
  try {
    const raw = db.getSetting(START_MINIMIZED_KEY);
    if (raw === null || raw === undefined) return true;
    return parseStartMinimized(raw);
  } catch {
    return true;
  }
}

/**
 * Normalizes `system.start_minimized` to boolean with fail-open: absent or
 * unreadable → true (automatic startup must not steal the window).
 * Only the explicit off forms ('false', '0', 'no', 'off',
 * 'disabled') give false; everything else (including inherited junk) gives true.
 */
export function parseStartMinimized(raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === '') return true;
    try {
      const parsed: unknown = JSON.parse(v);
      if (typeof parsed === 'boolean') return parsed;
      if (typeof parsed === 'number') return parsed !== 0;
    } catch {
      // It was not JSON: textual comparison with explicit veto.
    }
    if (v === 'false' || v === '0' || v === 'no' || v === 'off' || v === 'disabled') return false;
    return true;
  }
  return true;
}

/** Stores `system.start_minimized` normalized to 'true'/'false'. */
export function writeStartMinimized(db: Pick<DatabaseService, 'setSetting'>, enabled: boolean): void {
  db.setSetting(START_MINIMIZED_KEY, formatAutostart(enabled));
}
