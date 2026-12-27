/**
 * virtual-streamdeck.ts — Falso objeto Julusian para el simulador dev
 * (item 234, informe 229 Parte D).
 *
 * Vive ENTRE la librería `@elgato-stream-deck/node` y el driver: expone
 * la misma superficie que el driver consume de un `StreamDeck` real
 * (`CONTROLS`/`modelInfo`, eventos `down`/`up`/`rotate`/`lcdShortPress`/
 * `lcdLongPress`/`lcdSwipe`, y métodos de pintado como CAPTURA). Así el
 * camino completo driver → PressTracker → flujos → pintado se ejercita
 * sin hardware, y lo pintado queda accesible para la UI dev y los tests.
 *
 * Geometría: se intenta leer `DEVICE_MODEL_INFO[modelId].controls` de la
 * propia librería instalada (plus y plus-xl salen de las mismas
 * CONTROLS, sin geometría propia); si el import falla (binario
 * compilado sin el paquete, entorno sin binding), se usa un espejo
 * verificado de esas CONTROLS (plus: 8 botones 4×2 @120px, 4 encoders,
 * tira 800×100; plus-xl: 36 botones 9×4 @112px, 6 encoders, tira
 * 1200×100). El espejo NO es una segunda fuente de verdad en tiempo de
 * ejecución más allá del fallback: en dev normal manda la librería.
 *
 * Sin timers propios: los únicos tempos son los del PressTracker real
 * del driver (esperas cortas reales en guiones/tests; ver el manager).
 */

import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';

export type VirtualDeckModelId = 'plus' | 'plus-xl';

export const VIRTUAL_DECK_MODEL_IDS: VirtualDeckModelId[] = ['plus', 'plus-xl'];

/** deviceId de sesión del simulador por modelo (inconfundible, no `virt:`). */
export function virtualDeckDeviceId(modelId: VirtualDeckModelId): string {
  return `virtual-${modelId}-1`;
}

export interface VirtualControl {
  type: 'button' | 'encoder' | 'lcd-segment';
  index: number;
  row?: number;
  column?: number;
  hidIndex?: number;
  feedbackType?: string;
  pixelSize?: { width: number; height: number };
  columnSpan?: number;
  rowSpan?: number;
  drawRegions?: boolean;
  hasLed?: boolean;
  ledRingSteps?: number;
  [key: string]: unknown;
}

/** Evento emitido por el falso (log en vivo de la UI dev y de tests). */
export interface VirtualDeckEvent {
  /** Secuencia monótona por instancia (determinista entre ejecuciones). */
  seq: number;
  ts: number;
  type:
    | 'down' | 'up' | 'rotate'
    | 'lcdShortPress' | 'lcdLongPress' | 'lcdSwipe';
  controlType?: string;
  index?: number;
  encoderIndex?: number;
  /** Solo `rotate`: ticks con signo (positivo = horario). */
  amount?: number;
  position?: { x: number; y: number };
  from?: { x: number; y: number };
  to?: { x: number; y: number };
}

/** Evento ya RESUELTO por el driver (pressType/trigger), vía tap. */
export interface VirtualResolvedEvent {
  seq: number;
  ts: number;
  control: 'button' | 'encoder';
  index: number;
  trigger?: string;
  pressType?: string;
  ticks?: number;
  deviceId: string;
}

export interface CapturedKey {
  index: number;
  /** Firma corta del contenido capturado (hash del buffer o `color:r,g,b`). */
  sig: string;
  format: string;
  width: number | null;
  height: number | null;
  len: number;
  color: [number, number, number] | null;
  /** Buffer RGB copiado (null en fills por color sólido). */
  buffer: Buffer | null;
  /** Nº de escrituras capturadas en esta tecla (fills). */
  writes: number;
}

export interface CapturedSegment {
  index: number;
  sig: string;
  x: number;
  y: number;
  width: number;
  height: number;
  len: number;
  buffer: Buffer | null;
  writes: number;
}

const MAX_EVENT_LOG = 500;

