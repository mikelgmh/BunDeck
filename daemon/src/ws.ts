import { v4 as uuidv4 } from 'uuid';
import { BIND_HOST } from './config';
import {
  streamDeckDriver,
  getDeckDriverForDevice,
  listDeckConnections,
} from './hw-driver/streamdeck-driver';
import { windowWatcher } from './window-watcher';
import { DatabaseService } from './db';
import { isLoopbackIp, hasValidLanSession, LAN_DENIED_CODE, LAN_PENDING_CODE } from './http/lan-guard';
import { peekLanInvite, requestLanApproval, validateLanSession } from './remote/lan-invites';
import { validateUiSession } from './remote/ui-policy';
import { bindDeviceToToken } from './remote/device-bindings';
import { parseLayoutMode, resolvePageSize, isHardwareDeviceId, resolveAssignedPageForDevice, DECK_MODELS } from './devices';
import { getEventBus, BUS_WS_FORWARD, busWsTopic, type EventBus } from './events/bus';
import { resolveNavTargets, normalizeDeviceKind, type NavTargets } from './sessions';
import { parseVirtualDeckSettings, virtualDeckResetKey, virtualDeckSettingsKey, virtualDeckTestKey } from './virtual-deck-definitions';
import { generateButtonImage as generateButtonImagePure } from './hw-driver/key-image';
import {
  generateStripSegmentImage as generateStripSegmentImagePure,
  resolveStripSegmentContent as resolveStripSegmentContentPure,
  stripEncoderRefsVar,
} from './hw-driver/strip-image';
import { getVariableStore } from './variables/store';
import { getDaemonDisplayEnv, resolveKeyDisplay, resolvedSignature } from './hw-driver/key-display';
import { buttonHasTrigger, encoderHasTrigger, type EncoderTriggerKey } from './flow/migrate';
import type { PressType } from './flow/types';

/** Size (px) of the RGB images pushed to the GPUI Virtual Deck. */
const VIRTUAL_DECK_KEY_SIZE = 144;
/** PressTypes that may travel as per-key `triggers` (additive field). */
const VIRTUAL_DECK_PRESS_TYPES: PressType[] = ['short', 'long', 'double', 'triple', 'touch-start', 'touch-end'];
/** Touch-strip segment size of the Plus model (800x100 window / 4 encoders). */
const VIRTUAL_DECK_STRIP_SEGMENT_W = 200;
const VIRTUAL_DECK_STRIP_SEGMENT_H = 100;
/** Strip-push coalescing delay (ms), mirroring the HW driver's ~120 ms. */
const VIRTUAL_DECK_STRIP_DELAY_MS = 120;
/** Encoder triggers that may travel as per-segment `triggers` (additive). */
const VIRTUAL_DECK_STRIP_TRIGGERS: EncoderTriggerKey[] = ['cw', 'ccw', 'touch', 'longTouch', 'swipe'];
const VIRTUAL_DECK_PUSH_TYPES: Array<'short' | 'long' | 'double' | 'triple'> = ['short', 'long', 'double', 'triple'];

export interface WebSocketMessage {
  type: string;
  payload?: any;
  id?: string;
}

export interface WebSocketClient {
  id: string;
  ws: any; // Bun WebSocket
  subscriptions: Set<string>;
  /** Stable device identifier (survives reconnects). */
  deviceId: string;
  /** kind: 'browser' | 'hardware' | 'relay' | 'cli' | ... */
  kind: string;
  name: string | null;
  /** Own session view (independent per device). */
  profileId: string | null;
  pageId: string | null;
  connectedAt: number;
  lastSeen: number;
  /** 'ws' | 'tunnel' */
  source: string;
  /** Remote IP of the socket (null over the tunnel). */
  ip: string | null;
  /** Declared capabilities (GPUI Virtual Deck Plus `hello`, item 240). */
  numEncoders?: number | null;
  numLcdSegments?: number | null;
  model?: string | null;
  /**
   * Authorized to control? Loopback and the tunnel (already authenticated by the relay)
   * are born authorized; the rest must present an invite/session in `hello`.
   */
  lanAuthed: boolean;
}

export interface SessionView {
  clientId?: string;
  clientIds?: string[];
  deviceId: string;
  kind: string;
  name: string | null;
  profileId: string | null;
  pageId: string | null;
  startupProfileId: string | null;
  subscriptions: string[];
  connectedAt: number;
  lastSeen: number;
  source: string;
  connected: boolean;
}

export class WebSocketManager {
  private server: any;
  private clients: Map<string, WebSocketClient> = new Map();
  private db: DatabaseService;
  /** Bridges with an orphaned ws-msg already reported (once per bridge, no spam). */
  private tunnelOrphanLogged = new Set<string>();
  private port: number;

  /**
   * Read cache for the `hello` (profile/pages/assignments): every hello
   * used to do ~10 SQLite ops (getProfile/getPage/getPagesByProfile/
   * getAssignments…) and under a storm of reconnects from micro-outages
   * saturated the DB. Short TTL + invalidation on every broadcast that mutates
   * those entities (see `broadcast()`), so it never serves stale views
   * beyond the coalescing window.
   *
   * Lazy initialization: part of the code (and tests) constructs the
   * manager with `Object.create` without going through the constructor, so the
   * field initializers are not guaranteed.
   */
  private helloCache!: {
    profiles: Map<string, { at: number; val: any }>;
    pagesByProfile: Map<string, { at: number; val: any[] }>;
    pageById: Map<string, { at: number; val: any }>;
    assignments: Map<string, { at: number; val: Record<string, string> }>;
  };
  private static readonly HELLO_CACHE_TTL_MS = 10_000;

  private helloCacheMaps(): {
    profiles: Map<string, { at: number; val: any }>;
    pagesByProfile: Map<string, { at: number; val: any[] }>;
    pageById: Map<string, { at: number; val: any }>;
    assignments: Map<string, { at: number; val: Record<string, string> }>;
  } {
    const self = this as any;
    if (!self.helloCache) {
      self.helloCache = {
        profiles: new Map(),
        pagesByProfile: new Map(),
        pageById: new Map(),
        assignments: new Map(),
      };
    }
    return self.helloCache;
  }

  private helloCacheGet<T>(map: Map<string, { at: number; val: T }>, key: string, load: () => T): T {
    const now = Date.now();
    const hit = map.get(key);
    if (hit && now - hit.at < WebSocketManager.HELLO_CACHE_TTL_MS) return hit.val;
    const val = load();
    // Do not cache absences with a long TTL: only the short window (a profile
    // created just now must be visible instantly after its broadcast, which anyway
    // invalidates it; the TTL is a safety net, not the source of truth).
    map.set(key, { at: now, val });
    if (map.size > 500) map.clear();
    return val;
  }

  private cachedProfile(profileId: string): any {
    return this.helloCacheGet(this.helloCacheMaps().profiles, profileId, () => {
      try { return this.db.getProfile(profileId) ?? null; } catch { return null; }
    });
  }

  private cachedPagesByProfile(profileId: string): any[] {
    return this.helloCacheGet(this.helloCacheMaps().pagesByProfile, profileId, () => {
      try { return this.db.getPagesByProfile(profileId); } catch { return []; }
    });
  }

  private cachedPage(pageId: string): any {
    return this.helloCacheGet(this.helloCacheMaps().pageById, pageId, () => {
      try { return this.db.getPage(pageId) ?? null; } catch { return null; }
    });
  }

  private cachedAssignments(profileId: string): Record<string, string> {
    return this.helloCacheGet(this.helloCacheMaps().assignments, profileId, () => {
      try { return this.db.getAssignments(profileId); } catch { return {}; }
    });
  }

  /** Invalidates the hello cache on broadcasts that mutate those entities. */
  private invalidateHelloCache(event: string): void {
    const cache = this.helloCacheMaps();
    if (event === 'assignment.updated') {
      cache.assignments.clear();
      return;
    }
    if (event.startsWith('profile.')) {
      cache.profiles.clear();
      cache.pagesByProfile.clear();
      cache.pageById.clear();
      cache.assignments.clear();
      return;
    }
    if (event.startsWith('page.')) {
      cache.pagesByProfile.clear();
      cache.pageById.clear();
      cache.assignments.clear();
    }
  }

  constructor(port: number, hostname: string = BIND_HOST) {
    this.port = port;
    this.db = new DatabaseService();
    this.setupWebSocket(hostname);
  }

  private setupWebSocket(hostname: string = BIND_HOST) {
    this.server = Bun.serve({
      hostname,
      port: this.port,
      fetch: (req, server) => {
        // Upgrade the request to a WebSocket
        // LAN guard: the IP and the session travel in `ws.data`; the `hello` message
        // can complete authentication afterwards (see
        // handleClientMessage). Without an invitation the client stays in
        // quarantine: only `hello` receives a response.
        let ip: string | null = null;
        let lanAuthed = false;
        try {
          ip = server?.requestIP?.(req)?.address ?? null;
          lanAuthed = (!!ip && isLoopbackIp(ip)) || hasValidLanSession(this.db, req);
        } catch { /* default quarantine */ }
        if (server.upgrade(req, { data: { ip, lanAuthed } })) {
          return; // do not return a Response
        }
        return new Response('WebSocket server', { status: 200 });
      },
      websocket: {
        message: (ws: any, message: string) => {
          try {
            const clientData = this.getClientByWs(ws);
            if (clientData) {
              clientData.lastSeen = Date.now();
              const parsedMessage: WebSocketMessage = JSON.parse(message);
              this.handleClientMessage(clientData.id, parsedMessage);
            }
          } catch (error) {
            console.error('Invalid WebSocket message:', error);
            ws.send(JSON.stringify({
              type: 'error',
              payload: { message: 'Invalid message format' }
            }));
          }
        },
        open: (ws: any) => {
          const clientId = uuidv4();
          const upgradeData = (ws as any)?.data ?? {};
          const client: WebSocketClient = {
            id: clientId,
            ws,
            subscriptions: new Set(),
            // provisional deviceId: the client sets it with `hello`
            // (or keeps the clientId if it never identifies itself).
            deviceId: clientId,
            kind: 'unknown',
            name: null,
            profileId: this.currentGlobalProfileId(),
            pageId: this.currentGlobalPageId(),
            connectedAt: Date.now(),
            lastSeen: Date.now(),
            source: 'ws',
            ip: typeof upgradeData.ip === 'string' ? upgradeData.ip : null,
            lanAuthed: upgradeData.lanAuthed === true,
          };

          this.clients.set(clientId, client);

          // Internal notice for flows (client-connected channel on the bus);
          // the 'connected' below is still the socket handshake.
          try { getEventBus().emit('client-connected', { clientId }); } catch { /* noop */ }

          // Send a welcome message (includes the initial view)
          ws.send(JSON.stringify({
            type: 'connected',
            payload: {
              clientId,
              deviceId: client.deviceId,
              profileId: client.profileId,
              pageId: client.pageId,
              timestamp: Date.now(),
              // Without an invitation the client stays in quarantine until `hello`.
              lanAuthed: client.lanAuthed,
              lanAuthRequired: !client.lanAuthed,
            }
          }));
        },
        close: (ws: any) => {
          const clientData = this.getClientByWs(ws);
          if (clientData) {
            const deviceId = clientData.deviceId;
            this.clients.delete(clientData.id);
            this.broadcastOfflineIfGone(deviceId);
          }
        }
      }
    });

  }

