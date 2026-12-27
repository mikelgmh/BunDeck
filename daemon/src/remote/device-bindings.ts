/**
 * device-bindings.ts — Links a stable `deviceId` (WS `hello`) with the
 * access session that authorized it (remote UI or LAN invite).
 *
 * Rationale: devices are NO longer created by hand; they are detected HW or
 * accepted browsers. When a session is revoked (`RemotePane`), the
 * device must disappear from the list AND be barred from entering.
 * Since the token and the `deviceId` live in different layers (relay vs WS), the
 * `hello` registers the `deviceId → token prefix` link here.
 *
 * Persistence: settings (no new tables).
 * - `remote.ui.device.<deviceId>` = prefix (8 chars) of the UI token.
 * - `remote.lan.device.<deviceId>` = prefix (8 chars) of the LAN token.
 * Only the prefix is stored: enough to revoke and never exposes the secret.
 */

import type { DatabaseService } from '../db';

const UI_DEVICE_PREFIX = 'remote.ui.device.';
const LAN_DEVICE_PREFIX = 'remote.lan.device.';

export type BindingKind = 'ui' | 'lan';

function keyFor(kind: BindingKind, deviceId: string): string {
  return `${kind === 'ui' ? UI_DEVICE_PREFIX : LAN_DEVICE_PREFIX}${deviceId}`;
}

/** 8-char prefix listed by the APIs (the full token never leaves). */
export function tokenPrefix(token: string): string {
  return String(token ?? '').slice(0, 8);
}

/**
 * Records that `deviceId` entered with `token` (stores only the prefix).
 * Does not validate: the caller already validated the token.
 */
export function bindDeviceToToken(
  db: DatabaseService,
  kind: BindingKind,
  deviceId: string,
  token: string,
): void {
  const id = String(deviceId ?? '').trim();
  const prefix = tokenPrefix(token);
  if (!id || !prefix) return;
  try {
    db.setSetting(keyFor(kind, id), prefix);
  } catch { /* best-effort */ }
}

/** Token prefix bound to a device (or null if never registered). */
export function boundPrefixForDevice(
  db: DatabaseService,
  kind: BindingKind,
  deviceId: string,
): string | null {
  try {
    const v = db.getSetting(keyFor(kind, String(deviceId ?? '')));
    return v && v.length > 0 ? v : null;
  } catch {
    return null;
  }
}

/** All deviceIds bound to a token prefix (usually one). */
export function devicesForTokenPrefix(
  db: DatabaseService,
  kind: BindingKind,
  prefix: string,
): string[] {
  const want = String(prefix ?? '').slice(0, 8);
  if (!want) return [];
  let all: Record<string, string> = {};
  try {
    all = db.getAllSettings();
  } catch {
    return [];
  }
  const ns = kind === 'ui' ? UI_DEVICE_PREFIX : LAN_DEVICE_PREFIX;
  const out: string[] = [];
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(ns)) continue;
    if (String(v ?? '').slice(0, 8) !== want) continue;
    const deviceId = k.slice(ns.length);
    if (deviceId) out.push(deviceId);
  }
  return out;
}

/** Forgets a device's bindings (when deleted or re-bound). */
export function unbindDevice(db: DatabaseService, deviceId: string): void {
  for (const kind of ['ui', 'lan'] as const) {
    try {
      db.deleteSetting(keyFor(kind, String(deviceId ?? '')));
    } catch { /* noop */ }
  }
}