/** Espejo verificado de `DEVICE_MODEL_INFO` 7.9 (solo fallback sin lib). */
function fallbackControls(modelId: VirtualDeckModelId): VirtualControl[] {
  if (modelId === 'plus-xl') {
    const btns: VirtualControl[] = Array.from({ length: 36 }, (_, i) => ({
      type: 'button', index: i, hidIndex: i, column: i % 9, row: Math.floor(i / 9),
      feedbackType: 'lcd', pixelSize: { width: 112, height: 112 },
    }));
    const lcd: VirtualControl = {
      type: 'lcd-segment', id: 0, index: 0, column: 0, row: 4, columnSpan: 9, rowSpan: 1,
      pixelSize: { width: 1200, height: 100 }, drawRegions: true,
    };
    const encs: VirtualControl[] = Array.from({ length: 6 }, (_, i) => ({
      type: 'encoder', index: i, hidIndex: i, column: i * 2, row: 5, hasLed: false, ledRingSteps: 0,
    }));
    return [...btns, lcd, ...encs];
  }
  const btns: VirtualControl[] = Array.from({ length: 8 }, (_, i) => ({
    type: 'button', index: i, hidIndex: i, column: i % 4, row: Math.floor(i / 4),
    feedbackType: 'lcd', pixelSize: { width: 120, height: 120 },
  }));
  const lcd: VirtualControl = {
    type: 'lcd-segment', id: 0, index: 0, column: 0, row: 2, columnSpan: 4, rowSpan: 1,
    pixelSize: { width: 800, height: 100 }, drawRegions: true,
  };
  const encs: VirtualControl[] = Array.from({ length: 4 }, (_, i) => ({
    type: 'encoder', index: i, hidIndex: i, column: i, row: 3, hasLed: false, ledRingSteps: 0,
  }));
  return [...btns, lcd, ...encs];
}

/** Clona las CONTROLS de la librería (objetos planos JSON) o el espejo. */
async function loadControls(modelId: VirtualDeckModelId): Promise<VirtualControl[]> {
  try {
    const mod: any = await import('@elgato-stream-deck/node');
    const info = mod?.DEVICE_MODEL_INFO?.[modelId];
    const controls = info?.controls;
    if (Array.isArray(controls) && controls.length > 0) {
      return JSON.parse(JSON.stringify(controls)) as VirtualControl[];
    }
  } catch { /* binario sin paquete/binding: espejo verificado */ }
  return fallbackControls(modelId);
}

function toBuffer(b: unknown): Buffer {
  if (Buffer.isBuffer(b)) return Buffer.from(b);
  if (b instanceof Uint8Array) return Buffer.from(b);
  return Buffer.alloc(0);
}

function sigOf(buf: Buffer): string {
  return createHash('sha1').update(buf).digest('hex').slice(0, 16);
}

export class VirtualStreamDeck extends EventEmitter {
  readonly modelId: VirtualDeckModelId;
  readonly deviceId: string;
  /** Superficie Julusian: controles del modelo (mismos que la lib). */
  CONTROLS: VirtualControl[];
  /** Superficie Julusian: identidad del modelo (`modelInfo.id`). */
  modelInfo: { id: string; name: string; controls: VirtualControl[] };
  /** Compat con el campo deprecado que el driver también lee. */
  MODEL: string;

  private closed = false;
  private brightness = 100;
  private readonly keys = new Map<number, CapturedKey>();
  private readonly segments = new Map<number, CapturedSegment>();
  private fullWindow: { lcdIndex: number; buffer: Buffer; sig: string; writes: number } | null = null;
  private readonly eventLog: VirtualDeckEvent[] = [];
  private readonly resolvedLog: VirtualResolvedEvent[] = [];
  private seq = 0;
  private readonly anyListeners = new Set<(e: VirtualDeckEvent | VirtualResolvedEvent) => void>();

  private constructor(modelId: VirtualDeckModelId, controls: VirtualControl[]) {
    super();
    this.modelId = modelId;
    this.deviceId = virtualDeckDeviceId(modelId);
    this.CONTROLS = controls;
    this.modelInfo = {
      id: modelId,
      name: modelId === 'plus-xl' ? 'Stream Deck + XL (virtual dev)' : 'Stream Deck + (virtual dev)',
      controls,
    };
    this.MODEL = modelId;
    // Teclas/segmentos arrancan sin pintar (pantalla en blanco).
    for (const c of controls) {
      if (c.type === 'button') {
        this.keys.set(c.index, {
          index: c.index, sig: '', format: '', width: c.pixelSize?.width ?? null,
          height: c.pixelSize?.height ?? null, len: 0, color: null, buffer: null, writes: 0,
        });
      }
    }
    const lcd = controls.find((c) => c.type === 'lcd-segment');
    const numEnc = controls.filter((c) => c.type === 'encoder').length;
    if (lcd && numEnc > 0) {
      const pw = lcd.pixelSize?.width ?? 0;
      const segW = pw > 0 ? Math.floor(pw / numEnc) : 200;
      for (let i = 0; i < numEnc; i++) {
        this.segments.set(i, {
          index: i, sig: '', x: i * segW, y: 0, width: segW,
          height: lcd.pixelSize?.height ?? 100, len: 0, buffer: null, writes: 0,
        });
      }
    }
  }

