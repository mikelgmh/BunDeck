/**
 * raw-transport.ts — Adapter for Elgato plugins that speak the raw
 * WebSocket protocol (without importing `@elgato/streamdeck`).
 *
 * Real case: `com.peterneave.streamdeck-plugin-au-uv` (AUS-UV): `new
 * WebSocket` + `send("setTitle"/"setImage"/...)`, argv `-port/-pluginUUID/
 * -registerEvent`. The raw bridge (`loader-shim.ts`) imports it alongside the
 * fake SDK and, BEFORE importing the CodePath, installs:
 * - a virtual `globalThis.WebSocket` (compatible with `ws@8` usage:
 *   `new WebSocket(url)`, `.on('open'|'message')`, `.send()`, `.readyState`,
 *   `WebSocket.OPEN`),
 * - virtual `process.argv` with `-port/-pluginUUID/-registerEvent`,
 * - a `node_modules/ws` stub that re-exports the virtual socket.
 *
 * The host emulates the Stream Deck: it receives `registerPlugin`, sends
 * `willAppear/keyDown/keyUp/didReceiveSettings/didReceiveGlobalSettings` and
 * translates `setTitle/setImage/setState/showAlert/showOk/setSettings/
 * getSettings/setGlobalSettings/getGlobalSettings/openUrl/logMessage/
 * sendToPropertyInspector` to the shim core (`sdk.ts`: same unique
 * contexts `ld:<plugin>:<action>:<buttonId>`, same persistence, same
 * `elgato.state`/`system.open-url`/`elgato.pi-send` events).
 *
 * Zero `node` processes, zero `Bun.serve`: everything happens in the current Worker.
 * This file is SELF-CONTAINED except for the `./sdk` import (the bridge places
 * it next to `elgato-shim-sdk.js`).
 */

import {
  actionAllowsEncoder,
  actionAllowsKeypad,
  controllersForAction,
  createElgatoShim,
  compactElgatoUuid,
  dialCoordinatesOf,
  encoderContextSegment,
  isEncoderGestureContext,
  LONG_HOLD_MS_DEFAULT,
  signedDialTicks,
  VIRTUAL_DEVICE_ID,
  type ElgatoShim,
  type RawActionClient,
  type ShimApi,
  type ShimOptions,
  type VisualSnapshot,
} from './sdk';

export const RAW_TRANSPORT_VERSION = '1.0.0';
/** Global key of the raw host inside the Worker (used by the `ws` stub). */
export const RAW_HOST_KEY = '__LD_RAW_ELGATO_HOST__';

export interface RawHostOptions extends ShimOptions {
  /** Elgato UUID of the plugin (for `-pluginUUID` and `registerPlugin`). */
  elgatoUuid: string;
  /** Registration event the plugin expects (default `registerPlugin`). */
  registerEvent?: string;
}

export interface RawFireKeyResult {
  ok: boolean;
  context: string;
  heldMs: number;
  downCalled: boolean;
  upCalled: boolean;
  visuals: VisualSnapshot;
  /** Gesture actually dispatched (mirrors the SDK shim result). */
  gesture?: 'key' | 'dialRotate' | 'dialPush' | 'touchTap' | 'none';
  dialRotateCalled?: boolean;
  dialDownCalled?: boolean;
  dialUpCalled?: boolean;
  touchTapCalled?: boolean;
  skipped?: string;
}

/** Plugin→host message of the raw protocol (JSON via `ws.send`). */
interface RawOutbound {
  event: string;
  uuid?: string;
  context?: string;
  action?: string;
  payload?: any;
}

type Listener = (...args: any[]) => void;

/**
 * Virtual socket compatible with the subset of `ws@8` used by
 * plugins (AUS-UV: `new WebSocket(url)`, `ws.on('open'|'message')`,
 * `ws.send()`, `ws.readyState === WebSocket.OPEN`).
 */
