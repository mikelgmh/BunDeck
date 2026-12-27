/**
 * virtual-deck-manager.ts — Lifecycle of the dev SIMULATOR Virtual Deck
 * (item 234). Sole owner of the virtual connection inside the daemon:
 *
 * - It only exists with the explicit `BUNDECK_VIRTUAL_DECK=1` flag (also
 *   accepts `true`). Without flag: no virtual device appears on
 *   home or in logs as connected, and dev routes answer 404
 *   (except `state`, which reports `enabled:false` so the UI hides).
 * - With flag: creates a `VirtualStreamDeck` + its OWN `StreamDeckDriver`
 *   instance (deviceId `virtual-plus-1` / `virtual-plus-xl-1`, separate
 *   `device_sessions` session) registered in the multi-deck, so it
 *   coexists with the physical one without interfering (each follows ITS assignment).
 * - On disconnect it deletes its `devices` row, its session and its assignments
 *   (dev-ephemeral; documented in the PR): without the flag at startup,
 *   leftovers from a previous start with the feature active are cleaned up.
 *   NOTE: uses direct `db.deleteDevice`, NOT `forgetDeviceEverywhere`:
 *   forgetting creates an anti-resurrection tombstone meant for real
 *   devices; here reconnecting must be able to recreate the row.
 * - Deterministic injection and scripts: events emitted on the fake
 *   in order; the only timings are real waits between script events
 *   (`atMs`) and the real driver's PressTracker timers.
 */

import { DatabaseService } from '../db';
import { DECK_MODELS } from '../devices';
import {
  StreamDeckDriver,
  registerDeckConnection,
  unregisterDeckConnection,
} from './streamdeck-driver';
import {
  VirtualStreamDeck,
  virtualDeckDeviceId,
  VIRTUAL_DECK_MODEL_IDS,
  type VirtualDeckModelId,
  type VirtualDeckEvent,
} from './virtual-streamdeck';

export type { VirtualDeckModelId } from './virtual-streamdeck';
export { VIRTUAL_DECK_MODEL_IDS } from './virtual-streamdeck';

/** Script/injection event (shape accepted by the dev API and tests). */
export interface VirtualScriptEvent {
  /** Milliseconds since script start (incremental real wait). */
  atMs?: number;
  type:
    | 'buttonDown' | 'buttonUp'
    | 'encoderDown' | 'encoderUp'
    | 'rotate'
    | 'lcdShortPress' | 'lcdLongPress' | 'lcdSwipe';
  /** Button (buttonDown/buttonUp). */
  index?: number;
  /** Dial (encoderDown/encoderUp/rotate). */
  encoderIndex?: number;
  /** Signed ticks for `rotate` (positive = clockwise). */
  amount?: number;
  /** Position in window pixels for strip taps. */
  x?: number;
  y?: number;
  /** Strip sweep: origin/destination in window pixels. */
  from?: { x: number; y: number };
  to?: { x: number; y: number };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function virtualDeckEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env.BUNDECK_VIRTUAL_DECK ?? '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

export function normalizeVirtualModelId(raw: unknown): VirtualDeckModelId {
  return raw === 'plus-xl' ? 'plus-xl' : 'plus';
}

export interface VirtualDeckState {
  enabled: boolean;
  connected: boolean;
  deviceId: string | null;
  modelId: VirtualDeckModelId | null;
  models: VirtualDeckModelId[];
  brightness: number | null;
  grid: { cols: number; rows: number } | null;
  numEncoders: number;
  strip: { windowWidth: number; windowHeight: number; segmentWidth: number; segmentHeight: number; numEncoders: number } | null;
  keys: Array<{ index: number; sig: string; color: [number, number, number] | null; len: number; width: number | null; height: number | null; format: string; writes: number }>;
  segments: Array<{ index: number; sig: string; x: number; y: number; width: number; height: number; len: number; writes: number }>;
  fullWindow: { sig: string; writes: number; len: number } | null;
  events: VirtualDeckEvent[];
  resolved: unknown[];
}

class VirtualDeckManager {
  private deck: VirtualStreamDeck | null = null;
  private driver: StreamDeckDriver | null = null;
  private modelId: VirtualDeckModelId = 'plus';
  private unsubAny: (() => void) | null = null;
  /** Optional broadcast (injected by the API with the wsManager on each call). */
  private broadcaster: ((event: string, payload: any, topic?: string) => void) | null = null;