  /**
   * Crea un virtual del modelo dado: CONTROLS desde la librería Julusian
   * instalada si es importable; espejo verificado en caso contrario.
   */
  static async create(modelId: VirtualDeckModelId = 'plus'): Promise<VirtualStreamDeck> {
    const id = modelId === 'plus-xl' ? 'plus-xl' : 'plus';
    const controls = await loadControls(id);
    return new VirtualStreamDeck(id, controls);
  }

  // ---- Geometría (para API/UI/tests) -------------------------------------

  get buttons(): VirtualControl[] {
    return this.CONTROLS.filter((c) => c.type === 'button');
  }

  get encoders(): VirtualControl[] {
    return this.CONTROLS.filter((c) => c.type === 'encoder');
  }

  get lcdControl(): VirtualControl | null {
    return this.CONTROLS.find((c) => c.type === 'lcd-segment') ?? null;
  }

  getGrid(): { cols: number; rows: number } {
    const btns = this.buttons;
    if (!btns.length) return { cols: 0, rows: 0 };
    const cols = Math.max(...btns.map((c) => c.column ?? 0)) - Math.min(...btns.map((c) => c.column ?? 0)) + 1;
    const rows = Math.max(...btns.map((c) => c.row ?? 0)) - Math.min(...btns.map((c) => c.row ?? 0)) + 1;
    return { cols, rows };
  }

  getStripGeometry(): { lcdIndex: number; windowWidth: number; windowHeight: number; segmentWidth: number; segmentHeight: number; numEncoders: number } | null {
    const lcd = this.lcdControl;
    if (!lcd) return null;
    const numEncoders = this.encoders.length;
    const windowWidth = lcd.pixelSize?.width ?? numEncoders * 200;
    const windowHeight = lcd.pixelSize?.height ?? 100;
    return {
      lcdIndex: Number(lcd.index ?? 0),
      windowWidth, windowHeight,
      segmentWidth: numEncoders > 0 ? Math.floor(windowWidth / numEncoders) : windowWidth,
      segmentHeight: windowHeight, numEncoders,
    };
  }

  encoderIndexAtX(x: number): number | null {
    const geo = this.getStripGeometry();
    if (!geo || !Number.isFinite(x) || x < 0 || x >= geo.windowWidth) return null;
    const idx = Math.floor(x / geo.segmentWidth);
    return idx >= 0 && idx < geo.numEncoders ? idx : null;
  }

  private buttonControl(index: number): VirtualControl {
    const c = this.buttons.find((b) => b.index === index);
    if (!c) throw new RangeError(`virtual deck ${this.modelId}: no button at index ${index}`);
    return c;
  }

  private encoderControl(index: number): VirtualControl {
    const c = this.encoders.find((e) => e.index === index);
    if (!c) throw new RangeError(`virtual deck ${this.modelId}: no encoder at index ${index}`);
    return c;
  }

  private lcdSegmentControl(): VirtualControl {
    const c = this.lcdControl;
    if (!c) throw new RangeError(`virtual deck ${this.modelId}: no lcd-segment control`);
    return c;
  }

  // ---- Registro de eventos ------------------------------------------------

  private record(e: Omit<VirtualDeckEvent, 'seq' | 'ts'>): VirtualDeckEvent {
    const full: VirtualDeckEvent = { ...e, seq: ++this.seq, ts: Date.now() };
    this.eventLog.push(full);
    if (this.eventLog.length > MAX_EVENT_LOG) this.eventLog.splice(0, this.eventLog.length - MAX_EVENT_LOG);
    for (const cb of this.anyListeners) {
      try { cb(full); } catch { /* noop */ }
    }
    return full;
  }

  /** Escucha TODOS los eventos emitidos y resueltos (log en vivo dev). */
  onAny(cb: (e: VirtualDeckEvent | VirtualResolvedEvent) => void): () => void {
    this.anyListeners.add(cb);
    return () => { this.anyListeners.delete(cb); };
  }

