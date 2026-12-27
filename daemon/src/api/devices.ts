/**
 * Routes for logical devices and per-profile assignments.
 *
 * - `GET/POST /api/v1/devices`, `GET/PUT/DELETE /api/v1/devices/:id`
 * - `GET /api/v1/profiles/:profileId/assignments` → { assignments, repaired }
 * - `PUT /api/v1/profiles/:profileId/assignments` { assignments: {deviceId: pageId|null} }
 *   Validates compatibility (deck = grid + exact size) and replies
 *   422 with the reasons if any assignment is invalid.
 *
 * IMPORTANT: this handler must go BEFORE handleProfiles in the dispatcher,
 * because `/api/v1/profiles/:id/assignments` also matches the profiles prefix.
 */
import { v4 as uuidv4 } from 'uuid';
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';
import {
  checkPageCompatibility,
  resolveDeckSize,
  resolveKeypadSize,
  pickHwDeckForRepaint,
  diagnoseHwPickMiss,
  resolveLiveDeckModelId,
  isHardwareDeviceId,
  isVirtualDevDeviceId,
  isKeypadCaptureMode,
  pageLockedBy,
  validateKeypadLayout,
  KEYPAD_MODELS,
  DECK_MODELS,
  DEFAULT_DECK_MODEL,
  type DeviceKind,
  type KeypadCaptureMode,
} from '../devices';
import { unbindDevice, boundPrefixForDevice } from '../remote/device-bindings';
import { revokeUiSessionByPrefix, notifyTunnelUiUnbind, queueUiUnbind } from '../remote/ui-policy';
import { revokeLanSessionByPrefix } from '../remote/lan-invites';
import { streamDeckDriver, getDeckDriverForDevice } from '../hw-driver/streamdeck-driver';
import { virtualDeckManager, virtualDeckEnabled } from '../hw-driver/virtual-deck-manager';
import { keypadManager } from '../input/keypad-manager';
import {
  isProductVirtualDeckId,
  parseVirtualDeckSettings,
  virtualDeckSettingsKey,
} from '../virtual-deck-definitions';

const KINDS: DeviceKind[] = ['deck', 'phone', 'tablet', 'browser', 'keypad'];

/** Loose numeric VID/PID comparison (the column is INTEGER but an
 *  old backup may carry them as TEXT: `'5426'`). */
