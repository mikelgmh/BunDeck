/**
 * device-display.ts — Per-device brightness + dim + idle for Stream Deck HW.
 *
 * Persistence: daemon settings with a per-device key
 * (`devices.<id>.brightness`, `.dimAfterSec`, `.idleMinutes`, `.idleAction`),
 * same pattern as `input.longpress_ms`. The `<id>` is URI-encoded so
 * that HID paths (`\\?\hid#...`, `/dev/hidraw0`) don't break the key.
 *
 * Everything time-sensitive is pure and injectable (nowMs) so it can be
 * tested with bun:test without HID or real timers. The driver (`streamdeck-driver.ts`)
 * only provides the loop (setInterval) and the painting (native setBrightness from
 * `@elgato-stream-deck/node`, clearPanel/repaint as fallback).
 */

export type IdleAction = 'off' | 'dim' | 'clock';

export const IDLE_ACTIONS: IdleAction[] = ['off', 'dim', 'clock'];

export interface DeviceDisplaySettings {
  /** 0-100. Base level when active. */
  brightness: number;
  /** Seconds without a press before dimming. 0 = never. */
  dimAfterSec: number;
  /** Minutes without a press before the idle action. 0 = never. */
  idleMinutes: number;
  /** What to do at idle: turn off, dim, or show a clock. */
  idleAction: IdleAction;
}

export const DEFAULT_DISPLAY_SETTINGS: DeviceDisplaySettings = {
  brightness: 100,
  dimAfterSec: 0,
  idleMinutes: 0,
  idleAction: 'off',
};

export const DISPLAY_SETTING_FIELDS = ['brightness', 'dimAfterSec', 'idleMinutes', 'idleAction'] as const;
export type DisplaySettingField = (typeof DISPLAY_SETTING_FIELDS)[number];

/** Encodes the device id/path for use inside a setting key. */
export function encodeDeviceKey(deviceId: string): string {
  return encodeURIComponent(String(deviceId ?? ''));
}

/** Setting key for a screen field of a specific device. */
export function displaySettingKey(deviceId: string, field: DisplaySettingField): string {
  return `devices.${encodeDeviceKey(deviceId)}.${field}`;
}

const clampInt = (v: unknown, min: number, max: number, fb: number): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n)) return fb;
  return Math.min(max, Math.max(min, Math.round(n)));
};

/** Brightness 0-100 (100 = factory value / undimmed). */
export function normalizeBrightness(v: unknown): number {
  return clampInt(v, 0, 100, DEFAULT_DISPLAY_SETTINGS.brightness);
}

/** Dimmed level for `dim`: 25 % of the base, floored at 5 so it never turns fully off. */
export function dimLevelFor(brightness: number): number {
  const b = normalizeBrightness(brightness);
  return Math.max(5, Math.round(b * 0.25));
}

export function normalizeDimAfterSec(v: unknown): number {
  // 0 = never; 24 h cap.
  return clampInt(v, 0, 86400, DEFAULT_DISPLAY_SETTINGS.dimAfterSec);
}

export function normalizeIdleMinutes(v: unknown): number {
  // 0 = never; 24 h cap.
  return clampInt(v, 0, 1440, DEFAULT_DISPLAY_SETTINGS.idleMinutes);
}

export function normalizeIdleAction(v: unknown): IdleAction {
  const s = String(v ?? '').toLowerCase();
  return (IDLE_ACTIONS as string[]).includes(s) ? (s as IdleAction) : DEFAULT_DISPLAY_SETTINGS.idleAction;
}

/**
 * Reads a device's settings from a `getSetting` reader
 * (DatabaseService.getSetting in production, a Map in tests).
 * Each device has its own: two different paths never overwrite each other.
 */
export function parseDisplaySettings(
  get: (key: string) => string | null | undefined,
  deviceId: string,
): DeviceDisplaySettings {
  if (!deviceId) return { ...DEFAULT_DISPLAY_SETTINGS };
  const raw = (f: DisplaySettingField) => {
    try {
      return get(displaySettingKey(deviceId, f));
    } catch {
      return null;
    }
  };
  return {
    brightness: normalizeBrightness(raw('brightness')),
    dimAfterSec: normalizeDimAfterSec(raw('dimAfterSec')),
    idleMinutes: normalizeIdleMinutes(raw('idleMinutes')),
    idleAction: normalizeIdleAction(raw('idleAction')),
  };
}

/**
 * Does the device have any saved screen key (`devices.<id>.*`)?
 * Distinguishes "virgin" (never configured → dim/idle disabled) from
 * "configured" (even if only partial: saved values + defaults are kept).
 */
