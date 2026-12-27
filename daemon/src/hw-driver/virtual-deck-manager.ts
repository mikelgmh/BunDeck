/**
 * virtual-deck-manager.ts — Ciclo de vida del Virtual Deck SIMULADOR dev
 * (item 234). Dueño único de la conexión virtual dentro del daemon:
 *
 * - Solo existe con la flag explícita `BUNDECK_VIRTUAL_DECK=1` (también
 *   se acepta `true`). Sin flag: ningún dispositivo virtual aparece en
 *   home ni en logs como conectado, y las rutas dev responden 404
 *   (salvo `state`, que reporta `enabled:false` para que la UI se oculte).
 * - Con flag: crea un `VirtualStreamDeck` + una instancia PROPIA de
 *   `StreamDeckDriver` (deviceId `virtual-plus-1` / `virtual-plus-xl-1`,
 *   sesión `device_sessions` separada) registrada en el multi-deck, así
 *   que coexiste con el físico sin pisarse (cada una sigue SU asignación).
 * - Al desconectar borra su fila `devices`, su sesión y sus asignaciones
 *   (efímeras de dev; documentación en la PR): sin flag al arrancar se
 *   limpian restos de un arranque anterior con la feature activa.
 *   OJO: usa `db.deleteDevice` directo, NO `forgetDeviceEverywhere`:
 *   olvidar crea tombstone anti-resurrección pensado para dispositivos
 *   reales; aquí reconectar debe poder recrear la fila.
 * - Inyección y guiones deterministas: eventos emitidos sobre el falso
 *   en orden; los únicos tempos son esperas reales entre eventos del
 *   guion (`atMs`) y los timers del PressTracker real del driver.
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

/** Evento de guion/inyección (forma aceptada por la API dev y los tests). */
export interface VirtualScriptEvent {
  /** Milisegundos desde el inicio del guion (espera real incremental). */
  atMs?: number;
  type:
    | 'buttonDown' | 'buttonUp'
    | 'encoderDown' | 'encoderUp'
    | 'rotate'
    | 'lcdShortPress' | 'lcdLongPress' | 'lcdSwipe';
  /** Botón (buttonDown/buttonUp). */
  index?: number;
  /** Dial (encoderDown/encoderUp/rotate). */
  encoderIndex?: number;
  /** Ticks con signo para `rotate` (positivo = horario). */
  amount?: number;
  /** Posición en píxeles de la ventana para taps de tira. */
  x?: number;
  y?: number;
  /** Barrido de tira: origen/destino en píxeles de ventana. */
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
  /** Broadcast opcional (lo inyecta la API con el wsManager en cada llamada). */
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
   * Limpia restos de arranques anteriores (sin flag): filas `devices`,
   * sesiones y asignaciones de ids `virtual-plus*`. Sin flag el virtual
   * no debe dejar rastro en la home del usuario final.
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
    } catch { /* sin BD: nada que limpiar */ }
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
    } catch { /* best-effort: la sesión del driver manda */ }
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
   * Conecta el simulador del modelo dado (reconectar con otro modelo
   * reemplaza la conexión anterior limpiando su fila/sesión efímeras).
   * Exige la flag: sin ella lanza (la API traduce a 404).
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
    // Tap de resueltos: el log en vivo mezcla emitidos + resueltos.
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

  /** Desconecta y borra fila/sesión/asignaciones efímeras del virtual. */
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

  /** Arranque del daemon: con flag, conecta el modelo por defecto. */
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

  /** Inyecta UN evento en el falso (si no hay conexión, error claro). */
  injectOne(evt: VirtualScriptEvent): void {
    const deck = this.deck;
    if (!deck || deck.isClosed()) {
      throw new Error('Virtual Deck dev no conectado (POST /devices/virtual-deck/connect)');
    }
    injectIntoDeck(deck, evt);
  }

  /**
   * Ejecuta un guion ordenado: espera REAL incremental entre eventos
   * (`atMs` desde el inicio; delta nunca negativo) y emite en orden.
   * Sin timers ocultos en el falso: determinista salvo timestamps.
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