  /** Lo llama el manager vía el tap del driver con el gesto ya resuelto. */
  recordResolved(e: Omit<VirtualResolvedEvent, 'seq' | 'ts'>): VirtualResolvedEvent {
    const full: VirtualResolvedEvent = { ...e, seq: ++this.seq, ts: Date.now() };
    this.resolvedLog.push(full);
    if (this.resolvedLog.length > MAX_EVENT_LOG) this.resolvedLog.splice(0, this.resolvedLog.length - MAX_EVENT_LOG);
    for (const cb of this.anyListeners) {
      try { cb(full); } catch { /* noop */ }
    }
    return full;
  }

  getEventLog(): VirtualDeckEvent[] {
    return [...this.eventLog];
  }

  getResolvedLog(): VirtualResolvedEvent[] {
    return [...this.resolvedLog];
  }

  /** Limpia capturas y logs (guiones deterministas: misma secuencia ×2). */
  resetCaptures(): void {
    for (const k of this.keys.values()) {
      k.sig = ''; k.format = ''; k.len = 0; k.color = null; k.buffer = null; k.writes = 0;
    }
    for (const s of this.segments.values()) {
      s.sig = ''; s.len = 0; s.buffer = null; s.writes = 0;
    }
    this.fullWindow = null;
    this.eventLog.length = 0;
    this.resolvedLog.length = 0;
    this.seq = 0;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error(`virtual deck ${this.deviceId} is closed`);
  }

  // ---- Emisión de eventos (superficie Julusian) ----------------------------

  buttonDown(index: number): void {
    this.assertOpen();
    const control = this.buttonControl(index);
    this.record({ type: 'down', controlType: 'button', index });
    this.emit('down', control);
  }

  buttonUp(index: number): void {
    this.assertOpen();
    const control = this.buttonControl(index);
    this.record({ type: 'up', controlType: 'button', index });
    this.emit('up', control);
  }

  encoderDown(index: number): void {
    this.assertOpen();
    const control = this.encoderControl(index);
    this.record({ type: 'down', controlType: 'encoder', index, encoderIndex: index });
    this.emit('down', control);
  }

  encoderUp(index: number): void {
    this.assertOpen();
    const control = this.encoderControl(index);
    this.record({ type: 'up', controlType: 'encoder', index, encoderIndex: index });
    this.emit('up', control);
  }

  /** Rotación: `amount` con signo (positivo = horario, como la lib). */
  rotate(index: number, amount: number): void {
    this.assertOpen();
    const control = this.encoderControl(index);
    const n = Math.trunc(Number(amount));
    if (!Number.isFinite(n)) throw new RangeError(`virtual deck rotate: amount no finito (${amount})`);
    this.record({ type: 'rotate', controlType: 'encoder', encoderIndex: index, amount: n });
    this.emit('rotate', control, n);
  }

  lcdShortPress(position: { x: number; y: number }): void {
    this.assertOpen();
    const control = this.lcdSegmentControl();
    const pos = { x: Number(position?.x), y: Number(position?.y) };
    this.record({ type: 'lcdShortPress', controlType: 'lcd-segment', position: pos });
    this.emit('lcdShortPress', control, pos);
  }

  lcdLongPress(position: { x: number; y: number }): void {
    this.assertOpen();
    const control = this.lcdSegmentControl();
    const pos = { x: Number(position?.x), y: Number(position?.y) };
    this.record({ type: 'lcdLongPress', controlType: 'lcd-segment', position: pos });
    this.emit('lcdLongPress', control, pos);
  }

  lcdSwipe(from: { x: number; y: number }, to: { x: number; y: number }): void {
    this.assertOpen();
    const control = this.lcdSegmentControl();
    const f = { x: Number(from?.x), y: Number(from?.y) };
    const t = { x: Number(to?.x), y: Number(to?.y) };
    this.record({ type: 'lcdSwipe', controlType: 'lcd-segment', position: f, from: f, to: t });
    this.emit('lcdSwipe', control, f, t);
  }

  // ---- Captura de pintado (superficie Julusian de escritura) ---------------

  async fillKeyBuffer(index: number, buffer: unknown, opts?: { format?: string }): Promise<void> {
    this.assertOpen();
    if (!this.keys.has(index)) throw new RangeError(`virtual deck fillKeyBuffer: no button at index ${index}`);
    const buf = toBuffer(buffer);
    const prev = this.keys.get(index)!;
    const fmt = String(opts?.format ?? 'rgb');
    this.keys.set(index, {
      ...prev, buffer: buf, sig: sigOf(buf), format: fmt, len: buf.length,
      color: null, writes: prev.writes + 1,
      width: prev.width, height: prev.height,
    });
  }

