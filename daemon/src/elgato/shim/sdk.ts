/**
 * sdk.ts — Fake `@elgato/streamdeck` (P0 shim, no dependencies).
 *
 * This file is SELF-CONTAINED on purpose (zero imports): `loader-shim.ts`
 * copies/transpiles it to `<plugin>/elgato-shim-sdk.js` and a stub in
 * `node_modules/@elgato/streamdeck` re-exports it, so the plugin's
 * original CodePath runs UNMODIFIED inside the current BunDeck Worker
 * (zero `node` processes, zero `Bun.serve` per plugin).
 *
 * Covered surface (P0):
 * - `action(UUID)` + `SingletonAction` (onKeyDown/Up, onWillAppear/Disappear,
 *   onDidReceiveSettings, onSendToPlugin, onTitleParametersDidChange)
 * - `streamDeck.actions.registerAction(inst)` (decorator style)
 * - `ev.action.setTitle/setImage/setState/showAlert/showOk/getSettings/setSettings`
 * - `streamDeck.settings` get/set + globals
 * - `streamDeck.system.openUrl`, `streamDeck.devices`, `streamDeck.profiles`,
 *   `streamDeck.logger`
 * - `streamDeck.connect()` emits basic `deviceDidConnect`/`applicationDidLaunch`/
 *   `titleParametersDidChange` (log + structured event)
 * - `DialAction` (Encoder actions) maps onto BunDeck encoder flows: a
 *   cw/ccw gesture fires `onDialRotate` once with signed `ticks` +
 *   `pressed` + `coordinates`, a resolved push fires `onDialDown`/
 *   `onDialUp`, and a strip tap fires `onTouchTap` (see `fireKey`).
 *
 * Documented emulations (v1): fixed coordinates {column:0,row:0},
 * `userDesiredState: {}`, `switchToProfile` = notified no-op (emits
 * `profile.switch`), `sendToPropertyInspector` = structured log +
 * `elgato.pi-send` event, `setImage` resolves relative paths against the
 * package but the UI may ignore the binary (the raw state travels in
 * `elgato.state`).
 */

export const ELGATO_SHIM_VERSION = '1.0.0';
export const VIRTUAL_DEVICE_ID = 'LD-VIRTUAL-KEYPAD';
export const VIRTUAL_DEVICE_NAME = 'BunDeck Virtual Keypad';
/** Default hold when BunDeck reports a long press (ms). */
export const LONG_HOLD_MS_DEFAULT = 600;

/** Minimal API the bridge injects (subset of the Worker PluginAPI). */
export interface ShimApi {
  onAction(actionId: string, handler: (params: any, context: any) => Promise<any>): void;
  getSetting(key: string): Promise<string | null> | string | null;
  setSetting(key: string, value: string): Promise<unknown> | unknown;
  log(level: 'info' | 'warn' | 'error' | 'debug', message: string, meta?: any): void;
  emitEvent(eventName: string, payload: any): void;
  setButtonState?(buttonId: string, state: any): void;
}

export interface ShimOptions {
  pluginId: string;
  /** Package subfolder with the Elgato code (for relative setImage). */
  elgatoDir?: string;
  /**
   * Expected actions: [{ shortId (BunDeck), uuid (Elgato), controllers? }].
   * `controllers` mirrors the Elgato manifest declaration (`['Keypad']`,
   * `['Encoder']`, both, ...); absent = unspecified (legacy: every surface
   * is allowed and the registered handlers decide).
   */
  actions?: Array<{ shortId: string; uuid: string; controllers?: string[] }>;
  platform?: string;
  longHoldMs?: number;
}

/** Declared Elgato controllers of an action (null when unspecified). */
export function controllersForAction(
  actions: ShimOptions['actions'],
  uuid: string,
): string[] | null {
  const found = (actions ?? []).find((a) => a?.uuid === uuid);
  if (!found || !Array.isArray(found.controllers)) return null;
  const list = found.controllers.map((c) => String(c)).filter(Boolean);
  return list.length > 0 ? list : null;
}

/** Keypad surface allowed? Unspecified controllers allow every surface. */
export function actionAllowsKeypad(controllers: string[] | null): boolean {
  return controllers === null || controllers.includes('Keypad');
}

/** Encoder surface allowed? Unspecified controllers allow every surface. */
export function actionAllowsEncoder(controllers: string[] | null): boolean {
  return controllers === null || controllers.includes('Encoder');
}

/** BunDeck encoder gesture triggers understood by the dial mapping. */
export const ELGATO_DIAL_TRIGGERS = ['cw', 'ccw', 'push', 'touch', 'longTouch', 'swipe'] as const;

/**
 * Is this BunDeck press context an encoder gesture (rather than a key)?
 * The encoder execution path (`executeEncoderFlow`) always carries the
 * trigger; `encoderIndex` alone is accepted as a fallback signal.
 */
export function isEncoderGestureContext(ctx: any): boolean {
  if (!ctx || typeof ctx !== 'object') return false;
  if (typeof ctx.trigger === 'string' && (ELGATO_DIAL_TRIGGERS as readonly string[]).includes(ctx.trigger)) return true;
  return Number.isInteger(Number(ctx.encoderIndex)) && ctx.encoderIndex !== undefined && ctx.encoderIndex !== null;
}

/**
 * Signed ticks for a rotate gesture: a present, finite context value is
 * authoritative — including explicit 0 (the driver / API already resolved
 * the report total, so no tick is invented). Only when ticks is absent or
 * non-finite do cw/ccw fall back to +1/-1 by trigger.
 */
export function signedDialTicks(ctx: any): number {
  const present = ctx?.ticks !== undefined && ctx?.ticks !== null;
  const raw = Number(ctx?.ticks);
  if (present && Number.isFinite(raw)) return Math.trunc(raw);
  if (ctx?.trigger === 'ccw') return -1;
  if (ctx?.trigger === 'cw') return 1;
  return 0;
}

/**
 * Elgato coordinates of an encoder: an explicit `{column,row}` in the
 * context wins; otherwise the persisted BunDeck encoder model only knows
 * the index, so column = encoderIndex and row = 0 (documented emulation,
 * same spirit as the keypad {0,0} coordinates).
 */