export class VirtualElgatoSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSING = 2;
  static CLOSED = 3;
  /** `ws@8` exposes `Server` for serving; here it is forbidden (zero `Bun.serve`). */
  static Server: any = class {
    constructor() {
      throw new Error('ws.Server no soportado por el shim BunDeck (cero Bun.serve por plugin)');
    }
  };

  public readyState: number = VirtualElgatoSocket.CONNECTING;
  public url: string;
  private listeners = new Map<string, Listener[]>();
  private hostRef: RawHost | null = null;

  constructor(url: string) {
    this.url = String(url ?? '');
    const host = (globalThis as any)[RAW_HOST_KEY] as RawHost | null ?? null;
    this.hostRef = host;
    if (host) host.attachSocket(this);
    // Async `open` as in a real socket (the plugin registers `on`
    // just after the constructor).
    void Promise.resolve().then(() => {
      if (this.readyState !== VirtualElgatoSocket.CONNECTING) return;
      this.readyState = VirtualElgatoSocket.OPEN;
      this.emit('open');
    });
  }

  on(event: string, fn: Listener): this {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
    return this;
  }

  once(event: string, fn: Listener): this {
    const wrap = (...a: any[]) => {
      this.removeListener(event, wrap);
      fn(...a);
    };
    return this.on(event, wrap);
  }

  removeListener(event: string, fn: Listener): this {
    const list = this.listeners.get(event);
    if (list) this.listeners.set(event, list.filter((l) => l !== fn));
    return this;
  }

  off(event: string, fn: Listener): this {
    return this.removeListener(event, fn);
  }

  /** plugin→host: the host interprets it and updates the shim. */
  send(data: any): void {
    if (this.readyState !== VirtualElgatoSocket.OPEN) return;
    try {
      this.hostRef?.handleFromPlugin(this, typeof data === 'string' ? data : String(data));
    } catch {
      this.emit('error', new Error('raw-transport: mensaje no procesable'));
    }
  }

  close(): void {
    if (this.readyState === VirtualElgatoSocket.CLOSED) return;
    this.readyState = VirtualElgatoSocket.CLOSING;
    try { this.hostRef?.detachSocket(this); } catch {}
    this.readyState = VirtualElgatoSocket.CLOSED;
    this.emit('close');
  }

  terminate(): void {
    this.close();
  }

  /** host→plugin: delivers an event as a JSON string (`message`). */
  deliver(obj: unknown): boolean {
    if (this.readyState !== VirtualElgatoSocket.OPEN) return false;
    const list = this.listeners.get('message') ?? [];
    if (list.length === 0) return false;
    let text: string;
    try { text = typeof obj === 'string' ? obj : JSON.stringify(obj); }
    catch { return false; }
    for (const fn of [...list]) {
      try { fn(text); } catch {}
    }
    return true;
  }

  private emit(event: string, ...args: any[]): void {
    const list = this.listeners.get(event) ?? [];
    for (const fn of [...list]) {
      try { fn(...args); } catch {}
    }
  }
}

interface RawContext {
  uuid: string;
  seen: boolean;
}