function numIdEqLoose(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const x = typeof a === 'number' ? a : Number(String(a).trim());
  const y = typeof b === 'number' ? b : Number(String(b).trim());
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

function serialKeyLoose(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/**
 * Adopt idempotency: if a keypad row linked to the same USB
 * identity already exists, it is reused instead of creating a duplicate (double-click,
 * wizard reopening or network retry). Same priority as
 * `matchLogicalDevice` (exact serial > vid+pid without serial); with a serial it does not
 * fall back to loose: they are different devices.
 */
function findDuplicateKeypad(rows: any[], hw: { hw_vid?: unknown; hw_pid?: unknown; hw_serial?: unknown }): any | null {
  const vid = hw?.hw_vid ?? null;
  const pid = hw?.hw_pid ?? null;
  if (vid == null || pid == null) return null;
  const serial = serialKeyLoose(hw?.hw_serial);
  const keypads = (rows ?? []).filter((r) => r?.kind === 'keypad');
  if (serial) {
    return keypads.find((r) =>
      numIdEqLoose((r as any).hw_vid, vid)
      && numIdEqLoose((r as any).hw_pid, pid)
      && serialKeyLoose((r as any).hw_serial) === serial,
    ) ?? null;
  }
  return keypads.find((r) =>
    numIdEqLoose((r as any).hw_vid, vid)
    && numIdEqLoose((r as any).hw_pid, pid)
    && !serialKeyLoose((r as any).hw_serial),
  ) ?? null;
}

/** Shallow equality of deviceId → pageId maps (to avoid re-emitting). */
function assignmentsChanged(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return true;
  return ka.some((k) => b[k] !== a[k]);
}

/**
 * Physical HW row: it always exists (the hardware is never created or deleted).
 * Creates the row if missing (without touching the name if the user renamed it).
 */
function ensureHardwareRow(db: any): void {
  try {
    const id = 'streamdeck-local';
    if (!db.getDevice(id)) {
      db.createDevice({
        id, name: 'Stream Deck', kind: 'deck',
        model: null, cols: null, rows: null, hw_path: null,
      });
    }
    alignHardwareRowWithLiveGeometry(db);
  } catch { /* race: another thread created it */ }
}

/**
 * HW row ↔ real geometry coherence: when the HW is connected and its
 * geometry/path are known, it fills the NULL fields (model/cols/rows/
 * hw_path) of the 'streamdeck-local' row. It never overwrites existing values
 * nor forces a model on mismatch: it only prevents the filter from discarding
 * a valid assignment due to model:null (mk2 5×3 by default). It does not break
 * multi-deck (it only touches the physical HW row).
 *
 * The model is filled from the library's REAL `modelInfo.id`
 * when present (mapped to the BunDeck catalog); `guessDeckModel` by
 * grid remains only as a fallback without modelInfo (a + 4×2 is no longer
 * labelled Neo if there is modelInfo).
 */
export function alignHardwareRowWithLiveGeometry(db: any): void {
  try {
    const row = db.getDevice('streamdeck-local');
    if (!row) return;
    let grid: { cols: number; rows: number } | null = null;
    let connectedPath: string | null = null;
    let libModelId: string | null = null;
    try {
      grid = streamDeckDriver.getGridGeometry();
    } catch { grid = null; }
    try {
      connectedPath = streamDeckDriver.getConnectedDevice?.() ?? null;
    } catch { connectedPath = null; }
    try {
      libModelId = streamDeckDriver.getModelId?.() ?? null;
    } catch { libModelId = null; }
    if (!grid && !connectedPath && !libModelId) return;
    const patch: Record<string, unknown> = {};
    if (grid && (row.cols == null || row.rows == null)) {
      patch.cols = grid.cols;
      patch.rows = grid.rows;
    }
    if (row.model == null) {
      const live = resolveLiveDeckModelId(libModelId, grid);
      if (live) patch.model = live;
    }
    if (connectedPath && (row as any).hw_path == null) patch.hw_path = connectedPath;
    if (Object.keys(patch).length > 0) {
      try {
        db.updateDevice('streamdeck-local', patch);
      } catch { /* noop */ }
    }
  } catch { /* noop */ }
}

/**
 * Unified device list (the only one the UI sees):
 * - Detected hardware (`streamdeck-local` or rows with `hw_path`).
 * - Accepted browsers (auto-provisioned when identified over WS).
 * - Inherited rows with no session (seed/legacy): `manual` source, offline.
 *
 * Adds `online` (live WS), `source` and `lastSeen`. It self-repairs:
 * creates the missing row for each known session (the HW and
 * browsers appear on their own, with no manual registration).
 */
export function buildUnifiedDevices(db: any, services: any): any[] {
  // The physical HW always exists as a row (even if it has never connected).
  ensureHardwareRow(db);
  // Opportunistic hygiene: sessions from contexts that do not return for weeks
  // (incognito, test origins, old guests) are purged so that
  // the self-repair below does not resurrect them as devices.
  // The offline HW keeps its row (ensureHardwareRow) and its assignments;
  // on reconnect it recovers the global view.
  try {
    db.purgeStaleDeviceSessions?.(Date.now() - 30 * 24 * 3600 * 1000);
  } catch { /* best-effort */ }
  // Auto-repair: each persisted session gets its row. Tombstoned ids
  // stay forgotten (explicit DELETE): never resurrect them here.
  // Virtual dev (item 234): without the flag, its residual session does NOT resurrect
  // a row — the simulator cleans its rows/sessions on disconnect and on
  // startup without the flag (virtual-deck-manager.cleanupStaleWithoutFlag).
  const virtualDevEnabled = (() => { try { return virtualDeckEnabled(); } catch { return false; } })();
  try {
    const sessions = db.listDeviceSessions();
    for (const s of sessions) {
      const id = String(s?.device_id ?? '');
      if (!id || id.startsWith('tunnel:')) continue;
      if (isVirtualDevDeviceId(id) && !virtualDevEnabled) continue;
      const sk = String(s?.kind ?? '').toLowerCase();
      if (sk === 'cli' || sk === 'api') continue;
      try {
        if (typeof db.isDeviceForgotten === 'function' && db.isDeviceForgotten(id)) continue;
      } catch { /* best-effort */ }
      if (!db.getDevice(id)) {
        const hw = isHardwareDeviceId(id) || sk === 'hardware' || sk === 'streamdeck' || sk === 'elgato';
        const label = (typeof s?.name === 'string' && s.name.trim())
          ? s.name.trim().slice(0, 80)
          : hw ? 'Stream Deck' : `Navegador ${id.slice(0, 4)}`;
        try {
          db.createDevice({
            id, name: label, kind: hw ? 'deck' : 'browser',
            model: null, cols: null, rows: null, hw_path: null,
          });
        } catch { /* race: another thread created it */ }
      }
    }
  } catch { /* best-effort */ }

  const online = new Set<string>();
  try {
    const views = services?.wsManager?.getSessions?.() ?? [];
    for (const v of views) {
      if (v?.connected && v?.deviceId) online.add(String(v.deviceId));
    }
  } catch { /* no ws: everyone offline */ }
  let hwConnected = false;
  try {
    hwConnected = streamDeckDriver.isConnected();
  } catch { hwConnected = false; }

  let rows: any[] = [];
  try {
    rows = db.listDevices();
  } catch {
    return [];
  }
  const withMeta = rows
    // Virtual dev: the row only exists/counts while the feature is
    // enabled (when turned off it disappears from the end user's home).
    .filter((d: any) => virtualDevEnabled || !isVirtualDevDeviceId(String(d.id)))
    .map((d: any) => {
    const id = String(d.id);
    const isVirtualDev = isVirtualDevDeviceId(id);
    const hw = isHardwareDeviceId(id) || !!d.hw_path || (isVirtualDev && virtualDevEnabled);
    const isKeypad = d.kind === 'keypad';
    let session: any = null;
    try {
      session = db.getDeviceSession(id) ?? null;
    } catch { session = null; }
    let isOnline = hw ? (hwConnected || online.has(id)) : online.has(id);
    try {
      if (isVirtualDev) isOnline = virtualDeckManager.isConnected() && virtualDeckManager.getDeviceId() === id;
    } catch { /* no manager: offline except via WS */ }
    try {
      if (isKeypad && (globalThis as any).__bundeckKeypad?.isPresent?.(id)) isOnline = true;
    } catch { /* no manager: offline except via WS */ }
    const source: 'hardware' | 'browser' | 'keypad' | 'manual' =
      hw ? 'hardware' : isKeypad ? 'keypad' : (session || d.kind === 'browser') ? 'browser' : 'manual';
    // Product Virtual Decks (item 241): distinguishable from physical
    // decks by id prefix (never by a physical serial); their per-device
    // settings travel flat so the home can grey paused/offline rows.
    const isVirtualDeck = isProductVirtualDeckId(id);
    let virtualSettings: ReturnType<typeof parseVirtualDeckSettings> | null = null;
    if (isVirtualDeck) {
      try {
        virtualSettings = parseVirtualDeckSettings(db.getSetting(virtualDeckSettingsKey(id)));
      } catch { virtualSettings = null; }
    }
    return {
      ...d,
      online: isOnline,
      source,
      lastSeen: session?.updated_at ?? d.updated_at ?? null,
      ...(isVirtualDeck
        ? {
            virtualDeck: true,
            virtualModel: d.model === 'plus' ? 'plus' : 'keys',
            enabled: virtualSettings?.enabled ?? true,
            paused: !(virtualSettings?.enabled ?? true),
            opacityRest: virtualSettings?.opacityRest ?? 40,
            alwaysOnTop: virtualSettings?.alwaysOnTop ?? true,
            scale: virtualSettings?.scale ?? 'M',
            autostart: virtualSettings?.autostart ?? false,
          }
        : {}),
    };
  });
  // Stable order for the UI: hardware, keypads, online, the rest (by activity).
  const rank = (d: any) => (d.source === 'hardware' ? 0 : d.source === 'keypad' ? 1 : d.online ? 2 : d.source === 'browser' ? 3 : 4);
  withMeta.sort((a: any, b: any) => rank(a) - rank(b) || (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
  return withMeta;
}

/**
 * Forgetting a device = barring its entry:
 * - Revokes its linked access sessions (remote UI / LAN).
 * - Deletes the `devices` row, persisted session, links and assignments.
 * - Deletes its ghost screens (pages with `lockedByDevice` + buttons).
 * - Closes its live WS connections and notifies over WS (`device.deleted` + presence).
 * Calls from the session revoker use `revokeTokens: false`
 * (the token was already revoked there; avoids duplicate audits).
 * Returns the undo snapshot (device + assignments + locked pages) so the
 * DELETE route can hand it to the frontend.
 */
export function forgetDeviceEverywhere(
  db: any,
  services: any,
  deviceId: string,
  opts?: { revokeTokens?: boolean },
): { forgotten: boolean; snapshot?: any } {
  const id = String(deviceId ?? '');
  if (!id) return { forgotten: false };
  // Physical hardware cannot be forgotten or barred: it always exists.
  if (isHardwareDeviceId(id)) return { forgotten: false };
  let snapshot: any = null;
  try {
    snapshot = db.getDevice(id) ?? null;
    if (!snapshot) return { forgotten: false };
  } catch {
    return { forgotten: false };
  }
  // Snapshot for undo (device + per-profile assignments + locked screens).
  let undo: any = null;
  try {
    const profiles = db.getProfiles();
    undo = {
      device: { ...snapshot },
      assignments: profiles.map((p: any) => ({
        profileId: p.id,
        pageId: db.getAssignments(p.id)[id] ?? null,
      })),
      lockedPages: [] as Array<{ page: any; buttons: any[] }>,
    };
  } catch {
    undo = { device: { ...snapshot }, assignments: [], lockedPages: [] };
  }
  // Phantom screens: pages locked by this device ("add screen") die with
  // it, including their buttons/bindings. Unlink keeps them by design
  // (the orphan row may be re-adopted); only forget cleans them.
  const lockedIds: string[] = [];
  try {
    const seen = new Set<string>();
    const profiles = db.getProfiles();
    for (const p of profiles) {
      let pages: any[] = [];
      try {
        pages = db.getPagesByProfile(p.id) ?? [];
      } catch { continue; }
      for (const pg of pages) {
        if (!pg || seen.has(pg.id)) continue;
        let locker: string | null = null;
        try {
          locker = pageLockedBy((pg as any).data);
        } catch { locker = null; }
        if (locker !== id) continue;
        seen.add(pg.id);
        lockedIds.push(pg.id);
        let buttons: any[] = [];
        try {
          buttons = (db.getButtonsByPage(pg.id) ?? []).map((b: any) => ({ ...b }));
        } catch { buttons = []; }
        undo.lockedPages.push({ page: { ...pg }, buttons });
      }
    }
  } catch { /* best-effort: device row is still forgotten below */ }
  if (opts?.revokeTokens !== false) {
    for (const kind of ['ui', 'lan'] as const) {
      let prefix: string | null = null;
      try {
        prefix = boundPrefixForDevice(db, kind, id);
      } catch { prefix = null; }
      if (!prefix) continue;
      try {
        if (kind === 'ui') {
          const found = revokeUiSessionByPrefix(db, prefix);
          if (found) {
            try { queueUiUnbind(db, found.token, found.session.exp); } catch { /* noop */ }
            notifyTunnelUiUnbind(found.token);
            try { (globalThis as any).__bundeckRemote?.tunnel?.closeRtcForToken?.(found.token); } catch { /* noop */ }
          }
        } else {
          revokeLanSessionByPrefix(db, prefix);
        }
      } catch { /* noop */ }
    }
  }
  try {
    db.deleteDevice(id);
  } catch { /* noop */ }
  // Ghost-device tombstone: remember id + hardware identity so
  // auto-provision, auto-repair and backfill cannot resurrect it.
  // Explicit re-POST with the same id (undo) clears the entry.
  try {
    if (typeof db.rememberDeletedDevice === 'function') {
      db.rememberDeletedDevice({
        device_id: id,
        hw_vid: (snapshot as any)?.hw_vid ?? null,
        hw_pid: (snapshot as any)?.hw_pid ?? null,
        hw_serial: (snapshot as any)?.hw_serial ?? null,
        hw_path: (snapshot as any)?.hw_path ?? null,
      });
    }
  } catch { /* noop */ }
  try {
    db.deleteDeviceSession(id);
  } catch { /* no session: noop */ }
  try {
    unbindDevice(db, id);
  } catch { /* noop */ }
  // Delete the phantom screens (cascade removes buttons + assignments).
  for (const pageId of lockedIds) {
    try {
      db.deletePage(pageId);
    } catch { /* noop */ }
  }
  try {
    services?.wsManager?.disconnectDevice?.(id);
  } catch { /* noop */ }
  try {
    for (const p of db.getProfiles()) db.repairAssignments(p.id);
  } catch { /* noop */ }
  try {
    services?.wsManager?.broadcast?.('device.deleted', { deviceId: id }, 'pages');
    services?.wsManager?.broadcast?.('device.offline', { deviceId: id, online: false }, 'devices');
    services?.wsManager?.broadcast?.('assignment.updated', { deviceDeleted: id }, 'pages');
    for (const pageId of lockedIds) {
      try {
        if (typeof services?.wsManager?.broadcastPageDeleted === 'function') {
          services.wsManager.broadcastPageDeleted(pageId);
        } else {
          services?.wsManager?.broadcast?.('page.deleted', { pageId }, 'pages');
        }
      } catch { /* noop */ }
    }
  } catch { /* noop */ }
  return { forgotten: true, snapshot: undo };
}

function cleanDeviceInput(body: any, isCreate: boolean, existing?: any): { ok: boolean; error?: string; value?: any } {
  const kind = body?.kind ?? (isCreate ? 'phone' : undefined);
  if (kind !== undefined && !KINDS.includes(kind)) {
    return { ok: false, error: `kind debe ser uno de: ${KINDS.join(', ')}` };
  }
  if (isCreate && (typeof body?.name !== 'string' || !body.name.trim())) {
    return { ok: false, error: 'name es obligatorio' };
  }
  const out: any = {};
  if (body?.name !== undefined) out.name = String(body.name).slice(0, 80);
  if (kind !== undefined) out.kind = kind;
  if (body?.model !== undefined) out.model = body.model === null ? null : String(body.model).slice(0, 24);
  for (const k of ['cols', 'rows'] as const) {
    if (body?.[k] !== undefined) {
      if (body[k] === null) {
        out[k] = null;
      } else {
        const n = Math.floor(Number(body[k]));
        // 1..16: the Studio preset (Phase 1) is 16×2, the catalog maximum.
        if (!Number.isFinite(n) || n < 1 || n > 16) {
          return { ok: false, error: `${k} debe estar entre 1 y 16` };
        }
        out[k] = n;
      }
    }
  }
  if (body?.hw_path !== undefined) out.hw_path = body.hw_path === null ? null : String(body.hw_path).slice(0, 300);
  // ---- Keypad (external numpad/macropad, bundeck-input helper) ----
  // In a keypad `model` is not used (the layout is dictated by `layout_model`).
  const targetKind = (body?.kind ?? (isCreate ? 'phone' : existing?.kind)) as DeviceKind | undefined;
  if (targetKind === 'keypad') {
    if (body?.model !== undefined && body.model !== null) {
      return { ok: false, error: 'en kind=keypad usa layout_model (model queda reservado a deck)' };
    }
    // deck→keypad transition: the residual DPRE model paints nothing on a
    // keypad (the size is dictated by layout_model); it is cleared to avoid confusion.
    if (body?.kind === 'keypad' && existing && (existing as any).model != null && body?.model === undefined) {
      out.model = null;
    }
    for (const k of ['hw_vid', 'hw_pid'] as const) {
      if (body?.[k] !== undefined) {
        if (body[k] === null) {
          out[k] = null;
        } else {
          const n = Math.floor(Number(body[k]));
          if (!Number.isInteger(n) || n < 0 || n > 65535) {
            return { ok: false, error: `${k} debe estar entre 0 y 65535` };
          }
          out[k] = n;
        }
      }
    }
    if (body?.hw_serial !== undefined) out.hw_serial = body.hw_serial === null ? null : String(body.hw_serial).slice(0, 128);
    if (body?.capture_mode !== undefined) {
      if (body.capture_mode === null) {
        out.capture_mode = null;
      } else if (!isKeypadCaptureMode(body.capture_mode)) {
        return { ok: false, error: 'capture_mode debe ser uno de: exclusive, shared, hotkey' };
      } else {
        out.capture_mode = body.capture_mode as KeypadCaptureMode;
      }
    }
    if (body?.swallow !== undefined) {
      if (body.swallow === null) {
        out.swallow = null;
      } else if (body.swallow === true || body.swallow === 1) {
        out.swallow = 1;
      } else if (body.swallow === false || body.swallow === 0) {
        out.swallow = 0;
      } else {
        return { ok: false, error: 'swallow debe ser booleano (o 0/1/null)' };
      }
    }
    if (body?.layout_model !== undefined) {
      if (body.layout_model === null) {
        out.layout_model = null;
      } else {
        const id = String(body.layout_model).slice(0, 32);
        if (!KEYPAD_MODELS.some((m) => m.id === id)) {
          return { ok: false, error: `layout_model debe ser uno de: ${KEYPAD_MODELS.map((m) => m.id).join(', ')}` };
        }
        out.layout_model = id;
      }
    }
    if (body?.layout_map !== undefined) {
      if (body.layout_map === null) {
        out.layout_map = null;
      } else if (typeof body.layout_map !== 'object' || Array.isArray(body.layout_map)) {
        return { ok: false, error: 'layout_map debe ser un objeto usage/code → posición (o null)' };
      } else {
        // Effective size: body/existing override > model of body/existing.
        const effCols = out.cols ?? body?.cols ?? existing?.cols ?? null;
        const effRows = out.rows ?? body?.rows ?? existing?.rows ?? null;
        const effModel = out.layout_model ?? body?.layout_model ?? existing?.layout_model ?? existing?.model ?? null;
        const size = Number.isFinite(effCols) && Number.isFinite(effRows)
          ? { cols: Number(effCols), rows: Number(effRows) }
          : resolveKeypadSize({ cols: null, rows: null, layout_model: effModel, model: null });
        const v = validateKeypadLayout(body.layout_map, size);
        if (!v.ok) {
          return { ok: false, error: `layout_map inválido: ${v.errors.map((e) => `${e.key || '∅'}: ${e.problem}`).join('; ')}` };
        }
        out.layout_map = v.parsed;
      }
    }
  }
  // Normalize deck: valid model + effective size resolved from the model,
  // except for an explicit cols/rows override.
  if (targetKind === 'deck' && (isCreate || body?.kind === 'deck' || body?.model !== undefined)) {
    const model = (body?.model ?? out.model ?? DEFAULT_DECK_MODEL) as string;
    const preset = DECK_MODELS.find((m) => m.id === model);
    if (body?.model !== undefined && body.model !== null && !preset) {
      return { ok: false, error: `model debe ser uno de: ${DECK_MODELS.map((m) => m.id).join(', ')}` };
    }
    if (preset) {
      if (out.model === undefined && body?.model === undefined) out.model = preset.id;
      if (body?.cols === undefined && body?.rows === undefined && out.cols === undefined && out.rows === undefined) {
        out.cols = preset.cols;
        out.rows = preset.rows;
      }
    }
  }
  return { ok: true, value: out };
}

export const handleDevices: ApiHandler = async (_req, { url, method, path, db, services }) => {
  // ---- Assignments per profile ----
  const assignMatch = path.match(/^\/api\/v1\/profiles\/([^/]+)\/assignments$/);
  if (assignMatch) {
    const profileId = assignMatch[1];
    const profile = db.getProfile(profileId);
    if (!profile) return jsonResponse({ error: 'Profile not found' }, 404);

    if (method === 'GET') {
      // NOTICE: `assignment.updated` used to be emitted on EVERY GET, even when
      // nothing had changed. Since the frontend itself subscribes and on
      // receiving it refetches (devices-changed → loadAssignments), a self-sustained
      // storm formed (GET → broadcast → GET → …) that exhausted
      // the browser's sockets. It now only notifies if something really changed.
      const before = db.getAssignments(profileId);
      const fixed = db.repairAssignments(profileId);
      const assignments = db.getAssignments(profileId);
      if (assignmentsChanged(before, assignments) || fixed.dropped.length > 0) {
        services.wsManager.broadcast('assignment.updated', { profileId, assignments }, 'pages');
      }
      return jsonResponse({ assignments, repaired: fixed });
    }

    if (method === 'PUT') {
      const body = (await _req.json()) as any ?? {};
      const wanted = body?.assignments;
      if (!wanted || typeof wanted !== 'object' || Array.isArray(wanted)) {
        return jsonResponse({ error: 'assignments (objeto deviceId → pageId|null) requerido' }, 400);
      }      const devices = db.listDevices();
      const byId = new Map(devices.map((d) => [d.id, d]));
      const pages = db.getPagesByProfile(profileId);
      const pageById = new Map(pages.map((p) => [p.id, p]));
      const errors: Array<{ deviceId: string; pageId: string; reason: string }> = [];

      for (const [deviceId, pageId] of Object.entries(wanted)) {
        if (pageId === null) continue;
        const device = byId.get(deviceId);
        if (!device) {
          errors.push({ deviceId, pageId: String(pageId), reason: 'dispositivo no existe' });
          continue;
        }
        const page = pageById.get(String(pageId));
        if (!page) {
          errors.push({ deviceId, pageId: String(pageId), reason: 'página no existe en este perfil' });
          continue;
        }
        const compat = checkPageCompatibility(
          {
            id: page.id,
            profile_id: page.profile_id,
            name: page.name,
            is_folder: page.is_folder,
            parent_id: page.parent_id ?? null,
            grid_cols: page.grid_cols ?? null,
            grid_rows: page.grid_rows ?? null,
            data: page.data,
          },
          {
            id: device.id,
            name: device.name,
            kind: device.kind as DeviceKind,
            model: device.model,
            cols: device.cols,
            rows: device.rows,
            layout_model: (device as any).layout_model ?? null,
            layout_map: (device as any).layout_map ?? null,
          },
          profile.data,
        );
        if (!compat.ok) {
          errors.push({ deviceId, pageId: page.id, reason: compat.why ?? 'incompatible' });
        }
      }

      if (errors.length > 0) {
        return jsonResponse({ error: 'Asignaciones incompatibles', details: errors }, 422);
      }

      for (const [deviceId, pageId] of Object.entries(wanted)) {
        if (!byId.has(deviceId)) continue;
        if (pageId === null) db.clearAssignment(profileId, deviceId);
        else db.setAssignment(profileId, deviceId, String(pageId));
      }
      const fixed = db.repairAssignments(profileId);
      const assignments = db.getAssignments(profileId);
      services.wsManager.broadcast('assignment.updated', { profileId, assignments }, 'pages');
      // The assignment rules: browsers/mobiles whose current view does not
      // match the assigned one open their screen right away (targeted navigation
      // without touching the host's global current). It is compared against
      // the real view (not the map change) to also rescue
      // desynchronized states. The block below moves the HW.
      try {
        const nav = services?.wsManager;
        if (nav && typeof nav.navigatePageTo === 'function') {
          for (const deviceId of Object.keys(wanted)) {
            if (!byId.has(deviceId)) continue;
            if (byId.get(deviceId)?.kind === 'deck') continue;
            const finalPage = assignments[deviceId];
            if (!finalPage) continue;
            let current: string | null = null;
            try {
              current = nav.getSessionView(deviceId)?.pageId ?? null;
            } catch { /* no view: navigate anyway (persists for reconnect) */ }
            if (current === finalPage) continue;
            nav.navigatePageTo({
              pageId: finalPage,
              originDeviceId: null,
              targets: { kind: 'devices', ids: [deviceId] },
              context: { via: 'device-assignment' },
              updateGlobal: false,
            });
          }
        }
      } catch { /* noop */ }
      // The physical HW follows the EXPLICIT assignment (never the reverse): if
      // a deck changed, pin its session and repaint to its final page
      // (post-repair). Without this the "devices" button moved nothing
      // physical. Best-effort: it never breaks the save.
      // NOTICE: no profile guard. The assignment is the user's explicit intent:
      // if they put a page from another profile on the deck, the deck
      // shows it (and its session moves to that profile). The previous guard
      // (`sameProfile`) left the HW pinned to the first page it saw
      // at startup because navigatePageTo never updated its session.
      try {
        let changedDecks = Object.entries(wanted)
          .filter(([id, p]) => p !== null && byId.get(id)?.kind === 'deck')
          .map(([id]) => id);
        // Multi-deck (item 234): decks served by a non-primary connection
        // (secondary physical or virtual dev) follow THEIR assignment
        // on THEIR instance and leave the primary's classic pick (otherwise,
        // assigning the virtual one would move the physical one). The primary keeps
        // the historical path below intact.
        try {
          const routed: string[] = [];
          for (const deckId of changedDecks) {
            const drv: any = getDeckDriverForDevice(deckId);
            if (!drv || drv === (streamDeckDriver as any)) continue;
            const finalPage = assignments[deckId];
            if (!finalPage) continue;
            try {
              await drv.setSessionView({ profileId, pageId: finalPage });
              routed.push(deckId);
            } catch (e) {
              try {
                services.wsManager?.broadcast?.('page.blocked', {
                  pageId: finalPage,
                  reason: e instanceof Error ? e.message : String(e),
                  pageName: db.getPage(finalPage)?.name ?? null,
                }, 'pages');
              } catch { /* noop */ }
              routed.push(deckId);
            }
          }
          if (routed.length) changedDecks = changedDecks.filter((id) => !routed.includes(id));
        } catch { /* noop: falls through to the classic path */ }
        if (changedDecks.length > 0) {
          // Coherence: the HW row follows the known live geometry so that
          // the filter does not discard a valid assignment due to model:null.
          try {
            alignHardwareRowWithLiveGeometry(db);
          } catch { /* noop */ }
          const allDevices = db.listDevices().map((d) => ({
            id: d.id,
            name: d.name,
            kind: d.kind as DeviceKind,
            model: (d as any).model ?? null,
            cols: (d as any).cols ?? null,
            rows: (d as any).rows ?? null,
            hw_path: (d as any).hw_path ?? null,
          }));
          let hwGrid: { cols: number; rows: number } | null = null;
          try {
            hwGrid = streamDeckDriver.getGridGeometry();
          } catch { hwGrid = null; }
          let connectedPath: string | null = null;
          try {
            connectedPath = streamDeckDriver.getConnectedDevice() ?? null;
          } catch { connectedPath = null; }
          const picked = pickHwDeckForRepaint({
            devices: allDevices,
            changedDeckIds: changedDecks,
            connectedPath,
            hwGrid,
          });
          // No silent pick: warn with the reason and fall back to
          // 'streamdeck-local' (or the first changed deck) so the common case
          // of a single deck still repaints. The 200 + save is kept.
          let targetDeck = picked;
          if (!targetDeck) {
            const reason = diagnoseHwPickMiss({
              devices: allDevices,
              changedDeckIds: changedDecks,
              connectedPath,
              hwGrid,
            });
            const fallbackId = changedDecks.includes('streamdeck-local')
              ? 'streamdeck-local'
              : changedDecks[0] ?? null;
            console.warn(
              `⚠️ PUT assignments: sin deck para repintar (${reason}); fallback a '${fallbackId ?? 'ninguno'}'.`,
            );
            targetDeck = fallbackId;
          }
          const finalPage = targetDeck ? assignments[targetDeck] : null;
          if (targetDeck && finalPage) {
            try {
              // Pins the session (memory + table) and repaints if there is HW; with no HW
              // connected it is still saved for the reconnect.
              await streamDeckDriver.setSessionView({ profileId, pageId: finalPage });
              // Compat with the previous path: the assignment to the HW also
              // moved the global current (integrations/driver read it).
              db.setCurrentPage(finalPage);
            } catch (e) {
              // Incompatible with the real HW (e.g. misconfigured model
              // versus the live geometry): warn without breaking the save.
              try {
                services.wsManager?.broadcast?.('page.blocked', {
                  pageId: finalPage,
                  reason: e instanceof Error ? e.message : String(e),
                  pageName: db.getPage(finalPage)?.name ?? null,
                }, 'pages');
              } catch { /* noop */ }
            }
          } else if (targetDeck) {
            console.warn(
              `⚠️ PUT assignments: '${targetDeck}' sin página final tras repair; no se repinta.`,
            );
          }
        }
      } catch { /* noop */ }
      return jsonResponse({ assignments, repaired: fixed });
    }

    return null;
  }

  // ---- Device CRUD ----
  // GET returns the UNIFIED list (hardware + accepted browsers +
  // legacy) with `online`/`source`/`lastSeen`. It is the only one the UI consumes:
  // there are no manual registrations any more (POST remains for restore/undo and MCP).
  if (path === '/api/v1/devices') {
    if (method === 'GET') {
      return jsonResponse(buildUnifiedDevices(db, services));
    }
    if (method === 'POST') {
      const body = (await _req.json()) as any ?? {};
      const cleaned = cleanDeviceInput(body, true);
      if (!cleaned.ok) return jsonResponse({ error: cleaned.error }, 400);
      // Explicit id (undo) wins over orphan reuse: restoring a deleted row
      // must not hijack an unrelated unlink orphan. Duplicate-hw still
      // wins over everything (never two rows for one apparatus).
      const wantId = typeof body?.id === 'string' && body.id.length >= 1 && body.id.length <= 64
        && !db.getDevice(body.id)
        ? body.id as string
        : null;
      // Defence in depth: repeated adopt (double-click, reopening,
      // network retry) with the same USB identity reuses the row instead
      // of creating a duplicate. layout_map is not overwritten: the frontend does a
      // PUT of name/geometry after `reused:true`.
      if ((cleaned.value as any)?.kind === 'keypad'
        && (cleaned.value as any).hw_vid != null
        && (cleaned.value as any).hw_pid != null) {
        let dupe: any = null;
        try {
          dupe = findDuplicateKeypad(db.listDevices(), cleaned.value as any);
        } catch { dupe = null; }
        if (dupe) {
          if (wantId) {
            try {
              if (typeof db.clearDeletedDevice === 'function') db.clearDeletedDevice(wantId);
            } catch { /* noop */ }
          }
          return jsonResponse({ ...dupe, reused: true }, 200);
        }
        // Re-adopt reuses the most recent unlink orphan (hw_* all null)
        // instead of piling up duplicate rows for the same apparatus.
        // Skipped for explicit-id posts (undo restores its own row).
        if (!wantId) {
          try {
            const orphan = typeof db.findMostRecentOrphanKeypad === 'function'
              ? db.findMostRecentOrphanKeypad()
              : null;
            if (orphan) {
              const updated = db.updateDevice((orphan as any).id, cleaned.value);
              try {
                services.wsManager.broadcast('device.updated', { device: updated }, 'pages');
              } catch { /* noop */ }
              return jsonResponse({ ...updated, reused: true }, 200);
            }
          } catch { /* best-effort: fall through to create */ }
        }
      }
      // An explicit id is accepted (undo deletion); if in use it is ignored.
      let id = uuidv4();
      let isUndo = false;
      if (wantId) {
        id = wantId;
        isUndo = true;
      }
      const created = db.createDevice({ id, ...cleaned.value });
      // Explicit re-POST by id (undo) clears the tombstone entry.
      if (isUndo) {
        try {
          if (typeof db.clearDeletedDevice === 'function') db.clearDeletedDevice(id);
        } catch { /* noop */ }
      }
      services.wsManager.broadcast('device.created', { device: created }, 'pages');
      return jsonResponse(created, 201);
    }
    return null;
  }

  const devMatch = path.match(/^\/api\/v1\/devices\/([^/]+)$/);
  if (devMatch) {
    const id = devMatch[1];
    if (method === 'GET') {
      const device = db.getDevice(id);
      if (!device) return jsonResponse({ error: 'Device not found' }, 404);
      const effectiveSize = device.kind === 'keypad'
        ? resolveKeypadSize(device as any)
        : device.kind === 'deck' ? resolveDeckSize(device as any) : null;
      return jsonResponse({ ...device, effectiveSize });
    }
    if (method === 'PUT') {
      const existing = db.getDevice(id);
      if (!existing) return jsonResponse({ error: 'Device not found' }, 404);
      const body = (await _req.json()) as any ?? {};
      // Hardware only supports renaming: its class/geometry are dictated by the
      // detected driver, not manual editing.
      if (isHardwareDeviceId(id)) {
        const forbidden = ['kind', 'model', 'cols', 'rows', 'hw_path'].filter((k) => body?.[k] !== undefined);
        if (forbidden.length > 0) {
          return jsonResponse({ error: `El hardware solo admite renombrar (campos bloqueados: ${forbidden.join(', ')})` }, 400);
        }
      }
      const cleaned = cleanDeviceInput(body, false, existing);
      if (!cleaned.ok) return jsonResponse({ error: cleaned.error }, 400);
      const updated = db.updateDevice(id, cleaned.value);
      // A kind/size change can invalidate assignments in all profiles.
      const profiles = db.getProfiles();
      const repaired: Record<string, unknown> = {};
      for (const p of profiles) {
        repaired[p.id] = db.repairAssignments(p.id);
      }
      services.wsManager.broadcast('device.updated', { device: updated }, 'pages');
      services.wsManager.broadcast('assignment.updated', { repaired }, 'pages');
      // The mapping rules during selective grab: if layout_map /
      // capture_mode / swallow / hw_* of a keypad changed, re-emit the grab with
      // the current allowlist without waiting for reconnection. Best-effort: it never
      // breaks the PUT.
      try {
        if ((existing as any)?.kind === 'keypad') {
          const touched = (cleaned.value ?? {}) as Record<string, unknown>;
          if (['layout_map', 'capture_mode', 'swallow', 'hw_vid', 'hw_pid', 'hw_serial', 'hw_path']
            .some((k) => k in touched)) {
            try { keypadManager.refreshGrab(id); } catch { /* noop */ }
          }
        }
      } catch { /* noop */ }
      return jsonResponse({ device: updated, repaired });
    }
    if (method === 'DELETE') {
      // Physical hardware cannot be deleted or revoked: it always exists.
      if (isHardwareDeviceId(id)) {
        return jsonResponse({ error: 'El hardware no se puede eliminar' }, 403);
      }
      const existing = db.getDevice(id);
      if (!existing) return jsonResponse({ error: 'Device not found' }, 404);
      // Forgetting = barring: it revokes linked sessions, deletes rows and
      // closes their WS connections (see forgetDeviceEverywhere). The returned snapshot
      // (device + assignments + locked screens) feeds frontend undo.
      const { forgotten, snapshot } = forgetDeviceEverywhere(db, services, id);
      if (!forgotten || !snapshot) return jsonResponse({ error: 'Device not found' }, 404);
      // Snapshot for undo in the frontend (recreates device + assignments + screens).
      return jsonResponse({ success: true, snapshot });
    }
    return null;
  }

  void url;
  return null;
};