export function dialCoordinatesOf(ctx: any): ElgatoCoordinates {
  const c = ctx?.coordinates;
  if (c && typeof c === 'object') {
    const column = Number(c.column);
    const row = Number(c.row);
    if (Number.isFinite(column) && Number.isFinite(row)) return { column: Math.trunc(column), row: Math.trunc(row) };
  }
  const idx = Number(ctx?.encoderIndex);
  return { column: Number.isFinite(idx) && idx >= 0 ? Math.trunc(idx) : 0, row: 0 };
}

/**
 * Context-id segment for an encoder instance (`encoder-<encoderId|index>`),
 * so `publishVisual` can tell encoder contexts from real button contexts.
 */
export function encoderContextSegment(ctx: any): string {
  const raw = ctx?.encoderId !== undefined && ctx?.encoderId !== null && String(ctx.encoderId)
    ? String(ctx.encoderId)
    : Number.isInteger(Number(ctx?.encoderIndex)) ? String(Math.trunc(Number(ctx.encoderIndex))) : 'deck';
  return `encoder-${raw.replace(/[^A-Za-z0-9_-]+/g, '-')}`;
}

export interface ElgatoCoordinates {
  column: number;
  row: number;
}

export interface TitleParameters {
  fontFamily: string;
  fontSize: number;
  fontStyle: string;
  fontUnderline: boolean;
  showTitle: boolean;
  titleAlignment: string;
  titleColor: string;
}

export interface ActionPayload {
  settings: Record<string, any>;
  coordinates: ElgatoCoordinates;
  state: number;
  userDesiredState: Record<string, any>;
  title: string;
  titleParameters: TitleParameters;
  isInMultiAction: boolean;
}

export interface ElgatoKeyEvent {
  /** Action client bound to the context (setTitle/setImage/...). */
  action: ActionClient;
  /** UUID of the Elgato action. */
  actionId: string;
  context: string;
  device: string;
  payload: ActionPayload;
  /** Alias for `action` (compat). */
  actionClient: ActionClient;
  /** Alias for `action` (compat). */
  actionObj?: ActionClient;
}

export interface VisualSnapshot {
  title: string | null;
  image: string | null;
  state: number | null;
  alerts: number;
  oks: number;
  settings: Record<string, any>;
  appeared: boolean;
  /**
   * Mapped `setFeedback` values (dial actions): `title`/`value` feed only
   * this visual snapshot and the `elgato.feedback` event — they do not
   * paint the strip segment by themselves. Null when no title/value was
   * ever mapped.
   */
  feedback?: { title: string | null; value: unknown } | null;
}

export interface FireKeyResult {
  ok: boolean;
  context: string;
  heldMs: number;
  downCalled: boolean;
  upCalled: boolean;
  visuals: VisualSnapshot;
  /** Gesture actually dispatched: key press or one encoder gesture. */
  gesture?: 'key' | 'dialRotate' | 'dialPush' | 'touchTap' | 'none';
  dialRotateCalled?: boolean;
  dialDownCalled?: boolean;
  dialUpCalled?: boolean;
  touchTapCalled?: boolean;
  /** Set when the press was ignored by the surface guard (no handler ran). */
  skipped?: string;
}

type Handler = (ev: any) => unknown;

interface ActionHandlers {
  keyDown: Handler[];
  keyUp: Handler[];
  willAppear: Handler[];
  willDisappear: Handler[];
  didReceiveSettings: Handler[];
  sendToPlugin: Handler[];
  titleParametersDidChange: Handler[];
  dialRotate: Handler[];
  dialDown: Handler[];
  dialUp: Handler[];
  touchTap: Handler[];
}

interface ContextState {
  seen: boolean;
  settings: Record<string, any>;
  title: string | null;
  image: string | null;
  state: number | null;
  alerts: number;
  oks: number;
  feedbackTitle: string | null;
  feedbackValue: unknown;
  feedbackSeen: boolean;
}

interface ActionRecord {
  uuid: string;
  handlers: ActionHandlers;
  contexts: Map<string, ContextState>;
  dialRejected: boolean;
}

function emptyHandlers(): ActionHandlers {
  return {
    keyDown: [], keyUp: [], willAppear: [], willDisappear: [],
    didReceiveSettings: [], sendToPlugin: [], titleParametersDidChange: [],
    dialRotate: [], dialDown: [], dialUp: [], touchTap: [],
  };
}

/** SDK method name → internal handler slot mapping. */
const METHOD_TO_SLOT = {
  onKeyDown: 'keyDown',
  onKeyUp: 'keyUp',
  onWillAppear: 'willAppear',
  onWillDisappear: 'willDisappear',
  onDidReceiveSettings: 'didReceiveSettings',
  onSendToPlugin: 'sendToPlugin',
  onTitleParametersDidChange: 'titleParametersDidChange',
  onDialRotate: 'dialRotate',
  onDialDown: 'dialDown',
  onDialUp: 'dialUp',
  onTouchTap: 'touchTap',
} as const;

/** Every handler method collected from a registered action instance. */
const ALL_HANDLER_METHODS = [...Object.keys(METHOD_TO_SLOT)] as Array<keyof typeof METHOD_TO_SLOT>;

function defaultTitleParameters(): TitleParameters {
  return {
    fontFamily: 'Arial', fontSize: 12, fontStyle: '', fontUnderline: false,
    showTitle: true, titleAlignment: 'middle', titleColor: '#ffffff',
  };
}

/** Base for Keypad actions (real SDK style). */
export class SingletonAction {
  public manifestId?: string;
  public UUID?: string;
  public actionUUID?: string;
  async onKeyDown(_ev: any): Promise<void> {}
  async onKeyUp(_ev: any): Promise<void> {}
  async onWillAppear(_ev: any): Promise<void> {}
  async onWillDisappear(_ev: any): Promise<void> {}
  async onDidReceiveSettings(_ev: any): Promise<void> {}
  async onSendToPlugin(_ev: any): Promise<void> {}
  async onTitleParametersDidChange(_ev: any): Promise<void> {}
  // Dial handlers live on the base too so dual-controller actions can
  // extend either class and define only the handlers they use.
  async onDialRotate(_ev: any): Promise<void> {}
  async onDialDown(_ev: any): Promise<void> {}
  async onDialUp(_ev: any): Promise<void> {}
  async onTouchTap(_ev: any): Promise<void> {}
}