  isEnabled(): boolean {
    return virtualDeckEnabled();
  }

  isConnected(): boolean {
    return !!this.deck && !this.deck.isClosed() && !!this.driver?.isConnected();
  }

  getDeviceId(): string | null {
    return this.deck ? this.deck.deviceId : null;
  }

  getModelId(): VirtualDeckModelId | null {
    return this.deck ? this.modelId : null;
  }

  getDeck(): VirtualStreamDeck | null {
    return this.deck;
  }

  getDriver(): StreamDeckDriver | null {
    return this.driver;
  }

  setBroadcaster(fn: ((event: string, payload: any, topic?: string) => void) | null): void {
    this.broadcaster = fn;
  }

  private broadcast(event: string, payload: any): void {
    try { this.broadcaster?.(event, payload, 'devices'); } catch { /* noop */ }
  }

  /**
   * Cleans up leftovers from previous starts (without flag): `devices` rows,
   * sessions and assignments for `virtual-plus*` ids. Without the flag the virtual
   * deck must leave no trace on the end user's home.
   */
  cleanupStaleWithoutFlag(db: DatabaseService = new DatabaseService()): number {
    if (this.isEnabled()) return 0;
    let removed = 0;
    try {
      for (const row of db.listDevices()) {
        const id = String((row as any)?.id ?? '');
        if (!id.startsWith('virtual-plus')) continue;
        try { db.deleteDevice(id); removed++; } catch { /* noop */ }
      }
      for (const s of db.listDeviceSessions()) {
        const id = String((s as any)?.device_id ?? '');
        if (!id.startsWith('virtual-plus')) continue;
        try { db.deleteDeviceSession(id); } catch { /* noop */ }
      }
      for (const p of db.getProfiles()) {
        for (const id of Object.keys(db.getAssignments(p.id) ?? {})) {
          if (id.startsWith('virtual-plus')) {
            try { db.clearAssignment(p.id, id); } catch { /* noop */ }
          }
        }
      }
    } catch { /* no DB: nothing to clean up */ }
    return removed;
  }

  private ensureDeviceRow(db: DatabaseService, deviceId: string, modelId: VirtualDeckModelId): void {
    try {
      const model = DECK_MODELS.find((m) => m.id === modelId);
      const label = modelId === 'plus-xl' ? 'Virtual Deck + XL (dev)' : 'Virtual Deck + (dev)';
      if (!db.getDevice(deviceId)) {
        db.createDevice({
          id: deviceId, name: label, kind: 'deck',
          model: modelId, cols: model?.cols ?? null, rows: model?.rows ?? null, hw_path: null,
        } as any);
      } else {
        db.updateDevice(deviceId, {
          name: label, kind: 'deck', model: modelId,
          cols: model?.cols ?? null, rows: model?.rows ?? null, hw_path: null,
        } as any);
      }
    } catch { /* best-effort: the driver's session wins */ }
  }

  private removeDeviceRow(db: DatabaseService, deviceId: string): void {
    try {
      for (const p of db.getProfiles()) {
        try { db.clearAssignment(p.id, deviceId); } catch { /* noop */ }
      }
    } catch { /* noop */ }
    try { db.deleteDeviceSession(deviceId); } catch { /* noop */ }
    try { db.deleteDevice(deviceId); } catch { /* noop */ }
  }