function defaultVisuals(settings: Record<string, any>): VisualSnapshot {
  return { title: null, image: null, state: null, alerts: 0, oks: 0, settings: { ...settings }, appeared: true };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

class RawHost {
  private shim: ElgatoShim;
  private api: ShimApi | null;
  private opts: RawHostOptions;
  private sockets = new Set<VirtualElgatoSocket>();
  private contexts = new Map<string, RawContext>();
  private log: ShimApi['log'];
  readonly registerEvent: string;

  constructor(shim: ElgatoShim, api: ShimApi | null, opts: RawHostOptions) {
    this.shim = shim;
    this.api = api;
    this.opts = { registerEvent: 'registerPlugin', ...opts };
    this.registerEvent = this.opts.registerEvent as string;
    this.log = api
      ? (l, m, meta) => { try { api.log(l, m, meta); } catch {} }
      : (_l, _m) => { try { console.debug('[elgato-raw]', _m); } catch {} };
  }

  shortIdFor(uuid: string): string | null {
    if (typeof (this.shim as any).shortIdFor === 'function') {
      try { return (this.shim as any).shortIdFor(uuid); } catch { /* continues */ }
    }
    for (const a of this.opts.actions ?? []) {
      if (a?.uuid === uuid && a?.shortId) return a.shortId;
    }
    return null;
  }

  contextFor(uuid: string, buttonId: string): string {
    const short = this.shortIdFor(uuid) ?? compactElgatoUuid(this.opts.pluginId, uuid);
    return `ld:${this.opts.pluginId}:${short}:${buttonId}`;
  }

  uuidForShort(shortId: string): string | null {
    for (const a of this.opts.actions ?? []) {
      if (a?.shortId === shortId) return a.uuid;
    }
    return null;
  }

  attachSocket(sock: VirtualElgatoSocket): void {
    this.sockets.add(sock);
  }

  detachSocket(sock: VirtualElgatoSocket): void {
    this.sockets.delete(sock);
  }

  get socketCount(): number {
    return this.sockets.size;
  }

  /** Emits a host event to ALL connected sockets. */
  private broadcast(obj: unknown): boolean {
    let delivered = false;
    for (const s of [...this.sockets]) {
      try { if (s.deliver(obj)) delivered = true; } catch {}
    }
    return delivered;
  }

  private sendToContext(context: string, event: string, extra: Record<string, any> = {}): boolean {
    const rec = this.contexts.get(context);
    const settings = { ...(extra?.payload?.settings ?? {}) };
    return this.broadcast({
      action: rec?.uuid ?? extra?.action ?? null,
      event,
      context,
      device: VIRTUAL_DEVICE_ID,
      payload: { ...(extra?.payload ?? {}), settings },
    });
  }

  /**
   * Interprets a plugin `ws.send()` (JSON `{event, context?, payload?}`)
   * and applies it to the shim core. Never throws.
   */
  handleFromPlugin(_sock: VirtualElgatoSocket, data: string): void {
    let msg: RawOutbound;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!msg || typeof msg.event !== 'string') return;
    const ev = msg.event;
    const ctx = typeof msg.context === 'string' ? msg.context : null;
    const payload = (msg.payload !== null && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, any>;

    // Registration (`registerPlugin`/`registerEvent` + plugin uuid).
    if (ev === this.registerEvent || ev === 'registerPlugin' || ev === 'registerEvent') {
      this.log('info', `raw: registro ${ev} (${msg.uuid ?? this.opts.elgatoUuid})`, {
        pluginId: this.opts.pluginId, event: ev,
      });
      try {
        this.api?.emitEvent('elgato.raw-register', {
          pluginId: this.opts.pluginId, event: ev, uuid: msg.uuid ?? this.opts.elgatoUuid,
        });
      } catch {}
      return;
    }

    const clientFor = (context: string, actionUuid?: string | null): RawActionClient | null => {
      const uuid = actionUuid ?? this.contexts.get(context)?.uuid ?? this.opts.actions?.[0]?.uuid ?? null;
      if (!uuid) return null;
      return this.shim.rawAction(uuid, context);
    };

    switch (ev) {
      case 'setTitle': {
        if (!ctx) return;
        const title = 'title' in payload ? payload.title : payload;
        clientFor(ctx, msg.action)?.setTitle(title === undefined ? null : String(title ?? ''));
        break;
      }
      case 'setImage': {
        if (!ctx) return;
        const image = 'image' in payload ? payload.image : payload;
        clientFor(ctx, msg.action)?.setImage(image === undefined || image === null || image === '' ? null : String(image));
        break;
      }
      case 'setState': {
        if (!ctx) return;
        const n = Number('state' in payload ? payload.state : payload);
        if (Number.isFinite(n)) clientFor(ctx, msg.action)?.setState(n);
        break;
      }
      case 'showAlert': {
        if (!ctx) return;
        clientFor(ctx, msg.action)?.showAlert();
        break;
      }
      case 'showOk': {
        if (!ctx) return;
        clientFor(ctx, msg.action)?.showOk();
        break;
      }
      case 'setSettings': {
        if (!ctx) return;
        void clientFor(ctx, msg.action)?.setSettings({ ...(payload ?? {}) });
        break;
      }
      case 'getSettings': {
        if (!ctx) return;
        void (async () => {
          try {
            const client = clientFor(ctx, msg.action);
            const settings = client ? await client.getSettings() : {};
            this.sendToContext(ctx, 'didReceiveSettings', { action: msg.action, payload: { settings, coordinates: { column: 0, row: 0 } } });
          } catch {}
        })();
        break;
      }
      case 'setGlobalSettings': {
        void (async () => {
          try { await (this.shim.streamDeck?.settings as any)?.setGlobalSettings?.({ ...(payload ?? {}) }); } catch {}
        })();
        break;
      }
      case 'getGlobalSettings': {
        void (async () => {
          try {
            const settings = await (this.shim.streamDeck?.settings as any)?.getGlobalSettings?.() ?? {};
            this.broadcast({ event: 'didReceiveGlobalSettings', payload: { settings } });
          } catch {}
        })();
        break;
      }
      case 'openUrl': {
        const url = typeof payload.url === 'string' ? payload.url : (typeof payload === 'string' ? payload : '');
        if (url) {
          this.log('info', `raw openUrl (registrado, sin abrir en tests/servidor): ${url}`, { pluginId: this.opts.pluginId, url });
          try { this.api?.emitEvent('system.open-url', { pluginId: this.opts.pluginId, url }); } catch {}
        }
        break;
      }
      case 'logMessage': {
        const message = typeof payload.message === 'string' ? payload.message : String(payload ?? '');
        this.log('debug', `raw logMessage: ${message.slice(0, 300)}`, { pluginId: this.opts.pluginId });
        break;
      }
      case 'sendToPropertyInspector': {
        try {
          this.log('debug', `[raw] sendToPropertyInspector (emulado, sin PI)`, {
            pluginId: this.opts.pluginId, context: ctx, payload,
          });
          this.api?.emitEvent('elgato.pi-send', { pluginId: this.opts.pluginId, context: ctx, payload });
        } catch {}
        break;
      }
      case 'setFeedback': {
        if (!ctx) return;
        clientFor(ctx, msg.action)?.setFeedback?.({ ...(payload ?? {}) });
        break;
      }
      case 'setFeedbackLayout': {
        if (!ctx) return;
        // Declarative layouts are not rendered (bounded ignore in the client).
        clientFor(ctx, msg.action)?.setFeedbackLayout?.(payload);
        break;
      }
      case 'setTriggerDescription': {
        if (!ctx) return;
        clientFor(ctx, msg.action)?.setTriggerDescription?.(payload);
        break;
      }
      case 'sendToPlugin': {
        // The plugin responds to our sends; re-emit as an event for
        // observability (the real host would route it to the PI).
        try { this.api?.emitEvent('elgato.send-to-plugin', { pluginId: this.opts.pluginId, context: ctx, payload }); } catch {}
        break;
      }
      case 'switchToProfile': {
        const profile = typeof payload.profile === 'string' ? payload.profile : '';
        this.log('warn', `raw switchToProfile('${profile}') emulado: no-op avisado`, { pluginId: this.opts.pluginId, profile });
        try { this.api?.emitEvent('profile.switch', { pluginId: this.opts.pluginId, profile, emulated: true }); } catch {}
        break;
      }
      default: {
        this.log('debug', `raw: evento no mapeado '${ev}' (ignorado)`, { pluginId: this.opts.pluginId, event: ev });
        break;
      }
    }
  }

  /**
   * Full press with a UNIQUE context per instance (same convention as
   * `ShimImpl.fireKey`): willAppear on first use (with persisted settings +
   * params), then the gesture events. Key presses emit keyDown/keyUp;
   * encoder gestures emit dialRotate (once per execution, signed ticks +
   * pressed + coordinates), dialDown/dialUp for a resolved push, or
   * touchTap for a strip tap. Swipes have no raw-protocol plugin event and
   * are acknowledged with a bounded debug log.
   */
  async fireKey(uuid: string, opts: { params?: any; context?: any }): Promise<RawFireKeyResult> {
    const t0 = Date.now();
    const ld = opts?.context ?? {};
    const ctxObj = ld && typeof ld === 'object' ? ld : {};
    const isEncoder = isEncoderGestureContext(ctxObj);
    const buttonId = typeof ld === 'string'
      ? ld
      : isEncoder
        ? (ctxObj.buttonId ?? encoderContextSegment(ctxObj))
        : (ctxObj.buttonId ?? ctxObj.button_id ?? 'deck');
    const context = this.contextFor(uuid, String(buttonId));
    const params = (opts?.params && typeof opts.params === 'object' ? opts.params : {}) as Record<string, any>;

    let rec = this.contexts.get(context);
    if (!rec) {
      rec = { uuid, seen: false };
      this.contexts.set(context, rec);
    }
    const client = this.shim.rawAction(uuid, context);
    const visualsNow = async (): Promise<VisualSnapshot> =>
      this.shim.getVisuals(uuid, context) ?? defaultVisuals(await client.getSettings());

    // Surface guard (declared controllers only; mirrors the SDK shim).
    const controllers = controllersForAction(this.opts.actions, uuid);
    if (!isEncoder && !actionAllowsKeypad(controllers)) {
      this.log('warn', `[raw:${uuid}] key press ignored: action is Encoder-only`, { pluginId: this.opts.pluginId, action: uuid, context });
      return { ok: true, context, heldMs: 0, downCalled: false, upCalled: false, gesture: 'none', skipped: 'encoder-only-action', visuals: await visualsNow() };
    }
    if (isEncoder && !actionAllowsEncoder(controllers)) {
      this.log('warn', `[raw:${uuid}] encoder gesture ignored: action is Keypad-only`, { pluginId: this.opts.pluginId, action: uuid, context, trigger: ctxObj?.trigger });
      return { ok: true, context, heldMs: 0, downCalled: false, upCalled: false, gesture: 'none', skipped: 'keypad-only-action', visuals: await visualsNow() };
    }

    const basePayload = (): Record<string, any> =>
      isEncoder
        ? { coordinates: dialCoordinatesOf(ctxObj), controller: 'Encoder' }
        : { coordinates: { column: 0, row: 0 } };

    // 1) willAppear on first use (lazy start) + didReceiveSettings.
    if (!rec.seen) {
      rec.seen = true;
      const persisted = await this.shim.loadPersistedSettings(uuid, context);
      const merged = { ...persisted, ...params };
      await client.setSettings(merged);
      this.sendToContext(context, 'willAppear', {
        action: uuid,
        payload: { settings: merged, ...basePayload(), state: 0, isInMultiAction: false },
      });
      this.sendToContext(context, 'didReceiveSettings', {
        action: uuid,
        payload: { settings: merged, ...basePayload() },
      });
    } else if (Object.keys(params).length > 0) {
      // 2) BunDeck params are merged (they win) and notified.
      const current = await client.getSettings();
      const merged = { ...current, ...params };
      if (JSON.stringify(merged) !== JSON.stringify(current)) {
        await client.setSettings(merged);
        this.sendToContext(context, 'didReceiveSettings', {
          action: uuid,
          payload: { settings: merged, ...basePayload() },
        });
      }
    }

    const pressType = typeof ld === 'object' ? (ld as any)?.pressType : undefined;
    const holdMs = typeof ld === 'object' ? Number((ld as any)?.holdMs) : NaN;
    const hold = async (): Promise<number> => {
      if (pressType === 'long' || (Number.isFinite(holdMs) && holdMs > 0)) {
        const wait = Number.isFinite(holdMs) && holdMs > 0 ? Math.min(holdMs, 10_000) : LONG_HOLD_MS_DEFAULT;
        await sleep(wait);
        return Date.now() - t0;
      }
      return 0;
    };

    if (!isEncoder) {
      const downCalled = this.sendToContext(context, 'keyDown', {
        action: uuid,
        payload: { settings: await client.getSettings(), ...basePayload() },
      });
      const heldMs = await hold();
      const upCalled = this.sendToContext(context, 'keyUp', {
        action: uuid,
        payload: { settings: await client.getSettings(), ...basePayload() },
      });
      return { ok: true, context, heldMs, downCalled, upCalled, gesture: 'key', visuals: await visualsNow() };
    }

    const trigger = typeof ctxObj?.trigger === 'string' ? ctxObj.trigger : '';
    let heldMs = 0;
    let gesture: RawFireKeyResult['gesture'] = 'none';
    let dialRotateCalled = false;
    let dialDownCalled = false;
    let dialUpCalled = false;
    let touchTapCalled = false;

    if (trigger === 'cw' || trigger === 'ccw') {
      const ticks = signedDialTicks(ctxObj);
      if (ticks !== 0) {
        gesture = 'dialRotate';
        dialRotateCalled = this.sendToContext(context, 'dialRotate', {
          action: uuid,
          payload: { settings: await client.getSettings(), ...basePayload(), ticks, pressed: ctxObj?.pressed === true },
        });
      } else {
        this.log('debug', `[raw:${uuid}] dialRotate with 0 ticks ignored`, { pluginId: this.opts.pluginId, action: uuid, context });
      }
    } else if (trigger === 'push') {
      gesture = 'dialPush';
      dialDownCalled = this.sendToContext(context, 'dialDown', {
        action: uuid,
        payload: { settings: await client.getSettings(), ...basePayload() },
      });
      heldMs = await hold();
      dialUpCalled = this.sendToContext(context, 'dialUp', {
        action: uuid,
        payload: { settings: await client.getSettings(), ...basePayload() },
      });
    } else if (trigger === 'touch' || trigger === 'longTouch') {
      gesture = 'touchTap';
      const pos = ctxObj?.position;
      const tapPos: [number, number] | undefined =
        pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))
          ? [Number(pos.x), Number(pos.y)]
          : undefined;
      touchTapCalled = this.sendToContext(context, 'touchTap', {
        action: uuid,
        payload: {
          settings: await client.getSettings(), ...basePayload(),
          hold: trigger === 'longTouch',
          ...(tapPos ? { tapPos } : {}),
        },
      });
    } else if (trigger === 'swipe') {
      this.log('debug', `[raw:${uuid}] swipe ignored: no plugin event for strip swipes`, { pluginId: this.opts.pluginId, action: uuid, context });
    } else {
      this.log('debug', `[raw:${uuid}] encoder context without a known trigger ignored`, { pluginId: this.opts.pluginId, action: uuid, context, trigger: trigger || undefined });
    }

    return {
      ok: true, context, heldMs,
      downCalled: dialDownCalled, upCalled: dialUpCalled,
      gesture, dialRotateCalled, dialDownCalled, dialUpCalled, touchTapCalled,
      visuals: await visualsNow(),
    };
  }

  getVisuals(uuid: string, context: string): VisualSnapshot | null {
    return this.shim.getVisuals(uuid, context);
  }
}