/**
 * Dial/encoder action. BunDeck encoder flows (cw/ccw/push/touch) map onto
 * these handlers from `fireKey`; the base implementations are no-ops, so
 * registration never throws and an unimplemented gesture is a silent no-op.
 */
export class DialAction extends SingletonAction {}

/** Action client bound to a context (minimal form used by the raw transport). */
export interface RawActionClient {
  setTitle(title: string | null): void;
  setImage(image: string | null): void;
  setState(state: number): void;
  showAlert(): void;
  showOk(): void;
  getSettings(): Promise<Record<string, any>>;
  setSettings(settings: Record<string, any>): Promise<void>;
  sendToPropertyInspector(payload: any): void;
  /** Dial feedback: maps title/value onto the visual snapshot + `elgato.feedback` event (see ActionClient). */
  setFeedback?(feedback: any): void;
  setFeedbackLayout?(layout: any): void;
  setTriggerDescription?(description: any): void;
}

/** Compacta un UUID Elgato a shortId BunDeck (`<plugin>.<short>` → `<short>`). */
export function compactElgatoUuid(pluginId: string, uuid: string): string {
  return compactUuid(pluginId, uuid);
}

/** Generates a BunDeck settingsSchema from default values. */
export function buildSettingsSchema(defaults: Record<string, any> | null | undefined): any | null {
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return null;
  const properties: Record<string, any> = {};
  for (const [k, v] of Object.entries(defaults)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(k)) continue;
    const t = typeof v;
    if (t === 'string') properties[k] = { type: 'string', default: v };
    else if (t === 'number') properties[k] = { type: 'number', default: v };
    else if (t === 'boolean') properties[k] = { type: 'boolean', default: v };
    else if (v !== null && v !== undefined) properties[k] = { type: 'string', default: String(v) };
  }
  if (Object.keys(properties).length === 0) return null;
  return { type: 'object', properties, additionalProperties: true };
}

/** Resolves an Elgato icon/asset (relative to the package) to a usable path. */
export function resolveAssetPath(asset: string | null | undefined, elgatoDir?: string): string | null {
  if (asset === null || asset === undefined) return null;
  const s = String(asset);
  if (!s) return null;
  if (/^(https?:|data:|file:)/i.test(s) || s.startsWith('/')) return s;
  const base = (elgatoDir ?? 'elgato').replace(/\\/g, '/').replace(/\/+$/, '');
  return `${base}/${s.replace(/^\.\//, '').replace(/^\/+/, '')}`;
}

function settingsKey(pluginId: string, uuid: string, context: string): string {
  const safe = (v: string) => String(v).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
  return `elgato.shim.${safe(uuid)}.${safe(context)}`;
}

const globalSettingsKey = (pluginId: string): string => `elgato.shim.${pluginId}.global`;

async function readSetting(api: ShimApi | null, key: string): Promise<string | null> {
  if (!api) return null;
  try {
    const v = await api.getSetting(key);
    return v === undefined ? null : (v as string | null);
  } catch { return null; }
}

async function writeSetting(api: ShimApi | null, key: string, value: string): Promise<void> {
  if (!api) return;
  try { await api.setSetting(key, value); } catch { /* best-effort persistence */ }
}

function logOf(api: ShimApi | null): ShimApi['log'] {
  if (api) return (l, m, meta) => { try { api.log(l, m, meta); } catch {} };
  return (l, m) => { try { console.debug(`[elgato-shim:${l}]`, m); } catch {} };
}

export interface ElgatoShim {
  streamDeck: any;
  action(uuid: string): any;
  fireKey(uuid: string, opts: { params?: any; context?: any }): Promise<FireKeyResult>;
  getVisuals(uuid: string, context: string): VisualSnapshot | null;
  getRegisteredUUIDs(): string[];
  wasDialRejected(uuid: string): boolean;
  bound: boolean;
  /** Raw path: client bound to a context (same persistence/publication). */
  rawAction(uuid: string, context: string): RawActionClient;
  /** Persisted settings of a context (raw path: hydrates willAppear). */
  loadPersistedSettings(uuid: string, context: string): Promise<Record<string, any>>;
  /** BunDeck shortId for an Elgato UUID (or null if unmapped). */
  shortIdFor(uuid: string): string | null;
}

const REGISTRY = '__LD_ELGATO_SHIM_REGISTRY__';

interface RegistryState {
  actions: Map<string, ActionRecord>;
  connectRequested: boolean;
  boundApi: ShimApi | null;
  boundOpts: ShimOptions | null;
}

function registry(): RegistryState {
  const g = globalThis as any;
  if (!g[REGISTRY]) {
    g[REGISTRY] = { actions: new Map(), connectRequested: false, boundApi: null, boundOpts: null } as RegistryState;
  }
  return g[REGISTRY] as RegistryState;
}

function recordFor(uuid: string): ActionRecord {
  const reg = registry();
  let rec = reg.actions.get(uuid);
  if (!rec) {
    rec = { uuid, handlers: emptyHandlers(), contexts: new Map(), dialRejected: false };
    reg.actions.set(uuid, rec);
  }
  return rec;
}

function ctxStateOf(rec: ActionRecord, context: string): ContextState {
  let st = rec.contexts.get(context);
  if (!st) {
    st = {
      seen: false, settings: {}, title: null, image: null, state: null,
      alerts: 0, oks: 0, feedbackTitle: null, feedbackValue: undefined, feedbackSeen: false,
    };
    rec.contexts.set(context, st);
  }
  return st;
}

function eventFor(shim: ShimImpl, rec: ActionRecord, context: string, extra?: Partial<ActionPayload> & Record<string, any>): any {
  const st = ctxStateOf(rec, context);
  const payload: ActionPayload = {
    settings: { ...st.settings },
    coordinates: { column: 0, row: 0 }, // EMULATED (v1): no real grid
    state: st.state ?? 0,
    userDesiredState: {}, // EMULATED (v1)
    title: st.title ?? '',
    titleParameters: defaultTitleParameters(),
    isInMultiAction: false,
    ...(extra ?? {}),
  };
  const actionClient = new ActionClient(shim, rec, context);
  const ev: any = {
    // Real SDK form: `ev.action` is the client bound to the context
    // (setTitle/setImage/setState/...), `ev.actionId` the UUID.
    action: actionClient,
    actionId: rec.uuid,
    context,
    device: VIRTUAL_DEVICE_ID,
    payload,
    actionClient,
    actionObj: actionClient,
  };
  return ev;
}

