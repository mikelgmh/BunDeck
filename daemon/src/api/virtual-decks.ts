/**
 * User Virtual Deck definitions (item 241, Phase 3):
 *
 * - `GET    /api/v1/virtual-decks` — definitions (created rows incl.
 *   window-closed/paused ones) with REAL online state from WS.
 * - `POST   /api/v1/virtual-decks` `{name?, model?: 'keys'|'plus', ...settings?}`
 *   — creates row `virtual-deck-<uuid>` (server-generated) + default
 *   per-device settings (`devices.<id>.virtualDeck`, autostart OFF).
 * - `GET    /api/v1/virtual-decks/:id`
 * - `PUT    /api/v1/virtual-decks/:id` — rename / model / settings
 *   (validated ranges: opacityRest 15..90, scale S|M|L).
 * - `DELETE /api/v1/virtual-decks/:id` — row + session + settings out,
 *   screen assignments released, pages NEVER deleted. The running
 *   binary for that deviceId is stopped by the launcher supervisor on
 *   its next poll (~5 s: the device disappears from the definitions it
 *   reconciles); the id is tombstoned so a racing hello cannot
 *   resurrect the row in between.
 * - `POST   /api/v1/virtual-decks/:id/test` — "Probar": online → targeted
 *   `virtualdeck.test` flash; offline → records a test request the
 *   launcher supervisor consumes to spawn the window. Paused → 409.
 * - `POST   /api/v1/virtual-decks/:id/reset-position` — records a reset
 *   request; the supervisor clears saved bounds and restarts a live
 *   process. Both pending keys are cleared by the daemon on the deck's
 *   next hello (consumption ack, review F5/F6).
 *
 * Path is plural `virtual-decks` on purpose: the dev simulator keeps
 * `/api/v1/devices/virtual-deck/*` (item 234, flag-gated) untouched.
 * Rows created by a Phase 1/2 binary hello (`virtual-deck-*` ids,
 * current daemon provisions them as `deck`) are definitions too: they
 * list with default settings, no migration. Legacy `browser`-kind
 * hello artifacts are excluded (see `productRows`).
 */
import { v4 as uuidv4 } from 'uuid';
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';
import { isHardwareDeviceId, isVirtualDevDeviceId } from '../devices';
import {
  VIRTUAL_DECK_DEFAULT_SETTINGS,
  VIRTUAL_DECK_MODELS,
  buildVirtualDeckDefinition,
  cleanVirtualDeckPatch,
  isProductVirtualDeckId,
  mergeVirtualDeckSettings,
  parseVirtualDeckSettings,
  suggestedVirtualDeckName,
  virtualDeckResetKey,
  virtualDeckSettingsKey,
  virtualDeckTestKey,
  type VirtualDeckSettings,
} from '../virtual-deck-definitions';

function readSettings(db: any, deviceId: string): VirtualDeckSettings {
  try {
    return parseVirtualDeckSettings(db.getSetting(virtualDeckSettingsKey(deviceId)));
  } catch {
    return { ...VIRTUAL_DECK_DEFAULT_SETTINGS };
  }
}

function writeSettings(db: any, deviceId: string, settings: VirtualDeckSettings): void {
  db.setSetting(virtualDeckSettingsKey(deviceId), JSON.stringify({
    enabled: settings.enabled,
    opacityRest: settings.opacityRest,
    alwaysOnTop: settings.alwaysOnTop,
    scale: settings.scale,
    autostart: settings.autostart,
    windowShown: settings.windowShown ?? null,
  }));
}

