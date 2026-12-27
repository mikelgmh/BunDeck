/**
 * virtual-deck-definitions.ts — user Virtual Deck definitions (item 241).
 *
 * A definition is a `devices` row (kind `deck`, own `virtual-deck-<uuid>`
 * id, model `mk2` = keys 5x3 or `plus` = 4x2 + 4 dials + strip) plus a
 * per-device settings JSON in the daemon `settings` table under
 * `devices.<id>.virtualDeck` (same pattern as the HW display settings
 * `devices.<id>.brightness|dimAfterSec|...`). Pure helpers only: the
 * CRUD handler lives in `api/virtual-decks.ts`.
 *
 * Namespace safety: product ids start with `virtual-deck-`. The dev
 * simulator ids (`virtual-plus-1`, item 234) and physical ids
 * (`streamdeck-local`, `hw:...`) never match.
 */

export type VirtualDeckScale = 'S' | 'M' | 'L';

export interface VirtualDeckSettings {
  /** False = paused: the supervisor must not run this deck. */
  enabled: boolean;
  /** Rest opacity in percent, 15..90 (default 40). */
  opacityRest: number;
  /** Always-on-top while visible (default true). */
  alwaysOnTop: boolean;
  /** UI scale step; `scaleFactor` is the numeric multiplier. */
  scale: VirtualDeckScale;
  scaleFactor: number;
  /** Spawn at launcher start (default OFF: opt-in start). */
  autostart: boolean;
  /**
   * Last reported window visibility (item 245): `true` after the
   * binary's hello / tray Show, `false` after the in-window Close
   * button / tray Hide, `null` when never reported. The launcher
   * supervisor reads it so a Close is not respawned on the next poll
   * (an explicit `false` sticks even for autostart decks).
   */
  windowShown: boolean | null;
}

export const VIRTUAL_DECK_DEFAULT_SETTINGS: VirtualDeckSettings = {
  enabled: true,
  opacityRest: 40,
  alwaysOnTop: true,
  scale: 'M',
  scaleFactor: 1,
  autostart: false,
  windowShown: null,
};

export const VIRTUAL_DECK_SCALE_FACTORS: Record<VirtualDeckScale, number> = {
  S: 0.75,
  M: 1,
  L: 1.25,
};

export interface VirtualDeckModelSpec {
  /** Row model: `mk2` (keys) or `plus`. */
  model: string;
  /** User-facing emulated model name. */
  virtualModel: 'keys' | 'plus';
  cols: number;
  rows: number;
  encoders: number;
  lcdSegments: number;
}

export const VIRTUAL_DECK_MODELS: Record<'keys' | 'plus', VirtualDeckModelSpec> = {
  keys: { model: 'mk2', virtualModel: 'keys', cols: 5, rows: 3, encoders: 0, lcdSegments: 0 },
  plus: { model: 'plus', virtualModel: 'plus', cols: 4, rows: 2, encoders: 4, lcdSegments: 1 },
};

/** Is this id a product (user) Virtual Deck, never the dev simulator? */
export function isProductVirtualDeckId(deviceId: unknown): boolean {
  const id = String(deviceId ?? '');
  return id.startsWith('virtual-deck-') && id.length > 'virtual-deck-'.length && id.length <= 80;
}

/** Settings key holding the per-device virtual settings JSON. */
export function virtualDeckSettingsKey(deviceId: string): string {
  return `devices.${deviceId}.virtualDeck`;
}

/** Settings key holding the last web "Probar" request (ISO timestamp). */
export function virtualDeckTestKey(deviceId: string): string {
  return `devices.${deviceId}.virtualDeckTestAt`;
}

/**
 * Settings key holding a pending "reset position" request (ISO
 * timestamp, item 241 review F6). The launcher supervisor consumes
 * it (clears saved bounds, restarts the process); the daemon deletes
 * it when the deck's next hello arrives (same ack as the test key).
 */
export function virtualDeckResetKey(deviceId: string): string {
  return `devices.${deviceId}.virtualDeckResetAt`;
}

function asBool(v: unknown, fallback: boolean): boolean {
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  return fallback;
}

function normalizeScale(v: unknown): VirtualDeckScale {
  const s = String(v ?? '').trim().toUpperCase();
  return s === 'S' || s === 'L' ? s : 'M';
}

/**
 * Tolerant read of a stored settings JSON (never throws): missing or
 * invalid fields fall back to defaults (opacity clamped to 15..90).
 * Strict range validation for writes lives in `cleanVirtualDeckPatch`.
 */
export function parseVirtualDeckSettings(raw: string | null | undefined): VirtualDeckSettings {
  const d = VIRTUAL_DECK_DEFAULT_SETTINGS;
  if (!raw) return { ...d };
  let v: any = null;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ...d };
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...d };
  const opacityRaw = Number(v.opacityRest);
  const opacityRest = Number.isFinite(opacityRaw)
    ? Math.min(90, Math.max(15, Math.round(opacityRaw)))
    : d.opacityRest;
  const scale = normalizeScale(v.scale);
  return {
    enabled: asBool(v.enabled, d.enabled),
    opacityRest,
    alwaysOnTop: asBool(v.alwaysOnTop, d.alwaysOnTop),
    scale,
    scaleFactor: VIRTUAL_DECK_SCALE_FACTORS[scale],
    autostart: asBool(v.autostart, d.autostart),
    // Tri-state: absent/null in storage stays `null` (never reported).
    windowShown: typeof v.windowShown === 'boolean' ? v.windowShown : null,
  };
}