  async fillKeyColor(index: number, r: number, g: number, b: number): Promise<void> {
    this.assertOpen();
    if (!this.keys.has(index)) throw new RangeError(`virtual deck fillKeyColor: no button at index ${index}`);
    const prev = this.keys.get(index)!;
    const rgb: [number, number, number] = [r, g, b];
    this.keys.set(index, {
      ...prev, buffer: null, color: rgb, format: 'color',
      sig: `color:${r},${g},${b}`, len: 0, writes: prev.writes + 1,
    });
  }

  async fillLcd(lcdIndex: number, buffer: unknown, opts?: { format?: string }): Promise<void> {
    this.assertOpen();
    const buf = toBuffer(buffer);
    const prevWrites = this.fullWindow?.writes ?? 0;
    this.fullWindow = { lcdIndex, buffer: buf, sig: sigOf(buf), writes: prevWrites + 1 };
    // La ventana completa define también el contenido por segmento en la
    // UI: se refleja en cada segmento capturable si el formato es RGB de
    // la ventana entera (filas entrelazadas: la UI decodifica la ventana;
    // el buffer por segmento queda como la ventana para no inventar
    // píxeles). Los fills por región (fillLcdRegion) sí son por segmento.
    void opts;
  }

  async fillLcdRegion(
    lcdIndex: number, x: number, y: number, buffer: unknown,
    opts?: { width?: number; height?: number; format?: string },
  ): Promise<void> {
    this.assertOpen();
    const geo = this.getStripGeometry();
    const segIdx = geo ? this.encoderIndexAtX(Number(x)) : null;
    if (segIdx === null) {
      throw new RangeError(`virtual deck fillLcdRegion: x=${x} fuera de la tira`);
    }
    const buf = toBuffer(buffer);
    const prev = this.segments.get(segIdx);
    const width = Number(opts?.width) || prev?.width || geo!.segmentWidth;
    const height = Number(opts?.height) || prev?.height || geo!.segmentHeight;
    this.segments.set(segIdx, {
      index: segIdx, sig: `${sigOf(buf)}@${Number(x)},${Number(y)}:${width}x${height}`,
      x: Number(x), y: Number(y), width, height, len: buf.length,
      buffer: buf, writes: (prev?.writes ?? 0) + 1,
    });
    void lcdIndex;
  }

  async clearLcdSegment(lcdIndex: number): Promise<void> {
    this.assertOpen();
    void lcdIndex;
    for (const s of this.segments.values()) {
      s.sig = ''; s.len = 0; s.buffer = null; s.writes += 1;
    }
    this.fullWindow = null;
  }

  async clearPanel(): Promise<void> {
    this.assertOpen();
    for (const k of this.keys.values()) {
      k.sig = ''; k.len = 0; k.color = null; k.buffer = null; k.writes += 1;
    }
    for (const s of this.segments.values()) {
      s.sig = ''; s.len = 0; s.buffer = null; s.writes += 1;
    }
    this.fullWindow = null;
  }

  async setBrightness(n: number): Promise<void> {
    this.assertOpen();
    this.brightness = Math.min(100, Math.max(0, Math.trunc(Number(n) || 0)));
  }

  getBrightness(): number {
    return this.brightness;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.removeAllListeners();
  }

  isClosed(): boolean {
    return this.closed;
  }

  // ---- Snapshot para API/UI/tests -------------------------------------------

  getCapturedKey(index: number): CapturedKey | null {
    const k = this.keys.get(index);
    return k ? { ...k } : null;
  }

  getCapturedSegment(index: number): CapturedSegment | null {
    const s = this.segments.get(index);
    if (s) return { ...s };
    if (this.fullWindow) {
      const geo = this.getStripGeometry();
      if (geo && index >= 0 && index < geo.numEncoders) {
        return {
          index, sig: this.fullWindow.sig, x: index * geo.segmentWidth, y: 0,
          width: geo.segmentWidth, height: geo.segmentHeight,
          len: this.fullWindow.buffer.length, buffer: this.fullWindow.buffer,
          writes: this.fullWindow.writes,
        };
      }
    }
    return null;
  }

  getFullWindow(): { lcdIndex: number; sig: string; writes: number; len: number } | null {
    if (!this.fullWindow) return null;
    return {
      lcdIndex: this.fullWindow.lcdIndex, sig: this.fullWindow.sig,
      writes: this.fullWindow.writes, len: this.fullWindow.buffer.length,
    };
  }
}