export function hasDisplaySettings(
  get: (key: string) => string | null | undefined,
  deviceId: string,
): boolean {
  if (!deviceId) return false;
  return DISPLAY_SETTING_FIELDS.some((f) => {
    try {
      const v = get(displaySettingKey(deviceId, f));
      return v !== null && v !== undefined;
    } catch {
      return false;
    }
  });
}

/**
 * Effective settings path: with no saved key → brightness 100 with
 * dim/idle disabled (0/0); with ≥1 key → current `parseDisplaySettings`.
 * The POST persists explicitly, so once anything is saved the device
 * is no longer considered virgin.
 */
export function resolveEffectiveDisplaySettings(
  get: (key: string) => string | null | undefined,
  deviceId: string,
): DeviceDisplaySettings {
  if (!deviceId) return { ...DEFAULT_DISPLAY_SETTINGS };
  if (!hasDisplaySettings(get, deviceId)) return { ...DEFAULT_DISPLAY_SETTINGS };
  return parseDisplaySettings(get, deviceId);
}

/** Validates a partial patch (from the API POST). Throws an Error with a clear message if invalid. */
export function validateDisplayPatch(patch: Record<string, unknown>): Partial<DeviceDisplaySettings> {
  const out: Partial<DeviceDisplaySettings> = {};
  if (patch.brightness !== undefined) {
    if (!Number.isFinite(Number(patch.brightness))) throw new Error('brightness debe ser un entero 0-100');
    out.brightness = normalizeBrightness(patch.brightness);
  }
  if (patch.dimAfterSec !== undefined) {
    if (!Number.isFinite(Number(patch.dimAfterSec))) throw new Error('dimAfterSec debe ser segundos (0 = nunca)');
    out.dimAfterSec = normalizeDimAfterSec(patch.dimAfterSec);
  }
  if (patch.idleMinutes !== undefined) {
    if (!Number.isFinite(Number(patch.idleMinutes))) throw new Error('idleMinutes debe ser minutos (0 = nunca)');
    out.idleMinutes = normalizeIdleMinutes(patch.idleMinutes);
  }
  if (patch.idleAction !== undefined) {
    if (!(IDLE_ACTIONS as string[]).includes(String(patch.idleAction))) {
      throw new Error(`idleAction debe ser una de: ${IDLE_ACTIONS.join(', ')}`);
    }
    out.idleAction = normalizeIdleAction(patch.idleAction);
  }
  return out;
}

export type IdlePhase = 'active' | 'dimmed' | 'idle';

/**
 * Pure phase based on time since last activity. `dim` takes precedence over `idle`
 * when both are configured (dimAfterSec < idleMinutes*60).
 */
export function resolvePhase(
  settings: DeviceDisplaySettings,
  lastActivityMs: number | null,
  nowMs: number,
): IdlePhase {
  if (lastActivityMs == null) return 'active';
  const idleAt =
    settings.idleMinutes > 0 ? lastActivityMs + settings.idleMinutes * 60_000 : Number.POSITIVE_INFINITY;
  const dimAt =
    settings.dimAfterSec > 0 ? lastActivityMs + settings.dimAfterSec * 1000 : Number.POSITIVE_INFINITY;
  if (nowMs >= idleAt) return 'idle';
  if (nowMs >= dimAt) return 'dimmed';
  return 'active';
}

/**
 * Inactivity follower with injectable callbacks (no timers of its own:
 * the driver polls it with its loop and tests advance the clock manually).
 */
export class DeviceIdleTracker {
  private settings: DeviceDisplaySettings;
  private lastActivityMs: number | null = null;
  private phase: IdlePhase = 'active';

  constructor(initial?: Partial<DeviceDisplaySettings>) {
    this.settings = { ...DEFAULT_DISPLAY_SETTINGS, ...initial };
  }

  updateSettings(patch: Partial<DeviceDisplaySettings>): void {
    this.settings = { ...this.settings, ...patch };
  }

  getSettings(): DeviceDisplaySettings {
    return { ...this.settings };
  }

  noteActivity(nowMs: number): void {
    this.lastActivityMs = nowMs;
    this.phase = 'active';
  }

  /**
   * Advances the state to the `nowMs` instant. Returns the new phase only if
   * it changed (so the caller repaints/applies just once).
   */
  poll(nowMs: number): IdlePhase | null {
    const next = resolvePhase(this.settings, this.lastActivityMs, nowMs);
    if (next === this.phase) return null;
    this.phase = next;
    return next;
  }

  currentPhase(): IdlePhase {
    return this.phase;
  }
}