async function runHandlers(list: Handler[], ev: any, log: ShimApi['log']): Promise<boolean> {
  let called = false;
  for (const h of list) {
    called = true;
    try { await h(ev); } catch (e) {
      log('error', `Handler Elgato falló: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return called;
}

class ActionClient {
  constructor(private shim: ShimImpl, private rec: ActionRecord, private context: string) {}

  get manifestId(): string {
    return this.rec.uuid;
  }

  private st(): ContextState {
    return ctxStateOf(this.rec, this.context);
  }

  setTitle(title: string | null): void {
    const st = this.st();
    st.title = title === null || title === undefined ? null : String(title);
    this.shim.publishVisual(this.rec.uuid, this.context);
  }

  setImage(image: string | null): void {
    const st = this.st();
    st.image = resolveAssetPath(image, this.shim.opts.elgatoDir);
    this.shim.publishVisual(this.rec.uuid, this.context);
  }

  setState(state: number): void {
    const st = this.st();
    const n = Number(state);
    st.state = Number.isFinite(n) ? n : null;
    this.shim.publishVisual(this.rec.uuid, this.context);
  }

  showAlert(): void {
    this.st().alerts += 1;
    this.shim.publishVisual(this.rec.uuid, this.context);
  }

  showOk(): void {
    this.st().oks += 1;
    this.shim.publishVisual(this.rec.uuid, this.context);
  }

  /**
   * Dial feedback (Elgato `setFeedback`): `title` (or the built-in
   * `$A0`/`title` key) and `value` (or `$A1`, scalar or `{value}`) feed
   * only the visual snapshot (`feedback.title`/`feedback.value`) and the
   * `elgato.feedback` event — no consumer paints them on the strip
   * segment yet (segment painting is driven by the encoder `feedback`
   * config). Every other layout key is ignored with one bounded debug
   * line per call.
   */
  setFeedback(feedback: any): void {
    const st = this.st();
    const fb = feedback && typeof feedback === 'object' ? feedback : {};
    const readValue = (v: any): unknown =>
      v && typeof v === 'object' && 'value' in v ? v.value : v;
    let mapped = false;
    const titleRaw = fb.title ?? fb.$A0;
    if (typeof titleRaw === 'string' || typeof titleRaw === 'number') {
      st.feedbackTitle = String(titleRaw);
      st.title = st.feedbackTitle;
      mapped = true;
    }
    if ('value' in fb || '$A1' in fb) {
      st.feedbackValue = readValue('value' in fb ? fb.value : fb.$A1);
      mapped = true;
    }
    if (mapped) st.feedbackSeen = true;
    const unmapped = Object.keys(fb).filter((k) => !['title', 'value', '$A0', '$A1'].includes(k));
    if (unmapped.length > 0) {
      this.shim.log('debug', `[${this.rec.uuid}] setFeedback: keys without strip-segment equivalent ignored: ${unmapped.slice(0, 8).join(',')}`, {
        pluginId: this.shim.opts.pluginId, action: this.rec.uuid, context: this.context, keys: unmapped.slice(0, 8),
      });
    }
    this.shim.publishVisual(this.rec.uuid, this.context);
  }

  /** Declarative layouts ($X1/$B1/...) have no BunDeck renderer: bounded ignore. */
  setFeedbackLayout(layout: any): void {
    this.shim.log('debug', `[${this.rec.uuid}] setFeedbackLayout ignored: declarative dial layouts are not rendered by BunDeck (mapped title/value reach only the visual snapshot and the elgato.feedback event; no segment painting of their own)`, {
      pluginId: this.shim.opts.pluginId, action: this.rec.uuid, context: this.context,
      layout: typeof layout === 'string' ? layout.slice(0, 120) : undefined,
    });
  }

  /** Trigger descriptions come from the BunDeck inspector subtabs: bounded ignore. */
  setTriggerDescription(_description: any): void {
    this.shim.log('debug', `[${this.rec.uuid}] setTriggerDescription ignored: dial trigger labels are configured in the BunDeck encoder inspector`, {
      pluginId: this.shim.opts.pluginId, action: this.rec.uuid, context: this.context,
    });
  }

  async getSettings(): Promise<Record<string, any>> {
    return { ...this.st().settings };
  }

  async setSettings(settings: Record<string, any>): Promise<void> {
    const st = this.st();
    st.settings = { ...(settings ?? {}) };
    await this.shim.persistSettings(this.rec.uuid, this.context);
  }

  sendToPropertyInspector(payload: any): void {
    // v1: the web PI does not exist in BunDeck → structured log + event.
    this.shim.log('debug', `[${this.rec.uuid}] sendToPropertyInspector (emulado, sin PI)`, {
      pluginId: this.shim.opts.pluginId, action: this.rec.uuid, context: this.context, payload,
    });
    try { this.shim.api?.emitEvent('elgato.pi-send', { pluginId: this.shim.opts.pluginId, action: this.rec.uuid, context: this.context, payload }); } catch {}
  }
}

class ShimImpl implements ElgatoShim {
  public bound = false;
  public api: ShimApi | null = null;
  public opts: ShimOptions;
  public log: ShimApi['log'];
  private uuidOfShort = new Map<string, string>();

  constructor(api: ShimApi | null, opts: ShimOptions) {
    this.api = api;
    this.opts = { elgatoDir: 'elgato', actions: [], ...opts };
    this.log = logOf(api);
    for (const a of this.opts.actions ?? []) {
      if (a?.shortId && a?.uuid) this.uuidOfShort.set(a.shortId, a.uuid);
    }
    void this.flushPendingLifecycle();
  }

  get streamDeck(): any {
    return this.buildStreamDeck();
  }

  action(uuid: string): any {
    return this.actionProxy(uuid);
  }

  getRegisteredUUIDs(): string[] {
    return [...registry().actions.keys()];
  }

  /** Legacy shim-v1 probe: dial actions are supported now, always false. */
  wasDialRejected(uuid: string): boolean {
    return registry().actions.get(uuid)?.dialRejected ?? false;
  }

  getVisuals(uuid: string, context: string): VisualSnapshot | null {
    const rec = registry().actions.get(uuid);
    const st = rec?.contexts.get(context);
    if (!rec || !st) return null;
    return {
      title: st.title, image: st.image, state: st.state, alerts: st.alerts, oks: st.oks,
      settings: { ...st.settings }, appeared: st.seen,
      feedback: st.feedbackSeen ? { title: st.feedbackTitle, value: st.feedbackValue } : null,
    };
  }

  /**
   * Raw access to a context's client (raw transport `raw-transport.ts`):
   * creates the record if it does not exist and returns the client bound
   * to the context, with the same persistence/publication as the SDK path.
   */
  rawAction(uuid: string, context: string): RawActionClient {
    const rec = recordFor(uuid);
    // Touch the state so getVisuals() does not return null after willAppear.
    ctxStateOf(rec, context);
    return new ActionClient(this, rec, context) as unknown as RawActionClient;
  }

  /** Persisted settings of a context (raw transport: hydrates willAppear). */
  async loadPersistedSettings(uuid: string, context: string): Promise<Record<string, any>> {
    const raw = await readSetting(this.api, settingsKey(this.opts.pluginId, uuid, context));
    try { return raw ? { ...(JSON.parse(raw) as Record<string, any>) } : {}; }
    catch { return {}; }
  }

  shortIdFor(uuid: string): string | null {
    for (const [short, u] of this.uuidOfShort.entries()) if (u === uuid) return short;
    return null;
  }

  publishVisual(uuid: string, context: string): void {
    const v = this.getVisuals(uuid, context);
    if (!v) return;
    const buttonId = buttonIdOf(context);
    // Encoder contexts (`encoder-…` segment) have no key to repaint:
    // title/value travel in the visual snapshot and the `elgato.state` /
    // `elgato.feedback` events instead of the button-state contract (no
    // segment painting of their own yet).
    const isEncoderContext = buttonId.startsWith('encoder-');
    if (!isEncoderContext) {
      try {
        // v2.2 contract: label/state via setButtonState when there is a real button.
        this.api?.setButtonState?.(buttonId, {
          state: v.state === null || v.state === undefined ? 'default' : String(v.state),
          ...(v.title !== null ? { label: v.title } : {}),
          ...(v.image !== null ? { icon: v.image } : {}),
        });
      } catch {}
    }
    try {
      this.api?.emitEvent('elgato.state', {
        pluginId: this.opts.pluginId, action: uuid, context,
        buttonId, state: v, running: true, shim: ELGATO_SHIM_VERSION,
      });
    } catch {}
    if (isEncoderContext && v.feedback) {
      try {
        this.api?.emitEvent('elgato.feedback', {
          pluginId: this.opts.pluginId, action: uuid, context,
          buttonId, feedback: v.feedback, title: v.title,
        });
      } catch {}
    }
  }

  async persistSettings(uuid: string, context: string): Promise<void> {
    const rec = registry().actions.get(uuid);
    if (!rec) return;
    const st = rec.contexts.get(context);
    if (!st) return;
    await writeSetting(this.api, settingsKey(this.opts.pluginId, uuid, context), JSON.stringify(st.settings ?? {}));
  }

  private buttonFallback(context: string): string {
    return buttonIdOf(context);
  }

  private actionProxy(uuid: string): any {
    const shim = this;
    const rec = recordFor(uuid);
    const push = (slot: keyof ActionHandlers, fn: Handler) => {
      if (typeof fn !== 'function') throw new Error(`Handler de ${uuid}.${slot} no es función`);
      rec.handlers[slot].push(fn);
      return proxy;
    };
    const applyTo = (contexts: string[] | null, fn: (c: ActionClient) => void) => {
      const targets = contexts ?? [...rec.contexts.keys()];
      for (const c of targets) fn(new ActionClient(shim, rec, c));
    };
    const proxy: any = {
      manifestId: uuid,
      UUID: uuid,
      onKeyDown: (fn: Handler) => push('keyDown', fn),
      onKeyUp: (fn: Handler) => push('keyUp', fn),
      onWillAppear: (fn: Handler) => push('willAppear', fn),
      onWillDisappear: (fn: Handler) => push('willDisappear', fn),
      onDidReceiveSettings: (fn: Handler) => push('didReceiveSettings', fn),
      onSendToPlugin: (fn: Handler) => push('sendToPlugin', fn),
      onTitleParametersDidChange: (fn: Handler) => push('titleParametersDidChange', fn),
      onDialRotate: (fn: Handler) => push('dialRotate', fn),
      onDialDown: (fn: Handler) => push('dialDown', fn),
      onDialUp: (fn: Handler) => push('dialUp', fn),
      onTouchTap: (fn: Handler) => push('touchTap', fn),
      register: (instance: any) => shim.registerInstance(uuid, instance),
      setTitle: (title: string | null, opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.setTitle(title)),
      setImage: (image: string | null, opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.setImage(image)),
      setState: (state: number, opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.setState(state)),
      showAlert: (opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.showAlert()),
      showOk: (opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.showOk()),
      setFeedback: (feedback: any, opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.setFeedback(feedback)),
      setFeedbackLayout: (layout: any, opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.setFeedbackLayout(layout)),
      setTriggerDescription: (description: any, opts?: { context?: string }) =>
        applyTo(opts?.context ? [opts.context] : null, (c) => c.setTriggerDescription(description)),
    };
    return proxy;
  }

  registerInstance(uuid: string, instance: any): void {
    const rec = recordFor(uuid);
    if (!instance || typeof instance !== 'object') {
      throw new Error(`register(${uuid}): invalid instance`);
    }
    // Keypad and dial handlers are both collected (a DialAction may also
    // handle keys for dual-controller actions, and vice versa). Inherited
    // base no-ops are skipped to avoid duplicate calls.
    for (const name of ALL_HANDLER_METHODS) {
      const fn = (instance as any)[name];
      if (typeof fn !== 'function') continue;
      if (fn === (SingletonAction.prototype as any)[name]) continue;
      if (fn === (DialAction.prototype as any)[name]) continue;
      rec.handlers[METHOD_TO_SLOT[name]].push(fn.bind(instance));
    }
  }

  registerSingleton(instance: any): string {
    const uuid = instance?.manifestId ?? instance?.UUID ?? instance?.actionUUID
      ?? (instance?.constructor as any)?.manifestId ?? (instance?.constructor as any)?.UUID;
    if (!uuid || typeof uuid !== 'string') {
      throw new Error('registerAction: instance does not declare a UUID (manifestId/UUID)');
    }
    const rec = recordFor(uuid);
    for (const name of ALL_HANDLER_METHODS) {
      const fn = (instance as any)[name];
      // Inherited base no-ops are skipped to avoid duplicate calls.
      if (typeof fn !== 'function') continue;
      if (fn === (SingletonAction.prototype as any)[name]) continue;
      if (fn === (DialAction.prototype as any)[name]) continue;
      rec.handlers[METHOD_TO_SLOT[name]].push(fn.bind(instance));
    }
    return uuid;
  }

  buildStreamDeck(): any {
    const shim = this;
    const logger = {
      info: (...a: any[]) => shim.log('info', fmt(a)),
      debug: (...a: any[]) => shim.log('debug', fmt(a)),
      warn: (...a: any[]) => shim.log('warn', fmt(a)),
      error: (...a: any[]) => shim.log('error', fmt(a)),
      trace: (...a: any[]) => shim.log('debug', fmt(a)),
    };
    const settings = {
      async getSettings(context: string): Promise<Record<string, any>> {
        return { ...(recCtx(context)?.settings ?? {}) };
      },
      async setSettings(context: string, s: Record<string, any>): Promise<void> {
        const uuid = uuidForContext(context) ?? firstUuid();
        if (!uuid) return;
        const rec = recordFor(uuid);
        ctxStateOf(rec, context).settings = { ...(s ?? {}) };
        await shim.persistSettings(uuid, context);
      },
      async getGlobalSettings(): Promise<Record<string, any>> {
        const raw = await readSetting(shim.api, globalSettingsKey(shim.opts.pluginId));
        try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
      },
      async setGlobalSettings(s: Record<string, any>): Promise<void> {
        await writeSetting(shim.api, globalSettingsKey(shim.opts.pluginId), JSON.stringify(s ?? {}));
      },
      onDidReceiveSettings(_uuidOrHandler: any, _maybeHandler?: Handler): void {
        // Compat: settings.onDidReceiveSettings(uuid, fn) or (global fn).
        if (typeof _uuidOrHandler === 'function') {
          for (const rec of registry().actions.values()) rec.handlers.didReceiveSettings.push(_uuidOrHandler);
        } else if (typeof _uuidOrHandler === 'string' && typeof _maybeHandler === 'function') {
          recordFor(_uuidOrHandler).handlers.didReceiveSettings.push(_maybeHandler);
        }
      },
    };
    const devices = {
      getDevices: () => [{ id: VIRTUAL_DEVICE_ID, name: VIRTUAL_DEVICE_NAME, type: 0, size: { columns: 8, rows: 4 } }],
      getDeviceInfo: (_id?: string) => ({ id: VIRTUAL_DEVICE_ID, name: VIRTUAL_DEVICE_NAME, type: 0, size: { columns: 8, rows: 4 } }),
    };
    const profiles = {
      async switchToProfile(profile: string, _device?: string): Promise<boolean> {
        // EMULATED (v1): no Elgato profiles; warn and emit for page/select.
        shim.log('warn', `switchToProfile('${profile}') emulado: no-op avisado (sin perfiles Elgato en BunDeck)`, {
          pluginId: shim.opts.pluginId, profile,
        });
        try { shim.api?.emitEvent('profile.switch', { pluginId: shim.opts.pluginId, profile, emulated: true }); } catch {}
        return true;
      },
      getProfiles: async () => [],
    };
    const system = {
      async openUrl(url: string): Promise<void> {
        shim.log('info', `openUrl (registrado, sin abrir en tests/servidor): ${url}`, { pluginId: shim.opts.pluginId, url });
        try { shim.api?.emitEvent('system.open-url', { pluginId: shim.opts.pluginId, url }); } catch {}
      },
    };
    const sd: any = {
      shimVersion: ELGATO_SHIM_VERSION,
      action: (uuid: string) => shim.actionProxy(uuid),
      actions: {
        registerAction: (instance: any) => shim.registerSingleton(instance),
      },
      settings,
      devices,
      profiles,
      system,
      logger,
      connect: () => shim.connect(),
      // Compat with partial imports of the real SDK.
      version: ELGATO_SHIM_VERSION,
    };
    return sd;
  }

  private async flushPendingLifecycle(): Promise<void> {
    const reg = registry();
    if (!this.api) return;
    if (!reg.connectRequested) return;
    reg.connectRequested = false;
    await this.connect();
  }

  markConnectRequested(): void {
    registry().connectRequested = true;
    if (this.api) void this.flushPendingLifecycle();
  }

  async connect(): Promise<void> {
    if (!this.api) {
      registry().connectRequested = true;
      return;
    }
    const pid = this.opts.pluginId;
    this.log('info', `shim connect: deviceDidConnect ${VIRTUAL_DEVICE_ID} + applicationDidLaunch (emulados)`, { pluginId: pid });
    try {
      this.api.emitEvent('elgato.device-connected', {
        pluginId: pid, device: VIRTUAL_DEVICE_ID, name: VIRTUAL_DEVICE_NAME, emulated: true,
      });
      this.api.emitEvent('elgato.app-launch', { pluginId: pid, emulated: true });
      this.api.emitEvent('elgato.title-parameters', {
        pluginId: pid, titleParameters: defaultTitleParameters(), emulated: true,
      });
    } catch {}
  }

  /**
   * Full press with a UNIQUE context per instance
   * (`ld:<plugin>:<short>:<buttonId|encoder-…>`): willAppear on first use,
   * settings = persisted + BunDeck params, then the gesture handlers.
   *
   * Gesture mapping (BunDeck encoder flow -> Elgato plugin handlers):
   * - key press (no encoder context): onKeyDown, real hold if long, onKeyUp.
   * - `cw`/`ccw` rotate: onDialRotate ONCE per execution (one physical
   *   report = one `executeEncoderFlow` run), payload `ticks` signed with
   *   the report total from the BunDeck context, `pressed` as carried,
   *   `coordinates` of the encoder. The plugin therefore sees exactly the
   *   tick total BunDeck resolved for that gesture: nothing is split or
   *   coalesced here.
   * - `push` (already resolved to short/long/double/triple by the driver
   *   PressTracker before this point): onDialDown + onDialUp once, like a
   *   completed key press; `long` keeps a real hold between down and up.
   * - `touch`/`longTouch`: onTouchTap once, `hold` = longTouch, `tapPos`
   *   from the strip position when present.
   * - `swipe`: no Elgato plugin event exists for a swipe (HID-only), so it
   *   is acknowledged with a bounded debug log and no handler runs.
   *
   * Surface guard: when the manifest declared `controllers` for this
   * action, a key gesture on an Encoder-only action (or an encoder gesture
   * on a Keypad-only action) is a bounded no-op instead of firing the
   * wrong handlers.
   */
  async fireKey(uuid: string, opts: { params?: any; context?: any }): Promise<FireKeyResult> {
    const t0 = Date.now();
    const rec = recordFor(uuid);
    const ld = opts?.context ?? {};
    const ctxObj = ld && typeof ld === 'object' ? ld : {};
    const isEncoder = isEncoderGestureContext(ctxObj);
    const buttonId = typeof ld === 'string'
      ? ld
      : isEncoder
        ? (ctxObj.buttonId ?? encoderContextSegment(ctxObj))
        : (ctxObj.buttonId ?? ctxObj.button_id ?? 'deck');
    const short = this.shortIdFor(uuid) ?? compactUuid(this.opts.pluginId, uuid);
    const context = `ld:${this.opts.pluginId}:${short}:${buttonId}`;
    const params = (opts?.params && typeof opts.params === 'object' ? opts.params : {}) as Record<string, any>;
    const st = ctxStateOf(rec, context);

    // Surface guard (declared controllers only; unspecified = legacy allow).
    const controllers = controllersForAction(this.opts.actions, uuid);
    if (!isEncoder && !actionAllowsKeypad(controllers)) {
      this.log('warn', `[${uuid}] key press ignored: action is Encoder-only (declared Controllers exclude Keypad)`, {
        pluginId: this.opts.pluginId, action: uuid, context,
      });
      return {
        ok: true, context, heldMs: 0, downCalled: false, upCalled: false,
        gesture: 'none', skipped: 'encoder-only-action', visuals: this.getVisuals(uuid, context)!,
      };
    }
    if (isEncoder && !actionAllowsEncoder(controllers)) {
      this.log('warn', `[${uuid}] encoder gesture ignored: action is Keypad-only (declared Controllers exclude Encoder)`, {
        pluginId: this.opts.pluginId, action: uuid, context, trigger: ctxObj?.trigger,
      });
      return {
        ok: true, context, heldMs: 0, downCalled: false, upCalled: false,
        gesture: 'none', skipped: 'keypad-only-action', visuals: this.getVisuals(uuid, context)!,
      };
    }

    // 1) willAppear on first use of the context (lazy start).
    if (!st.seen) {
      st.seen = true;
      const raw = await readSetting(this.api, settingsKey(this.opts.pluginId, uuid, context));
      try { st.settings = raw ? { ...(JSON.parse(raw) as Record<string, any>) } : {}; }
      catch { st.settings = {}; }
      const ev = eventFor(this, rec, context, isEncoder
        ? { coordinates: dialCoordinatesOf(ctxObj), controller: 'Encoder' }
        : undefined);
      await runHandlers(rec.handlers.willAppear, ev, this.log);
      await runHandlers(rec.handlers.didReceiveSettings, ev, this.log);
    }

    // 2) effective settings = persisted + BunDeck params (params win).
    const before = JSON.stringify(st.settings ?? {});
    st.settings = { ...(st.settings ?? {}), ...params };
    if (JSON.stringify(st.settings) !== before) {
      await this.persistSettings(uuid, context);
      const ev = eventFor(this, rec, context, isEncoder
        ? { coordinates: dialCoordinatesOf(ctxObj), controller: 'Encoder' }
        : undefined);
      await runHandlers(rec.handlers.didReceiveSettings, ev, this.log);
    }

    const coordinates = dialCoordinatesOf(ctxObj);
    const pressType = typeof ld === 'object' ? (ld as any)?.pressType : undefined;
    const holdMs = typeof ld === 'object' ? Number((ld as any)?.holdMs) : NaN;
    const hold = async (): Promise<number> => {
      if (pressType === 'long' || (Number.isFinite(holdMs) && holdMs > 0)) {
        const wait = Number.isFinite(holdMs) && holdMs > 0 ? Math.min(holdMs, 10_000) : (this.opts.longHoldMs ?? LONG_HOLD_MS_DEFAULT);
        await sleep(wait);
        return Date.now() - t0;
      }
      return 0;
    };

    if (!isEncoder) {
      // Key press: onKeyDown, real hold if long, onKeyUp (unchanged path).
      const downCalled = await runHandlers(rec.handlers.keyDown, eventFor(this, rec, context), this.log);
      const heldMs = await hold();
      const upCalled = await runHandlers(rec.handlers.keyUp, eventFor(this, rec, context), this.log);
      this.publishVisual(uuid, context);
      return {
        ok: true, context, heldMs, downCalled, upCalled, gesture: 'key',
        visuals: this.getVisuals(uuid, context)!,
      };
    }

    // Encoder gestures: exactly one handler pass per call.
    const trigger = typeof ctxObj?.trigger === 'string' ? ctxObj.trigger : '';
    const dialExtra = { coordinates, controller: 'Encoder' as const };
    let heldMs = 0;
    let gesture: FireKeyResult['gesture'] = 'none';
    let dialRotateCalled = false;
    let dialDownCalled = false;
    let dialUpCalled = false;
    let touchTapCalled = false;

    if (trigger === 'cw' || trigger === 'ccw') {
      const ticks = signedDialTicks(ctxObj);
      if (ticks !== 0) {
        gesture = 'dialRotate';
        dialRotateCalled = await runHandlers(
          rec.handlers.dialRotate,
          eventFor(this, rec, context, { ...dialExtra, ticks, pressed: ctxObj?.pressed === true }),
          this.log,
        );
      } else {
        this.log('debug', `[${uuid}] dialRotate with 0 ticks ignored`, {
          pluginId: this.opts.pluginId, action: uuid, context,
        });
      }
    } else if (trigger === 'push') {
      gesture = 'dialPush';
      dialDownCalled = await runHandlers(rec.handlers.dialDown, eventFor(this, rec, context, dialExtra), this.log);
      heldMs = await hold();
      dialUpCalled = await runHandlers(rec.handlers.dialUp, eventFor(this, rec, context, dialExtra), this.log);
    } else if (trigger === 'touch' || trigger === 'longTouch') {
      gesture = 'touchTap';
      const pos = ctxObj?.position;
      const tapPos: [number, number] | undefined =
        pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))
          ? [Number(pos.x), Number(pos.y)]
          : undefined;
      touchTapCalled = await runHandlers(
        rec.handlers.touchTap,
        eventFor(this, rec, context, {
          ...dialExtra,
          hold: trigger === 'longTouch',
          ...(tapPos ? { tapPos } : {}),
        }),
        this.log,
      );
    } else if (trigger === 'swipe') {
      this.log('debug', `[${uuid}] swipe ignored: no Elgato plugin event for strip swipes (HID-only gesture)`, {
        pluginId: this.opts.pluginId, action: uuid, context,
      });
    } else {
      this.log('debug', `[${uuid}] encoder context without a known trigger ignored`, {
        pluginId: this.opts.pluginId, action: uuid, context, trigger: trigger || undefined,
      });
    }

    this.publishVisual(uuid, context);
    return {
      ok: true, context, heldMs,
      downCalled: dialDownCalled, upCalled: dialUpCalled,
      gesture, dialRotateCalled, dialDownCalled, dialUpCalled, touchTapCalled,
      visuals: this.getVisuals(uuid, context)!,
    };
  }
}

function buttonIdOf(context: string): string {
  const parts = String(context ?? '').split(':');
  return parts.length >= 4 ? parts.slice(3).join(':') || 'deck' : (String(context ?? '') || 'deck');
}

function compactUuid(pluginId: string, uuid: string): string {
  let id = uuid.startsWith(pluginId + '.') ? uuid.slice(pluginId.length + 1) : uuid;
  id = id.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|[._-]+$/g, '');
  return (id || 'action').slice(0, 64);
}

function firstUuid(): string | null {
  const keys = [...registry().actions.keys()];
  return keys.length > 0 ? keys[0] : null;
}

function recCtx(context: string): ContextState | null {
  for (const rec of registry().actions.values()) {
    const st = rec.contexts.get(context);
    if (st) return st;
  }
  return null;
}

function uuidForContext(context: string): string | null {
  for (const [uuid, rec] of registry().actions.entries()) {
    if (rec.contexts.has(context)) return uuid;
  }
  return null;
}

function fmt(a: any[]): string {
  try {
    return a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  } catch { return a.map(String).join(' '); }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Creates (or binds) the shim for the current Worker. Action registration
 * is global to the Worker: the CodePath is imported once (side effect) and here
 * the real `api` + the manifest's action list are bound.
 */
export function createElgatoShim(api: ShimApi | null, opts: ShimOptions): ElgatoShim {
  const reg = registry();
  const impl = new ShimImpl(api, opts);
  reg.boundApi = api;
  reg.boundOpts = opts;
  impl.bound = true;
  return impl;
}

/** Access to the SDK singleton (what Elgato plugins import). */
function singleton(): any {
  const reg = registry();
  if (!(reg as any).sd) {
    const impl = new ShimImpl(reg.boundApi, reg.boundOpts ?? { pluginId: 'unknown' });
    (reg as any).impl = impl;
    (reg as any).sd = impl.buildStreamDeck();
    // `action()` also exposed as a function with methods (SDK style).
    const actionFn: any = (uuid: string) => impl.actionProxy(uuid);
    actionFn.registerAction = (instance: any) => impl.registerSingleton(instance);
    (reg as any).actionFn = actionFn;
  }
  const api = reg.boundApi;
  // If the bridge already bound the api, propagate it to the singleton impl.
  const impl = (reg as any).impl as ShimImpl;
  if (api && impl.api !== api) {
    impl.api = api;
    impl.log = logOf(api);
    void impl.flushPendingLifecycle();
  }
  return { sd: (reg as any).sd, actionFn: (reg as any).actionFn, impl: (reg as any).impl as ShimImpl };
}

function patchConnect(sd: any): void {
  void sd;
}

/** Default export: `import streamDeck from '@elgato/streamdeck'`. */
const _default = new Proxy({}, {
  get(_t, prop: string) {
    const { sd } = singleton();
    if (prop === 'connect') {
      return () => {
        const { impl } = singleton();
        if (!impl.api) { registry().connectRequested = true; return Promise.resolve(); }
        return impl.connect();
      };
    }
    const v = (sd as any)[prop];
    if (typeof v === 'function') return v.bind(sd);
    return v;
  },
});

export default _default;
void patchConnect;

/** Named: `import { streamDeck } from '@elgato/streamdeck'`. */
export const streamDeck: any = _default;

/** Named: `import { action } from '@elgato/streamdeck'`. */
export const action: any = (uuid: string) => singleton().actionFn(uuid);
(action as any).registerAction = (instance: any) => singleton().impl.registerSingleton(instance);

/** Named: `import { logger } from '@elgato/streamdeck'`. */
export const logger: any = new Proxy({}, {
  get(_t, prop: string) {
    const fn = (singleton().sd.logger as any)?.[prop];
    if (typeof fn === 'function') return fn;
    return () => {};
  },
});

/** Named: `import { devices } from '@elgato/streamdeck'`. */
export const devices: any = new Proxy({}, {
  get(_t, prop: string) {
    const v = (singleton().sd.devices as any)?.[prop];
    if (typeof v === 'function') return v;
    return v;
  },
});

/** Named: `import { system } from '@elgato/streamdeck'`. */
export const system: any = new Proxy({}, {
  get(_t, prop: string) {
    const v = (singleton().sd.system as any)?.[prop];
    if (typeof v === 'function') return v;
    return v;
  },
});

/** Named: `import { profiles } from '@elgato/streamdeck'`. */
export const profiles: any = new Proxy({}, {
  get(_t, prop: string) {
    const v = (singleton().sd.profiles as any)?.[prop];
    if (typeof v === 'function') return v;
    return v;
  },
});

/** Named: `import { settings } from '@elgato/streamdeck'`. */
export const settings: any = new Proxy({}, {
  get(_t, prop: string) {
    const v = (singleton().sd.settings as any)?.[prop];
    if (typeof v === 'function') return v;
    return v;
  },
});