  /**
   * Connects the simulator for the given model (reconnecting with another model
   * replaces the previous connection, cleaning up its ephemeral row/session).
   * Requires the flag: without it, throws (the API translates that to 404).
   */
  async connect(modelIdRaw: unknown = 'plus'): Promise<{ deviceId: string; modelId: VirtualDeckModelId }> {
    if (!this.isEnabled()) {
      throw new Error('Virtual Deck dev feature disabled (set BUNDECK_VIRTUAL_DECK=1)');
    }
    const modelId = normalizeVirtualModelId(modelIdRaw);
    if (this.isConnected() && this.modelId === modelId) {
      return { deviceId: this.deck!.deviceId, modelId };
    }
    if (this.deck || this.driver) {
      await this.disconnect().catch(() => {});
    }
    const deck = await VirtualStreamDeck.create(modelId);
    const driver = new StreamDeckDriver({
      deviceId: deck.deviceId,
      kind: 'virtual',
      sessionName: modelId === 'plus-xl' ? 'Virtual Deck + XL (dev)' : 'Virtual Deck + (dev)',
      sessionKind: 'virtual',
      pressSource: 'virtual-streamdeck',
    });
    this.deck = deck;
    this.driver = driver;
    this.modelId = modelId;
    // Tap of resolved events: the live log mixes emitted + resolved.
    driver.onResolvedPress = (evt) => {
      try { deck.recordResolved(evt); } catch { /* noop */ }
    };
    this.unsubAny = deck.onAny((e) => {
      this.broadcast('virtualdeck.event', { event: e, deviceId: deck.deviceId });
    });
    registerDeckConnection(driver);
    const db = new DatabaseService();
    this.ensureDeviceRow(db, deck.deviceId, modelId);
    try {
      db.upsertDeviceSession({
        device_id: deck.deviceId,
        name: modelId === 'plus-xl' ? 'Virtual Deck + XL (dev)' : 'Virtual Deck + (dev)',
        kind: 'virtual',
      } as any);
    } catch { /* noop */ }
    try {
      await driver.attachVirtualDeck(deck);
    } catch (e) {
      unregisterDeckConnection(driver);
      this.deck = null;
      this.driver = null;
      this.removeDeviceRow(new DatabaseService(), deck.deviceId);
      throw e;
    }
    this.broadcast('device.online', { deviceId: deck.deviceId, online: true, via: 'virtual-deck-dev', modelId });
    return { deviceId: deck.deviceId, modelId };
  }

  /** Disconnects and deletes the virtual deck's ephemeral row/session/assignments. */
  async disconnect(): Promise<boolean> {
    const deck = this.deck;
    const driver = this.driver;
    if (!deck && !driver) return false;
    try { this.unsubAny?.(); } catch { /* noop */ }
    this.unsubAny = null;
    if (driver) {
      try { driver.onResolvedPress = null; } catch { /* noop */ }
      try { await driver.disconnect(); } catch { /* noop */ }
      unregisterDeckConnection(driver);
    }
    this.deck = null;
    this.driver = null;
    const deviceId = deck?.deviceId ?? virtualDeckDeviceId(this.modelId);
    try { this.removeDeviceRow(new DatabaseService(), deviceId); } catch { /* noop */ }
    this.broadcast('device.offline', { deviceId, online: false, via: 'virtual-deck-dev' });
    this.broadcast('device.deleted', { deviceId, virtualDev: true });
    return true;
  }

  /** Daemon startup: with flag, connects the default model. */
  async autoConnect(): Promise<boolean> {
    if (!this.isEnabled()) {
      try { this.cleanupStaleWithoutFlag(); } catch { /* noop */ }
      return false;
    }
    try {
      await this.connect('plus');
      return true;
    } catch (e) {
      console.warn('⚠️ Virtual Deck dev: auto-connect falló:', e instanceof Error ? e.message : e);
      return false;
    }
  }

  /** Injects ONE event into the fake (clear error if there is no connection). */
  injectOne(evt: VirtualScriptEvent): void {
    const deck = this.deck;
    if (!deck || deck.isClosed()) {
      throw new Error('Virtual Deck dev no conectado (POST /devices/virtual-deck/connect)');
    }
    injectIntoDeck(deck, evt);
  }

  /**
   * Runs an ordered script: incremental REAL wait between events
   * (`atMs` from the start; delta never negative) and emits in order.
   * No hidden timers in the fake: deterministic except timestamps.
   */
  async runScript(events: VirtualScriptEvent[]): Promise<{ executed: number }> {
    if (!Array.isArray(events)) throw new Error('events debe ser una lista');
    if (events.length > 1000) throw new Error('events supera el máximo de 1000 por guion');
    const deck = this.deck;
    if (!deck || deck.isClosed()) {
      throw new Error('Virtual Deck dev no conectado (POST /devices/virtual-deck/connect)');
    }
    let prevAt = 0;
    let executed = 0;
    for (const evt of events) {
      const at = Number.isFinite(Number(evt?.atMs)) ? Math.max(0, Number(evt.atMs)) : prevAt;
      const wait = Math.max(0, at - prevAt);
      if (wait > 0) await sleep(wait);
      prevAt = Math.max(prevAt, at);
      injectIntoDeck(deck, evt);
      executed++;
    }
    return { executed };
  }