  private getClientByWs(ws: any): WebSocketClient | null {
    for (const client of this.clients.values()) {
      if (client.ws === ws) {
        return client;
      }
    }
    return null;
  }

  private currentGlobalProfileId(): string | null {
    try {
      const v = this.db.getSetting('current.profile_id');
      return v && v !== 'null' && v !== '' ? v : null;
    } catch { return null; }
  }

  private currentGlobalPageId(): string | null {
    try {
      const v = this.db.getSetting('current.page_id');
      return v && v !== 'null' && v !== '' ? v : null;
    } catch { return null; }
  }

  /** First non-folder page of the profile (initial-view fallback). */
  private firstPageOfProfile(profileId: string): string | null {
    try {
      const pages = this.cachedPagesByProfile(profileId);
      const page = pages.find((p) => p.is_folder === 0) || pages[0];
      return page ? page.id : null;
    } catch { return null; }
  }

  private handleClientMessage(clientId: string, message: WebSocketMessage) {
    const client = this.clients.get(clientId);
    if (!client) return;

    // LAN quarantine: without an invitation only `hello` receives a response (which is
    // where it is presented). The rest is denied with the code the web uses
    // to show the "Sin permiso" screen.
    if (!client.lanAuthed) {
      const t = message?.type;
      if (t === 'hello' || t === 'register' || t === 'identify') {
        this.handleHello(clientId, message.payload ?? {});
        return;
      }
      this.sendToClient(clientId, {
        type: 'error',
        payload: {
          code: LAN_DENIED_CODE,
          message: 'Sin permiso: entra con el QR del anfitrión. Pide al anfitrión que te lo enseñe desde Ajustes → Acceso remoto o con el botón de QR de la barra superior (Abrir en el móvil), o que te pase el enlace de invitación, y vuelve a intentarlo.',
        },
      });
      return;
    }

    switch (message.type) {
      case 'hello':
      case 'register':
      case 'identify':
        this.handleHello(clientId, message.payload ?? {});
        break;

      case 'session.get':
        this.sendToClient(clientId, {
          type: 'session.state',
          payload: this.sessionPayloadFor(client),
        });
        break;

      case 'subscribe':
        this.handleSubscription(clientId, message.payload?.topics || []);
        break;

      case 'unsubscribe':
        this.handleUnsubscription(clientId, message.payload?.topics || []);
        break;

      case 'flow.cancel': {
        const { runId } = message.payload ?? {};
        let cancelled = false;
        try {
          cancelled = !!(globalThis as any).__bundeckRunner?.cancelFlow?.(runId);
        } catch { /* best-effort */ }
        this.sendToClient(clientId, {
          type: 'flow.cancelled',
          payload: { runId, cancelled },
        });
        break;
      }

      case 'button.press':
        this.handleButtonPress(clientId, message.payload);
        break;

      case 'variable.set':
        void this.handleVariableSet(clientId, message.payload);
        break;

      case 'page.select': {
        const { pageId } = message.payload ?? {};
        if (!pageId || typeof pageId !== 'string') {
          this.sendToClient(clientId, { type: 'error', payload: { message: 'pageId required' } });
          break;
        }
        const targets = resolveNavTargets(message.payload, client.deviceId);
        const res = this.navigatePageTo({ pageId, originDeviceId: client.deviceId, targets });
        if (!res.ok) {
          this.sendToClient(clientId, { type: 'error', payload: { message: res.error } });
        }
        break;
      }

      case 'profile.select': {
        const { profileId } = message.payload ?? {};
        if (!profileId || typeof profileId !== 'string') {
          this.sendToClient(clientId, { type: 'error', payload: { message: 'profileId required' } });
          break;
        }
        const targets = resolveNavTargets(message.payload, client.deviceId);
        const res = this.navigateProfileTo({ profileId, originDeviceId: client.deviceId, targets });
        if (!res.ok) {
          this.sendToClient(clientId, { type: 'error', payload: { message: res.error } });
        }
        break;
      }

      default:
        this.sendToClient(clientId, {
          type: 'error',
          payload: { message: `Unknown message type: ${message.type}` }
        });
    }
  }

  /**
   * Session registration/identification (`hello`).
   * Sets the stable `deviceId`, restores the persisted view (reconnect) or
   * applies the assigned `startupProfileId`; replies with `session.state`.
   */
  private handleHello(clientId: string, payload: any): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    // Presented tokens (to link deviceId ↔ session below).
    // - LAN: `invite`/`token` (bearer session or one-time code).
    // - Remote UI (tunnel): `sessionToken` (the relay already validated it; here it is only
    //   recorded so revoking hides the device).
    const presentedLan =
      (typeof payload?.invite === 'string' && payload.invite) ||
      (typeof payload?.lanInvite === 'string' && payload.lanInvite) ||
      (typeof payload?.lanSessionToken === 'string' && payload.lanSessionToken) ||
      null;
    const presentedUi =
      (typeof payload?.sessionToken === 'string' && payload.sessionToken) ||
      (typeof payload?.uiSessionToken === 'string' && payload.uiSessionToken) ||
      null;
    // Compat: the LAN session used to travel in `sessionToken`/`token` too.
    const presentedLegacy =
      (typeof payload?.token === 'string' && payload.token) || null;

    // Tunnel (relay/RTC): the relay already validated the token to open the bridge,
    // but after revocation the relay may take time (or the unbind may have been lost)
    // and the mobile retries `hello` with the old token. Without this guard, the
    // hello would recreate the `devices` row + `device_sessions` + link even though the
    // token no longer exists, and the revoked device reappeared in the list.
    // Tunnel bridges require a current UI session: without one the hello is rejected
    // without creating anything (the relay closes the bridge with 401/1008).
    if (client.source === 'tunnel') {
      const tunnelTok = presentedUi || presentedLegacy || null;
      if (!tunnelTok || !validateUiSession(this.db, tunnelTok).ok) {
        this.sendToClient(clientId, {
          type: 'error',
          payload: {
            code: 'UI_TOKEN_REQUIRED',
            message: 'Sesión revocada o expirada: vuelve a vincular desde Ajustes → Acceso remoto.',
          },
        });
        try { this.clients.delete(clientId); } catch { /* noop */ }
        return;
      }
    }

    // LAN auth in `hello` (only if not yet authorized): bearer session
    // grants control; an invite code only creates a PENDING host approval
    // (same as internet UI approval) and stays blocked until approved.
    if (!client.lanAuthed) {
      const presented = presentedLan || presentedUi || presentedLegacy;
      let authed = false;
      const freshToken: string | null = null;
      if (presented) {
        if (validateLanSession(this.db, presented).ok) {
          authed = true;
        } else if (peekLanInvite(this.db, presented).ok) {
          try {
            const req = requestLanApproval(this.db, presented, { ua: '', ip: client.ip ?? '' });
            if (req.ok) {
              try {
                (globalThis as any).__bundeckWs?.broadcast?.('lan-approval-requested', { reqId: req.reqId, ip: client.ip ?? '', ts: Date.now() }, 'remote');
              } catch { /* noop */ }
            }
          } catch { /* noop */ }
          this.sendToClient(clientId, {
            type: 'error',
            payload: {
              code: LAN_PENDING_CODE,
              message: 'Waiting for host approval: the host has received your request from the QR/invite link. Stay on this page until the host approves or denies it.',
            },
          });
          return;
        }
      }
      if (!authed) {
        this.sendToClient(clientId, {
          type: 'error',
          payload: {
            code: LAN_DENIED_CODE,
            message: 'Sin permiso: entra con el QR del anfitrión. Pide al anfitrión que te lo enseñe desde Ajustes → Acceso remoto o con el botón de QR de la barra superior (Abrir en el móvil), o que te pase el enlace de invitación, y vuelve a intentarlo.',
          },
        });
        return;
      }
      client.lanAuthed = true;
      (client as any).lanSessionToken = freshToken;
    }

    const rawId = typeof payload?.deviceId === 'string' && payload.deviceId.length > 0
      ? payload.deviceId
      : (typeof payload?.device_id === 'string' && payload.device_id.length > 0 ? payload.device_id : null);
    const deviceId = rawId || client.deviceId;
    const kind = normalizeDeviceKind(payload?.kind ?? client.kind);
    const wantName = typeof payload?.name === 'string' && payload.name.length > 0 ? payload.name : client.name;
    // Geometry declared by the GPUI Virtual Deck (item 239): feeds the
    // `devices` row (cols/rows) for `checkPageCompatibility` as a deck.
    const helloCols = Number.isInteger(payload?.cols) && payload.cols >= 1 && payload.cols <= 32 ? payload.cols : null;
    const helloRows = Number.isInteger(payload?.rows) && payload.rows >= 1 && payload.rows <= 32 ? payload.rows : null;
    // Plus capabilities (item 240): model + encoder/strip counts declared
    // in `hello`. Validated defensively; anything invalid degrades the
    // client to the keys-only behaviour of item 239.
    const helloModelRaw = typeof payload?.model === 'string' ? payload.model : null;
    const helloModel = helloModelRaw && DECK_MODELS.some((m) => m.id === helloModelRaw) ? helloModelRaw : null;
    const helloNumEncoders = Number.isInteger(payload?.numEncoders) && payload.numEncoders >= 0 && payload.numEncoders <= 8 ? payload.numEncoders : null;
    const helloNumLcdSegments = Number.isInteger(payload?.numLcdSegments) && payload.numLcdSegments >= 0 && payload.numLcdSegments <= 4 ? payload.numLcdSegments : null;
    // Unique display name per browser: two origins from the same browser
    // must not look identical (e.g. two "Brave").
    // - A custom name is respected (row renamed by hand).
    // - Rows with the old generic ("Navegador") are updated.
    // - Only names with a live session count (old ghosts
    //   do not block the clean name).
    let name: string | null = wantName ?? null;
    let helloCreatedRow = false;
    try {
      const k = String(kind ?? '').toLowerCase();
      const browserish = k === 'browser' || k === 'phone' || k === 'tablet' || k === 'unknown';
      const liveNames = new Set<string>();
      try {
        for (const s of this.db.listDeviceSessions()) {
          const nm = String((s as any)?.name ?? '').trim();
          if (nm && (s as any).device_id !== deviceId) liveNames.add(nm);
        }
      } catch { /* no sessions: no collision */ }
      const row = (() => { try { return this.db.getDevice(deviceId); } catch { return null; } })();
      const rowName = String((row as any)?.name ?? '').trim();
      const isGeneric = !rowName || rowName === 'Navegador';
      if (row && !isGeneric && !liveNames.has(rowName) && rowName) {
        name = rowName; // custom: wins over whatever `hello` says
      } else if (browserish && name && liveNames.has(name)) {
        name = `${name} ${deviceId.slice(0, 4)}`;
      }
      if (!row) {
        try { helloCreatedRow = this.ensureDeviceRow(deviceId, kind, name, { cols: helloCols, rows: helloRows, model: helloModel }); } catch { /* noop */ }
      } else if ((rowName || null) !== (name || null)) {
        try { this.db.updateDevice(deviceId, { name: name ?? '' }); } catch { /* noop */ }
      }
    } catch { /* best-effort */ }