export type { RawHost };

/** Default export: `import WebSocket from 'ws'` after the entry rewrite. */
export default VirtualElgatoSocket;

/** Creates (or reuses) the current Worker's raw host and publishes it globally. */
export function createRawHost(api: ShimApi | null, opts: RawHostOptions): RawHost {
  const shim: ElgatoShim = createElgatoShim(api, {
    pluginId: opts.pluginId,
    elgatoDir: opts.elgatoDir,
    actions: opts.actions,
    platform: opts.platform,
  });
  const host = new RawHost(shim, api, opts);
  (globalThis as any)[RAW_HOST_KEY] = host;
  return host;
}

/** Returns the current Worker's raw host (what the `ws` stub imports). */
export function getRawHost(): RawHost | null {
  return ((globalThis as any)[RAW_HOST_KEY] as RawHost | null) ?? null;
}

/**
 * Installs the globals a raw plugin expects BEFORE importing its
 * CodePath: virtual `WebSocket`, `process.argv` with the connection data
 * (`-port/-pluginUUID/-registerEvent`) and `process.release.name === 'node'`.
 */
export function installRawGlobals(
  host: RawHost,
  opts: { elgatoUuid: string; registerEvent?: string; port?: number } = {} as any,
): void {
  (globalThis as any)[RAW_HOST_KEY] = host;
  try {
    (globalThis as any).WebSocket = VirtualElgatoSocket;
  } catch {}
  const uuid = opts.elgatoUuid;
  const registerEvent = opts.registerEvent ?? host.registerEvent ?? 'registerPlugin';
  const port = String(opts.port ?? 0);
  try {
    const proc = (globalThis as any).process;
    if (proc && Array.isArray(proc.argv)) {
      const argv: string[] = proc.argv.slice(0, 2);
      const has = (flag: string): boolean => argv.includes(flag) || proc.argv.includes(flag);
      if (!has('-port')) argv.push('-port', port);
      if (!has('-pluginUUID')) argv.push('-pluginUUID', uuid);
      if (!has('-registerEvent')) argv.push('-registerEvent', registerEvent);
      proc.argv = argv;
    }
  } catch {}
}