  getState(): VirtualDeckState {
    const enabled = this.isEnabled();
    const deck = this.deck;
    if (!enabled || !deck) {
      return {
        enabled, connected: false, deviceId: null,
        modelId: enabled ? this.modelId : null,
        models: [...VIRTUAL_DECK_MODEL_IDS],
        brightness: null, grid: null, numEncoders: 0, strip: null,
        keys: [], segments: [], fullWindow: null, events: [], resolved: [],
      };
    }
    const strip = deck.getStripGeometry();
    return {
      enabled: true,
      connected: this.isConnected(),
      deviceId: deck.deviceId,
      modelId: this.modelId,
      models: [...VIRTUAL_DECK_MODEL_IDS],
      brightness: deck.getBrightness(),
      grid: deck.getGrid(),
      numEncoders: deck.encoders.length,
      strip: strip ? {
        windowWidth: strip.windowWidth, windowHeight: strip.windowHeight,
        segmentWidth: strip.segmentWidth, segmentHeight: strip.segmentHeight,
        numEncoders: strip.numEncoders,
      } : null,
      keys: deck.buttons.map((c) => {
        const k = deck.getCapturedKey(c.index);
        return {
          index: c.index, sig: k?.sig ?? '', color: k?.color ?? null,
          len: k?.len ?? 0, width: k?.width ?? c.pixelSize?.width ?? null,
          height: k?.height ?? c.pixelSize?.height ?? null,
          format: k?.format ?? '', writes: k?.writes ?? 0,
        };
      }),
      segments: deck.encoders.map((c) => {
        const s = deck.getCapturedSegment(c.index);
        return {
          index: c.index, sig: s?.sig ?? '', x: s?.x ?? c.index * (strip?.segmentWidth ?? 200),
          y: s?.y ?? 0, width: s?.width ?? strip?.segmentWidth ?? 200,
          height: s?.height ?? strip?.segmentHeight ?? 100,
          len: s?.len ?? 0, writes: s?.writes ?? 0,
        };
      }),
      fullWindow: deck.getFullWindow(),
      events: deck.getEventLog().slice(-200),
      resolved: deck.getResolvedLog().slice(-200) as unknown[],
    };
  }
}

function injectIntoDeck(deck: VirtualStreamDeck, evt: VirtualScriptEvent): void {
  const type = String((evt as any)?.type ?? '');
  switch (type) {
    case 'buttonDown': deck.buttonDown(Number(evt.index)); return;
    case 'buttonUp': deck.buttonUp(Number(evt.index)); return;
    case 'encoderDown': deck.encoderDown(Number(evt.encoderIndex ?? evt.index)); return;
    case 'encoderUp': deck.encoderUp(Number(evt.encoderIndex ?? evt.index)); return;
    case 'rotate': deck.rotate(Number(evt.encoderIndex ?? evt.index), Number(evt.amount ?? 0)); return;
    case 'lcdShortPress': deck.lcdShortPress({ x: Number(evt.x ?? 0), y: Number(evt.y ?? 0) }); return;
    case 'lcdLongPress': deck.lcdLongPress({ x: Number(evt.x ?? 0), y: Number(evt.y ?? 0) }); return;
    case 'lcdSwipe': {
      const from = evt.from ?? { x: Number(evt.x ?? 0), y: Number(evt.y ?? 0) };
      const to = evt.to ?? { x: Number(evt.x ?? 0), y: Number(evt.y ?? 0) };
      deck.lcdSwipe(from, to);
      return;
    }
    default:
      throw new Error(`virtual-deck inject: tipo de evento desconocido «${type}»`);
  }
}

export const virtualDeckManager = new VirtualDeckManager();

export { virtualDeckDeviceId };