    client.deviceId = deviceId;
    client.kind = kind;
    client.name = name;
    client.numEncoders = helloNumEncoders;
    client.numLcdSegments = helloNumLcdSegments;
    client.model = helloModel;
    client.lastSeen = Date.now();

    // Persist identity (creates the row if it does not exist)
    const persisted = this.db.upsertDeviceSession({ device_id: deviceId, name, kind });

    // Link deviceId ↔ access session (revoke = forbid + hide).
    // Only with valid tokens; the full secret is never stored.
    try {
      const lanToken = presentedLan || presentedLegacy || (client as any).lanSessionToken || null;
      if (lanToken && validateLanSession(this.db, lanToken).ok) {
        bindDeviceToToken(this.db, 'lan', deviceId, lanToken);
      }
    } catch { /* best-effort */ }
    try {
      if (presentedUi && validateUiSession(this.db, presentedUi).ok) {
        bindDeviceToToken(this.db, 'ui', deviceId, presentedUi);
      }
    } catch { /* best-effort */ }

    // View: explicit in hello > persisted > assigned startup > current global
    let profileId: string | null =
      (typeof payload?.profileId === 'string' && payload.profileId) ? payload.profileId :
      (typeof payload?.profile_id === 'string' && payload.profile_id) ? payload.profile_id :
      persisted.profile_id;
    let pageId: string | null =
      (typeof payload?.pageId === 'string' && payload.pageId) ? payload.pageId :
      (typeof payload?.page_id === 'string' && payload.page_id) ? payload.page_id :
      persisted.page_id;

    const startup = typeof payload?.startupProfileId === 'string' && payload.startupProfileId
      ? payload.startupProfileId
      : persisted.startup_profile_id;
    if (payload?.startupProfileId !== undefined) {
      this.db.upsertDeviceSession({ device_id: deviceId, startup_profile_id: payload.startupProfileId || null });
    }

    if (!profileId && startup) profileId = startup;
    // Validate that the profile/page exist; if not, fall back to the global
    // (cached reads: hello is the hot path of every
    // reconnect and invalidation lives in `broadcast()`).
    if (profileId && !this.cachedProfile(profileId)) profileId = null;
    if (profileId && pageId) {
      const page = this.cachedPage(pageId);
      if (!page || page.profile_id !== profileId) {
        pageId = this.firstPageOfProfile(profileId);
      }
    }
    if (profileId && !pageId) {
      pageId = this.firstPageOfProfile(profileId) ?? this.currentGlobalPageId();
    }
    if (!profileId) {
      profileId = this.currentGlobalProfileId();
      if (profileId && !pageId) pageId = this.firstPageOfProfile(profileId);
      if (!pageId) pageId = this.currentGlobalPageId();
    }

    // The host assignment wins over the remembered view: on (re)connect,
    // the device opens the screen assigned to it in this profile
    // (covers kiosks and mobiles that arrive after the assignment).
    try {
      if (profileId && deviceId) {
        const asgPage = this.cachedAssignments(profileId)[deviceId];
        if (asgPage) {
          const pg = this.db.getPage(asgPage);
          if (pg && pg.profile_id === profileId) pageId = asgPage;
        }
      }
    } catch { /* best-effort */ }

    client.profileId = profileId;
    client.pageId = pageId;
    this.db.upsertDeviceSession({ device_id: deviceId, name, kind, profile_id: profileId, page_id: pageId });

    // Auto-provisioning: every device that identifies itself exists as a row
    // in `devices` (devices are no longer created by hand). That way the unified
    // list and the per-profile assignments see it with no extra steps.
    let deviceCreated = helloCreatedRow;
    try {
      deviceCreated = this.ensureDeviceRow(deviceId, kind, name, { cols: helloCols, rows: helloRows, model: helloModel }) || deviceCreated;
    } catch { /* best-effort */ }
    try {
      if (deviceCreated) {
        const row = this.db.getDevice(deviceId);
        if (row) this.broadcast('device.created', { device: row }, 'pages');
      }
    } catch { /* noop */ }
    try {
      // Only if there was no other live connection from the same device: every
      // hello/reconnect re-emitted `device.online` and `devices` subscribers
      // refetched in a storm. The first connection notifies;
      // the following ones (second tab, re-hello after a micro-outage)
      // were already online and contribute nothing.
      if (this.clientsOfDevice(deviceId).length <= 1) {
        this.broadcast('device.online', { deviceId, online: true }, 'devices');
      }
    } catch { /* noop */ }