/** Normalizes a create/PUT `model` input; null when invalid. */
export function normalizeVirtualDeckModel(input: unknown): VirtualDeckModelSpec | null {
  if (input === undefined || input === null) return VIRTUAL_DECK_MODELS.keys;
  const m = String(input).trim().toLowerCase();
  if (m === '' || m === 'keys' || m === 'mk2' || m === 'virtual-keys') return VIRTUAL_DECK_MODELS.keys;
  if (m === 'plus' || m === 'virtual-plus') return VIRTUAL_DECK_MODELS.plus;
  return null;
}

export interface VirtualDeckPatch {
  name?: string;
  modelSpec?: VirtualDeckModelSpec;
  settings?: Partial<VirtualDeckSettings>;
}

function cleanBoolField(body: any, key: string): { ok: boolean; value?: boolean; error?: string } {
  const v = body?.[key];
  if (v === undefined) return { ok: true };
  if (v === true || v === 1) return { ok: true, value: true };
  if (v === false || v === 0) return { ok: true, value: false };
  return { ok: false, error: `${key} must be a boolean` };
}

/**
 * Strict validation of a create/PUT body (ranges enforced on write).
 * `opacityRest` must be an integer in 15..90; `scale` one of S/M/L;
 * `enabled` and its inverse `paused` must not conflict.
 */
export function cleanVirtualDeckPatch(body: any): { ok: boolean; error?: string; value?: VirtualDeckPatch } {
  const out: VirtualDeckPatch = {};
  const settings: Partial<VirtualDeckSettings> = {};

  if (body?.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return { ok: false, error: 'name is required' };
    }
    out.name = body.name.trim().slice(0, 80);
  }

  if (body?.model !== undefined) {
    const spec = normalizeVirtualDeckModel(body.model);
    if (!spec) return { ok: false, error: 'model must be one of: keys, plus' };
    out.modelSpec = spec;
  }

  const enabled = cleanBoolField(body, 'enabled');
  if (!enabled.ok) return { ok: false, error: enabled.error };
  const paused = cleanBoolField(body, 'paused');
  if (!paused.ok) return { ok: false, error: paused.error };
  if (enabled.value !== undefined && paused.value !== undefined && enabled.value === paused.value) {
    return { ok: false, error: 'enabled and paused contradict each other' };
  }
  if (enabled.value !== undefined) settings.enabled = enabled.value;
  else if (paused.value !== undefined) settings.enabled = !paused.value;

  if (body?.opacityRest !== undefined) {
    const n = body.opacityRest;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 15 || n > 90) {
      return { ok: false, error: 'opacityRest must be an integer between 15 and 90' };
    }
    settings.opacityRest = n;
  }

  const top = cleanBoolField(body, 'alwaysOnTop');
  if (!top.ok) return { ok: false, error: top.error };
  if (top.value !== undefined) settings.alwaysOnTop = top.value;

  const auto = cleanBoolField(body, 'autostart');
  if (!auto.ok) return { ok: false, error: auto.error };
  if (auto.value !== undefined) settings.autostart = auto.value;

  const shown = cleanBoolField(body, 'windowShown');
  if (!shown.ok) return { ok: false, error: shown.error };
  if (shown.value !== undefined) settings.windowShown = shown.value;

  if (body?.scale !== undefined) {
    const s = String(body.scale).trim().toUpperCase();
    if (s !== 'S' && s !== 'M' && s !== 'L') {
      return { ok: false, error: 'scale must be one of: S, M, L' };
    }
    settings.scale = s as VirtualDeckScale;
    settings.scaleFactor = VIRTUAL_DECK_SCALE_FACTORS[s as VirtualDeckScale];
  }

  if (Object.keys(settings).length > 0) out.settings = settings;
  return { ok: true, value: out };
}

/** Merges a validated partial over current settings (recomputes factor). */
export function mergeVirtualDeckSettings(
  current: VirtualDeckSettings,
  patch: Partial<VirtualDeckSettings> | undefined,
): VirtualDeckSettings {
  if (!patch) return { ...current };
  const next: VirtualDeckSettings = { ...current, ...patch };
  next.scaleFactor = VIRTUAL_DECK_SCALE_FACTORS[next.scale];
  return next;
}

/** Suggested default name: first free `Virtual Deck N` among `taken`. */
export function suggestedVirtualDeckName(takenNames: Iterable<string>): string {
  const taken = new Set([...takenNames].map((n) => String(n).trim()));
  let n = 1;
  while (taken.has(`Virtual Deck ${n}`)) n += 1;
  return `Virtual Deck ${n}`;
}

/** Public definition shape returned by the API and read by the launcher. */
export function buildVirtualDeckDefinition(opts: {
  row: any;
  settings: VirtualDeckSettings;
  online: boolean;
  lastSeen?: number | null;
  testRequestedAt?: string | null;
  resetRequestedAt?: string | null;
}): any {
  const row = opts.row;
  const spec = row?.model === 'plus' ? VIRTUAL_DECK_MODELS.plus : VIRTUAL_DECK_MODELS.keys;
  const s = opts.settings;
  return {
    id: row.id,
    deviceId: row.id,
    name: row.name,
    kind: row.kind ?? 'deck',
    model: row.model ?? spec.model,
    virtualModel: spec.virtualModel,
    cols: Number(row.cols ?? spec.cols),
    rows: Number(row.rows ?? spec.rows),
    encoders: spec.encoders,
    lcdSegments: spec.lcdSegments,
    enabled: s.enabled,
    paused: !s.enabled,
    opacityRest: s.opacityRest,
    alwaysOnTop: s.alwaysOnTop,
    scale: s.scale,
    scaleFactor: s.scaleFactor,
    autostart: s.autostart,
    windowShown: s.windowShown ?? null,
    online: !!opts.online,
    lastSeen: opts.lastSeen ?? null,
    testRequestedAt: opts.testRequestedAt ?? null,
    resetRequestedAt: opts.resetRequestedAt ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}