function productRows(db: any): any[] {
  try {
    // A definition is a `deck`-kind row (created through this API, or
    // hello-provisioned as a deck by the current daemon). Legacy
    // `browser`-kind `virtual-deck-*` rows are pre-item-239 hello
    // artifacts from throwaway binary runs: they are NOT definitions,
    // so they neither render a settings block nor spawn a window. They
    // stay deletable by id (GET/DELETE below only check the id shape).
    // Ids are deduped defensively: one block per deck, always.
    const seen = new Set<string>();
    return (db.listDevices() ?? []).filter((d: any) => {
      const id = String(d?.id ?? '');
      if (!isProductVirtualDeckId(id)) return false;
      if (String(d?.kind ?? '') !== 'deck') return false;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  } catch {
    return [];
  }
}

function onlineIds(services: any): Set<string> {
  const out = new Set<string>();
  try {
    for (const v of services?.wsManager?.getSessions?.() ?? []) {
      if (v?.connected && v?.deviceId) out.add(String(v.deviceId));
    }
  } catch { /* no ws: everyone offline */ }
  return out;
}

function toDefinition(db: any, row: any, online: Set<string>): any {
  let lastSeen: number | null = null;
  let session: any = null;
  try {
    session = db.getDeviceSession(row.id) ?? null;
    lastSeen = session?.updated_at ?? row.updated_at ?? null;
  } catch { /* best-effort */ }
  let testRequestedAt: string | null = null;
  let resetRequestedAt: string | null = null;
  try {
    testRequestedAt = db.getSetting(virtualDeckTestKey(row.id));
    resetRequestedAt = db.getSetting(virtualDeckResetKey(row.id));
  } catch { /* noop */ }
  return buildVirtualDeckDefinition({
    row,
    settings: readSettings(db, row.id),
    online: online.has(String(row.id)),
    lastSeen,
    testRequestedAt,
    resetRequestedAt,
  });
}

/**
 * Deletes a virtual definition WITHOUT touching pages: releases its
 * per-profile screen assignments, closes its session and removes its
 * per-device settings. Exported for tests. Returns the released
 * assignments (profileId + pageId) for the response/undo.
 */
export function deleteVirtualDeckDefinition(
  db: any,
  services: any,
  deviceId: string,
): { deleted: boolean; releasedAssignments: Array<{ profileId: string; pageId: string }> } {
  const id = String(deviceId ?? '');
  const released: Array<{ profileId: string; pageId: string }> = [];
  if (!isProductVirtualDeckId(id)) return { deleted: false, releasedAssignments: released };
  let row: any = null;
  try {
    row = db.getDevice(id);
  } catch { row = null; }
  if (!row) return { deleted: false, releasedAssignments: released };
  try {
    for (const p of db.getProfiles() ?? []) {
      const pageId = db.getAssignments(p.id)?.[id] ?? null;
      if (pageId) released.push({ profileId: p.id, pageId: String(pageId) });
    }
  } catch { /* best-effort snapshot */ }
  // db.deleteDevice removes the assignments rows for this device.
  try { db.deleteDevice(id); } catch { /* noop */ }
  try { db.deleteDeviceSession(id); } catch { /* noop */ }
  try { db.deleteSetting(virtualDeckSettingsKey(id)); } catch { /* noop */ }
  try { db.deleteSetting(virtualDeckTestKey(id)); } catch { /* noop */ }
  try { db.deleteSetting(virtualDeckResetKey(id)); } catch { /* noop */ }
  // Tombstone: a still-running binary reconnecting inside the supervisor
  // poll window must not resurrect the row via hello auto-provision.
  try {
    if (typeof db.rememberDeletedDevice === 'function') {
      db.rememberDeletedDevice({ device_id: id, hw_vid: null, hw_pid: null, hw_serial: null, hw_path: null });
    }
  } catch { /* noop */ }
  try { services?.wsManager?.disconnectDevice?.(id); } catch { /* noop */ }
  try {
    services?.wsManager?.broadcast?.('device.deleted', { deviceId: id }, 'pages');
    services?.wsManager?.broadcast?.('device.offline', { deviceId: id, online: false }, 'devices');
    services?.wsManager?.broadcast?.('assignment.updated', { deviceDeleted: id }, 'pages');
  } catch { /* noop */ }
  return { deleted: true, releasedAssignments: released };
}

const BASE = '/api/v1/virtual-decks';

export const handleVirtualDecks: ApiHandler = async (req, { method, path, db, services }) => {
  if (path !== BASE && !path.startsWith(`${BASE}/`)) return null;

  // ---- List / create ----
  if (path === BASE) {
    if (method === 'GET') {
      const online = onlineIds(services);
      return jsonResponse(productRows(db).map((r) => toDefinition(db, r, online)));
    }
    if (method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as any ?? {};
      const cleaned = cleanVirtualDeckPatch(body);
      if (!cleaned.ok) return jsonResponse({ error: cleaned.error }, 400);
      const spec = cleaned.value?.modelSpec ?? VIRTUAL_DECK_MODELS.keys;
      let id = `virtual-deck-${uuidv4()}`;
      let guard = 0;
      while ((db.getDevice(id) || isHardwareDeviceId(id) || isVirtualDevDeviceId(id)) && guard < 8) {
        id = `virtual-deck-${uuidv4()}`;
        guard += 1;
      }
      const rows = productRows(db);
      const name = cleaned.value?.name
        ?? suggestedVirtualDeckName(rows.map((r) => r.name));
      const created = db.createDevice({
        id, name, kind: 'deck', model: spec.model,
        cols: spec.cols, rows: spec.rows, hw_path: null,
      });
      const settings = mergeVirtualDeckSettings(
        { ...VIRTUAL_DECK_DEFAULT_SETTINGS },
        cleaned.value?.settings,
      );
      writeSettings(db, id, settings);
      try {
        services?.wsManager?.broadcast?.('device.created', { device: created }, 'pages');
      } catch { /* noop */ }
      return jsonResponse(toDefinition(db, created, new Set()), 201);
    }
    return null;
  }

  // ---- One definition ----
  const match = path.match(/^\/api\/v1\/virtual-decks\/([^/]+)(\/(test|reset-position))?$/);
  if (!match) return null;
  const id = decodeURIComponent(match[1]);
  const isTest = match[3] === 'test';
  const isResetPosition = match[3] === 'reset-position';
  if (!isProductVirtualDeckId(id)) {
    return jsonResponse({ error: 'Virtual Deck not found' }, 404);
  }
  const row = db.getDevice(id);
  if (!row) return jsonResponse({ error: 'Virtual Deck not found' }, 404);

  if (isTest) {
    if (method !== 'POST') return null;
    const settings = readSettings(db, id);
    if (!settings.enabled) {
      return jsonResponse(
        { error: 'Virtual Deck paused: enable it to test it.', code: 'VIRTUAL_DECK_PAUSED' },
        409,
      );
    }
    const online = onlineIds(services).has(id);
    if (online) {
      let sent = false;
      try {
        sent = services?.wsManager?.sendToDevice?.(id, {
          type: 'virtualdeck.test',
          payload: { deviceId: id },
        }) ?? false;
      } catch { sent = false; }
      return jsonResponse({ success: true, deviceId: id, online: true, flashed: !!sent });
    }
    const at = new Date().toISOString();
    try { db.setSetting(virtualDeckTestKey(id), at); } catch { /* noop */ }
    return jsonResponse({ success: true, deviceId: id, online: false, pending: true, testRequestedAt: at });
  }

  if (isResetPosition) {
    if (method !== 'POST') return null;
    // Reset position (review F6): record the request; the launcher
    // supervisor clears the saved bounds from the per-device config
    // and restarts a live process so the window re-clamps. Works
    // while paused too (bounds cleared before the next spawn).
    const at = new Date().toISOString();
    try { db.setSetting(virtualDeckResetKey(id), at); } catch { /* noop */ }
    return jsonResponse({ success: true, deviceId: id, resetRequestedAt: at });
  }

  if (method === 'GET') {
    return jsonResponse(toDefinition(db, row, onlineIds(services)));
  }

  if (method === 'PUT') {
    const body = (await req.json().catch(() => ({}))) as any ?? {};
    const cleaned = cleanVirtualDeckPatch(body);
    if (!cleaned.ok) return jsonResponse({ error: cleaned.error }, 400);
    const patch: any = {};
    if (cleaned.value?.name !== undefined) patch.name = cleaned.value.name;
    const spec = cleaned.value?.modelSpec;
    if (spec) {
      patch.model = spec.model;
      patch.cols = spec.cols;
      patch.rows = spec.rows;
    }
    let updated = row;
    if (Object.keys(patch).length > 0) {
      updated = db.updateDevice(id, patch) ?? row;
    }
    if (cleaned.value?.settings) {
      writeSettings(db, id, mergeVirtualDeckSettings(readSettings(db, id), cleaned.value.settings));
    }
    // A geometry change can invalidate assignments (same as PUT /devices).
    let repaired: Record<string, unknown> = {};
    if (spec) {
      try {
        for (const p of db.getProfiles() ?? []) repaired[p.id] = db.repairAssignments(p.id);
      } catch { repaired = {}; }
    }
    try {
      services?.wsManager?.broadcast?.('device.updated', { device: updated }, 'pages');
      if (spec) services?.wsManager?.broadcast?.('assignment.updated', { repaired }, 'pages');
    } catch { /* noop */ }
    return jsonResponse(toDefinition(db, updated, onlineIds(services)));
  }

  if (method === 'DELETE') {
    const { deleted, releasedAssignments } = deleteVirtualDeckDefinition(db, services, id);
    if (!deleted) return jsonResponse({ error: 'Virtual Deck not found' }, 404);
    return jsonResponse({ success: true, deviceId: id, releasedAssignments });
  }

  return null;
};