    this.sendToClient(clientId, {
      type: 'session.state',
      payload: {
        ...this.sessionPayloadFor(client),
        lanAuthed: true,
        // Session just redeemed from a code (this time only).
        ...((client as any).lanSessionToken ? { lanSessionToken: (client as any).lanSessionToken } : {}),
      },
    });
    try { delete (client as any).lanSessionToken; } catch { /* noop */ }
    // GPUI Virtual Deck (item 239): initial key-image push.
    // The signature cache is cleared so the first push is complete
    // (a reconnected client starts with an empty grid).
    if (kind === 'virtual-deck') {
      try {
        const st = this.vdKeysState();
        st.sigs.delete(deviceId);
        st.pageByDevice.delete(deviceId);
        const stp = this.vdStripState();
        stp.sigs.delete(deviceId);
        stp.pageByDevice.delete(deviceId);
      } catch { /* noop */ }
      // Consumption ack (item 241 review F5/F6): this hello proves the
      // deck is up, so any pending web "Probar" / reset-position
      // request has been acted on. Clearing the keys here stops a
      // historical request from respawning the deck after a launcher
      // restart (the supervisor also keeps its RAM served-set).
      try { this.db.deleteSetting(virtualDeckTestKey(deviceId)); } catch { /* noop */ }
      try { this.db.deleteSetting(virtualDeckResetKey(deviceId)); } catch { /* noop */ }
      // Item 245: a live hello proves the window is shown; record it
      // so the supervisor's poll keeps the deck wanted (and a later
      // in-window Close, which reports windowShown=false, sticks).
      try {
        const cur = parseVirtualDeckSettings(this.db.getSetting(virtualDeckSettingsKey(deviceId)));
        if (cur.windowShown !== true) {
          this.db.setSetting(virtualDeckSettingsKey(deviceId), JSON.stringify({
            enabled: cur.enabled,
            opacityRest: cur.opacityRest,
            alwaysOnTop: cur.alwaysOnTop,
            scale: cur.scale,
            autostart: cur.autostart,
            windowShown: true,
          }));
        }
      } catch { /* best-effort */ }
      this.scheduleVirtualDeckKeys(deviceId);
    }
    // Initial open: if the HW is already connected with a stale session,
    // re-sync it with its profile assignment (best-effort). A virtual-deck
    // hello must NOT trigger a physical repaint (item 239).
    if (kind !== 'virtual-deck') {
      try {
        this.refreshHardwareToAssignment(profileId);
      } catch { /* noop */ }
    }
  }

  /**
   * Repaints the physical HW with its assigned page from the given profile (or the
   * global current one). Covers the initial open: the host's first `hello`
   * re-syncs the deck if its session went stale. Best-effort: it never
   * crashes the handshake.
   *
   * Anti-stall: throttle per profile (1.5 s). Every `hello` (including
   * reconnects from timeouts) called this → full repaint of 15 synchronous
   * HID writes → blocked loop → more timeouts → more hellos. The driver
   * also skips the repaint if the page is already the painted one.
   */
  private lastHwRefreshAt = 0;
  private lastHwRefreshTarget: string | null = null;
  /** Dedupe per connection (multi-deck): key `${deviceId}:${profileId}`. */
  private hwRefreshByConnection = new Map<string, number>();
  private static readonly HW_REFRESH_DEDUPE_MS = 1500;

  public refreshHardwareToAssignment(profileId?: string | null): void {
    try {
      const target = profileId ?? this.currentGlobalProfileId();
      if (!target) return;
      const now = Date.now();
      // Multi-deck (item 234): EVERY registered and connected connection keeps
      // ITS assignment (the primary keeps the historical per-profile
      // throttle; the others dedupe by deviceId). With a single deck the
      // behaviour is identical to before.
      let connections: ReturnType<typeof listDeckConnections> = [];
      try { connections = listDeckConnections(); } catch { connections = []; }
      if (!connections.length) connections = [streamDeckDriver as any];
      for (const drv of connections) {
        try {
          if (!drv?.isConnected?.()) continue;
          const connId = String((drv as any)?.getDeviceId?.() ?? 'streamdeck-local');
          if (connId === 'streamdeck-local') {
            if (target === this.lastHwRefreshTarget && now - this.lastHwRefreshAt < WebSocketManager.HW_REFRESH_DEDUPE_MS) {
              continue;
            }
            this.lastHwRefreshAt = now;
            this.lastHwRefreshTarget = target;
          } else {
            const key = `${connId}:${target}`;
            // Object.create in tests: the initializer may not have run.
            const dedupe: Map<string, number> = (this.hwRefreshByConnection ??= new Map());
            const last = dedupe.get(key) ?? 0;
            if (now - last < WebSocketManager.HW_REFRESH_DEDUPE_MS) continue;
            dedupe.set(key, now);
          }
          void drv.applyProfileAssignment(target, this.db).catch(() => {});
        } catch { /* noop per connection */ }
      }
    } catch { /* noop */ }
  }

  /**
   * Creates the `devices` row if missing (idempotent). Does not touch existing rows.
   * - HW (`streamdeck*`, `hw:*`, `hardware:*` or hardware kind) → `deck`.
   * - Browsers/relay → `browser`. Provisional `cli` and `tunnel:*` are not
   *   provisioned (they are not assignable screens).
   */
  public ensureDeviceRow(deviceId: string, kind?: string | null, name?: string | null, opts?: { cols?: number | null; rows?: number | null; model?: string | null }): boolean {
    const id = String(deviceId ?? '');
    if (!id || id.startsWith('tunnel:')) return false;
    try {
      if (this.db.getDevice(id)) return false;
      // Item 241: a deleted user Virtual Deck stays deleted — a racing
      // hello from its still-stopping binary (supervisor poll window)
      // must not resurrect the row via auto-provision.
      if (id.startsWith('virtual-deck-') && typeof this.db.isDeviceForgotten === 'function' && this.db.isDeviceForgotten(id)) {
        return false;
      }
    } catch {
      return false;
    }
    const k = String(kind ?? '').toLowerCase();
    if (k === 'cli' || k === 'api') return false;
    const hw = isHardwareDeviceId(id) || k === 'hardware' || k === 'streamdeck' || k === 'elgato';
    // GPUI Virtual Deck (item 239): own kind, assignable `deck` row
    // (like HW for home/compatibility), never a hardware session.
    const virtual = k === 'virtual-deck' || id.startsWith('virtual-deck');
    const rowKind = hw ? 'deck' : virtual ? 'deck' : 'browser';
    const label = (typeof name === 'string' && name.trim())
      ? name.trim().slice(0, 80)
      : hw ? 'Stream Deck' : virtual ? 'Virtual Deck' : `Navegador ${id.slice(0, 4)}`;
    try {
      this.db.createDevice({
        id, name: label, kind: rowKind as any, model: virtual ? (opts?.model ?? null) : null,
        cols: virtual ? (opts?.cols ?? null) : null,
        rows: virtual ? (opts?.rows ?? null) : null,
        hw_path: null,
      } as any);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Is this deviceId the GPUI Virtual Deck (item 239)? Identity by own
   * prefix (`virtual-deck-*`), by live client kind, or by the persisted
   * session. Never physical hardware: the navigation guards exclude it
   * from every HW repaint.
   */
  public isVirtualDeckDevice(deviceId: string): boolean {
    const id = String(deviceId ?? '');
    if (!id) return false;
    if (id.startsWith('virtual-deck')) return true;
    try {
      if (this.clientsOfDevice(id).some((c) => c.kind === 'virtual-deck')) return true;
    } catch { /* noop */ }
    try {
      if (this.db.getDeviceSession(id)?.kind === 'virtual-deck') return true;
    } catch { /* noop */ }
    return false;
  }

  // ---- GPUI Virtual Deck: `virtualdeck.keys` image push (item 239) ----

  /** Key-push coalescing delay (ms); adjustable in tests. */
  public virtualDeckKeyDelayMs: number = 150;

  private vdKeysStateInstance: {
    timers: Map<string, ReturnType<typeof setTimeout>>;
    sigs: Map<string, Map<number, string>>;
    pageByDevice: Map<string, string | null>;
  } | null = null;

  private vdKeysState(): { timers: Map<string, ReturnType<typeof setTimeout>>; sigs: Map<string, Map<number, string>>; pageByDevice: Map<string, string | null> } {
    if (!this.vdKeysStateInstance) {
      this.vdKeysStateInstance = { timers: new Map(), sigs: new Map(), pageByDevice: new Map() };
    }
    return this.vdKeysStateInstance;
  }

  private vdKeyDelayMs(): number {
    const v = (this as any).virtualDeckKeyDelayMs;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 150;
  }

  /** Schedules (coalesced ~150 ms) the key push to a virtual deck. */
  public scheduleVirtualDeckKeys(deviceId: string): void {
    try {
      const st = this.vdKeysState();
      const prev = st.timers.get(deviceId);
      if (prev) { try { clearTimeout(prev); } catch { /* noop */ } }
      const timer = setTimeout(() => {
        st.timers.delete(deviceId);
        void this.pushVirtualDeckKeys(deviceId).catch(() => { /* best-effort */ });
      }, this.vdKeyDelayMs());
      try { (timer as any)?.unref?.(); } catch { /* noop */ }
      st.timers.set(deviceId, timer);
    } catch { /* noop */ }
    // Plus (item 240): every keys schedule also schedules the strip push
    // (no-op for keys-only clients), so hello/navigation/button paths
    // repaint both surfaces of a Plus virtual with the same coalescing.
    try { this.scheduleVirtualDeckStrip(deviceId); } catch { /* noop */ }
  }

  private scheduleVirtualDeckKeysForDevices(deviceIds: Iterable<string>): void {
    for (const id of deviceIds) {
      try { if (this.isVirtualDeckDevice(id)) this.scheduleVirtualDeckKeys(id); } catch { /* noop */ }
    }
  }

  private scheduleVirtualDeckKeysForPage(pageId: string | null): void {
    if (!pageId) return;
    try {
      const seen = new Set<string>();
      for (const c of this.clients.values()) {
        if (c.pageId === pageId && !seen.has(c.deviceId) && this.isVirtualDeckDevice(c.deviceId)) {
          seen.add(c.deviceId);
          this.scheduleVirtualDeckKeys(c.deviceId);
        }
      }
    } catch { /* noop */ }
  }

  /**
   * Sends `virtualdeck.keys` to the Virtual Deck with ONLY changed keys
   * (per-position signature cache, `paintedKeySigs` pattern): resolves the
   * appearance (`resolveKeyDisplay`) and signs before rendering; generates
   * with the pure `generateButtonImage` fn (same output as HW).
   * Additive per-key fields: `buttonId` (required by POST /buttons/press)
   * and `triggers` (for the faithful local tracker in Rust).
   */
  public async pushVirtualDeckKeys(deviceId: string): Promise<void> {
    const view = this.getSessionView(deviceId);
    const profileId = view?.profileId ?? null;
    const pageId = view?.pageId ?? null;
    const st = this.vdKeysState();
    if (!pageId) {
      st.sigs.delete(deviceId);
      st.pageByDevice.set(deviceId, null);
      this.sendToDevice(deviceId, { type: 'virtualdeck.keys', payload: { deviceId, pageId: null, profileId, keys: [] } });
      return;
    }
    const page = this.db.getPage(pageId);
    if (!page) {
      st.sigs.delete(deviceId);
      st.pageByDevice.set(deviceId, null);
      this.sendToDevice(deviceId, { type: 'virtualdeck.keys', payload: { deviceId, pageId: null, profileId, keys: [] } });
      return;
    }
    const pageChanged = st.pageByDevice.get(deviceId) !== pageId;
    if (pageChanged) {
      st.pageByDevice.set(deviceId, pageId);
      st.sigs.set(deviceId, new Map());
    }
    let sigs = st.sigs.get(deviceId);
    if (!sigs) { sigs = new Map(); st.sigs.set(deviceId, sigs); }

    let profileName = '';
    let pageName = String(page.name ?? '');
    try {
      profileName = String(this.db.getProfile(page.profile_id)?.name ?? '');
    } catch { /* best-effort */ }
    const env = getDaemonDisplayEnv(profileName, pageName);
    const size = VIRTUAL_DECK_KEY_SIZE;
    const buttons = this.db.getButtonsByPage(pageId);
    const changed: any[] = [];
    const seenPositions = new Set<number>();
    for (const button of buttons) {
      const position = Number((button as any).position);
      if (!Number.isInteger(position) || position < 0) continue;
      seenPositions.add(position);
      const data = (button as any).data ?? {};
      let sig: string;
      try {
        sig = `${size}|${resolvedSignature(resolveKeyDisplay(data, env))}`;
      } catch {
        try { sig = `${size}|${JSON.stringify(data)}`; } catch { sig = `${size}|unhashable`; }
      }
      if (sigs.get(position) === sig) continue;
      const buf = await generateButtonImagePure(data, size, env);
      sigs.set(position, sig);
      const triggers = VIRTUAL_DECK_PRESS_TYPES.filter((t) => {
        try { return buttonHasTrigger(data, t); } catch { return false; }
      });
      changed.push({
        position,
        width: size,
        height: size,
        format: 'rgb',
        data: buf.toString('base64'),
        buttonId: String((button as any).id ?? ''),
        triggers,
      });
    }
    // Positions deleted on this page: tombstone (width 0) so the client
    // clears the cell instead of keeping the stale image.
    for (const pos of [...sigs.keys()]) {
      if (!seenPositions.has(pos)) {
        sigs.delete(pos);
        changed.push({ position: pos, width: 0, height: 0, format: 'rgb', data: '' });
      }
    }
    if (changed.length === 0 && !pageChanged) return; // no changes: nothing to send
    this.sendToDevice(deviceId, { type: 'virtualdeck.keys', payload: { deviceId, pageId, profileId, keys: changed } });
  }

  // ---- GPUI Virtual Deck Plus: `virtualdeck.strip` image push (item 240) ----
  //
  // Second consumer of the physical strip composition (item 233): the
  // same pure segment content/canvas (`strip-image.ts`) is pushed to the
  // GPUI window as 200x100 RGB segments. Buffers arrive already oriented
  // for the logical window (like `fillLcdRegion` on the +XL), so the Rust
  // side never rotates. Signature cache per segment + ~120 ms coalescing
  // mirror the HW driver; a page change repaints every segment.

  /** Strip-push coalescing delay (ms); adjustable in tests. */
  public virtualDeckStripDelayMs: number = VIRTUAL_DECK_STRIP_DELAY_MS;

  private vdStripStateInstance: {
    timers: Map<string, ReturnType<typeof setTimeout>>;
    sigs: Map<string, Map<number, string>>;
    pageByDevice: Map<string, string | null>;
    varStore: any;
  } | null = null;

  private vdStripState(): { timers: Map<string, ReturnType<typeof setTimeout>>; sigs: Map<string, Map<number, string>>; pageByDevice: Map<string, string | null>; varStore: any } {
    if (!this.vdStripStateInstance) {
      this.vdStripStateInstance = { timers: new Map(), sigs: new Map(), pageByDevice: new Map(), varStore: null };
    }
    return this.vdStripStateInstance;
  }

  private vdStripDelayMs(): number {
    const v = (this as any).virtualDeckStripDelayMs;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : VIRTUAL_DECK_STRIP_DELAY_MS;
  }

  /**
   * Strip geometry declared by this device's `hello` (Plus capabilities),
   * or null for keys-only clients (item 239 unchanged: no strip push).
   */
  public virtualDeckStripGeometryFor(deviceId: string): { numEncoders: number; segmentWidth: number; segmentHeight: number } | null {
    try {
      for (const c of this.clientsOfDevice(deviceId)) {
        const n = (c as any).numEncoders;
        if (Number.isInteger(n) && n >= 1 && n <= 8) {
          return { numEncoders: n, segmentWidth: VIRTUAL_DECK_STRIP_SEGMENT_W, segmentHeight: VIRTUAL_DECK_STRIP_SEGMENT_H };
        }
      }
    } catch { /* noop */ }
    return null;
  }

  /** Schedules (coalesced ~120 ms) the strip push to a Plus virtual deck. */
  public scheduleVirtualDeckStrip(deviceId: string): void {
    try {
      if (!this.virtualDeckStripGeometryFor(deviceId)) return;
      const st = this.vdStripState();
      const prev = st.timers.get(deviceId);
      if (prev) { try { clearTimeout(prev); } catch { /* noop */ } }
      const timer = setTimeout(() => {
        st.timers.delete(deviceId);
        void this.pushVirtualDeckStrip(deviceId).catch(() => { /* best-effort */ });
      }, this.vdStripDelayMs());
      try { (timer as any)?.unref?.(); } catch { /* noop */ }
      st.timers.set(deviceId, timer);
      this.ensureVirtualDeckStripVarSubscription();
    } catch { /* noop */ }
  }

  private scheduleVirtualDeckStripForPage(pageId: string | null): void {
    if (!pageId) return;
    try {
      const seen = new Set<string>();
      for (const c of this.clients.values()) {
        if (c.pageId === pageId && !seen.has(c.deviceId) && this.isVirtualDeckDevice(c.deviceId)) {
          seen.add(c.deviceId);
          this.scheduleVirtualDeckStrip(c.deviceId);
        }
      }
    } catch { /* noop */ }
  }

  /**
   * Sends `virtualdeck.strip` to the Plus Virtual Deck with ONLY changed
   * segments (per-index signature cache). Segment payload:
   * `{index, width, height, format:'rgb', data:base64}` plus the additive
   * `encoderId` (when configured) and `triggers` (configured encoder
   * triggers, push kinds as `push:<pressType>` for the local tracker).
   */
  public async pushVirtualDeckStrip(deviceId: string): Promise<void> {
    const geo = this.virtualDeckStripGeometryFor(deviceId);
    if (!geo) return;
    this.ensureVirtualDeckStripVarSubscription();
    const view = this.getSessionView(deviceId);
    const profileId = view?.profileId ?? null;
    const pageId = view?.pageId ?? null;
    const st = this.vdStripState();
    if (!pageId) {
      st.sigs.delete(deviceId);
      st.pageByDevice.set(deviceId, null);
      this.sendToDevice(deviceId, { type: 'virtualdeck.strip', payload: { deviceId, pageId: null, profileId, segments: [] } });
      return;
    }
    const page = this.db.getPage(pageId);
    if (!page) {
      st.sigs.delete(deviceId);
      st.pageByDevice.set(deviceId, null);
      this.sendToDevice(deviceId, { type: 'virtualdeck.strip', payload: { deviceId, pageId: null, profileId, segments: [] } });
      return;
    }
    const pageChanged = st.pageByDevice.get(deviceId) !== pageId;
    if (pageChanged) {
      st.pageByDevice.set(deviceId, pageId);
      st.sigs.set(deviceId, new Map());
    }
    let sigs = st.sigs.get(deviceId);
    if (!sigs) { sigs = new Map(); st.sigs.set(deviceId, sigs); }

    let profileName = '';
    let pageName = String(page.name ?? '');
    try {
      profileName = String(this.db.getProfile(page.profile_id)?.name ?? '');
    } catch { /* best-effort */ }
    const env = getDaemonDisplayEnv(profileName, pageName);
    const contentGeo = {
      lcdIndex: 0,
      numEncoders: geo.numEncoders,
      windowWidth: geo.numEncoders * geo.segmentWidth,
      windowHeight: geo.segmentHeight,
      segmentWidth: geo.segmentWidth,
      segmentHeight: geo.segmentHeight,
      drawRegions: true,
    };
    let encoders: any[] = [];
    try { encoders = this.db.getEncodersByPage(pageId) as any[]; } catch { encoders = []; }
    const byIndex = new Map<number, any>();
    for (const e of encoders) {
      const idx = Number((e as any)?.encoder_index);
      if (Number.isInteger(idx) && idx >= 0) byIndex.set(idx, e);
    }
    const changed: any[] = [];
    for (let idx = 0; idx < geo.numEncoders; idx++) {
      const enc = byIndex.get(idx) ?? null;
      const data = (enc as any)?.data ?? {};
      const content = resolveStripSegmentContentPure(data, idx, env, contentGeo);
      if (sigs.get(idx) === content.sig) continue;
      const buf = await generateStripSegmentImagePure(content, geo.segmentWidth, geo.segmentHeight);
      sigs.set(idx, content.sig);
      const triggers: string[] = [];
      for (const t of VIRTUAL_DECK_STRIP_TRIGGERS) {
        try { if (encoderHasTrigger(data, t)) triggers.push(String(t)); } catch { /* noop */ }
      }
      for (const t of VIRTUAL_DECK_PUSH_TYPES) {
        try { if (encoderHasTrigger(data, { push: t })) triggers.push(`push:${t}`); } catch { /* noop */ }
      }
      changed.push({
        index: idx,
        width: geo.segmentWidth,
        height: geo.segmentHeight,
        format: 'rgb',
        data: buf.toString('base64'),
        ...((enc as any)?.id ? { encoderId: String((enc as any).id) } : {}),
        triggers,
      });
    }
    if (changed.length === 0 && !pageChanged) return; // no changes: nothing to send
    this.sendToDevice(deviceId, { type: 'virtualdeck.strip', payload: { deviceId, pageId, profileId, segments: changed } });
  }

  /**
   * Lazy single subscription to the variable store (same repaint trigger
   * as the HW driver's strip subscription): when a variable referenced by
   * a Plus virtual's page encoders changes, its strip is re-pushed
   * (coalesced; signature cache drops no-change sends).
   */
  private ensureVirtualDeckStripVarSubscription(): void {
    try {
      const st = this.vdStripState();
      let store: any = null;
      try { store = getVariableStore(); } catch { store = null; }
      if (!store || typeof store.onChange !== 'function') return;
      if (st.varStore === store) return;
      st.varStore = store;
      store.onChange((p: any) => {
        try {
          const name = typeof p?.name === 'string' ? p.name : '';
          if (!name) return;
          const seen = new Set<string>();
          for (const c of this.clients.values()) {
            if (!c.pageId || seen.has(c.deviceId)) continue;
            seen.add(c.deviceId);
            if (!this.isVirtualDeckDevice(c.deviceId)) continue;
            if (!this.virtualDeckStripGeometryFor(c.deviceId)) continue;
            let encoders: any[] = [];
            try { encoders = this.db.getEncodersByPage(c.pageId) as any[]; } catch { encoders = []; }
            if (encoders.some((e: any) => stripEncoderRefsVar(e?.data ?? {}, name))) {
              this.scheduleVirtualDeckStrip(c.deviceId);
            }
          }
        } catch { /* best-effort */ }
      });
    } catch { /* noop */ }
  }

  /** Closes every live WS of a device (forget + forbid). */
  public disconnectDevice(deviceId: string): number {
    let n = 0;
    try {
      for (const c of this.clientsOfDevice(deviceId)) {
        try { c.ws?.close?.(); } catch { /* noop */ }
        this.clients.delete(c.id);
        n++;
      }
      if (n > 0) this.broadcast('device.offline', { deviceId, online: false }, 'devices');
    } catch { /* noop */ }
    return n;
  }

  /** Emits `device.offline` if no client of that deviceId remains. */
  private broadcastOfflineIfGone(deviceId: string): void {
    try {
      if (this.clientsOfDevice(deviceId).length === 0) {
        this.broadcast('device.offline', { deviceId, online: false }, 'devices');
      }
    } catch { /* noop */ }
  }

  private sessionPayloadFor(client: WebSocketClient): any {
    const persisted = this.db.getDeviceSession(client.deviceId);
    return {
      clientId: client.id,
      deviceId: client.deviceId,
      kind: client.kind,
      name: client.name,
      profileId: client.profileId,
      pageId: client.pageId,
      startupProfileId: persisted?.startup_profile_id ?? null,
    };
  }

  /** Connected deviceIds of a device. */
  private clientsOfDevice(deviceId: string): WebSocketClient[] {
    return [...this.clients.values()].filter((c) => c.deviceId === deviceId);
  }

  /**
   * Should the physical HW ignore this page? A Stream Deck only accepts
   * a grid with its exact size. With no HW connected (no detected
   * geometry) it cannot be known: it is not blocked.
   * Returns the reason or null if it can be shown.
   */
  private hwBlockReason(
    page: { id?: string; profile_id?: string; data: any; grid_cols?: number | null; grid_rows?: number | null } | null,
    driver: any = streamDeckDriver,
  ): string | null {
    if (!page) return null;
    let grid: { cols: number; rows: number } | null = null;
    try {
      grid = (driver ?? streamDeckDriver).getGridGeometry();
    } catch { grid = null; }
    if (!grid) return null;
    if (parseLayoutMode(page.data) !== 'classic') {
      return 'está en modo libre y un Stream Deck solo admite cuadrícula';
    }
    // The page size is inherited from the profile if it does not set it.
    let profileData: any = undefined;
    try {
      if (page.profile_id) profileData = this.db.getProfile(page.profile_id)?.data;
    } catch { /* best-effort */ }
    const size = resolvePageSize(
      { grid_cols: page.grid_cols ?? null, grid_rows: page.grid_rows ?? null },
      profileData,
    );
    if (size.cols !== grid.cols || size.rows !== grid.rows) {
      return `es de ${size.cols}×${size.rows} y el Stream Deck es de ${grid.cols}×${grid.rows}`;
    }
    return null;
  }

  /** HW repaint with a compatibility guard (does not break navigation). */
  private repaintHw(pageId: string, pageName?: string, driver: any = streamDeckDriver): void {
    const page = this.db.getPage(pageId);
    const reason = this.hwBlockReason(page, driver);
    if (reason) {
      console.warn(`🚫 HW repaint bloqueado: la página «${page?.name ?? pageId}» ${reason}`);
      this.broadcast('page.blocked', { pageId, reason, pageName: pageName ?? page?.name ?? null }, 'pages');
      return;
    }
    (driver ?? streamDeckDriver).scheduleUpdateFromPage(pageId);
  }

  /**
   * Directed navigation to a page. By default only the executing device;
   * `targets` accepts `{kind:'devices',ids}` or `{kind:'all'}` (broadcast).
   * Keeps compat: emits `page.navigate` and updates the global `current.page_id`
   * when the origin navigates itself or there is a broadcast.
   */
  public navigatePageTo(opts: {
    pageId: string;
    pageName?: string;
    originDeviceId?: string | null;
    targets?: NavTargets;
    context?: any;
    /** Also update the global `current.page_id` (default true, compat). */
    updateGlobal?: boolean;
  }): { ok: boolean; error?: string; deliveredTo?: string[]; profileId?: string } {
    const page = this.db.getPage(opts.pageId);
    if (!page) return { ok: false, error: `Page not found: ${opts.pageId}` };
    const origin = opts.originDeviceId ?? null;
    const targets = opts.targets ?? (origin ? { kind: 'self' as const } : { kind: 'all' as const });
    // With no known origin (REST) and no explicit destination = broadcast (compat).
    // With an explicit destination it is respected even with no origin.
    const expanded: string[] | 'all' =
      targets.kind === 'all' ? 'all'
      : targets.kind === 'devices' ? (targets.ids.length > 0 ? targets.ids : 'all')
      : origin ? [origin] : 'all';

    const deviceIds: string[] = expanded === 'all'
      ? [...new Set([...this.clients.values()].map((c) => c.deviceId))]
      : expanded;

    const delivered: string[] = [];
    for (const deviceId of deviceIds) {
      this.db.upsertDeviceSession({ device_id: deviceId, profile_id: page.profile_id, page_id: page.id });
      const conns = this.clientsOfDevice(deviceId);
      for (const conn of conns) {
        conn.profileId = page.profile_id;
        conn.pageId = page.id;
        conn.lastSeen = Date.now();
        // Directed: direct delivery (it is a command, not a
        // thematic broadcast). On 'all' the 'pages' subscription is respected (compat).
        const subscribed = conn.subscriptions.has('pages');
        if (expanded !== 'all' || subscribed || (origin && conn.deviceId === origin)) {
          this.sendToClient(conn.id, {
            type: 'page.navigate',
            payload: {
              pageId: page.id,
              pageName: opts.pageName,
              profileId: page.profile_id,
              targetDeviceId: deviceId,
              originDeviceId: origin,
              context: opts.context,
            },
            id: uuidv4(),
          });
          if (!delivered.includes(deviceId)) delivered.push(deviceId);
        }
      }
      // With no active connection but a persisted session: it stays saved for the
      // reconnect (the HW reads it when repainting).
      if (this.clientsOfDevice(deviceId).length === 0 && this.db.getDeviceSession(deviceId)) {
        if (!delivered.includes(deviceId)) delivered.push(deviceId);
      }
    }

    // Global compat: the origin navigating itself or a broadcast updates
    // the `current.*` settings legacy integrations and the driver read.
    // (The screen assignment disables it: it must not move the host.)
    if (opts.updateGlobal !== false && (!origin || expanded === 'all' || (Array.isArray(expanded) && expanded.includes(origin)))) {
      this.db.setCurrentPage(page.id);
    }

    // Repaint HW only if a hardware device is a target.
    // Multi-deck (item 234): a registered connection (primary, secondary
    // physical or dev virtual) is also an HW target, and the repaint goes to
    // ITS instance — navigating the virtual never repaints the physical and vice versa.
    // The product GPUI Virtual Deck (item 239, `virtual-deck-` prefix,
    // distinct from the dev simulator's `virtual-plus-*`) NEVER counts as HW:
    // navigating it repaints no driver and vice versa (its push uses schedule*).
    const isHwId = (id: string): boolean => {
      if (this.isVirtualDeckDevice(id)) return false;
      return this.clientsOfDevice(id).some((c) => c.kind === 'hardware') ||
        id === (streamDeckDriver as any)?.getDeviceId?.() ||
        !!getDeckDriverForDevice(id) ||
        id.startsWith('streamdeck') || id.startsWith('hw:') || id.startsWith('hardware:');
    };
    const hwTargeted = deviceIds.some((id) => isHwId(id));
    if (hwTargeted && expanded !== 'all') {
      // EXPLICIT navigation to the HW (assignment, MCP, flows): pin its
      // session (memory + table) and repaint with a compatibility check.
      // Repainting only (repaintHw) left the in-memory session stale and
      // subsequent repaints from editing were skipped for not matching.
      // The prior check is synchronous to keep the immediate feedback
      // (`page.blocked`) that repaintHw already emitted. With several HW targets
      // (e.g. physical + virtual) each keeps ITS page: here everyone
      // explicitly receives THIS page on their own connection.
      for (const hwId of deviceIds.filter((id) => isHwId(id))) {
        const drv: any = getDeckDriverForDevice(hwId)
          ?? (hwId === (streamDeckDriver as any)?.getDeviceId?.() ? streamDeckDriver : null);
        let reason: string | null = null;
        try {
          reason = this.hwBlockReason(page, drv ?? undefined);
        } catch {
          reason = null;
        }
        if (reason) {
          this.broadcast('page.blocked', {
            pageId: page.id,
            reason,
            pageName: opts.pageName ?? (page as any)?.name ?? null,
          }, 'pages');
          continue;
        }
        if (!drv) continue;
        try {
          const p = drv.setSessionView?.({
            profileId: page.profile_id,
            pageId: page.id,
          });
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              try { this.repaintHw(page.id, opts.pageName, drv); } catch { /* noop */ }
            });
          }
        } catch {
          try { this.repaintHw(page.id, opts.pageName, drv); } catch { /* noop */ }
        }
      }
    } else if (hwTargeted || expanded === 'all') {
      // Broadcast: the primary repaints as always; the rest of the connections
      // only if they already show this page (it is not imposed on them via 'all').
      this.repaintHw(page.id, opts.pageName);
      if (expanded === 'all') {
        try {
          for (const drv of listDeckConnections()) {
            if ((drv as any) === (streamDeckDriver as any)) continue;
            try {
              if (drv?.getSessionView?.()?.pageId === page.id) {
                this.repaintHw(page.id, opts.pageName, drv);
              }
            } catch { /* noop */ }
          }
        } catch { /* noop */ }
      }
    }

    // Virtual Deck: re-push the keys of ITS page (without touching HW).
    this.scheduleVirtualDeckKeysForDevices(deviceIds);

    return { ok: true, deliveredTo: delivered, profileId: page.profile_id };
  }

  /**
   * Directed navigation to a profile. Emits `profile.navigate` (compat) and
   * updates the global `current.profile_id` + windowWatcher when the origin
   * navigates itself or there is a broadcast.
   */
  public navigateProfileTo(opts: {
    profileId: string;
    originDeviceId?: string | null;
    targets?: NavTargets;
    context?: any;
  }): { ok: boolean; error?: string; deliveredTo?: string[]; pageId?: string | null } {
    const profile = this.db.getProfile(opts.profileId);
    if (!profile) return { ok: false, error: `Profile not found: ${opts.profileId}` };
    const origin = opts.originDeviceId ?? null;
    const targets = opts.targets ?? (origin ? { kind: 'self' as const } : { kind: 'all' as const });
    // With no known origin (REST) and no explicit destination = broadcast (compat).
    // With an explicit destination it is respected even with no origin.
    const expanded: string[] | 'all' =
      targets.kind === 'all' ? 'all'
      : targets.kind === 'devices' ? (targets.ids.length > 0 ? targets.ids : 'all')
      : origin ? [origin] : 'all';

    const deviceIds: string[] = expanded === 'all'
      ? [...new Set([...this.clients.values()].map((c) => c.deviceId))]
      : expanded;

    // Profile home page for the targets (first non-folder one)
    const firstPage = this.firstPageOfProfile(profile.id);

    // Per-device reassignment: on profile change each screen jumps
    // to ITS assigned page in the new profile (`profile_assignments`); with no
    // valid assignment (nonexistent, from another profile or deleted), to the first one.
    // Before, every target received `firstPage` and the per-device assignments
    // of the new profile were never applied.
    let assigned: Record<string, string> = {};
    try {
      assigned = this.db.getAssignments(profile.id) ?? {};
    } catch { assigned = {}; }
    const pageFor = (deviceId: string): string | null =>
      resolveAssignedPageForDevice({
        assignments: assigned,
        pageProfileIdOf: (pageId: string) => {
          try {
            return this.db.getPage(pageId)?.profile_id ?? null;
          } catch {
            return null;
          }
        },
        profileId: profile.id,
        deviceId,
        firstPageId: firstPage,
      });

    const isHwDevice = (id: string): boolean => {
      if (this.isVirtualDeckDevice(id)) return false; // item 239: GPUI is never HW
      return this.clientsOfDevice(id).some((c) => c.kind === 'hardware') ||
        id === (streamDeckDriver as any)?.getDeviceId?.() ||
        !!getDeckDriverForDevice(id) ||
        id.startsWith('streamdeck') || id.startsWith('hw:') || id.startsWith('hardware:');
    };

    const delivered: string[] = [];
    const pagesByDevice = new Map<string, string | null>();
    for (const deviceId of deviceIds) {
      const targetPage = pageFor(deviceId);
      pagesByDevice.set(deviceId, targetPage);
      this.db.upsertDeviceSession({ device_id: deviceId, profile_id: profile.id, page_id: targetPage });
      const conns = this.clientsOfDevice(deviceId);
      for (const conn of conns) {
        conn.profileId = profile.id;
        if (targetPage) conn.pageId = targetPage;
        conn.lastSeen = Date.now();
        const subscribed = conn.subscriptions.has('profiles');
        if (expanded !== 'all' || subscribed || (origin && conn.deviceId === origin)) {
          this.sendToClient(conn.id, {
            type: 'profile.navigate',
            payload: {
              profileId: profile.id,
              pageId: targetPage ?? undefined,
              targetDeviceId: deviceId,
              originDeviceId: origin,
              context: opts.context,
            },
            id: uuidv4(),
          });
          if (!delivered.includes(deviceId)) delivered.push(deviceId);
        }
      }
      if (this.clientsOfDevice(deviceId).length === 0 && this.db.getDeviceSession(deviceId)) {
        if (!delivered.includes(deviceId)) delivered.push(deviceId);
      }
    }

    if (!origin || expanded === 'all' || (Array.isArray(expanded) && expanded.includes(origin))) {
      this.db.setCurrentProfile(profile.id);
      windowWatcher.setCurrentProfile(profile.id);
    }

    const hwTargeted = deviceIds.some((id) => isHwDevice(id));
    if (hwTargeted || expanded === 'all') {
      // The HW repaints ITS assigned page, not the profile's first one. With no
      // clients (HW via driver) it resolves the same way against its assignments.
      // Multi-deck: each target HW connection repaints ITS assigned page
      // on ITS instance (physical and virtual do not overwrite each other). On broadcast the
      // historical primary path is kept.
      const hwIds = deviceIds.filter((id) => isHwDevice(id));
      if (expanded !== 'all' && hwIds.length > 0) {
        for (const hwId of hwIds) {
          const drv: any = getDeckDriverForDevice(hwId)
            ?? (hwId === (streamDeckDriver as any)?.getDeviceId?.() ? streamDeckDriver : null);
          if (!drv) continue;
          const repaintPage = pagesByDevice.get(hwId) ?? firstPage;
          if (repaintPage) {
            try {
              const p = drv.setSessionView?.({ profileId: profile.id, pageId: repaintPage });
              if (p && typeof p.catch === 'function') {
                p.catch(() => { try { this.repaintHw(repaintPage, undefined, drv); } catch { /* noop */ } });
              }
            } catch {
              try { this.repaintHw(repaintPage, undefined, drv); } catch { /* noop */ }
            }
          }
        }
      } else {
        let repaintPage: string | null = firstPage;
        const hwId = deviceIds.find((id) => isHwDevice(id));
        try {
          if (hwId) repaintPage = pagesByDevice.get(hwId) ?? firstPage;
          else if (deviceIds.length === 0) {
            const driverId = String((streamDeckDriver as any)?.getDeviceId?.() ?? 'streamdeck-local');
            repaintPage = pageFor(driverId) ?? firstPage;
          }
        } catch { repaintPage = firstPage; }
        if (repaintPage) this.repaintHw(repaintPage);
      }
    }

    // Virtual Deck: re-push the keys of ITS assigned page (item 239).
    this.scheduleVirtualDeckKeysForDevices(deviceIds);

    return { ok: true, deliveredTo: delivered, pageId: firstPage };
  }

  /** Current view of a device (memory; otherwise persisted). */
  public getSessionView(deviceId: string): { profileId: string | null; pageId: string | null } | null {
    const conns = this.clientsOfDevice(deviceId);
    if (conns.length > 0) {
      return { profileId: conns[0].profileId, pageId: conns[0].pageId };
    }
    const persisted = this.db.getDeviceSession(deviceId);
    if (!persisted) return null;
    return { profileId: persisted.profile_id, pageId: persisted.page_id };
  }

  /**
   * Sets a device's view and (by default) notifies it with directed
   * `page.navigate`/`profile.navigate`.
   */
  public setSessionView(
    deviceId: string,
    view: { profileId?: string | null; pageId?: string | null; startupProfileId?: string | null; name?: string; kind?: string },
    opts?: { notify?: boolean },
  ): { ok: boolean; error?: string } {
    if (view.profileId !== undefined && view.profileId !== null && !this.db.getProfile(view.profileId)) {
      return { ok: false, error: `Profile not found: ${view.profileId}` };
    }
    if (view.pageId !== undefined && view.pageId !== null && !this.db.getPage(view.pageId)) {
      return { ok: false, error: `Page not found: ${view.pageId}` };
    }
    // The physical HW cannot show pages in free mode or of another size:
    // it is rejected here so the session does not end up on an impossible page.
    // Multi-deck: the same guard applies to any registered connection
    // (secondary physical or dev virtual) against ITS geometry. The product
    // GPUI Virtual Deck (item 239) stays explicitly excluded.
    const deckDriver: any = getDeckDriverForDevice(deviceId);
    if (view.pageId !== undefined && view.pageId !== null && (isHardwareDeviceId(deviceId) || deckDriver) && !this.isVirtualDeckDevice(deviceId)) {
      const reason = this.hwBlockReason(this.db.getPage(view.pageId), deckDriver ?? undefined);
      if (reason) {
        const name = this.db.getPage(view.pageId)?.name ?? view.pageId;
        return { ok: false, error: `La página «${name}» ${reason}` };
      }
    }
    this.db.upsertDeviceSession({
      device_id: deviceId,
      profile_id: view.profileId !== undefined ? view.profileId : undefined,
      page_id: view.pageId !== undefined ? view.pageId : undefined,
      startup_profile_id: view.startupProfileId !== undefined ? view.startupProfileId : undefined,
      name: view.name,
      kind: view.kind ? normalizeDeviceKind(view.kind) : undefined,
    });
    const conns = this.clientsOfDevice(deviceId);
    for (const conn of conns) {
      if (view.profileId !== undefined) conn.profileId = view.profileId;
      if (view.pageId !== undefined) conn.pageId = view.pageId;
    }
    // Registered deck connection (secondary physical/virtual): sync
    // its session memory NOW; the notification below repaints via navigate*,
    // and without this the instance would keep the stale view.
    // Best-effort and only when there is a view to apply (with no notify the driver
    // does not paint until the next explicit navigate).
    if (deckDriver && opts?.notify !== false && (view.pageId !== undefined || view.profileId !== undefined)) {
      try {
        const p = deckDriver.setSessionView?.({
          profileId: view.profileId,
          pageId: view.pageId,
        });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* noop */ }
    }
    if (opts?.notify !== false) {
      if (view.pageId !== undefined && view.pageId !== null) {
        this.navigatePageTo({ pageId: view.pageId, targets: { kind: 'devices', ids: [deviceId] } });
      } else if (view.profileId !== undefined && view.profileId !== null) {
        this.navigateProfileTo({ profileId: view.profileId, targets: { kind: 'devices', ids: [deviceId] } });
      }
    }
    return { ok: true };
  }

  /** Lists connected clients + their current view (for GET /sessions). */
  public getSessions(): SessionView[] {
    const persisted = new Map(this.db.listDeviceSessions().map((s) => [s.device_id, s]));
    const views: SessionView[] = [];
    for (const client of this.clients.values()) {
      const p = persisted.get(client.deviceId);
      views.push({
        clientId: client.id,
        deviceId: client.deviceId,
        kind: client.kind,
        name: client.name,
        profileId: client.profileId,
        pageId: client.pageId,
        startupProfileId: p?.startup_profile_id ?? null,
        subscriptions: Array.from(client.subscriptions),
        connectedAt: client.connectedAt,
        lastSeen: client.lastSeen,
        source: client.source,
        connected: true,
      });
      persisted.delete(client.deviceId);
    }
    // Persisted sessions with no connection (e.g. HW off): also listed
    for (const s of persisted.values()) {
      views.push({
        deviceId: s.device_id,
        kind: s.kind ?? 'unknown',
        name: s.name,
        profileId: s.profile_id,
        pageId: s.page_id,
        startupProfileId: s.startup_profile_id,
        subscriptions: [],
        connectedAt: s.updated_at,
        lastSeen: s.updated_at,
        source: 'persisted',
        connected: false,
      });
    }
    return views;
  }

  private handleSubscription(clientId: string, topics: string[]) {
    const client = this.clients.get(clientId);
    if (!client) return;

    // No console.log per subscription (hot path: every panel reconnect
    // spammed the log). Only the error on invalid format is kept.
    topics.forEach(topic => {
      client.subscriptions.add(topic);
    });

    this.sendToClient(clientId, {
      type: 'subscribed',
      payload: { topics, subscriptions: Array.from(client.subscriptions) }
    });
  }

  private handleUnsubscription(clientId: string, topics: string[]) {
    const client = this.clients.get(clientId);
    if (!client) return;

    topics.forEach(topic => {
      client.subscriptions.delete(topic);
    });

    this.sendToClient(clientId, {
      type: 'unsubscribed',
      payload: { topics, subscriptions: Array.from(client.subscriptions) }
    });
  }

  private async handleButtonPress(clientId: string, payload: any) {
    const client = this.clients.get(clientId);
    const { buttonId, pageId, profileId, pressType = 'short' } = payload;

    // Hot path: one addLog per press (INSERT + 'logs' broadcast
    // to every 'logs' subscriber) turned each press into an IO/WS storm.
    // Only logged when explicitly requested (diagnostics); errors are always logged.
    if (process.env.BUNDECK_LOG_PRESSES === '1') {
      this.db.addLog({
        level: 'info',
        message: `Button pressed: ${buttonId}`,
        meta: { clientId, deviceId: client?.deviceId, pageId, profileId, pressType },
        ts: Date.now()
      });
    }

    // Emit an event to subscribed clients
    this.broadcast('button.pressed', {
      buttonId,
      pageId,
      profileId,
      pressType,
      timestamp: Date.now(),
      clientId,
      deviceId: client?.deviceId,
    });
  }

  // Public methods to send events from other parts of the daemon
  public sendToClient(clientId: string, message: WebSocketMessage): boolean {
    const client = this.clients.get(clientId);
    if (!client || client.ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    try {
      client.ws.send(JSON.stringify(message));
      return true;
    } catch (error) {
      console.error(`Failed to send message to client ${clientId}:`, error);
      return false;
    }
  }

  /** Sends to every connected WS of a device (or false if offline). */
  public sendToDevice(deviceId: string, message: WebSocketMessage): boolean {
    const conns = this.clientsOfDevice(deviceId);
    if (conns.length === 0) return false;
    let ok = false;
    for (const conn of conns) {
      if (this.sendToClient(conn.id, message)) ok = true;
    }
    return ok;
  }

  public broadcast(eventType: string, payload: any, topic?: string): void {
    // The entities hello reads are cached: any broadcast
    // that mutates them invalidates the cache so stale views are not served.
    try { this.invalidateHelloCache(eventType); } catch { /* noop */ }
    // Encoder CRUD (item 240): re-push the strip of Plus virtuals viewing
    // the edited page (signature cache drops no-change segments).
    try {
      if (eventType.startsWith('encoder.')) {
        const pid = (payload as any)?.pageId ?? (payload as any)?.encoder?.page_id ?? null;
        this.scheduleVirtualDeckStripForPage(pid);
      }
    } catch { /* noop */ }
    const message: WebSocketMessage = {
      type: eventType,
      payload,
      id: uuidv4()
    };

    this.clients.forEach((client, clientId) => {
      // If there is a specific topic, send only to subscribed clients
      if (topic && !client.subscriptions.has(topic)) {
        return;
      }

      this.sendToClient(clientId, message);
    });
  }

  public broadcastProfileUpdate(profileId: string, profile: any): void {
    this.broadcast('profile.updated', { profileId, profile }, 'profiles');
  }

  public broadcastPageCreated(pageId: string, page: any): void {
    this.broadcast('page.created', { pageId, page }, 'pages');
  }

  public broadcastPageUpdate(pageId: string, page: any): void {
    this.broadcast('page.updated', { pageId, page }, 'pages');
  }

  public broadcastPageDeleted(pageId: string): void {
    this.broadcast('page.deleted', { pageId }, 'pages');
  }

  public broadcastButtonUpdate(buttonId: string, button: any, mutationId?: string): void {
    // pageId+mutationId+timestamp always: the client filters echoes without
    // changing the protocol (additive fields only).
    const pageId = (button as any)?.page_id ?? (button as any)?.pageId ?? null;
    if (this.dropExactDuplicate(`button.updated:${buttonId}`, { buttonId, pageId, button, mutationId })) return;
    this.broadcast('button.updated', { buttonId, button, pageId, mutationId, timestamp: Date.now() }, 'buttons');
    // Virtual Deck (item 239): re-push only the changed key of its page.
    this.scheduleVirtualDeckKeysForPage(pageId);
  }

  public broadcastButtonDeleted(buttonId: string, mutationId?: string, pageId?: string | null): void {
    if (this.dropExactDuplicate(`button.deleted:${buttonId}`, { buttonId, pageId: pageId ?? null, mutationId })) return;
    this.broadcast('button.deleted', { buttonId, pageId: pageId ?? null, mutationId, timestamp: Date.now() }, 'buttons');
    this.scheduleVirtualDeckKeysForPage(pageId ?? null);
  }

  public broadcastButtonsReordered(pageId: string, buttons: any, mutationId?: string, pageVersion?: number): void {
    if (this.dropExactDuplicate(`buttons.reordered:${pageId}`, { pageId, buttons, mutationId })) return;
    this.broadcast('buttons.reordered', { pageId, buttons, mutationId, pageVersion: pageVersion ?? Date.now(), timestamp: Date.now() }, 'buttons');
    this.scheduleVirtualDeckKeysForPage(pageId);
  }

  /**
   * Burst coalescing (Phase C+D): if the SAME payload repeats within
   * <250ms (button.updated/created/deleted/reordered echoes), the duplicate
   * is dropped. It never delays the first delivery; it only prunes exact
   * duplicates. Bounded window and capped map so it cannot grow without limit.
   */
  private lastBroadcast = new Map<string, { json: string; at: number }>();
  private static readonly DEDUPE_WINDOW_MS = 250;
  private static readonly DEDUPE_MAX_KEYS = 500;

  private dropExactDuplicate(key: string, payload: unknown): boolean {
    try {
      const json = JSON.stringify(payload);
      const now = Date.now();
      const prev = this.lastBroadcast.get(key);
      if (prev && now - prev.at < WebSocketManager.DEDUPE_WINDOW_MS && prev.json === json) {
        return true;
      }
      if (this.lastBroadcast.size >= WebSocketManager.DEDUPE_MAX_KEYS) this.lastBroadcast.clear();
      this.lastBroadcast.set(key, { json, at: now });
      return false;
    } catch {
      return false; // when in doubt, emit
    }
  }

  public broadcastActionStarted(actionId: string, context: any): void {
    this.broadcast('action.started', { actionId, context, timestamp: Date.now() });
  }

  public broadcastActionFinished(actionId: string, result: any): void {
    this.broadcast('action.finished', { actionId, result, timestamp: Date.now() });
  }

  public broadcastActionError(
    actionId: string,
    error: any,
    details?: {
      actionType?: string;
      buttonId?: string;
      pageId?: string;
      position?: number;
      source?: string;
    },
  ): void {
    this.broadcast('action.error', { actionId, error, ...details, timestamp: Date.now() });
  }

  // ---- Flow engine ----

  public broadcastPluginInstalled(pluginId: string, plugin: any): void {
    this.broadcast('plugin.installed', { pluginId }, 'plugins');
  }

  public broadcastPluginEnabled(pluginId: string, enabled: boolean): void {
    this.broadcast('plugin.enabled', { pluginId, enabled }, 'plugins');
  }

  public broadcastPluginUninstalled(pluginId: string): void {
    this.broadcast('plugin.uninstalled', { pluginId }, 'plugins');
  }

  public broadcastPluginStatus(pluginId: string, status: string, error?: string | null): void {
    this.broadcast('plugin.status', { pluginId, status, error: error ?? null }, 'plugins');
  }

  public broadcastPluginSettings(pluginId: string): void {
    this.broadcast('plugin.settings', { pluginId }, 'plugins');
  }

  public broadcastPluginUpdateAvailable(payload: any): void {
    this.broadcast('plugin.update-available', payload, 'plugins');
  }

  public broadcastPluginUpdatesChecked(payload: any): void {
    this.broadcast('plugin.updates-checked', payload, 'plugins');
  }

  public broadcastLog(entry: { level: string; message: string; meta?: any; ts: number }): void {
    this.broadcast('log.created', entry, 'logs');
  }

  /** Backup/restore progress (topic `backups`): started → progress* → done|error. */
  public broadcastBackupProgress(stage: string, done: number, total: number, message?: string): void {
    this.broadcast('backup.progress', { stage, done, total, message: message ?? '', timestamp: Date.now() }, 'backups');
  }

  /** E2E remote-module events (topic `remote`): paired/received/executed. */
  public broadcastRemote(event: 'remote.paired' | 'remote.received' | 'remote.executed', payload: any): void {
    this.broadcast(event, payload, 'remote');
  }

  // ---- Daemon variables service + internal event bus ----

  /** Notifies a variable change (topic `variables`). */
  public broadcastVariableChanged(payload: any): void {
    this.broadcast('variable.changed', payload, 'variables');
  }

  public broadcastVariableDeleted(payload: any): void {
    this.broadcast('variable.deleted', payload, 'variables');
  }

  /** Generic internal-bus events (topic `events`). */
  public broadcastBusEvent(event: string, payload: any): void {
    this.broadcast(event, payload, 'events');
  }

  private busUnsub: (() => void) | null = null;

  /**
   * Bridges the internal bus to WS (idempotent): variable-changed →
   * `variable.changed` (topic `variables`); integration/timer/calendar/
   * media/flow.executed → `event.*` (topic `events`).
   */
  public attachEventBus(bus?: EventBus): void {
    if (this.busUnsub) return;
    const b = bus ?? getEventBus();
    const offs: Array<() => void> = [];
    for (const [type, wsEvent] of Object.entries(BUS_WS_FORWARD)) {
      offs.push(b.on(type, (p) => this.broadcast(wsEvent, p, busWsTopic(type))));
    }
    this.busUnsub = () => { offs.forEach((o) => o()); this.busUnsub = null; };
  }

  /** `variable.set` from a client: { name, value?, expr?, toggle?, type?, scope?, scopeId? }. */
  private async handleVariableSet(clientId: string, payload: any): Promise<void> {
    try {
      const { getVariableStore } = await import('./variables/store');
      const store = getVariableStore();
      const name = String(payload?.name ?? '');
      if (!name) throw new Error('name requerido');
      const addr = { scope: payload?.scope, scopeId: payload?.scopeId, source: `ws:${clientId}` };
      let def;
      if (payload?.toggle) {
        def = await store.toggle(name, addr);
      } else if (payload?.expr !== undefined) {
        const value = store.evalExpr(String(payload.expr), addr.scope, addr.scopeId);
        def = await store.set(name, value, addr);
      } else {
        // explicit `type` (the web sends it when editing): if it differs from the
        // current one, retype before assigning so the type is not corrupted.
        const wantType = typeof payload?.type === 'string' && payload.type ? payload.type : undefined;
        if (wantType) {
          try {
            const cur = store.get(name, addr.scope, addr.scopeId);
            if (cur && cur.type !== wantType) await store.retype(name, wantType, addr);
          } catch { /* retype best-effort: set already validates */ }
        }
        def = await store.set(name, payload?.value, wantType ? { ...addr, type: wantType } : addr);
      }
      this.sendToClient(clientId, { type: 'variable.set.result', payload: { variable: def } });
    } catch (error) {
      this.sendToClient(clientId, {
        type: 'error',
        payload: { message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  // ---- Remote tunnel bridge (remote/tunnel.ts) ----
  //
  // The relay exposes the local web/API through `TunnelClient`: every
  // relay `ws-open` registers here as one more local client (with a fake
  // `ws` whose `send` forwards to the relay as `ws-msg`). That way it receives the
  // same broadcasts and subscriptions as a local browser, without duplicating
  // the `handleClientMessage`/`broadcast` logic.

  /** Registers a tunnel virtual client. Returns the local clientId. */
  public createTunnelClient(tunnelId: string, send: (text: string) => void): string {
    const clientId = `tunnel:${tunnelId}`;
    // The bridge already exists: future orphans of this id are reported again.
    this.tunnelOrphanLogged.delete(clientId);
    const fakeWs: any = {
      readyState: 1, // WebSocket.OPEN
      send: (text: string) => { try { send(String(text)); } catch { /* noop */ } },
      close: () => { this.clients.delete(clientId); },
    };
    this.clients.set(clientId, {
      id: clientId,
      ws: fakeWs,
      subscriptions: new Set(),
      deviceId: clientId,
      kind: 'relay',
      name: null,
      profileId: this.currentGlobalProfileId(),
      pageId: this.currentGlobalPageId(),
      connectedAt: Date.now(),
      lastSeen: Date.now(),
      source: 'tunnel',
      // The relay already validated the UI session before forwarding: LAN-exempt.
      ip: null,
      lanAuthed: true,
    });
    return clientId;
  }

  /** Removes the tunnel virtual client. */
  public removeTunnelClient(tunnelId: string): void {
    const id = `tunnel:${tunnelId}`;
    const client = this.clients.get(id);
    const deviceId = client?.deviceId;
    this.clients.delete(id);
    if (deviceId) this.broadcastOfflineIfGone(deviceId);
  }

  /** Treats a tunnel message as if a local client had sent it. */
  public handleTunnelMessage(tunnelId: string, text: string): void {
    const clientId = `tunnel:${tunnelId}`;
    const client = this.clients.get(clientId);
    if (!client) {
      // The browser `hello` can get ahead of `ws-open` on the first load
      // (the frontend retries it until `session.state`, but this notice
      // leaves a trace to diagnose the race). With no content: it may carry
      // sessionToken and the body is never logged.
      if (!this.tunnelOrphanLogged.has(clientId)) {
        this.tunnelOrphanLogged.add(clientId);
        try {
          this.db.addLog?.({
            level: 'warn',
            message: `[tunnel] ws-msg huérfano (puente ${tunnelId} aún sin ws-open): posible hello perdido en primera carga`,
            meta: { remote: true, tunnel: true, bridgeId: tunnelId, bytes: text.length },
            ts: Date.now(),
          });
        } catch { /* best-effort */ }
      }
      return;
    }
    client.lastSeen = Date.now();
    try {
      const parsed: WebSocketMessage = JSON.parse(text);
      this.handleClientMessage(clientId, parsed);
    } catch {
      try {
        client.ws.send(JSON.stringify({
          type: 'error',
          payload: { message: 'Invalid message format' },
        }));
      } catch { /* noop */ }
    }
  }

  public getConnectedClients(): number {
    return this.clients.size;
  }

  public getClientSubscriptions(clientId: string): string[] {
    const client = this.clients.get(clientId);
    return client ? Array.from(client.subscriptions) : [];
  }

  public close(): void {
    this.clients.forEach((client) => {
      client.ws.close();
    });
    this.clients.clear();
    if (this.server) {
      this.server.stop();
    }
  }
}
