import type { StreamDeck } from '@elgato-stream-deck/node';
import { existsSync } from 'node:fs';
import { DatabaseService } from '../db';
import { DECK_MODELS, resolveAssignedPageForDevice, resolveLiveDeckModelId } from '../devices';
import type { PressType } from '../flow/types';
import { PressTracker, type PressOutcome } from '../flow/press-tracker';
import { buttonHasTrigger, encoderHasTrigger } from '../flow/migrate';
import type { Env } from '../variables/expressions';
import { getVariableStore } from '../variables/store';
import {
  DEFAULT_KEY_BG,
  DEFAULT_KEY_FG,
  displayNeedsLiveUpdate,
  getDaemonDisplayEnv,
  resolvedSignature,
  resolveKeyDisplay,
} from './key-display';
import { canvasToRGBBuffer as canvasToRGBBufferPure, generateButtonImage as generateButtonImagePure, getCanvas } from './key-image';
import {
  generateStripSegmentImage as generateStripSegmentImagePure,
  renderStripSegmentCanvas as renderStripSegmentCanvasPure,
  resolveStripSegmentContent as resolveStripSegmentContentPure,
  stripEncoderRefsVar,
  type StripGeometry,
  type StripSegmentContent,
} from './strip-image';
export type { StripGeometry, StripSegmentContent } from './strip-image';
import {
  DeviceIdleTracker,
  dimLevelFor,
  displaySettingKey,
  normalizeBrightness,
  resolveEffectiveDisplaySettings,
  validateDisplayPatch,
  type DeviceDisplaySettings,
} from './device-display';

import {
  candidateHidDirs,
  classifyHidModuleError,
  findHidEntry,
  getHidStatus,
  hidNodeLibEntryFor,
  hidUnavailableMessage,
  setHidStatus,
  type HidStatus,
} from './hid-support';

// Lazy loading of the native libs (node-hid): if they are missing or fail,
// the driver ends up "sin hardware" instead of taking the daemon/API down.
//
// Loading order (see hid-support.ts): first the bundled import
// (dev: node_modules at its original path); if it throws, fall back to the
// `hid/` folder shipped next to the exe, by absolute path (the `--compile`
// binary does not embed `.node` files and does not resolve bare specifiers).
let elgatoMod: any = null;
let elgatoFailed = false;
/** When the failure was flagged (to retry a real load after a cooldown). */
let elgatoFailedAt = 0;
/**
 * Cooldown for the "no binding" cache: avoids re-importing on every status
 * poll, but it is NOT permanent (the USB may not be ready at autostart).
 * `connect()` / `tryReconnectIfNeeded()` bridge it via resetElgatoCache().
 */
const ELGATO_FAILED_RETRY_MS = 30_000;
/** Retries the real binding load on the next getElgato/list/connect. */
export function resetElgatoCache(): void {
  elgatoMod = null;
  elgatoFailed = false;
  elgatoFailedAt = 0;
}
/** Tests/diagnostics only: Elgato module cache state. */
export function __getElgatoCacheStateForTests(): { hasMod: boolean; failed: boolean } {
  return { hasMod: !!elgatoMod, failed: elgatoFailed };
}
/** Re-export of the HID state for the API (`/health`, status). No SQL. */
export function getHidSupportStatus(): HidStatus {
  return getHidStatus();
}
async function loadExternalElgato(): Promise<any> {
  const candidates = candidateHidDirs({ execPath: process.execPath, sourceDir: import.meta.dir });
  const found = findHidEntry(candidates, existsSync);
  if (!found) {
    throw new Error(
      `hid/ no encontrado (buscado en: ${candidates.join(', ') || '(sin candidatos)'})`,
    );
  }
  // CJS by absolute path: the hid/ copy carries internally relativized requires
  // (collect-hid.mjs), so it does not depend on the bare resolver
  // (broken in `--compile` binaries: it only looks at cwd, never at the exe dir).
  const { createRequire } = await import('node:module');
  const mod = createRequire(found.entry)(found.entry);
  const list = mod?.listStreamDecks ?? mod?.default?.listStreamDecks;
  const open = mod?.openStreamDeck ?? mod?.default?.openStreamDeck;
  if (typeof list !== 'function' || typeof open !== 'function') {
    throw new Error(`entry hid sin listStreamDecks/openStreamDeck: ${found.entry}`);
  }
  return mod?.default && typeof mod?.listStreamDecks !== 'function' ? mod.default : mod;
}
/** Real binding probe: 'ok' | 'missing-binding' (b) | 'usb-error' (transient). */
async function probeElgato(mod: any): Promise<'ok' | 'missing-binding' | 'usb-error'> {
  const list = mod?.listStreamDecks ?? mod?.default?.listStreamDecks;
  if (typeof list !== 'function') return 'missing-binding';
  try {
    await list();
    return 'ok';
  } catch (e) {
    return classifyHidModuleError(e) === 'missing-binding' ? 'missing-binding' : 'usb-error';
  }
}
async function getElgato(): Promise<any | null> {
  if (elgatoMod) return elgatoMod;
  if (elgatoFailed) {
    // Failure cached with a TTL: the USB may not be ready at autostart
    // (Elgato open, hub not enumerated). After the cooldown, retry the
    // real load instead of returning null forever.
    if (Date.now() - elgatoFailedAt < ELGATO_FAILED_RETRY_MS) return null;
    elgatoFailed = false;
    elgatoMod = null;
  }
  // 1) Bundled import (dev: node_modules at its original path).
  // NOTE: the JS may import fine but bring a broken binding (the `.node`
  // points at the ABSOLUTE path of the build machine). That is why it is verified
  // with a real enumeration: if the binding is missing, it is discarded and we move on
  // to the external hid/. Only (b) —module/binding absent— is "sin soporte";
  // (a) —binding OK with no devices— returns [] without throwing.
  let bundledNote = 'ok';
  try {
    const mod = await import('@elgato-stream-deck/node');
    const probe = await probeElgato(mod);
    if (probe !== 'missing-binding') {
      elgatoMod = mod;
      setHidStatus({ available: true, origin: 'bundled', error: undefined, detail: undefined });
      return elgatoMod;
    }
    bundledNote = 'binding ausente en el bundle';
  } catch (e) {
    bundledNote = e instanceof Error ? e.message : String(e);
  }
  // 2) Fallback: external hid/ by absolute path (see hid-support.ts).
  try {
    const ext = await loadExternalElgato();
    const probe = await probeElgato(ext);
    if (probe === 'missing-binding') {
      throw new Error('el hid/ externo tampoco trae un binding utilizable');
    }
    elgatoMod = ext;
    setHidStatus({ available: true, origin: 'external-hid', error: undefined, detail: undefined });
    return elgatoMod;
  } catch (fallbackErr) {
    elgatoFailed = true;
    elgatoFailedAt = Date.now();
    const kind = classifyHidModuleError(fallbackErr);
    const msg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
    setHidStatus({ available: false, origin: 'none', error: kind, detail: msg.slice(0, 300) });
    console.warn(
      `⚠️ HID Elgato no disponible (modo sin hardware) [${kind}]: ${hidUnavailableMessage()} (bundled: ${bundledNote.slice(0, 160)})`,
    );
    return null;
  }
}

async function getJpeg(): Promise<((w: number, h: number, bg: any, fg: any) => Promise<Buffer>) | null> {
  try {
    const m = await import('@elgato-stream-deck/node-lib');
    return m.encodeJPEG;
  } catch (bundledErr) {
    // Same as getElgato: fallback to the external hid/ (node-lib travels in the
    // same copy because `@elgato-stream-deck/node` requires it).
    try {
      const candidates = candidateHidDirs({ execPath: process.execPath, sourceDir: import.meta.dir });
      for (const dir of candidates) {
        const entry = hidNodeLibEntryFor(dir, existsSync);
        if (!entry) continue;
        const { createRequire } = await import('node:module');
        const mod = createRequire(entry)(entry);
        const enc = mod?.encodeJPEG ?? mod?.default?.encodeJPEG;
        if (typeof enc === 'function') return enc;
      }
      throw new Error(`node-lib no encontrado en hid/ (${candidates.join(', ') || '(sin candidatos)'})`);
    } catch (e) {
      console.warn('⚠️ encodeJPEG no disponible:', e instanceof Error ? e.message : e);
      return null;
    }
  }
}



/**
 * CONNECTION options (item 234, multi-deck): each driver instance
 * is ONE connection (handle + HW session + own painting state).
 * The historical instance (singleton `streamDeckDriver`) is the primary
 * physical connection with the usual default values
 * (`streamdeck-local`); the registry at the end of the file resolves which
 * instance serves each deviceId/path.
 */
export interface StreamDeckDriverOptions {
  /** deviceId of its own HW session (persisted in `device_sessions`). */
  deviceId?: string;
  /** `physical` (real HID) or `virtual` (VirtualStreamDeck dev). */
  kind?: 'physical' | 'virtual';
  /** Name under which the session is persisted in `device_sessions`. */
  sessionName?: string;
  /** Persisted session kind (physical: 'hardware'; virtual: 'virtual'). */
  sessionKind?: string;
  /** Execution-context `source` (physical: 'streamdeck'). */
  pressSource?: string;
}

export class StreamDeckDriver {
  private streamDeck: StreamDeck | null = null;
  private connectedDevice: string | null = null;

  /** deviceId of THIS connection (own HW session, never shared). */
  private readonly deviceId: string;
  /** Connection class: physical (HID) or virtual (dev simulator). */
  readonly deckKind: 'physical' | 'virtual';
  private readonly sessionName: string;
  private readonly sessionKind: string;
  private readonly pressSource: string;

  /**
   * Optional tap of RESOLVED events (pressType/trigger already decided by
   * the PressTracker or by the gesture): the dev simulator uses it for its
   * live log. It never affects execution (best-effort, no throws).
   */
  onResolvedPress: ((evt: {
    control: 'button' | 'encoder';
    index: number;
    trigger?: string;
    pressType?: string;
    ticks?: number;
    deviceId: string;
  }) => void) | null = null;

  constructor(opts?: StreamDeckDriverOptions) {
    this.deviceId = opts?.deviceId ?? 'streamdeck-local';
    this.deckKind = opts?.kind ?? 'physical';
    this.sessionName = opts?.sessionName ?? 'StreamDeck';
    this.sessionKind = opts?.sessionKind ?? 'hardware';
    this.pressSource = opts?.pressSource ?? 'streamdeck';
  }

  /** Safe tap: a broken listener never crashes the press. */
  private notifyResolvedPress(evt: {
    control: 'button' | 'encoder';
    index: number;
    trigger?: string;
    pressType?: string;
    ticks?: number;
  }): void {
    try {
      this.onResolvedPress?.({ ...evt, deviceId: this.deviceId });
    } catch { /* noop */ }
  }

  /**
   * Per-device brightness + dim + idle (devices.<id>.* in settings).
   * No own timers: `idleTimer` polls `tracker.poll()` every 5 s;
   * tests advance the clock by calling `checkIdleState(nowMs)`.
   */
  private readonly idleTracker = new DeviceIdleTracker();
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Own hardware session (independent of browsers/relay).
   * Survives restarts via `device_sessions` (stable deviceId).
   * The constructor sets the deviceId (multi-deck, item 234): the
   * primary connection keeps 'streamdeck-local'.
   */
  private sessionProfileId: string | null = null;
  private sessionPageId: string | null = null;

  /** Stable identifier of the hardware session (for directed navigation). */
  getDeviceId(): string {
    return this.deviceId;
  }

  /** Own current view (does not read global `current.*` except initial migration). */
  getSessionView(): { profileId: string | null; pageId: string | null } {
    // Refresh from the table if memory has not been initialized yet
    if (!this.sessionProfileId && !this.sessionPageId) {
      this.loadSessionView();
    }
    return { profileId: this.sessionProfileId, pageId: this.sessionPageId };
  }

  /**
   * Sets its own view (e.g. from POST /sessions/streamdeck-local or
   * directed navigation) and repaints if hardware is connected.
   */
  async setSessionView(view: { profileId?: string | null; pageId?: string | null }): Promise<void> {
    const db = new DatabaseService();
    if (view.profileId !== undefined) {
      if (view.profileId !== null && !db.getProfile(view.profileId)) {
        throw new Error(`Profile not found: ${view.profileId}`);
      }
      this.sessionProfileId = view.profileId;
    }
    if (view.pageId !== undefined) {
      if (view.pageId !== null && !db.getPage(view.pageId)) {
        throw new Error(`Page not found: ${view.pageId}`);
      }
      if (view.pageId !== null && this.streamDeck) {
        // The HW only displays a grid with its exact size.
        const { parseLayoutMode, resolvePageSize } = await import('../devices');
        const grid = this.getGridGeometry();
        const pg = db.getPage(view.pageId)!;
        if (grid && parseLayoutMode(pg.data) !== 'classic') {
          throw new Error(`La página «${pg.name}» está en modo libre y un Stream Deck solo admite cuadrícula`);
        }
        if (grid) {
          const profileData = db.getProfile(pg.profile_id)?.data;
          const size = resolvePageSize(
            { grid_cols: pg.grid_cols ?? null, grid_rows: pg.grid_rows ?? null },
            profileData,
          );
          if (size.cols !== grid.cols || size.rows !== grid.rows) {
            throw new Error(
              `La página «${pg.name}» es de ${size.cols}×${size.rows} y el Stream Deck es de ${grid.cols}×${grid.rows}`,
            );
          }
        }
      }
      this.sessionPageId = view.pageId;
      const page = view.pageId ? db.getPage(view.pageId) : null;
      if (page) this.sessionProfileId = page.profile_id;
    }
    db.upsertDeviceSession({
      device_id: this.deviceId,
      name: this.sessionName,
      kind: this.sessionKind,
      profile_id: this.sessionProfileId,
      page_id: this.sessionPageId,
    });
    if (this.sessionPageId && this.streamDeck) {
      await this.updateFromPage(this.sessionPageId);
    }
  }

  /**
   * Page the HW must show in a profile: the one assigned to this
   * device if valid (belongs to the profile), or the profile's first page.
   * Same rule as `pageFor` in `navigateProfileTo` (ws.ts).
   */
  resolveHwAssignedPageId(
    db: DatabaseService,
    profileId: string,
    deviceId: string = this.deviceId,
  ): string | null {
    let assignments: Record<string, string> = {};
    try {
      assignments = db.getAssignments(profileId) ?? {};
    } catch { assignments = {}; }
    let firstPage: string | null = null;
    try {
      const pages = db.getPagesByProfile(profileId);
      firstPage = (pages.find((p) => p.is_folder === 0) || pages[0])?.id ?? null;
    } catch { firstPage = null; }
    return resolveAssignedPageForDevice({
      assignments,
      pageProfileIdOf: (pageId: string) => {
        try {
          return db.getPage(pageId)?.profile_id ?? null;
        } catch {
          return null;
        }
      },
      profileId,
      deviceId,
      firstPageId: firstPage,
    });
  }

  /**
   * Applies to the HW the assigned page of the given profile (or of the
   * current global profile): resolves a validated assignment + fallback to
   * the first page, pins the session (memory + table) and repaints if
   * hardware is connected. It never crashes the caller (boot/connection are non-fatal):
   * it returns the applied pageId or null if there was nothing to show or it was incompatible.
   *
   * Anti-stall: if the assigned page is ALREADY the painted one on this
   * connection, it is not repainted (every WS `hello` called here → N full
   * repaints of 15 buttons that blocked /health). Unless `force: true`.
   */
  async applyProfileAssignment(
    profileId?: string | null,
    dbArg?: DatabaseService,
    opts?: { force?: boolean },
  ): Promise<string | null> {
    try {
      const db = dbArg ?? new DatabaseService();
      const current = profileId ?? db.getCurrentProfile()?.id ?? this.sessionProfileId;
      if (!current || !db.getProfile(current)) return null;
      const pageId = this.resolveHwAssignedPageId(db, current);
      if (!pageId) return null;
      if (!opts?.force && this.streamDeck && pageId === this.lastPaintedPageId) {
        this.skippedSamePage += 1;
        return pageId;
      }
      await this.setSessionView({ profileId: current, pageId });
      return pageId;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      console.warn(`⚠️ HW assignment no aplicada: ${reason}`);
      try {
        (globalThis as any).__bundeckWs?.broadcast?.('page.blocked', { reason }, 'pages');
      } catch { /* noop */ }
      return null;
    }
  }

  /** Loads its own view from `device_sessions` (or migrates the global one). */
  private loadSessionView(): void {
    try {
      const db = new DatabaseService();
      const persisted = db.getDeviceSession(this.deviceId);
      if (persisted && (persisted.profile_id || persisted.page_id)) {
        this.sessionProfileId = persisted.profile_id;
        this.sessionPageId = persisted.page_id;
        // Validate that they still exist
        if (this.sessionProfileId && !db.getProfile(this.sessionProfileId)) {
          this.sessionProfileId = null;
        }
        if (this.sessionPageId) {
          const page = db.getPage(this.sessionPageId);
          if (!page) {
            this.sessionPageId = null;
          } else if (this.sessionProfileId && page.profile_id !== this.sessionProfileId) {
            this.sessionPageId = null;
          } else if (!this.sessionProfileId) {
            this.sessionProfileId = page.profile_id;
          }
        }
        if (this.sessionProfileId && !this.sessionPageId) {
          const pages = db.getPagesByProfile(this.sessionProfileId);
          const first = pages.find((p) => p.is_folder === 0) || pages[0];
          this.sessionPageId = first ? first.id : null;
        }
        if (this.sessionProfileId) return;
      }
      // Virtual (dev simulator): NO migration from the host's global view —
      // that view belongs to the panel/primary HW. With no persisted session of
      // its own it stays empty and `applyProfileAssignment` fills it
      // from THIS deviceId's ASSIGNMENT (or the profile's first page),
      // just like any assigned device.
      if (this.deckKind === 'virtual') {
        this.sessionProfileId = null;
        this.sessionPageId = null;
        return;
      }
      // Initial migration: inherit the global view exactly once
      const globalProfileId = db.getSetting('current.profile_id');
      const globalPageId = db.getSetting('current.page_id');
      const valid = (v: string | null) => (v && v !== 'null' && v !== '' ? v : null);
      let profileId = valid(globalProfileId);
      let pageId = valid(globalPageId);
      if (profileId && !db.getProfile(profileId)) profileId = null;
      if (pageId) {
        const page = db.getPage(pageId);
        if (!page || (profileId && page.profile_id !== profileId)) {
          pageId = null;
        } else if (!profileId) {
          profileId = page.profile_id;
        }
      }
      if (!profileId) {
        const profiles = db.getProfiles();
        profileId = profiles.length > 0 ? profiles[0].id : null;
      }
      if (profileId && !pageId) {
        const pages = db.getPagesByProfile(profileId);
        const first = pages.find((p) => p.is_folder === 0) || pages[0];
        pageId = first ? first.id : null;
      }
      this.sessionProfileId = profileId;
      this.sessionPageId = pageId;
      db.upsertDeviceSession({
        device_id: this.deviceId,
        name: this.sessionName,
        kind: this.sessionKind,
        profile_id: profileId,
        page_id: pageId,
      });
    } catch {
      // with no DB: the session stays empty until connecting
    }
  }

  /** Lists devices without crashing anything when there is no HID. */
  async listDevices(): Promise<any[]> {
    const mod = await getElgato();
    if (!mod) return [];
    try {
      return await mod.listStreamDecks();
    } catch (e) {
      console.warn('⚠️ listStreamDecks falló:', e instanceof Error ? e.message : e);
      return [];
    }
  }

  async connect(devicePath?: string): Promise<boolean> {
    // POST /connect and the autostart retry always retry the real load:
    // the USB may appear late (hub not enumerated, Elgato open).
    resetElgatoCache();
    try {
      console.log('🔌 Attempting to connect to StreamDeck...');

      const mod = await getElgato();
      if (!mod) {
        console.log('ℹ️ Sin soporte HID: no se puede conectar al StreamDeck físico');
        return false;
      }
      const devices = await this.listDevices();
      console.log(`📋 Found ${devices.length} StreamDeck devices:`, devices);

      if (devices.length === 0) {
        console.log('❌ No StreamDeck devices found');
        return false;
      }

      // Use provided device path or first available device
      const targetDevice = devicePath || devices[0].path;
      console.log(`🎯 Connecting to device: ${targetDevice}`);

      if (this.streamDeck) {
        console.log('🔌 Disconnecting existing connection...');
        await this.disconnect();
      }

      console.log('🔌 Opening StreamDeck connection...');
      this.streamDeck = await mod.openStreamDeck(targetDevice);
      this.connectedDevice = targetDevice;
      // New connection: the physical screen is unpainted even though the
      // session remembers a page (the skip-if-same does not apply here).
      this.lastPaintedPageId = null;
      this.paintedKeySigs.clear();
      // Touch strip (item 233): new connection = unpainted screen.
      this.paintedStripSigs.clear();
      this.lastStripPaintAt.clear();
      this.clearStripPaintTimers();
      this.ensureStripVarSubscription();
      this.hidFailCount = 0;
      this.hidCooldownUntil = 0;
      this.queuedPageId = null;

      console.log('✅ StreamDeck connected successfully');
      // Real model identity (modelInfo.id 7.9) if the lib exposes it:
      // it wins over the by-grid fallback (a + 4×2 is not a Neo).
      console.log(`🎛️ Modelo (lib): ${this.getModelId() ?? '(sin modelInfo)'} | encoders: ${this.getNumEncoders()} | lcd-segments: ${this.getNumLcdSegments()}`);

      this.setupEventHandlers();
      console.log('🎧 Event handlers set up');

      // Initialize all buttons to black (for testing)
      console.log('🎨 Initializing buttons...');
      await this.initializeButtons();

      console.log(`🎛️ Connected to StreamDeck: ${targetDevice}`);

      // Try to update with current page if available
      // This will be called from the API route after connection
      // The current profile's assignment wins over the remembered session:
      // on app open / HW (re)connect, the deck shows ITS assigned page
      // (validated, with fallback to the profile's first page).
      this.loadSessionView();
      let painted: string | null = null;
      try {
        painted = await this.applyProfileAssignment();
      } catch {
        painted = null;
      }
      if (!painted && this.sessionPageId) {
        console.log(`🎛️ Restoring hardware session page: ${this.sessionPageId}`);
        await this.updateFromPage(this.sessionPageId);
      }
      // Per-device brightness + dim/idle loop for this deck.
      this.refreshDisplaySettings();
      this.startIdleLoop();
      return true;
    } catch (error) {
      console.error('❌ Failed to connect to StreamDeck:', error);
      console.error('❌ Stack trace:', error.stack);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.stopIdleLoop();
    this.encoderPressTracker?.reset();
    this.encoderPressed.clear();
    this.clearPressFeedbackTimers();
    if (this.hwReconnectTimer) {
      clearTimeout(this.hwReconnectTimer);
      this.hwReconnectTimer = null;
    }
    this.lastPaintedPageId = null;
    this.paintedKeySigs.clear();
    this.clearStripPaintTimers();
    this.paintedStripSigs.clear();
    this.lastStripPaintAt.clear();
    for (const [, iv] of this.dynamicIntervals.entries()) {
      clearInterval(iv);
    }
    this.dynamicIntervals.clear();
    if (this.liveInterval) {
      clearInterval(this.liveInterval);
      this.liveInterval = null;
    }
    this.liveSigs.clear();
    this.liveRaws.clear();
    if (this.streamDeck) {
      this.streamDeck.removeAllListeners();
      await this.streamDeck.close();
      this.streamDeck = null;
      this.connectedDevice = null;
      console.log('Disconnected from StreamDeck');
    }
  }

  /**
   * Attaches a NON-HID handle (dev simulator's VirtualStreamDeck,
   * item 234) to THIS connection: same post-open as `connect()` (signature/
   * cooldown reset, handlers, session/assignment, brightness+idle) but without
   * enumerating USB or initializing keys in red (the virtual screen
   * starts blank and its first paint is its assigned page). Only
   * valid on `kind:'virtual'` instances created by the dev manager.
   */
  async attachVirtualDeck(deckHandle: unknown): Promise<void> {
    if (this.deckKind !== 'virtual') {
      throw new Error('attachVirtualDeck solo aplica a conexiones virtuales');
    }
    if (this.streamDeck) await this.disconnect();
    this.streamDeck = deckHandle as StreamDeck;
    this.connectedDevice = this.deviceId;
    this.lastPaintedPageId = null;
    this.paintedKeySigs.clear();
    this.paintedStripSigs.clear();
    this.lastStripPaintAt.clear();
    this.clearStripPaintTimers();
    this.ensureStripVarSubscription();
    this.hidFailCount = 0;
    this.hidCooldownUntil = 0;
    this.queuedPageId = null;
    this.setupEventHandlers();
    this.loadSessionView();
    let painted: string | null = null;
    try {
      painted = await this.applyProfileAssignment();
    } catch {
      painted = null;
    }
    if (!painted && this.sessionPageId) {
      await this.updateFromPage(this.sessionPageId);
    }
    this.refreshDisplaySettings();
    this.startIdleLoop();
  }

  /**
   * Button index from a `down`/`up` event of Julusian 7.9, or null
   * if the control is NOT a key.
   *
   * Bug B.3.2 (item 229): `down`/`up` are GENERIC (key or encoder):
   * a pressed encoder emits `{type:'encoder', index}` and without filtering by
   * `type` the action of the button at that position ran (phantom
   * press). Since Phase 2 (item 232) encoders are NO LONGER simply ignored:
   * their down/up feed a PressTracker in encoder-only space
   * (never the button one) and `rotate` runs discrete cw/ccw.
   * Legacy compat: bare numeric payload (old libs) and objects without
   * `type` with index/keyIndex follow the usual key path.
   */
  private buttonIndexFromControl(control: unknown): number | null {
    if (typeof control === 'number' && Number.isInteger(control)) return control;
    if (!control || typeof control !== 'object') return null;
    const c = control as { type?: unknown; index?: unknown; keyIndex?: unknown };
    if (typeof c.type === 'string' && c.type !== 'button') return null;
    const raw = c.index ?? c.keyIndex ?? 0;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }

  /**
   * Encoder index from a `down`/`up` event (only explicit `type:'encoder'`:
   * with no type, a payload is a legacy key, never a dial). Null if
   * the control is not an encoder.
   */
  private encoderIndexFromControl(control: unknown): number | null {
    if (!control || typeof control !== 'object') return null;
    const c = control as { type?: unknown; index?: unknown; keyIndex?: unknown };
    if (c.type !== 'encoder') return null;
    const raw = c.index ?? c.keyIndex;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  /**
   * Encoder index from a `rotate` event: the lib always emits the
   * encoder control definition; it is also accepted with no `type` (mocks)
   * but never another present type (lcd-segment…).
   */
  private encoderIndexFromRotateControl(control: unknown): number | null {
    if (typeof control === 'number' && Number.isInteger(control) && control >= 0) return control;
    if (!control || typeof control !== 'object') return null;
    const c = control as { type?: unknown; index?: unknown; keyIndex?: unknown };
    if (typeof c.type === 'string' && c.type !== 'encoder') return null;
    const raw = c.index ?? c.keyIndex;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  /**
   * Does the index fit the connected model? Number of encoders of the
   * live controls, with fallback to the `DECK_MODELS` catalogue by the
   * resolved model (Phase 4). With no known model (0) it does not block:
   * better to run the configured dial than lose it; with a known
   * model, out-of-range is ignored (never another encoder).
   */
  private encoderIndexInRange(encoderIndex: number): boolean {
    if (!Number.isInteger(encoderIndex) || encoderIndex < 0) return false;
    const live = this.getNumEncoders();
    if (live > 0) return encoderIndex < live;
    try {
      const modelId = resolveLiveDeckModelId(this.getModelId(), this.getGridGeometry());
      const model = DECK_MODELS.find((m) => m.id === modelId);
      if (model?.encoders && model.encoders > 0) return encoderIndex < model.encoders;
    } catch { /* no model: do not block */ }
    return true;
  }

  /** Bounded log per out-of-range index (1 line / 5 s at most). */
  private lastOutOfRangeLogAt = new Map<number, number>();
  private logEncoderOutOfRange(encoderIndex: number, kind: string): void {
    const now = Date.now();
    const last = this.lastOutOfRangeLogAt.get(encoderIndex) ?? 0;
    if (now - last < 5000) return;
    this.lastOutOfRangeLogAt.set(encoderIndex, now);
    console.log(`🎛️ StreamDeck encoder ${encoderIndex} (${kind}) fuera del modelo conectado: ignorado`);
  }

  private setupEventHandlers(): void {
    if (!this.streamDeck) return;

    this.streamDeck.on('down', (keyInfo) => {
      const keyIndex = this.buttonIndexFromControl(keyInfo);
      if (keyIndex === null) {
        // Pressed encoder (item 232): encoder-OWN space, never
        // handleKeyDown/postPress of buttons (Phase 1 regression). Other
        // controls (lcd-segment) ARE ignored, as before.
        const encIndex = this.encoderIndexFromControl(keyInfo);
        if (encIndex !== null) {
          if (!this.encoderIndexInRange(encIndex)) {
            this.logEncoderOutOfRange(encIndex, 'down');
            return;
          }
          void this.handleEncoderDown(encIndex);
          return;
        }
        console.log(`StreamDeck ${String((keyInfo as any)?.type ?? 'control')} down ignorado (no es tecla)`);
        return;
      }
      console.log(`StreamDeck button ${keyIndex} pressed`);
      void this.handleKeyDown(keyIndex);
    });

    this.streamDeck.on('up', (keyInfo) => {
      const keyIndex = this.buttonIndexFromControl(keyInfo);
      if (keyIndex === null) {
        const encIndex = this.encoderIndexFromControl(keyInfo);
        if (encIndex !== null) {
          if (!this.encoderIndexInRange(encIndex)) {
            this.logEncoderOutOfRange(encIndex, 'up');
            return;
          }
          void this.handleEncoderUp(encIndex);
          return;
        }
        console.log(`StreamDeck ${String((keyInfo as any)?.type ?? 'control')} up ignorado (no es tecla)`);
        return;
      }
      console.log(`StreamDeck button ${keyIndex} released`);
      void this.handleKeyUp(keyIndex);
    });

    // Dial rotation (item 232): ONE execution per report/event with
    // the tick total in the context (no coalescing: discrete decision of
    // the owner; grouping per report is done by hardware/library).
    this.streamDeck.on('rotate', (control, amount) => {
      const encIndex = this.encoderIndexFromRotateControl(control);
      if (encIndex === null) return;
      void this.handleEncoderRotate(encIndex, amount);
    });

    // Touch strip (item 233): lib 7.9 emits the lcd-segment control
    // COMPLETE (only one per deck) + pixel position within the window;
    // the segment (= encoder) is resolved by x. On models with no
    // strip these events never arrive; if they did, x-based resolution
    // by geometry returns null at no cost.
    this.streamDeck.on('lcdShortPress', (control, position) => {
      void this.handleStripTouch(control, position, 'touch');
    });
    this.streamDeck.on('lcdLongPress', (control, position) => {
      void this.handleStripTouch(control, position, 'longTouch');
    });
    // Swipe: only runs if the lib delivers it clean with from/to
    // (verified in Gen2InputService 7.9: offsets 5/7 and 9/11). With no
    // useful positions it is not simulated from taps: no-op.
    this.streamDeck.on('lcdSwipe', (control, from, to) => {
      void this.handleStripSwipe(control, from, to);
    });

    this.streamDeck.on('error', (error) => {
      console.error('StreamDeck error:', error);
      // A KVM / unplug invalidates the open handle: 'error' is the
      // first signal. Schedule a presence check (reopens the HID and
      // repaints) instead of keeping the dead handle.
      this.scheduleHwReconnect('hid-error');
    });
    // Some lib versions emit 'close'/'disconnected' on losing
    // the USB (KVM). Cover them defensively (if they do not exist, no harm done).
    try {
      const anyDeck = this.streamDeck as any;
      if (typeof anyDeck?.on === 'function') {
        for (const ev of ['close', 'disconnected', 'remove']) {
          try {
            anyDeck.on(ev, () => {
              console.warn(`⚠️ StreamDeck evento '${ev}': posible desconexión USB (KVM); reintentando…`);
              this.scheduleHwReconnect(`hid-${ev}`);
            });
          } catch { /* unsupported event: noop */ }
        }
      }
    } catch { /* noop */ }
  }

  /** Watchdog debounce: avoids N reconnects on bursts of HID errors. */
  private hwReconnectTimer: ReturnType<typeof setTimeout> | null = null;

  /** Schedules a presence check + reconnect (1 s, debounced). */
  scheduleHwReconnect(_reason = 'unknown'): void {
    // The virtual has no USB to watch: its lifecycle is driven by the
    // dev manager (explicit connect/disconnect), never by the HID watchdog.
    if (this.deckKind === 'virtual') return;
    if (this.hwReconnectTimer) return;
    this.hwReconnectTimer = setTimeout(() => {
      this.hwReconnectTimer = null;
      void this.checkHwPresenceAndReconnect().catch((e) =>
        console.warn('⚠️ StreamDeck re-check falló:', e instanceof Error ? e.message : e),
      );
    }, 1000);
    try {
      (this.hwReconnectTimer as unknown as { unref?: () => void }).unref?.();
    } catch { /* noop */ }
  }

  private broadcastHwPresence(online: boolean, extra?: Record<string, unknown>): void {
    try {
      (globalThis as any).__bundeckWs?.broadcast?.(
        online ? 'device.online' : 'device.offline',
        { deviceId: this.deviceId, online, ...(extra ?? {}) },
        'devices',
      );
    } catch { /* best-effort: the UI refreshes by status polling */ }
  }

  /**
   * USB presence watchdog (KVM / unplug / re-enumeration):
   * - No handle: tries to connect (KVM back) and returns true if it opens.
   * - With handle but no listed devices, or with a path different from the
   *   connected one (Windows re-enumerates the HID with another path coming
   *   back from the KVM): closes the dead handle, reopens and repaints
   *   (connect already applies the current profile assignment).
   * - With handle and same path present but dead HID (failing writes):
   *   reopens once so as not to stay in an eternal cooldown on an invalid
   *   handle with the same path.
   * It never throws: returns true if still connected, false if there is no HW.
   */
  async checkHwPresenceAndReconnect(): Promise<boolean> {
    try {
      if (!this.streamDeck) {
        // Secondary/virtual: with no handle they do not auto-connect (the primary
        // drives enumeration; the registry restores the rest by path).
        if (this.deckKind === 'virtual' || this.deviceId !== 'streamdeck-local') {
          return this.isConnected();
        }
        const ok = await this.tryReconnectIfNeeded();
        if (ok) this.broadcastHwPresence(true, { via: 'watchdog' });
        return ok;
      }
      let devs: any[] = [];
      try {
        devs = await this.listDevices();
      } catch {
        return true; // transient listing failure: keep the handle
      }
      if (!devs || devs.length === 0) {
        // KVM switched to the other PC (or loose cable): the handle is dead.
        console.warn('⚠️ StreamDeck ausente en el listado USB (KVM/cable?): cerrando handle muerto…');
        const gonePath = this.connectedDevice;
        try {
          await this.disconnect();
        } catch { /* noop */ }
        this.broadcastHwPresence(false, { via: 'watchdog', gonePath });
        return false;
      }
      const paths = new Set(devs.map((d: any) => d?.path).filter((p: any) => !!p));
      if (this.connectedDevice && !paths.has(this.connectedDevice)) {
        // Multi-deck secondary (item 234): if ITS path disappears, its
        // deck is gone — never steal the first enumerated path (it could be
        // the primary or another deck). The manager reconnects it on re-enumeration.
        if (this.deviceId !== 'streamdeck-local') {
          console.warn(`⚠️ StreamDeck secundario ${this.deviceId} ausente en el listado USB: cerrando handle…`);
          const gonePath = this.connectedDevice;
          try { await this.disconnect(); } catch { /* noop */ }
          this.broadcastHwPresence(false, { via: 'watchdog-secondary-gone', gonePath });
          return false;
        }
        // The deck came back but with another USB path: reopen on the first one.
        console.log(`🔌 StreamDeck path ${this.connectedDevice} ya no existe; reconectando a ${devs[0]?.path ?? '(auto)'}…`);
        try {
          await this.disconnect();
        } catch { /* noop */ }
        const ok = await this.connect(devs[0]?.path);
        if (ok) this.broadcastHwPresence(true, { via: 'watchdog-repath' });
        return ok;
      }
      // Same path present but the HID does not respond (typical after the KVM if
      // Windows recycles the path): reopen once instead of retrying on
      // the dead handle on every cooldown.
      if (this.hidFailCount >= 2 && Date.now() < this.hidCooldownUntil) {
        console.warn(`⚠️ StreamDeck HID muerto con path presente (${this.hidFailCount} fallos): reabriendo…`);
        const target: string | undefined = this.connectedDevice ?? devs[0]?.path;
        try {
          await this.disconnect();
        } catch { /* noop */ }
        const ok = await this.connect(target);
        if (ok) this.broadcastHwPresence(true, { via: 'watchdog-hid' });
        return ok;
      }
      return true;
    } catch (e) {
      console.warn('⚠️ StreamDeck checkHwPresenceAndReconnect falló:', e instanceof Error ? e.message : e);
      return this.isConnected();
    }
  }

  /**
   * Conditional retry for the autostart loop and POST /connect:
   * if already connected returns true without touching the HID; otherwise it forces
   * a real binding load (resets the cache) and does a full connect()
   * (light list → open only if there are devices). It never throws.
   */
  async tryReconnectIfNeeded(): Promise<boolean> {
    try {
      if (this.isConnected()) return true;
      return await this.connect();
    } catch (e) {
      console.warn('⚠️ StreamDeck tryReconnectIfNeeded falló:', e instanceof Error ? e.message : e);
      return false;
    }
  }

  // ---- pressType detection (short/long/double/touch-start/touch-end) ----
  //
  // The daemon runs each pressType as a flow (actions + `when` rules).
  // With no open UI this replaces the client engine (useKeyEngine): the
  // semantics live in `flow/migrate.ts` and POST /buttons/press runs them.
  // The down/up → short/long/double timing lives in the PressTracker
  // shared (`flow/press-tracker.ts`), reused by the keypad-manager.

  /** Lazy tracker (the long threshold is re-read from settings on each down). */
  private pressTracker: PressTracker<number> | null = null;

  private getPressTracker(): PressTracker<number> {
    if (!this.pressTracker) {
      this.pressTracker = new PressTracker<number>(
        (key, type) => {
          void this.handleButtonPress(key, type);
        },
        (key) => {
          try {
            const target = this.resolvePressTarget(key);
            return !!target && buttonHasTrigger(target.button.data, 'double');
          } catch {
            return false;
          }
        },
      );
    }
    return this.pressTracker;
  }

  private getLongPressMs(): number {
    try {
      const db = new DatabaseService();
      const raw = db.getSetting('input.longpress_ms') ?? db.getSetting('hardware.longpress_ms');
      const n = raw ? parseInt(raw, 10) : NaN;
      if (Number.isFinite(n) && n >= 150 && n <= 3000) return n;
    } catch { /* default threshold */ }
    return 500;
  }

  private async handleKeyDown(keyIndex: number): Promise<void> {
    await this.noteHwActivity();
    // touch-start: only if the key has rules for it (avoids useless POSTs).
    let target: { button: any; page: any; profile: any } | null = null;
    try {
      target = this.resolvePressTarget(keyIndex);
      if (target && buttonHasTrigger(target.button.data, 'touch-start')) {
        void this.postPress(target, 'touch-start');
      }
    } catch { /* best-effort */ }
    // Immediate feedback on the physical HW (Stream Deck only: mobile/remote already
    // have their spinner): check-check on #2B5A3A for a few ms before
    // the scheduled conditional appearance repaints the key again. Only
    // if the key has something executable (an empty key does not fake work).
    try {
      const t = target ?? this.resolvePressTarget(keyIndex);
      if (
        t && (
          buttonHasTrigger(t.button.data, 'short') ||
          buttonHasTrigger(t.button.data, 'long') ||
          buttonHasTrigger(t.button.data, 'double') ||
          buttonHasTrigger(t.button.data, 'triple') ||
          buttonHasTrigger(t.button.data, 'touch-start') ||
          buttonHasTrigger(t.button.data, 'touch-end')
        )
      ) {
        void this.triggerPressFeedback(keyIndex);
      }
    } catch { /* best-effort */ }
    // Shared timing (cancels a pending short and arms the long).
    const tracker = this.getPressTracker();
    tracker.longMs = this.getLongPressMs();
    tracker.down(keyIndex);
  }

  private async handleKeyUp(keyIndex: number): Promise<void> {
    void this.noteHwActivity();
    // touch-end (best-effort, rules only; also after a long).
    try {
      const target = this.resolvePressTarget(keyIndex);
      if (target && buttonHasTrigger(target.button.data, 'touch-end')) {
        void this.postPress(target, 'touch-end');
      }
    } catch { /* best-effort */ }
    try {
      this.getPressTracker().up(keyIndex);
    } catch (error) {
      console.error(`❌ Error handling StreamDeck button release ${keyIndex}:`, error);
    }
  }

  // ---- Dials/encoders (item 232): full press + rotation ----
  //
  // Index space SEPARATE from the buttons one: an encoder 0 is never
  // key 0. The press uses its own PressTracker (with triple, via
  // `hasTriple`) and rotation runs ONCE per report with the tick
  // total. With no config or no flow for the gesture: silent no-op.

  /** Lazy encoder-press tracker (same settings thresholds). */
  private encoderPressTracker: PressTracker<number> | null = null;
  /** Encoders with the dial physically pressed right now (`pressed` context). */
  private encoderPressed = new Set<number>();

  private getEncoderPressTracker(): PressTracker<number> {
    if (!this.encoderPressTracker) {
      this.encoderPressTracker = new PressTracker<number>(
        (key, type) => {
          void this.handleEncoderPress(key, type);
        },
        (key) => {
          try {
            const target = this.resolveEncoderTarget(key);
            return !!target && (
              encoderHasTrigger(target.encoder.data, { push: 'double' }) ||
              encoderHasTrigger(target.encoder.data, { push: 'triple' })
            );
          } catch {
            return false;
          }
        },
        {
          hasTriple: (key) => {
            try {
              const target = this.resolveEncoderTarget(key);
              return !!target && encoderHasTrigger(target.encoder.data, { push: 'triple' });
            } catch {
              return false;
            }
          },
        },
      );
    }
    return this.encoderPressTracker;
  }

  private async handleEncoderDown(encoderIndex: number): Promise<void> {
    this.encoderPressed.add(encoderIndex);
    // The tracker is armed BEFORE waking the screen (a wake repaint
    // can take long): the physical press instant wins.
    const tracker = this.getEncoderPressTracker();
    tracker.longMs = this.getLongPressMs();
    tracker.down(encoderIndex);
    try { void this.noteHwActivity(); } catch { /* best-effort */ }
  }

  private async handleEncoderUp(encoderIndex: number): Promise<void> {
    // The dial is no longer pressed when the tracker resolves short/double/
    // triple (it runs after release); the long, on the other hand, fires with the
    // dial still pressed. That is why the clearing goes BEFORE tracker.up().
    this.encoderPressed.delete(encoderIndex);
    try {
      this.getEncoderPressTracker().up(encoderIndex);
    } catch (error) {
      console.error(`❌ Error handling StreamDeck encoder release ${encoderIndex}:`, error);
    }
  }

  /** Resolved encoder press (short/long/double/triple). */
  private async handleEncoderPress(encoderIndex: number, pressType: PressOutcome): Promise<void> {
    try {
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, { push: pressType })) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger: 'push', pressType, ticks: 0 });
      await this.postEncoderTrigger(target, 'push', {
        ticks: 0,
        pressed: this.encoderPressed.has(encoderIndex),
        pressType,
      });
    } catch (error) {
      console.error(`❌ Error handling StreamDeck encoder press ${encoderIndex} (${pressType}):`, error);
    }
  }

  /** Discrete rotation: one execution per report, signed ticks in context. */
  private async handleEncoderRotate(encoderIndex: number, amount: unknown): Promise<void> {
    const ticks = typeof amount === 'number' ? amount : Number(amount);
    if (!Number.isFinite(ticks) || ticks === 0) return;
    if (!this.encoderIndexInRange(encoderIndex)) {
      this.logEncoderOutOfRange(encoderIndex, 'rotate');
      return;
    }
    try {
      const trigger = ticks > 0 ? 'cw' : 'ccw';
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, trigger)) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger, ticks });
      await this.postEncoderTrigger(target, trigger, {
        ticks,
        pressed: this.encoderPressed.has(encoderIndex),
      });
    } catch (error) {
      console.error(`❌ Error handling StreamDeck encoder rotate ${encoderIndex}:`, error);
    }
  }

  // ---- Touch strip by segments (item 233, Phase 3) ----
  //
  // Each encoder owns its 200×100 segment of the model's single LCD window
  // (+: 800×100/4; +XL: 1200×100/6, verified in
  // `DEVICE_MODEL_INFO` 7.9: `lcd-segment` control with `pixelSize` and
  // `drawRegions:true`). lcd* events carry that full control
  // + the pixel position within the window: the segment is resolved
  // by x (there is never one control per segment in the lib). Models with no
  // strip (Studio with no lcd, Galleon with a 720×384 screen, Neo with
  // 248×58 infobar and 0 encoders): `getStripGeometry()` returns null
  // and neither paints nor runs anything.

  /** Normalized strip position {x,y} (accepts an object or [x,y]). */
  private normalizeStripPosition(p: unknown): { x: number; y: number } | null {
    if (Array.isArray(p)) {
      const x = Number(p[0]);
      const y = Number(p[1]);
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    }
    if (!p || typeof p !== 'object') return null;
    const x = Number((p as any).x);
    const y = Number((p as any).y);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  /**
   * Strip geometry of the connected deck, or null if the model has no
   * usable strip. The LIVE lcd-segment control wins; the event's
   * `controlHint` is only used with no controls list.
   */
  getStripGeometry(controlHint?: any): StripGeometry | null {
    try {
      const controls = this.getControlsList();
      let lcd: any = null;
      // The LIVE control of the connected model wins; the event hint
      // only covers the case with no controls list (partial mocks).
      // That way a stripless deck never runs/paints from a foreign event.
      if (controls && controls.length > 0) {
        lcd = controls.find((c: any) => c?.type === 'lcd-segment') ?? null;
      } else if (controlHint && typeof controlHint === 'object' && controlHint.type === 'lcd-segment') {
        lcd = controlHint;
      }
      if (!lcd) return null;
      let numEnc = this.getNumEncoders();
      if (!numEnc) {
        try {
          const modelId = resolveLiveDeckModelId(this.getModelId(), this.getGridGeometry());
          numEnc = DECK_MODELS.find((m) => m.id === modelId)?.encoders ?? 0;
        } catch { numEnc = 0; }
      }
      if (!numEnc || numEnc < 1) return null;
      const pw = Number(lcd.pixelSize?.width);
      const ph = Number(lcd.pixelSize?.height);
      // Canonical strip = 100 px-high window (HID docs + / + XL).
      // Another height = screen/infobar of another model (Galleon/Neo):
      // it is not a per-encoder segment: out of scope, no cost.
      if (Number.isFinite(ph) && ph > 0 && ph !== 100) return null;
      const segmentHeight = Number.isFinite(ph) && ph > 0 ? ph : 100;
      let segmentWidth = 200;
      let windowWidth = numEnc * 200;
      if (Number.isFinite(pw) && pw > 0) {
        windowWidth = Math.round(pw);
        segmentWidth = Math.floor(pw / numEnc);
        if (segmentWidth < 1) return null;
      }
      const lcdIndexRaw = Number(lcd.index ?? lcd.id ?? 0);
      return {
        lcdIndex: Number.isFinite(lcdIndexRaw) ? lcdIndexRaw : 0,
        numEncoders: numEnc,
        windowWidth,
        windowHeight: segmentHeight,
        segmentWidth,
        segmentHeight,
        drawRegions: lcd.drawRegions !== false,
      };
    } catch {
      return null;
    }
  }

  /**
   * Encoder of a segment by x (window pixels). First and
   * last segment inclusive; x outside the window or non-finite =
   * null (ignored, bounded log by apparent index).
   */
  resolveStripEncoderIndex(x: number, controlHint?: any): number | null {
    const geo = this.getStripGeometry(controlHint);
    if (!geo) return null;
    if (!Number.isFinite(x) || x < 0 || x >= geo.windowWidth) {
      const apparent = Number.isFinite(x) && geo.segmentWidth > 0 ? Math.floor(x / geo.segmentWidth) : -1;
      this.logEncoderOutOfRange(apparent, 'lcd');
      return null;
    }
    const idx = Math.floor(x / geo.segmentWidth);
    if (idx < 0 || idx >= geo.numEncoders) {
      this.logEncoderOutOfRange(idx, 'lcd');
      return null;
    }
    return idx;
  }

  /** Short/long strip tap: runs touch/longTouch of the segment's encoder ONCE. */
  private async handleStripTouch(control: any, position: any, trigger: 'touch' | 'longTouch'): Promise<void> {
    try {
      if (control && typeof control === 'object' && typeof control.type === 'string' && control.type !== 'lcd-segment') return;
      const pos = this.normalizeStripPosition(position);
      if (!pos) return;
      const encoderIndex = this.resolveStripEncoderIndex(pos.x, control);
      if (encoderIndex === null) return;
      try { void this.noteHwActivity(); } catch { /* best-effort */ }
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, trigger)) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger });
      await this.postEncoderTrigger(target, trigger, { ticks: 0, pressed: false, position: pos });
    } catch (error) {
      console.error(`❌ Error handling StreamDeck strip ${trigger}:`, error);
    }
  }

  /**
   * Strip swipe: runs swipe with from/to ONLY if the lib delivers them
   * clean (verified in Gen2InputService 7.9). With no useful
   * positions: no-op (not simulated from taps).
   */
  private async handleStripSwipe(control: any, from: any, to: any): Promise<void> {
    try {
      if (control && typeof control === 'object' && typeof control.type === 'string' && control.type !== 'lcd-segment') return;
      const fromPos = this.normalizeStripPosition(from);
      const toPos = this.normalizeStripPosition(to);
      if (!fromPos || !toPos) return;
      const encoderIndex = this.resolveStripEncoderIndex(fromPos.x, control);
      if (encoderIndex === null) return;
      try { void this.noteHwActivity(); } catch { /* best-effort */ }
      const target = this.resolveEncoderTarget(encoderIndex);
      if (!target) return;
      if (!encoderHasTrigger(target.encoder.data, 'swipe')) return;
      this.notifyResolvedPress({ control: 'encoder', index: encoderIndex, trigger: 'swipe' });
      await this.postEncoderTrigger(target, 'swipe', {
        ticks: 0, pressed: false, position: fromPos, from: fromPos, to: toPos,
      });
    } catch (error) {
      console.error('❌ Error handling StreamDeck strip swipe:', error);
    }
  }

  /**
   * Segment content: title (feedback.titleTemplate >
   * label > first assigned trigger summary > `Dial N`) and value
   * (feedback.valueVar from the global variables; mini-bar if
   * format is percent/pct with a 0..100 value). Pure: testable with no canvas.
   */
  resolveStripSegmentContent(encoderData: any, encoderIndex: number, env: Env, geo?: StripGeometry): StripSegmentContent {
    return resolveStripSegmentContentPure(encoderData, encoderIndex, env, geo);
  }

  /** Daemon vars env with profile/page names (like key painting). */
  private stripEnvForPage(pageId?: string | null): Env {
    try {
      if (!pageId) return getDaemonDisplayEnv();
      const db = new DatabaseService();
      const pg = db.getPage(pageId);
      const pf = pg?.profile_id ? db.getProfile(pg.profile_id) : null;
      return getDaemonDisplayEnv((pf as any)?.name ?? '', pg?.name ?? '');
    } catch {
      return getDaemonDisplayEnv();
    }
  }

  /**
   * Draws ONE segment (200×100) on a canvas: title on top, value
   * below and a proportional mini-bar if there is a percentage. Returns the
   * canvas (the caller passes it to top-down RGB).
   */
  private renderStripSegmentCanvas(canvasLib: any, content: StripSegmentContent, width: number, height: number): any {
    return renderStripSegmentCanvasPure(canvasLib, content, width, height);
  }


  /** Top-down RGB buffer of ONE segment (what fillLcdRegion expects). */
  async generateStripSegmentImage(content: StripSegmentContent, width = 200, height = 100): Promise<Buffer> {
    return generateStripSegmentImagePure(content, width, height);
  }

  /**
   * Paints ONE segment with fillLcdRegion (or the full window with
   * fillLcd if the lib/model does not support regions). Signature cache:
   * with no changes there is no render or HID write. Returns 1 if it wrote.
   * +XL: the library rotates inside the LCD service (verified in
   * 7.9 code: plus-xl factory `rotate:true` → `transformImageBuffer`
   * in convertFillLcdBuffer); BunDeck does NOT pre-rotate. Pending
   * hardware verification (output/touch x/y coordinates).
   */
  async paintStripSegment(encoderIndex: number, opts?: { force?: boolean; pageId?: string | null }): Promise<number> {
    if (!this.streamDeck) return 0;
    const geo = this.getStripGeometry();
    if (!geo) return 0;
    if (!Number.isInteger(encoderIndex) || encoderIndex < 0 || encoderIndex >= geo.numEncoders) return 0;
    if (this.isScreenOff()) return 0;
    if (Date.now() < this.hidCooldownUntil) return 0;
    this.ensureStripVarSubscription();
    const pageId = opts?.pageId ?? this.getSessionView().pageId;
    let encoder: any = null;
    try {
      if (pageId) encoder = new DatabaseService().getEncoderByIndex(pageId, encoderIndex);
    } catch { encoder = null; }
    const env = this.stripEnvForPage(pageId);
    const content = this.resolveStripSegmentContent(encoder?.data ?? {}, encoderIndex, env, geo);
    if (!opts?.force && this.paintedStripSigs.get(encoderIndex) === content.sig) {
      this.skippedSameStrip += 1;
      return 0;
    }
    const deck: any = this.streamDeck as any;
    try {
      if (geo.drawRegions && typeof deck.fillLcdRegion === 'function') {
        const tG0 = Bun.nanoseconds();
        const buf = await this.generateStripSegmentImage(content, geo.segmentWidth, geo.segmentHeight);
        this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
        const tW0 = Bun.nanoseconds();
        try {
          await deck.fillLcdRegion(geo.lcdIndex, encoderIndex * geo.segmentWidth, 0, buf, {
            format: 'rgb', width: geo.segmentWidth, height: geo.segmentHeight,
          });
        } catch (e) {
          this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
          this.noteHidFailure(e);
          return 0;
        }
        const ms = (Bun.nanoseconds() - tW0) / 1e6;
        this.noteKeyWrite(ms);
        if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
          this.slowHidWrites += 1;
          console.warn(`⚠️ HID fillLcdRegion lento: segmento ${encoderIndex} ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
        }
        this.noteHidSuccess();
      } else if (typeof deck.fillLcd === 'function') {
        const wrote = await this.paintStripFull(pageId, geo);
        if (!wrote) return 0;
        // paintStripFull already registered every segment's signature.
        this.lastStripPaintAt.set(encoderIndex, Date.now());
        return 1;
      } else {
        return 0;
      }
    } catch {
      return 0;
    }
    this.paintedStripSigs.set(encoderIndex, content.sig);
    this.lastStripPaintAt.set(encoderIndex, Date.now());
    return 1;
  }

  /** No-regions fallback: composes the whole window and a single fillLcd. */
  private async paintStripFull(pageId: string | null, geo: StripGeometry): Promise<boolean> {
    const deck: any = this.streamDeck as any;
    const canvasLib = await getCanvas();
    if (!canvasLib) return false;
    const db = new DatabaseService();
    const env = this.stripEnvForPage(pageId);
    const full = canvasLib.createCanvas(geo.windowWidth, geo.segmentHeight);
    const ctx = full.getContext('2d');
    const sigs: Array<{ idx: number; sig: string }> = [];
    for (let idx = 0; idx < geo.numEncoders; idx++) {
      let encoder: any = null;
      try { if (pageId) encoder = db.getEncoderByIndex(pageId, idx); } catch { encoder = null; }
      const content = this.resolveStripSegmentContent(encoder?.data ?? {}, idx, env, geo);
      sigs.push({ idx, sig: content.sig });
      const segCanvas = this.renderStripSegmentCanvas(canvasLib, content, geo.segmentWidth, geo.segmentHeight);
      try { ctx.drawImage(segCanvas, idx * geo.segmentWidth, 0); } catch { /* noop */ }
    }
    const buf = this.canvasToRGBBuffer(full);
    const tW0 = Bun.nanoseconds();
    try {
      await deck.fillLcd(geo.lcdIndex, buf, { format: 'rgb' });
    } catch (e) {
      this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
      this.noteHidFailure(e);
      return false;
    }
    const ms = (Bun.nanoseconds() - tW0) / 1e6;
    this.noteKeyWrite(ms);
    if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
      this.slowHidWrites += 1;
      console.warn(`⚠️ HID fillLcd lento: ventana ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
    }
    this.noteHidSuccess();
    for (const s of sigs) {
      this.paintedStripSigs.set(s.idx, s.sig);
      this.lastStripPaintAt.set(s.idx, Date.now());
    }
    return true;
  }

  /** Repaints every segment (page/connection): signature decides per segment. */
  async paintAllStripSegments(opts?: { force?: boolean; pageId?: string | null }): Promise<number> {
    const geo = this.getStripGeometry();
    if (!geo || !this.streamDeck) return 0;
    let wrote = 0;
    for (let idx = 0; idx < geo.numEncoders; idx++) {
      try {
        wrote += await this.paintStripSegment(idx, opts);
      } catch { /* best-effort per segment */ }
      if (Date.now() < this.hidCooldownUntil) break;
    }
    return wrote;
  }

  /**
   * MANDATORY coalescing per segment: at most one repaint every
   * `stripCoalesceMs` (~120 ms); repeated requests within the
   * window collapse into ONE and the content is resolved when firing
   * (it retains the latest value). Cost rationale: the real repaint
   * latency per tick is NOT verifiable in docs (Annex PM
   * A.3/4) and every HID write is synchronous in the driver; without coalescing,
   * a fast turn would saturate the bus and /health. Hardware measurement
   * pending: if the real cost allows it, lower the window.
   */
  requestStripPaint(encoderIndex: number): void {
    if (!this.streamDeck) return;
    if (!this.getStripGeometry()) return;
    if (this.stripPaintTimers.has(encoderIndex)) return;
    const now = Date.now();
    const last = this.lastStripPaintAt.get(encoderIndex) ?? 0;
    const wait = Math.max(0, last + this.stripCoalesceMs - now);
    const t = setTimeout(() => {
      this.stripPaintTimers.delete(encoderIndex);
      void this.fireStripPaint(encoderIndex);
    }, wait);
    try { (t as unknown as { unref?: () => void }).unref?.(); } catch { /* noop */ }
    this.stripPaintTimers.set(encoderIndex, t);
  }

  private async fireStripPaint(encoderIndex: number): Promise<void> {
    if (!this.streamDeck) return;
    // HID cooldown: retry on exit instead of losing the repaint.
    if (Date.now() < this.hidCooldownUntil) {
      const wait = Math.max(10, this.hidCooldownUntil - Date.now());
      if (!this.stripPaintTimers.has(encoderIndex)) {
        const t = setTimeout(() => {
          this.stripPaintTimers.delete(encoderIndex);
          void this.fireStripPaint(encoderIndex);
        }, wait);
        try { (t as unknown as { unref?: () => void }).unref?.(); } catch { /* noop */ }
        this.stripPaintTimers.set(encoderIndex, t);
      }
      return;
    }
    try { await this.paintStripSegment(encoderIndex); } catch { /* best-effort */ }
  }

  private clearStripPaintTimers(): void {
    for (const [, t] of this.stripPaintTimers) {
      try { clearTimeout(t); } catch { /* noop */ }
    }
    this.stripPaintTimers.clear();
  }

  /**
   * Single subscription to the VariableStore: a change of the feedback
   * variable (or of one referenced in titleTemplate/label) asks to repaint
   * ITS segment (coalesced). It also covers encoder flows,
   * which write vars through the same store. If the singleton changes
   * (tests/reset), it resubscribes on the next request.
   */
  private ensureStripVarSubscription(): void {
    try {
      const store: any = getVariableStore();
      if (store === this.stripVarStore) return;
      try { this.stripVarUnsub?.(); } catch { /* noop */ }
      this.stripVarUnsub = null;
      this.stripVarStore = store;
      if (store && typeof store.onChange === 'function') {
        this.stripVarUnsub = store.onChange((p: any) => this.onStripVarChanged(p));
      }
    } catch { /* no store: flow/page repainting still covers it */ }
  }

  private onStripVarChanged(p: any): void {
    try {
      if (!this.streamDeck) return;
      const name = typeof p?.name === 'string' ? p.name : '';
      if (!name) return;
      const pageId = this.getSessionView().pageId;
      if (!pageId) return;
      const encoders = new DatabaseService().getEncodersByPage(pageId);
      for (const enc of encoders) {
        const data: any = enc.data ?? {};
        if (stripEncoderRefsVar(data, name)) {
          this.requestStripPaint(enc.encoder_index);
        }
      }
    } catch { /* best-effort */ }
  }

  /**
   * Resolves profile/page of the HW session + encoder by index.
   * Same session fallbacks as `resolvePressTarget` (own session →
   * global → first profile; own page → first non-folder), but
   * with no button lookup and silently if no encoder is configured.
   */
  private resolveEncoderTarget(encoderIndex: number): { encoder: any; page: any; profile: any } | null {
    const db = new DatabaseService();
    const view = this.getSessionView();
    let currentProfile = view.profileId ? db.getProfile(view.profileId) : null;
    if (!currentProfile) {
      const globalProfileId = db.getSetting('current.profile_id');
      const valid = (v: string | null) => (v && v !== 'null' && v !== '' ? v : null);
      let fallbackId = valid(globalProfileId);
      if (fallbackId && !db.getProfile(fallbackId)) fallbackId = null;
      if (!fallbackId) {
        const allProfiles = db.getProfiles();
        fallbackId = allProfiles.length > 0 ? allProfiles[0].id : null;
      }
      if (fallbackId) {
        this.sessionProfileId = fallbackId;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: fallbackId,
          page_id: this.sessionPageId,
        });
        currentProfile = db.getProfile(fallbackId);
      }
    }
    if (!currentProfile) return null;
    const allPages = db.getPagesByProfile(currentProfile.id);
    let validCurrentPage = view.pageId ? db.getPage(view.pageId) : null;
    if (!validCurrentPage || validCurrentPage.profile_id !== currentProfile.id) {
      const nonFolderPages = allPages.filter(p => p.is_folder === 0);
      const fallbackPage = nonFolderPages.length > 0 ? nonFolderPages[0] : (allPages.length > 0 ? allPages[0] : null);
      if (fallbackPage) {
        this.sessionPageId = fallbackPage.id;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: currentProfile.id,
          page_id: fallbackPage.id,
        });
        validCurrentPage = fallbackPage;
      }
    }
    if (!validCurrentPage) return null;
    const encoder = db.getEncoderByIndex(validCurrentPage.id, encoderIndex);
    if (!encoder) return null;
    return { encoder, page: validCurrentPage, profile: currentProfile };
  }

  /**
   * Canonical dial execution: internal POST to /api/v1/encoders/press
   * (same pattern as key postPress, with encoderIndex + trigger).
   * No per-execution log on success: the tick burst must not flood.
   */
  private async postEncoderTrigger(
    target: { encoder: any; page: any; profile: any },
    trigger: 'cw' | 'ccw' | 'push' | 'touch' | 'longTouch' | 'swipe',
    extra: {
      ticks: number;
      pressed: boolean;
      pressType?: PressOutcome;
      position?: { x: number; y: number };
      from?: { x: number; y: number };
      to?: { x: number; y: number };
    },
  ): Promise<void> {
    const { encoder, page, profile } = target;
    const encoderIndex = encoder.encoder_index;
    try {
      const { API_PORT } = await import('../config');
      const response = await fetch(`http://localhost:${API_PORT}/api/v1/encoders/press`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          encoderId: encoder.id,
          pageId: page.id,
          encoderIndex,
          trigger,
          ...(extra.pressType ? { pressType: extra.pressType } : {}),
          context: {
            encoderId: encoder.id,
            encoderIndex,
            pageId: page.id,
            profileId: profile.id,
            ticks: extra.ticks,
            pressed: extra.pressed,
            trigger,
            ...(extra.pressType ? { pressType: extra.pressType } : {}),
            ...(extra.position ? { position: extra.position } : {}),
            ...(extra.from ? { from: extra.from } : {}),
            ...(extra.to ? { to: extra.to } : {}),
            source: this.pressSource,
            deviceId: this.deviceId,
          },
        }),
      });
      if (response.ok) {
        // The flow may have changed the feedback variable (or the title):
        // coalesced repaint of ITS segment (signature: no change, no write).
        try { this.requestStripPaint(encoderIndex); } catch { /* noop */ }
        return;
      }
      const text = await response.text().catch(() => '');
      console.error(`❌ Encoder ${encoderIndex} (${trigger}) press failed: ${response.status} ${text}`);
    } catch (error) {
      console.error(`❌ Error posting encoder press:`, error);
    }
  }

  getConnectedDevice(): string | null {
    return this.connectedDevice;
  }

  isConnected(): boolean {
    return this.streamDeck !== null;
  }

  /**
   * Controls of the connected deck: `modelInfo.controls` (current
   * surface in 7.9, `types.d.ts`) with fallback to the deprecated `CONTROLS`
   * (mocks/tests and old libs only expose that one). Null with no HW/controls.
   */
  private getControlsList(): any[] | null {
    try {
      const deck: any = this.streamDeck as any;
      const fromInfo = deck?.modelInfo?.controls;
      if (Array.isArray(fromInfo) && fromInfo.length > 0) return fromInfo;
      const legacy = deck?.CONTROLS;
      if (Array.isArray(legacy) && legacy.length > 0) return legacy;
    } catch { /* no controls */ }
    return null;
  }

  /**
   * REAL model id from the library (`modelInfo.id`, DeviceModelId
   * 7.9: `'plus'`, `'plus-xl'`, `'original-mk2'`…), with fallback to the
   * deprecated `MODEL`. Null with no HW or if the lib/mocks do not expose it
   * (then the by-grid fallback `guessDeckModel` wins).
   */
  getModelId(): string | null {
    try {
      const deck: any = this.streamDeck as any;
      const id = deck?.modelInfo?.id ?? deck?.MODEL;
      return typeof id === 'string' && id ? id : null;
    } catch {
      return null;
    }
  }

  /** Number of physical encoders/dials of the connected deck (0 if none). */
  getNumEncoders(): number {
    try {
      const controls = this.getControlsList();
      if (!controls) return 0;
      return controls.filter((c: any) => c?.type === 'encoder').length;
    } catch {
      return 0;
    }
  }

  /** Number of physical LCD segments (strips) of the connected deck (0 if none). */
  getNumLcdSegments(): number {
    try {
      const controls = this.getControlsList();
      if (!controls) return 0;
      return controls.filter((c: any) => c?.type === 'lcd-segment').length;
    } catch {
      return 0;
    }
  }

  /**
   * Number of keys of the connected device (6/15/32 depending on model).
   * With no connected hardware it returns the classic fallback of 15.
   */
  getKeyCount(): number {
    try {
      const controls = this.getControlsList();
      if (controls) {
        const n = controls.filter((c: any) => c?.type === 'button').length;
        if (Number.isInteger(n) && n > 0) return n;
      }
    } catch { /* fallback */ }
    return 15;
  }

  /**
   * Geometry (rows/columns) of the REAL button BLOCK: span
   * max−min+1 over `row`/`column` of controls with `type==='button'`.
   * The span (not max+1) is essential on models with offsets:
   * Studio (buttons in cols 1..16 after an encoder → 16, not 17) and
   * Galleon (buttons in rows 2..5 under strip/encoders → 4, not 6).
   * On models starting at (0,0) it matches the previous max+1.
   * Null if no hardware is connected.
   */
  getGridGeometry(): { cols: number; rows: number } | null {
    try {
      const controls = this.getControlsList();
      if (controls) {
        const btns = controls.filter((c: any) => c?.type === 'button');
        if (btns.length > 0) {
          const colVals = btns.map((c: any) => Number(c.column) || 0);
          const rowVals = btns.map((c: any) => Number(c.row) || 0);
          const cols = Math.max(...colVals) - Math.min(...colVals) + 1;
          const rows = Math.max(...rowVals) - Math.min(...rowVals) + 1;
          return { cols, rows };
        }
      }
    } catch { /* no geometry */ }
    return null;
  }

  // ---- Per-device brightness + dim + idle ----

  /** Id used in the `devices.<id>.*` keys. With no HW connected, local session. */
  getDisplayDeviceId(): string {
    return this.connectedDevice ?? this.deviceId;
  }

  /** Screen settings of the device (effective path: virgin → dim/idle off). */
  getDisplaySettings(
    deviceId: string = this.getDisplayDeviceId(),
    store?: { getSetting(k: string): string | null },
  ): DeviceDisplaySettings {
    const db = store ?? new DatabaseService();
    return resolveEffectiveDisplaySettings((k) => db.getSetting(k), deviceId);
  }

  /** Reloads the connected deck's effective settings into the tracker (after connecting or POST). */
  refreshDisplaySettings(
    deviceId: string = this.getDisplayDeviceId(),
    store?: { getSetting(k: string): string | null },
  ): DeviceDisplaySettings {
    const s = this.getDisplaySettings(deviceId, store);
    this.idleTracker.updateSettings(s);
    return s;
  }

  /**
   * Saves a partial patch (`brightness`, `dimAfterSec`, `idleMinutes`,
   * `idleAction`) for a device and applies it live if it is the connected one.
   */
  async setDisplaySettings(
    patch: Record<string, unknown>,
    deviceId: string = this.getDisplayDeviceId(),
    store?: { getSetting(k: string): string | null; setSetting(k: string, v: string): void },
  ): Promise<DeviceDisplaySettings> {
    const valid = validateDisplayPatch(patch);
    const db = store ?? new DatabaseService();
    for (const [field, value] of Object.entries(valid)) {
      db.setSetting(displaySettingKey(deviceId, field as 'brightness'), String(value));
    }
    this.idleTracker.updateSettings(valid);
    // Any manual change wakes up: restores brightness and repaints.
    if (deviceId === this.getDisplayDeviceId()) {
      this.idleTracker.noteActivity(Date.now());
      if (this.streamDeck) {
        await this.applyHwBrightness(this.idleTracker.getSettings().brightness);
        const view = this.getSessionView();
        if (view.pageId) await this.updateFromPage(view.pageId);
      }
    }
    return this.idleTracker.getSettings();
  }

  /** Shortcut: sets a device's brightness (0-100). */
  async setBrightness(
    deviceId: string,
    brightness: number,
    store?: { getSetting(k: string): string | null; setSetting(k: string, v: string): void },
  ): Promise<DeviceDisplaySettings> {
    return this.setDisplaySettings({ brightness: normalizeBrightness(brightness) }, deviceId, store);
  }

  /** Screen off due to idle? (periodic repaints respect it). */
  isScreenOff(): boolean {
    const s = this.idleTracker.getSettings();
    return this.idleTracker.currentPhase() === 'idle' && s.idleAction === 'off';
  }

  /** HW activity: wakes from dim/idle restoring brightness and page. */
  async noteHwActivity(): Promise<void> {
    const was = this.idleTracker.currentPhase();
    this.idleTracker.noteActivity(Date.now());
    if (was === 'active' || !this.streamDeck) return;
    await this.applyHwBrightness(this.idleTracker.getSettings().brightness);
    const view = this.getSessionView();
    if (view.pageId) await this.updateFromPage(view.pageId);
  }

  private startIdleLoop(): void {
    this.stopIdleLoop();
    this.idleTracker.noteActivity(Date.now());
    // Applies the saved brightness on connect (the lib resets it on open).
    void this.applyHwBrightness(this.idleTracker.getSettings().brightness);
    this.idleTimer = setInterval(() => {
      void this.checkIdleState().catch((e) => console.error('❌ Idle check failed:', e));
    }, 5000);
    if (typeof (this.idleTimer as unknown as { unref?: () => void }).unref === 'function') {
      (this.idleTimer as unknown as { unref: () => void }).unref();
    }
  }

  private stopIdleLoop(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /**
   * Advances dim/idle to instant `nowMs` (the loop uses Date.now()).
   * Returns the new phase if it changed, null if unchanged.
   */
  async checkIdleState(nowMs: number = Date.now()): Promise<'active' | 'dimmed' | 'idle' | null> {
    const changed = this.idleTracker.poll(nowMs);
    if (!changed || !this.streamDeck) return changed;
    const s = this.idleTracker.getSettings();
    if (changed === 'dimmed') {
      await this.applyHwBrightness(s.idleAction === 'clock' ? s.brightness : dimLevelFor(s.brightness));
    } else if (changed === 'idle') {
      if (s.idleAction === 'off') {
        try {
          await this.streamDeck.clearPanel();
        } catch (e) {
          console.warn('⚠️ clearPanel falló:', e instanceof Error ? e.message : e);
        }
      } else if (s.idleAction === 'dim') {
        await this.applyHwBrightness(dimLevelFor(s.brightness));
      } else {
        await this.paintClockIdle();
      }
    }
    return changed;
  }

  /** Native brightness (`setBrightness` exists on all models, see core/types). */
  private async applyHwBrightness(n: number): Promise<void> {
    if (!this.streamDeck) return;
    try {
      await (this.streamDeck as StreamDeck).setBrightness(normalizeBrightness(n));
    } catch (e) {
      // Old models/libs with no support: dim is emulated by powering off on idle.
      console.warn('⚠️ setBrightness no soportado:', e instanceof Error ? e.message : e);
    }
  }

  /** `clock` rest: paints HH:MM on every key with the normal render. */
  private async paintClockIdle(): Promise<void> {
    if (!this.streamDeck) return;
    try {
      const d = new Date();
      const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const size = this.getIconSize();
      const keyCount = this.getKeyCount();
      const raw = { label, backgroundColor: '#000000', textColor: '#f1f5f9' };
      const env = getDaemonDisplayEnv();
      const sig = this.keyContentSig(raw, env, size);
      const tG0 = Bun.nanoseconds();
      const buf = await this.getCachedOrRender(sig, size, raw, env);
      this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
      for (let i = 0; i < keyCount; i++) {
        const tW0 = Bun.nanoseconds();
        await this.setButtonImage(i, buf);
        this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
        this.paintedKeySigs.set(i, sig);
      }
    } catch (e) {
      console.warn('⚠️ Reloj idle falló:', e instanceof Error ? e.message : e);
    }
  }

  /**
   * Signature of the content to paint per key: resolved effective appearance
   * (looks + {{vars}} + dynamicValue) + size. Cheap (no canvas): the
   * diff is decided BEFORE rendering or writing to the HID.
   */
  private keyContentSig(dataToRender: any, env: Env, size: number): string {
    try {
      return `${size}|${resolvedSignature(resolveKeyDisplay(dataToRender ?? {}, env ?? getDaemonDisplayEnv()))}`;
    } catch {
      try {
        return `${size}|${JSON.stringify(dataToRender ?? null)}`;
      } catch {
        return `${size}|unhashable`;
      }
    }
  }

  /** Render with a signature cache (avoids re-rendering identical icons/backgrounds). */
  private async getCachedOrRender(sig: string, size: number, dataToRender: any, env: Env): Promise<Buffer> {
    const key = `${size}|${sig}`;
    const hit = this.keyImageCache.get(key);
    if (hit) {
      this.keyImageCacheHits += 1;
      return hit;
    }
    const buf = await this.generateButtonImage(dataToRender, size, env);
    if (this.keyImageCache.size >= StreamDeckDriver.KEY_IMAGE_CACHE_MAX) {
      const oldest = this.keyImageCache.keys().next();
      if (!oldest.done) this.keyImageCache.delete(oldest.value);
    }
    this.keyImageCache.set(key, buf);
    return buf;
  }

  private noteKeyGen(ms: number): void {
    this.keyGenCount += 1;
    this.keyGenMsTotal += ms;
    if (ms > StreamDeckDriver.GEN_SLOW_WARN_MS) {
      this.slowGenRenders += 1;
      console.warn(`⚠️ HW gen lenta: render tecla ${ms.toFixed(0)}ms (>${StreamDeckDriver.GEN_SLOW_WARN_MS}ms)`);
    }
  }

  private noteKeyWrite(ms: number): void {
    this.keyWriteCount += 1;
    this.keyWriteMsTotal += ms;
  }

  async testStreamDeck(): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, cannot run test');
      return;
    }

    // Page before the test (HW session; fallback to global if there is still no
    // session): the test paints flat colours over HID and MUST restore it when
    // finishing, whether it fails midway or not (try/finally).
    let restorePageId: string | null = null;
    try {
      restorePageId = this.getSessionView().pageId;
    } catch {
      restorePageId = null;
    }
    if (!restorePageId) {
      try {
        const { DatabaseService } = await import('../db');
        const raw = new DatabaseService().getSetting('current.page_id');
        restorePageId = raw && raw !== 'null' && raw !== '' ? raw : null;
      } catch {
        restorePageId = null;
      }
    }

    console.log('🧪 Running StreamDeck color test...');
    const keyCount = this.getKeyCount();
    const colors: Array<[number, number, number]> = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
    ];
    try {
      for (const [r, g, b] of colors) {
        for (let i = 0; i < keyCount; i++) {
          await this.setButtonColor(i, r, g, b);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 350));
      }
      console.log('✅ StreamDeck color test completed, restoring page...');
    } finally {
      // Restore the original page: the test's flat colours do not go through
      // `paintedKeySigs`, so without invalidating the diff the following repaint
      // would skip every key ("unchanged" signatures) and the deck would stay a
      // single colour. A full repaint is forced.
      try {
        this.paintedKeySigs.clear();
        this.paintedStripSigs.clear();
        this.lastStripPaintAt.clear();
        this.lastPaintedPageId = null;
        if (restorePageId) {
          await this.updateFromPage(restorePageId, { force: true });
        } else {
          console.warn('⚠️ StreamDeck test: sin página previa que restaurar');
        }
      } catch (error) {
        console.error('❌ Failed to restore StreamDeck after test:', error);
      }
    }
  }

  async setButtonColor(keyIndex: number, r: number, g: number, b: number): Promise<void> {
    if (!this.streamDeck) {
      console.log(`❌ StreamDeck not connected, cannot set color for button ${keyIndex}`);
      return;
    }

    console.log(`🎨 Setting button ${keyIndex} to color RGB(${r}, ${g}, ${b})`);
    
    try {
      // Try using fillKeyColor first (simpler method)
      console.log(`🔄 Trying fillKeyColor for button ${keyIndex}...`);
      const t0 = Bun.nanoseconds();
      try {
        await this.streamDeck.fillKeyColor(keyIndex, r, g, b);
      } catch (e) {
        this.noteHidFailure(e);
        throw e;
      }
      const ms = (Bun.nanoseconds() - t0) / 1e6;
      if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
        this.slowHidWrites += 1;
        console.warn(`⚠️ HID fillKeyColor lento: tecla ${keyIndex} ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
      }
      this.noteHidSuccess();
      console.log(`✅ fillKeyColor successful for button ${keyIndex}`);
    } catch (error) {
      console.error(`❌ fillKeyColor failed for button ${keyIndex}:`, error);
      
      // Fallback to fillKeyBuffer with a simple BMP image
      try {
        console.log(`🔄 Generating BMP image for button ${keyIndex}...`);
        const bmpBuffer = this.generateBMPImage(r, g, b);
        console.log(`📸 Generated BMP buffer, size: ${bmpBuffer.length} bytes`);
        
        console.log(`🔄 Calling fillKeyBuffer for button ${keyIndex}...`);
        const t1 = Bun.nanoseconds();
        try {
          await this.streamDeck.fillKeyBuffer(keyIndex, bmpBuffer);
        } catch (e) {
          this.noteHidFailure(e);
          throw e;
        }
        const ms1 = (Bun.nanoseconds() - t1) / 1e6;
        if (ms1 > StreamDeckDriver.HID_SLOW_WARN_MS) {
          this.slowHidWrites += 1;
          console.warn(`⚠️ HID fillKeyBuffer lento: tecla ${keyIndex} ${ms1.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
        }
        this.noteHidSuccess();
        console.log(`✅ fillKeyBuffer with BMP successful for button ${keyIndex}`);
      } catch (fallbackError) {
        console.error(`❌ fillKeyBuffer with BMP also failed for button ${keyIndex}:`, fallbackError);
      }
    }
  }

  async setButtonImage(keyIndex: number, imageBuffer: Buffer): Promise<void> {
    if (this.streamDeck) {
      // Native top-down RGB at key size (generateButtonImage).
      // NOTE: node-hid writes SYNCHRONOUSLY (it blocks Bun's event loop):
      // it is measured and warned if slow; the failure feeds the backoff.
      const t0 = Bun.nanoseconds();
      try {
        await this.streamDeck.fillKeyBuffer(keyIndex, imageBuffer, { format: 'rgb' });
      } catch (e) {
        this.noteHidFailure(e);
        throw e;
      }
      const ms = (Bun.nanoseconds() - t0) / 1e6;
      if (ms > StreamDeckDriver.HID_SLOW_WARN_MS) {
        this.slowHidWrites += 1;
        console.warn(`⚠️ HID fillKeyBuffer lento: tecla ${keyIndex} ${ms.toFixed(0)}ms (>${StreamDeckDriver.HID_SLOW_WARN_MS}ms, bloquea /health)`);
      }
      this.noteHidSuccess();
    }
  }

  async initializeButtons(): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, cannot initialize buttons');
      return;
    }

    console.log('🎛️ Initializing all StreamDeck buttons...');
    const keyCount = this.getKeyCount();

    try {
      // Set every key initially to red (test colour)
      for (let i = 0; i < keyCount; i++) {
        console.log(`🔄 Initializing button ${i} to RED...`);
        await this.setButtonColor(i, 255, 0, 0);
        console.log(`✅ Button ${i} initialized`);
      }
      console.log('🎛️ StreamDeck buttons initialized successfully');
    } catch (error) {
      console.error('❌ Error initializing StreamDeck buttons:', error);
    }
  }

  generateBMPImage(r: number, g: number, b: number): Buffer {
    const width = 72;
    const height = 72;
    
    // BMP header (simplified 24-bit BMP)
    const headerSize = 54;
    const imageSize = width * height * 3;
    const fileSize = headerSize + imageSize;
    
    const buffer = Buffer.alloc(fileSize);
    
    // BMP file header
    buffer.write('BM', 0); // Signature
    buffer.writeUInt32LE(fileSize, 2); // File size
    buffer.writeUInt32LE(0, 6); // Reserved
    buffer.writeUInt32LE(headerSize, 10); // Data offset
    
    // BMP info header
    buffer.writeUInt32LE(40, 14); // Header size
    buffer.writeInt32LE(width, 18); // Width
    buffer.writeInt32LE(height, 22); // Height
    buffer.writeUInt16LE(1, 26); // Planes
    buffer.writeUInt16LE(24, 28); // Bits per pixel
    buffer.writeUInt32LE(0, 30); // Compression
    buffer.writeUInt32LE(imageSize, 34); // Image size
    buffer.writeInt32LE(0, 38); // X pixels per meter
    buffer.writeInt32LE(0, 42); // Y pixels per meter
    buffer.writeUInt32LE(0, 46); // Colors used
    buffer.writeUInt32LE(0, 50); // Important colors
    
    // BMP pixel data (BGR format, bottom-up)
    let offset = headerSize;
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++) {
        buffer[offset++] = b; // Blue
        buffer[offset++] = g; // Green
        buffer[offset++] = r; // Red
      }
      // BMP rows must be padded to 4-byte boundaries
      // For 72 pixels * 3 bytes = 216 bytes per row
      // 216 % 4 = 0, so no padding needed
    }
    
    return buffer;
  }

  /**
   * Native key size (px) of the connected device, read from the
   * `pixelSize` of the first real LCD button (`modelInfo.controls` with
   * fallback to `CONTROLS`). Covers all models (Mini 80,
   * Classic/MK2 72, XL 96, Plus 120, + XL 112…); with no HW, fallback 72.
   *
   * + XL (112px): the HID doc asks to rotate 90° CCW, but verified in the
   * installed 7.9.0 code the library already transforms inside
   * `fillKeyBuffer` (plus-xl factory: `{rotate:true, yFlip:true}` →
   * `JpegButtonLcdImagePacker` → `transformImageBuffer` rotates when
   * packing the JPEG). BunDeck does NOT pre-rotate: it sends square top-down
   * RGB. Hardware verification is still pending.
   * Studio (144×112, not square) stays outside the current square pipeline
   * (`min(w,h)` does not square with the buffer the lib requires):
   * detection yes, painting pending rectangular support.
   */
  getIconSize(): number {
    try {
      const controls = this.getControlsList();
      if (controls) {
        for (const c of controls) {
          const w = Number(c?.pixelSize?.width);
          const h = Number(c?.pixelSize?.height);
          if (c?.type === 'button' && Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0) {
            return Math.min(w, h);
          }
        }
      }
    } catch { /* fallback 72 */ }
    return 72;
  }

  /**
   * Generates a key image replicating StageBoard (web): background
   * `backgroundColor` (+ `backgroundImage` in cover), center
   * (`dynamicValue` > `iconImage` > tinted Lucide icon > `emoji`),
   * `textTop` at top and `textBottom`/`label` at bottom (if `showTitle`).
   * Icon and text coexist (before, the icon was painted without text).
   *
   * `buttonData` may arrive raw (with `looks`/`{{vars}}`): it is resolved
   * with `resolveKeyDisplay`. The buffer is native-size top-down RGB.
   * Delegates to the pure function in `key-image.ts` (no connection state).
   */
  async generateButtonImage(buttonData: any, size?: number, env?: Env): Promise<Buffer> {
    const s = size && Number.isInteger(size) && size > 0 ? size : this.getIconSize();
    return generateButtonImagePure(buttonData, s, env);
  }


  // Resolve a dynamic value with metrics already fetched (one fetch per
  // repaint). Keeps the old signature by delegating to the cached version.
  private dynamicValueFromMetrics(button: any, metrics: any): string | null {
    try {
      const action = button.data?.actions?.find((a: any) => a.type?.includes('pc-vitals'));
      if (!action) return null;
      const { component = 'cpu', metric = 'usage' } = action.parameters || {};
      const type: string = action.type ?? '';
      if (!metrics) return null;
      // New dedicated actions (no component/metric): map to the endpoint.
      if (type.endsWith('cpu-temp')) {
        const v = metrics.cpu?.temperature;
        return v == null || isNaN(v) ? null : `${Math.round(v * 10) / 10}°C`;
      }
      if (type.endsWith('gpu-usage')) {
        const v = metrics.gpu?.usage;
        return v == null || isNaN(v) ? null : `${Math.round(v * 10) / 10}%`;
      }
      if (type.endsWith('gpu-temp')) {
        const v = metrics.gpu?.temperature;
        return v == null || isNaN(v) ? null : `${Math.round(v * 10) / 10}°C`;
      }
      if (type.endsWith('fan-speed')) {
        const v = metrics.fans?.[0]?.value;
        return v == null || isNaN(v) ? null : `${Math.round(v)} RPM`;
      }
      let value: number | null = null;
      let unit = '';
      if (component === 'cpu' && metric === 'usage') { value = metrics.cpu?.usage; unit = '%'; }
      else if (component === 'cpu' && metric === 'temperature') { value = metrics.cpu?.temperature; unit = '°C'; }
      else if (component === 'ram' && metric === 'usage') { value = metrics.ram?.usage; unit = '%'; }
      else if (component === 'gpu' && metric === 'usage') { value = metrics.gpu?.usage; unit = '%'; }
      else if (component === 'gpu' && metric === 'temperature') { value = metrics.gpu?.temperature; unit = '°C'; }
      if (value == null || isNaN(value)) return null;
      const rounded = Math.round(value * 10) / 10;
      return `${rounded}${unit}`;
    } catch {
      return null;
    }
  }

  private async fetchSystemMetricsOnce(hasDynamic: boolean): Promise<any | null> {
    if (!hasDynamic) return null;
    try {
      const { API_PORT } = await import('../config');
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      try {
        const res = await fetch(`http://localhost:${API_PORT}/api/v1/system/metrics`, { signal: ctrl.signal });
        if (!res.ok) return null;
        return await res.json();
      } finally {
        clearTimeout(t);
      }
    } catch {
      return null;
    }
  }

  // Resolve a dynamic value for buttons with pc-vitals or other dynamic plugins
  private async resolveDynamicValue(button: any): Promise<string | null> {
    try {
      const action = button.data?.actions?.find((a: any) => a.type?.includes('pc-vitals'));
      if (!action) return null;
      const metrics = await this.fetchSystemMetricsOnce(true);
      return this.dynamicValueFromMetrics(button, metrics);
    } catch {
      return null;
    }
  }

  private dynamicIntervals = new Map<number, ReturnType<typeof setInterval>>();
  private liveInterval: ReturnType<typeof setInterval> | null = null;
  private liveSigs = new Map<number, string>();
  private liveRaws = new Map<number, any>();

  // Deferred, coalesced repaint: button endpoints call this
  // instead of `await updateFromPage()` so as not to block the HTTP response.
  // Multiple consecutive changes (empty + move + edit) collapse into a single
  // repaint, and if one is already in flight another is queued when it ends.
  private pendingSchedule: { pageId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private updateInFlight = false;
  private queuedPageId: string | null = null;

  // ---- Anti-stall of the event loop (HID repaints) ----
  //
  // Measured diagnosis: `GET /health` (trivial handler) took 0.5–2.7 s in
  // bursts because the loop was busy in synchronous HID writes
  // (node-hid blocks Bun's thread) multiplied by repaint bursts
  // (every WS `hello` repainted the full page). The writes themselves
  // cannot be made async (the lib is synchronous), so the fix is:
  //  1. measure every write and warn if slow (>50 ms),
  //  2. do not hot-retry if the device fails (backoff + cooldown),
  //  3. do not repaint what is already painted (skip-if-same on the hello/assignment path),
  //  4. abort the repaint after 2 consecutive HID failures (not 15 timeouts).
  private static readonly HID_SLOW_WARN_MS = 50;
  private static readonly REPAINT_SLOW_WARN_MS = 500;
  /** A ONE-key render >50 ms is also warned (separate from the HID write). */
  private static readonly GEN_SLOW_WARN_MS = 50;
  /** Cache of rendered images by content signature (avoids re-render). */
  private static readonly KEY_IMAGE_CACHE_MAX = 64;
  private static readonly HID_COOLDOWN_BASE_MS = 2000;
  private static readonly HID_COOLDOWN_MAX_MS = 30000;
  private hidFailCount = 0;
  private hidCooldownUntil = 0;
  private cooldownRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Last page painted OK on THIS connection (null = not painted yet). */
  private lastPaintedPageId: string | null = null;
  /**
   * Per-key diff: signature of the content painted per position on THIS
   * connection. If the signature matches, render + HID write are skipped. A different
   * page change → it is cleared (full repaint). New connection →
   * it is cleared (the physical screen is unpainted).
   */
  private paintedKeySigs = new Map<number, string>();
  /** Rendered images by signature (size|sig → top-down RGB). */
  private keyImageCache = new Map<string, Buffer>();
  /**
   * Touch strip (item 233): painted signatures per segment (no change =
   * no HID write), last paint per segment (coalescing ~120 ms)
   * and pending timers per segment. Cost counters REUSE the key ones
   * (keyGen/keyWrite/slowHidWrites), with no new telemetry.
   */
  private paintedStripSigs = new Map<number, string>();
  private lastStripPaintAt = new Map<number, number>();
  private stripPaintTimers = new Map<number, ReturnType<typeof setTimeout>>();
  stripCoalesceMs = 120;
  private skippedSameStrip = 0;
  private stripVarStore: any = null;
  private stripVarUnsub: (() => void) | null = null;
  private repaintStarts: number[] = [];
  private totalRepaints = 0;
  private skippedSamePage = 0;
  private skippedCooldown = 0;
  private slowHidWrites = 0;
  /** Per-key diff + measured gen vs write (see summary). */
  private skippedSameKey = 0;
  private keyGenMsTotal = 0;
  private keyWriteMsTotal = 0;
  private keyGenCount = 0;
  private keyWriteCount = 0;
  private slowGenRenders = 0;
  private keyImageCacheHits = 0;

  /** Counters for diagnostics (check log, see summary). */
  getRepaintStats(): {
    totalRepaints: number;
    repaintsLastMinute: number;
    lastPaintedPageId: string | null;
    hidFailCount: number;
    coolingDown: boolean;
    skippedSamePage: number;
    skippedCooldown: number;
    slowHidWrites: number;
    skippedSameKey: number;
    keyGenMsTotal: number;
    keyWriteMsTotal: number;
    keyGenCount: number;
    keyWriteCount: number;
    slowGenRenders: number;
    keyImageCacheHits: number;
    keyImageCacheSize: number;
  } {
    const now = Date.now();
    this.repaintStarts = this.repaintStarts.filter((t) => now - t < 60_000);
    return {
      totalRepaints: this.totalRepaints,
      repaintsLastMinute: this.repaintStarts.length,
      lastPaintedPageId: this.lastPaintedPageId,
      hidFailCount: this.hidFailCount,
      coolingDown: now < this.hidCooldownUntil,
      skippedSamePage: this.skippedSamePage,
      skippedCooldown: this.skippedCooldown,
      slowHidWrites: this.slowHidWrites,
      skippedSameKey: this.skippedSameKey,
      keyGenMsTotal: this.keyGenMsTotal,
      keyWriteMsTotal: this.keyWriteMsTotal,
      keyGenCount: this.keyGenCount,
      keyWriteCount: this.keyWriteCount,
      slowGenRenders: this.slowGenRenders,
      keyImageCacheHits: this.keyImageCacheHits,
      keyImageCacheSize: this.keyImageCache.size,
    };
  }

  /** Tests only: resets painting/cooldown/counters without touching the session. */
  __resetHwPaintStateForTests(): void {
    this.clearPressFeedbackTimers();
    if (this.cooldownRetryTimer) {
      clearTimeout(this.cooldownRetryTimer);
      this.cooldownRetryTimer = null;
    }
    if (this.hwReconnectTimer) {
      clearTimeout(this.hwReconnectTimer);
      this.hwReconnectTimer = null;
    }
    this.hidFailCount = 0;
    this.hidCooldownUntil = 0;
    this.lastPaintedPageId = null;
    this.paintedKeySigs.clear();
    this.keyImageCache.clear();
    this.clearStripPaintTimers();
    this.paintedStripSigs.clear();
    this.lastStripPaintAt.clear();
    this.skippedSameStrip = 0;
    this.repaintStarts = [];
    this.totalRepaints = 0;
    this.skippedSamePage = 0;
    this.skippedCooldown = 0;
    this.slowHidWrites = 0;
    this.skippedSameKey = 0;
    this.keyGenMsTotal = 0;
    this.keyWriteMsTotal = 0;
    this.keyGenCount = 0;
    this.keyWriteCount = 0;
    this.slowGenRenders = 0;
    this.keyImageCacheHits = 0;
    this.updateInFlight = false;
    this.queuedPageId = null;
    if (this.pendingSchedule) {
      clearTimeout(this.pendingSchedule.timer);
      this.pendingSchedule = null;
    }
  }

  /** Is the error a dead HID device (`Cannot write to hid device`, …)? */
  private isHidDeadError(e: unknown): boolean {
    const m = e instanceof Error ? e.message : String(e);
    return /cannot write to hid device|hid device|hid\b.*(write|fail|error|disconnect)|device.*(disconnected|not connected|no such device|not open)/i.test(m);
  }

  private noteHidFailure(e: unknown): void {
    this.hidFailCount += 1;
    const backoff = Math.min(
      StreamDeckDriver.HID_COOLDOWN_MAX_MS,
      StreamDeckDriver.HID_COOLDOWN_BASE_MS * 2 ** Math.min(4, this.hidFailCount - 1),
    );
    this.hidCooldownUntil = Date.now() + backoff;
    const reason = e instanceof Error ? e.message : String(e);
    console.warn(`⚠️ HID write falló (${this.hidFailCount}x, cooldown ${backoff}ms): ${reason}`);
    this.scheduleCooldownRetry();
  }

  private noteHidSuccess(): void {
    if (this.hidFailCount !== 0) this.hidFailCount = 0;
  }

  /** Single retry on cooldown exit, with the last queued page. */
  private scheduleCooldownRetry(): void {
    if (this.cooldownRetryTimer) return;
    const wait = Math.max(0, this.hidCooldownUntil - Date.now());
    this.cooldownRetryTimer = setTimeout(() => {
      this.cooldownRetryTimer = null;
      const q = this.queuedPageId;
      this.queuedPageId = null;
      if (q && Date.now() >= this.hidCooldownUntil && this.streamDeck) {
        this.updateFromPage(q, { force: true }).catch((e) =>
          console.error('❌ Queued StreamDeck update failed:', e),
        );
      }
    }, wait);
    if (typeof (this.cooldownRetryTimer as unknown as { unref?: () => void }).unref === 'function') {
      (this.cooldownRetryTimer as unknown as { unref: () => void }).unref();
    }
  }

  scheduleUpdateFromPage(pageId: string, delayMs = 150): void {
    if (!pageId) return;
    if (this.pendingSchedule) clearTimeout(this.pendingSchedule.timer);
    this.pendingSchedule = {
      pageId,
      timer: setTimeout(() => {
        this.pendingSchedule = null;
        this.updateFromPage(pageId).catch((e) =>
          console.error('❌ Scheduled StreamDeck update failed:', e)
        );
      }, delayMs),
    };
  }

  /**
   * Repaint on EDIT (not on navigation): refreshes only if the HW already
   * shows that page (or has no session yet). It never changes the HW view:
   * editing another page in the editor must not move the physical deck.
   * Since it is only called when they match, the internal `updateFromPage`
   * does not hijack the session (it rewrites the same page).
   */
  scheduleRefreshIfVisible(pageId: string, delayMs = 150): void {
    if (!pageId) return;
    let cur: string | null = null;
    try {
      cur = this.getSessionView().pageId;
    } catch { cur = null; }
    if (cur && cur !== pageId) return;
    this.scheduleUpdateFromPage(pageId, delayMs);
  }

  private startDynamicPolling(buttons: any[], profileName = '', pageName = '') {
    // Clear previous intervals (metrics + looks/time).
    for (const [, iv] of this.dynamicIntervals.entries()) {
      clearInterval(iv);
    }
    this.dynamicIntervals.clear();
    if (this.liveInterval) {
      clearInterval(this.liveInterval);
      this.liveInterval = null;
    }
    this.liveSigs.clear();
    this.liveRaws.clear();

    const size = this.getIconSize();

    buttons.forEach((btn, idx) => {
      if (!btn || !btn.data?.actions?.some((a: any) => a.type?.includes('pc-vitals'))) return;
      const action = btn.data.actions.find((a: any) => a.type?.includes('pc-vitals'));
      const intervalMs = action?.parameters?.updateInterval || 1000;
      const pos = btn.position ?? idx;
      const raw = btn.data;
      const iv = setInterval(async () => {
        try {
          const env = getDaemonDisplayEnv(profileName, pageName);
          const dyn = await this.resolveDynamicValue(btn);
          const dataWithDyn = dyn ? { ...raw, dynamicValue: dyn } : { ...raw };
          const sig = resolvedSignature(resolveKeyDisplay(dataWithDyn, env));
          if (this.liveSigs.get(pos) === sig) return;
          this.liveSigs.set(pos, sig);
          const fullSig = this.keyContentSig(dataWithDyn, env, size);
          const tG0 = Bun.nanoseconds();
          const buf = await this.getCachedOrRender(fullSig, size, dataWithDyn, env);
          this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
          const tW0 = Bun.nanoseconds();
          await this.setButtonImage(pos, buf);
          this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
          this.paintedKeySigs.set(pos, fullSig);
        } catch {}
      }, Math.max(500, intervalMs));
      this.dynamicIntervals.set(pos, iv);
    });

    // Looks/time ({{hora}}, conds with vars…): re-resolve 1/s and repaint
    // only the keys whose effective appearance changed. No metrics here.
    const live = buttons.filter(
      (btn, idx) =>
        btn?.data && !btn.data.actions?.some((a: any) => a.type?.includes('pc-vitals')) &&
        displayNeedsLiveUpdate(btn.data),
    ).map((btn, _i) => ({ pos: btn.position ?? buttons.indexOf(btn), raw: btn.data }));
    if (!live.length) return;
    try {
      const env0 = getDaemonDisplayEnv(profileName, pageName);
      for (const e of live) {
        this.liveRaws.set(e.pos, e.raw);
        this.liveSigs.set(e.pos, resolvedSignature(resolveKeyDisplay(e.raw, env0)));
      }
    } catch { /* the first tick will set it */ }
    this.liveInterval = setInterval(() => {
      void (async () => {
        try {
          const env = getDaemonDisplayEnv(profileName, pageName);
          for (const [pos, raw] of this.liveRaws.entries()) {
            try {
              const sig = resolvedSignature(resolveKeyDisplay(raw, env));
              if (this.liveSigs.get(pos) === sig) continue;
              this.liveSigs.set(pos, sig);
              const fullSig = this.keyContentSig(raw, env, size);
              const tG0 = Bun.nanoseconds();
              const buf = await this.getCachedOrRender(fullSig, size, raw, env);
              this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
              const tW0 = Bun.nanoseconds();
              await this.setButtonImage(pos, buf);
              this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
              this.paintedKeySigs.set(pos, fullSig);
            } catch { /* best-effort per key */ }
          }
        } catch { /* best-effort */ }
      })();
    }, 1000);
  }

  canvasToRGBBuffer(canvas: any): Buffer {
    return canvasToRGBBufferPure(canvas);
  }

  async updateButtonStates(buttonStates: boolean[], pageId?: string): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, skipping button update');
      return;
    }

    // Legacy boolean path — redirect to updateFromPage to use real data and dynamic values
    console.log('🎛️ updateButtonStates (legacy boolean) recibido, delegando a updateFromPage con datos reales');
    try {
      const db = new DatabaseService();
      // The explicit page (if given) wins; otherwise the one saved in settings
      const rawPageId = pageId ?? db.getSetting('current.page_id');
      const currentPageId = rawPageId && rawPageId !== 'null' && rawPageId !== '' ? rawPageId : null;
      if (currentPageId && currentPageId !== 'null' && currentPageId !== '') {
        const page = db.getPage(currentPageId);
        if (page) {
          await this.updateFromPage(currentPageId);
          return;
        }
      }
      // Fallback: with no page, use the previous logic but with no "Button" hardcode
      console.log('⚠️ No hay página actual, usando fallback por posición');
      const fallbackCount = this.getKeyCount();
      const size = this.getIconSize();
      const env = getDaemonDisplayEnv();
      for (let i = 0; i < Math.min(buttonStates.length, fallbackCount); i++) {
        const hasContent = buttonStates[i];
        if (hasContent) {
          const db2 = new DatabaseService();
          const pageId = db2.getSetting('current.page_id');
          const btn = pageId ? db2.getButtonsByPage(pageId).find(b => b.position === i) : null;
          const data = btn?.data || { label: `Btn ${i + 1}`, backgroundColor: '#374151', textColor: '#f1f5f9' };
          const imageBuffer = await this.generateButtonImage(data, size, env);
          await this.setButtonImage(i, imageBuffer);
          console.log(`📝 Set button ${i} to TEXT (fallback)`);
        } else {
          // Empty key: default background like the web (no longer test-red).
          const imageBuffer = await this.generateButtonImage({ icon: '' }, size, env);
          await this.setButtonImage(i, imageBuffer);
          console.log(`⬛ Set button ${i} to default (empty)`);
        }
      }
    } catch (error) {
      console.error('❌ Error en updateButtonStates fallback:', error);
    }
  }

  async updateButtonsWithData(buttons: any[]): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, skipping button update');
      return;
    }
    // Resting with the screen off: do not repaint (it would power on the panel).
    // Waking up repaints the page on press (noteHwActivity).
    if (this.isScreenOff()) {
      console.log('💤 StreamDeck en reposo (pantalla apagada): repintado omitido');
      return;
    }

    console.log(`🎛️ Updating StreamDeck buttons with data for ${buttons.length} buttons`);
    const keyCount = this.getKeyCount();
    const size = this.getIconSize();
    // Repaint counter (anti-stall diagnostics: see getRepaintStats).
    const repaintT0 = Bun.nanoseconds();
    this.totalRepaints += 1;
    this.repaintStarts.push(Date.now());
    if (this.repaintStarts.length > 120) this.repaintStarts.splice(0, this.repaintStarts.length - 120);
    // Marks for the gen-vs-write breakdown of THIS repaint (visible in finally).
    const genT0 = this.keyGenMsTotal;
    const writeT0 = this.keyWriteMsTotal;

    try {
      // One metrics fetch per full repaint: before, there was a
      // fetch (PowerShell ~s) PER EACH dynamic key, sequentially, which
      // left the API hanging and the HW "eternal" when emptying/moving keys.
      const hasDynamic = buttons.some((b) => b?.data?.actions?.some((a: any) => a.type?.includes('pc-vitals')));
      const metrics = await this.fetchSystemMetricsOnce(hasDynamic);
      // Names for the env's perfil/pagina entries (best-effort).
      let profileName = '';
      let pageName = '';
      try {
        const dbn = new DatabaseService();
        const first = buttons.find((b) => b?.page_id);
        if (first?.page_id) {
          const pg = dbn.getPage(first.page_id);
          if (pg) {
            pageName = pg.name ?? '';
            const pf = pg.profile_id ? dbn.getProfile(pg.profile_id) : null;
            profileName = (pf as any)?.name ?? '';
          }
        }
      } catch { /* no names: the env is still valid */ }
      const env = getDaemonDisplayEnv(profileName, pageName);
      // If the device is dead, every HID write fails slowly: abort after
      // 2 consecutive failures instead of burning the 15-32 timeouts in series
      // (each one blocks the loop and delays /health).
      let consecHidFail = 0;
      let painted = 0;
      let skipped = 0;
      for (let i = 0; i < Math.min(buttons.length, keyCount); i++) {
        // Yield the event loop per button: rendering (canvas) + USB write
        // are heavy and otherwise the API/WS hang during the repaint.
        await new Promise<void>((r) => setImmediate(r));
        try {
          const wrote = await this.paintButtonAt(buttons[i], i, size, env, metrics);
          painted += wrote;
          skipped += wrote ? 0 : 1;
          consecHidFail = 0;
        } catch (e) {
          if (this.isHidDeadError(e)) {
            consecHidFail += 1;
            if (consecHidFail >= 2) {
              console.warn(`⚠️ HW repaint abortado en tecla ${i}: device HID no responde (backoff activo, /health se libera)`);
              // Handle probably dead (KVM): do not retry on it every
              // cooldown; ask the watchdog to reopen the HID.
              this.scheduleHwReconnect('hid-dead-write');
              break;
            }
            continue;
          }
          throw e;
        }
      }

      console.log(`✅ StreamDeck buttons updated with data successfully (${painted} writes, ${skipped} omitidas por diff)`);
    } catch (error) {
      console.error('❌ Error updating StreamDeck buttons with data:', error);
    } finally {
      const ms = (Bun.nanoseconds() - repaintT0) / 1e6;
      const genMs = this.keyGenMsTotal - genT0;
      const writeMs = this.keyWriteMsTotal - writeT0;
      if (ms > StreamDeckDriver.REPAINT_SLOW_WARN_MS) {
        const perMin = this.getRepaintStats().repaintsLastMinute;
        // Gen-vs-write breakdown: if the write dominates, it is the machine's USB limit
        // (synchronous node-hid, not fixable in software beyond the diff);
        // if the generation dominated, the image cache absorbs it.
        const dom = writeMs >= genMs
          ? 'domina WRITE (límite USB del equipo: node-hid síncrono; el diff ya minimiza writes)'
          : 'domina GEN (render canvas; la caché por firma la absorbe)';
        console.warn(`⚠️ HW repaint lento: ${ms.toFixed(0)}ms (>${StreamDeckDriver.REPAINT_SLOW_WARN_MS}ms, ${perMin}/min, bloquea /health) [gen ${genMs.toFixed(0)}ms / write ${writeMs.toFixed(0)}ms → ${dom}]`);
      }
    }
  }

  /**
   * Paints ONE key (diff + cached render + HID write). Computes the
   * content signature BEFORE rendering: if it matches the last painted one on
   * this connection, render and write are skipped. Returns 1 if it wrote to the HID,
   * 0 if skipped by diff. On HID failure it throws (no signature recorded).
   */
  private async paintButtonAt(button: any, i: number, size: number, env: any, metrics: any): Promise<number> {
    // Resolve what is going to be painted (including dynamic value) for the signature.
    let dataToRender: any = null;
    let hasContent = false;
    if (button && button.data) {
      // Check if button has content
      hasContent = !!(
        button.data.label?.trim() ||
        button.data.textTop?.trim() ||
        button.data.textBottom?.trim() ||
        button.data.emoji?.trim() ||
        button.data.icon ||
        button.data.iconImage ||
        button.data.backgroundImage ||
        (button.data.actions && button.data.actions.length > 0)
      );

      if (hasContent) {
        // If dynamic (pc-vitals), use the metrics already fetched
        dataToRender = button.data;
        if (button.data.actions?.some((a: any) => a.type?.includes('pc-vitals'))) {
          try {
            const dyn = this.dynamicValueFromMetrics(button, metrics);
            if (dyn) dataToRender = { ...button.data, dynamicValue: dyn };
          } catch {}
        }
      } else {
        // Empty key: default background like the web (no longer test-red).
        dataToRender = { icon: '' };
      }
    } else {
      // Empty key: default background like the web (no longer test-red).
      dataToRender = { icon: '' };
    }

    // Per-key diff: no changes → no render or HID write.
    const sig = this.keyContentSig(dataToRender, env, size);
    if (this.paintedKeySigs.get(i) === sig) {
      this.skippedSameKey += 1;
      return 0;
    }

    // Generation (with signature cache) measured separately from the HID write.
    const tG0 = Bun.nanoseconds();
    const imageBuffer = await this.getCachedOrRender(sig, size, dataToRender, env);
    this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);

    const tW0 = Bun.nanoseconds();
    try {
      await this.setButtonImage(i, imageBuffer);
    } finally {
      // The write is measured even if it fails (the dead-HID abort is decided by
      // the caller with isHidDeadError; no signature is recorded here).
      this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
    }
    this.paintedKeySigs.set(i, sig);

    if (hasContent) {
      const effLog = (() => { try { return resolveKeyDisplay(dataToRender, env); } catch { return null; } })();
      console.log(`📝 Set button ${i} to "${effLog?.dynamicValue || effLog?.label || effLog?.emoji || effLog?.icon || 'BTN'}"`);
    } else {
      console.log(`⬛ Set button ${i} to default (empty)`);
    }
    return 1;
  }

  async updateFromPage(pageId: string, opts?: { force?: boolean }): Promise<void> {
    if (!this.streamDeck) {
      console.log('❌ StreamDeck not connected, skipping page update');
      return;
    }

    // The repainted page becomes the hardware session's own view.
    try {
      const dbSession = new DatabaseService();
      const page = dbSession.getPage(pageId);
      if (page) {
        this.sessionPageId = pageId;
        this.sessionProfileId = page.profile_id;
        dbSession.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: page.profile_id,
          page_id: pageId,
        });
      }
    } catch { /* best-effort */ }

    // Resting with the screen off: keep the session but do not paint
    // (on waking, the current page is repainted).
    if (this.isScreenOff()) {
      console.log('💤 StreamDeck en reposo (pantalla apagada): repintado omitido');
      return;
    }

    // HID cooldown: if the device does not respond, do not burn another full
    // repaint hot (every write blocks the loop and delays /health).
    // The page stays queued and the single retry repaints it on exit.
    if (!opts?.force && Date.now() < this.hidCooldownUntil) {
      this.skippedCooldown += 1;
      this.queuedPageId = pageId;
      this.scheduleCooldownRetry();
      return;
    }

    // Coalesce concurrent repaints: if one is already in flight (e.g. an
    // emptying followed by a reorder), queue the latest pageId and return.
    // Avoids N overlapping full repaints that used to keep the HW busy forever.
    // (If one is already queued for the SAME page it is not duplicated: it collapses.)
    if (this.updateInFlight) {
      this.queuedPageId = pageId;
      console.log(`⏳ StreamDeck update in flight, queued page: ${pageId}`);
      return;
    }
    this.updateInFlight = true;

    try {
      // Per-key diff: different page → full repaint (the signatures are cleared;
      // painting only the delta against the previous page does not pay off).
      // Same page → only keys whose signature changed are written.
      if (pageId !== this.lastPaintedPageId) {
        this.paintedKeySigs.clear();
        // Strip: page change = repaint EVERY segment.
        this.paintedStripSigs.clear();
        this.lastStripPaintAt.clear();
        this.clearStripPaintTimers();
      }
      console.log(`📄 Updating StreamDeck from page: ${pageId}`);

      const db = new DatabaseService();
      const buttons = db.getButtonsByPage(pageId);

      console.log(`📊 Found ${buttons.length} buttons in page ${pageId}`);

      // Create array of buttons in position order
      const buttonsByPosition: any[] = [];
      const maxButtons = this.getKeyCount(); // real keys of the model (6/15/32…)

      for (let i = 0; i < maxButtons; i++) {
        const button = buttons.find(b => b.position === i);
        buttonsByPosition.push(button || null);
        
        if (button && button.data) {
          const hasContent = !!(
            button.data.label?.trim() ||
            button.data.textTop?.trim() ||
            button.data.textBottom?.trim() ||
            button.data.emoji?.trim() ||
            button.data.icon ||
            button.data.iconImage ||
            button.data.backgroundImage ||
            (button.data.actions && button.data.actions.length > 0)
          );

          console.log(`Button ${i}: exists=${!!button}, hasContent=${hasContent}`, {
            label: button.data.label,
            textTop: button.data.textTop,
            textBottom: button.data.textBottom,
            emoji: button.data.emoji,
            icon: button.data.icon,
            actionsCount: button.data.actions?.length || 0
          });
        } else {
          console.log(`Button ${i}: no button data`);
        }
      }

      console.log('🎛️ Updating buttons with full data');
      await this.updateButtonsWithData(buttonsByPosition);
      // Touch strip (item 233): per-segment repaint of the current page
      // (per-segment signature; on page change, every segment).
      // Best-effort and separate: a failure here never crashes the keys.
      try {
        await this.paintAllStripSegments({ pageId });
      } catch (stripErr) {
        console.warn('⚠️ Repintado de tira omitido:', stripErr instanceof Error ? stripErr.message : stripErr);
      }
      // Only counts as "painted" if no write rearmed the cooldown
      // during the repaint: if the device failed halfway, the next trigger
      // (hello/edit) must retry, not count as painted.
      if (Date.now() >= this.hidCooldownUntil) {
        this.lastPaintedPageId = pageId;
      }
      // Live polling: pc-vitals + looks/time (1 s, changes only).
      try {
        const pg = db.getPage(pageId);
        const pf = pg?.profile_id ? db.getProfile(pg.profile_id) : null;
        this.startDynamicPolling(buttonsByPosition, (pf as any)?.name ?? '', pg?.name ?? '');
      } catch {
        this.startDynamicPolling(buttonsByPosition);
      }

    } catch (error) {
      console.error('❌ Error updating StreamDeck from page:', error);
    } finally {
      this.updateInFlight = false;
      // If another change arrived during the repaint, repaint once more with
      // the latest page instead of having overlapped it. If the repaint
      // died from a dead HID and nothing is queued, re-queue our own
      // page for the cooldown's single retry (not hot).
      let queued = this.queuedPageId;
      this.queuedPageId = null;
      if (!queued && Date.now() < this.hidCooldownUntil) {
        queued = pageId;
      }
      if (queued) {
        if (Date.now() < this.hidCooldownUntil) {
          this.queuedPageId = queued;
          this.scheduleCooldownRetry();
        } else {
          this.updateFromPage(queued).catch((e) =>
            console.error('❌ Queued StreamDeck update failed:', e)
          );
        }
      }
    }
  }

  async updateButtons(buttonStates: boolean[], pageId?: string): Promise<void> {
    console.log('🎛️ Updating StreamDeck buttons with states:', buttonStates);
    await this.updateButtonStates(buttonStates, pageId);
  }

  /**
   * Immediate press feedback on the physical HW (Stream Deck only: on
   * mobile/remote the web spinner already does this job).
   *
   * On press, the key shows Lucide's `check-check` icon on a
   * #2B5A3A background (icon in #86CBA5) for PRESS_FEEDBACK_MS; on expiry,
   * the current page is repainted and the key returns to its scheduled
   * conditional appearance (resolved with the variables already updated by the flow).
   * Best-effort: it never breaks execution or the normal repaint.
   */
  static readonly PRESS_FEEDBACK_MS = 1000;
  static readonly PRESS_FEEDBACK_BG = '#2B5A3A';
  static readonly PRESS_FEEDBACK_FG = '#86CBA5';
  static readonly PRESS_FEEDBACK_ICON = 'CheckCheck';

  /** Pending feedback restores, one per key (re-press = extends). */
  private pressFeedbackTimers = new Map<number, ReturnType<typeof setTimeout>>();

  /**
   * Paints the feedback and schedules its restore. If the key already shows it
   * (fast re-press), the HID is not rewritten: only the window is extended
   * so it stays visible and then restores exactly once.
   */
  private async triggerPressFeedback(keyIndex: number): Promise<void> {
    if (!this.streamDeck) return;
    if (!Number.isInteger(keyIndex) || keyIndex < 0) return;
    if (Date.now() < this.hidCooldownUntil) return;
    if (this.pressFeedbackTimers.has(keyIndex)) {
      this.schedulePressFeedbackRestore(keyIndex);
      return;
    }
    await this.paintPressFeedback(keyIndex);
    this.schedulePressFeedbackRestore(keyIndex);
  }

  /** Render + HID write of the feedback state (no texts or dynamics). */
  private async paintPressFeedback(keyIndex: number): Promise<void> {
    if (!this.streamDeck) return;
    if (this.isScreenOff()) return;
    try {
      const size = this.getIconSize();
      const env = getDaemonDisplayEnv();
      const feedbackData = {
        icon: StreamDeckDriver.PRESS_FEEDBACK_ICON,
        backgroundColor: StreamDeckDriver.PRESS_FEEDBACK_BG,
        textColor: StreamDeckDriver.PRESS_FEEDBACK_FG,
        label: '',
        textTop: '',
        textBottom: '',
        emoji: '',
        iconImage: '',
        backgroundImage: '',
        showTitle: false,
        dynamicValue: '',
        badge: '',
      };
      const sig = this.keyContentSig(feedbackData, env, size);
      const tG0 = Bun.nanoseconds();
      const buf = await this.getCachedOrRender(sig, size, feedbackData, env);
      this.noteKeyGen((Bun.nanoseconds() - tG0) / 1e6);
      const tW0 = Bun.nanoseconds();
      try {
        await this.setButtonImage(keyIndex, buf);
      } finally {
        this.noteKeyWrite((Bun.nanoseconds() - tW0) / 1e6);
      }
      this.paintedKeySigs.set(keyIndex, sig);
    } catch {
      // With no feedback there is no error: the flow continues and the normal
      // repaint restores the key anyway.
    }
  }

  /**
   * Schedules (or reschedules) restoring the conditional appearance after the
   * feedback. Invalidates the key's signature so the repaint rewrites it
   * even though the page did not change, and repaints the current page
   * at that moment (not the press one: a navigation action
   * may have changed it meanwhile).
   */
  private schedulePressFeedbackRestore(
    keyIndex: number,
    delayMs: number = StreamDeckDriver.PRESS_FEEDBACK_MS,
  ): void {
    const prev = this.pressFeedbackTimers.get(keyIndex);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.pressFeedbackTimers.delete(keyIndex);
      try {
        this.paintedKeySigs.delete(keyIndex);
        let cur: string | null = null;
        try {
          cur = this.getSessionView().pageId;
        } catch { cur = null; }
        if (cur) this.scheduleRefreshIfVisible(cur, 0);
      } catch { /* best-effort */ }
    }, Math.max(0, delayMs));
    try {
      (t as unknown as { unref?: () => void }).unref?.();
    } catch { /* noop */ }
    this.pressFeedbackTimers.set(keyIndex, t);
  }

  /** Clears pending restores (disconnection/test reset). */
  private clearPressFeedbackTimers(): void {
    for (const [, t] of this.pressFeedbackTimers) {
      try { clearTimeout(t); } catch { /* noop */ }
    }
    this.pressFeedbackTimers.clear();
  }

  async handleButtonPress(keyIndex: number, pressType: PressType = 'short'): Promise<void> {
    try {
      console.log(`🎛️ StreamDeck button ${keyIndex} pressed (${pressType}) - executing flow`);

      const target = this.resolvePressTarget(keyIndex);
      if (!target) return;
      const { button } = target;

      // With no executable content for this pressType nothing is done
      // (e.g. a key with no `long` rules on a long press).
      if (!buttonHasTrigger(button.data, pressType)) {
        console.log(`⚠️ Button at position ${keyIndex} has no flow content for pressType ${pressType}`);
        return;
      }

      this.notifyResolvedPress({ control: 'button', index: keyIndex, pressType });
      console.log(`🔘 Executing flow for button at position ${keyIndex} (pressType=${pressType})`);
      // The programmatic path (no prior `down`) also gives feedback; on the physical
      // path the `down` already painted it and here only the window is extended.
      void this.triggerPressFeedback(keyIndex);
      await this.postPress(target, pressType);

      console.log(`✅ Finished executing flow for StreamDeck button ${keyIndex}`);
    } catch (error) {
      console.error(`❌ Error handling StreamDeck button press ${keyIndex}:`, error);
    }
  }

  /**
   * Resolves profile/page/button of the hardware's OWN session
   * (device_sessions), with the same fallbacks as before (global → first
   * profile/page). Returns null if there is nothing executable.
   */
  private resolvePressTarget(keyIndex: number): { button: any; page: any; profile: any } | null {
    const db = new DatabaseService();
    const view = this.getSessionView();

    let currentProfile = view.profileId ? db.getProfile(view.profileId) : null;
    if (!currentProfile) {
      const globalProfileId = db.getSetting('current.profile_id');
      const valid = (v: string | null) => (v && v !== 'null' && v !== '' ? v : null);
      let fallbackId = valid(globalProfileId);
      if (fallbackId && !db.getProfile(fallbackId)) fallbackId = null;
      if (!fallbackId) {
        const allProfiles = db.getProfiles();
        fallbackId = allProfiles.length > 0 ? allProfiles[0].id : null;
      }
      if (fallbackId) {
        this.sessionProfileId = fallbackId;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: fallbackId,
          page_id: this.sessionPageId,
        });
        currentProfile = db.getProfile(fallbackId);
      }
    }

    if (!currentProfile) {
      console.log('❌ No current profile found for StreamDeck button press');
      return null;
    }

    const allPages = db.getPagesByProfile(currentProfile.id);
    let validCurrentPage = view.pageId ? db.getPage(view.pageId) : null;
    if (!validCurrentPage || validCurrentPage.profile_id !== currentProfile.id) {
      const nonFolderPages = allPages.filter(p => p.is_folder === 0);
      const fallbackPage = nonFolderPages.length > 0 ? nonFolderPages[0] : (allPages.length > 0 ? allPages[0] : null);
      if (fallbackPage) {
        this.sessionPageId = fallbackPage.id;
        db.upsertDeviceSession({
          device_id: this.deviceId,
          name: this.sessionName,
          kind: this.sessionKind,
          profile_id: currentProfile.id,
          page_id: fallbackPage.id,
        });
        validCurrentPage = fallbackPage;
      }
    }

    if (!validCurrentPage) {
      console.log('❌ No current page found for StreamDeck button press');
      return null;
    }

    const button = db.getButtonsByPage(validCurrentPage.id).find(b => b.position === keyIndex);
    if (!button) {
      console.log(`❌ No button found at position ${keyIndex}`);
      return null;
    }
    return { button, page: validCurrentPage, profile: currentProfile };
  }

  /**
   * Canonical execution: a single POST to /api/v1/buttons/press that runs the
   * flow (actions + pressType rules) in the daemon. If the endpoint does not yet
   * exist (old daemon), it falls back to the legacy per-action loop.
   */
  private async postPress(target: { button: any; page: any; profile: any }, pressType: PressType): Promise<void> {
    const { button, page, profile } = target;
    const keyIndex = button.position;
    try {
      const { API_PORT } = await import('../config');
      const response = await fetch(`http://localhost:${API_PORT}/api/v1/buttons/press`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          buttonId: button.id,
          pressType,
          context: {
            buttonId: button.id,
            pageId: page.id,
            profileId: profile.id,
            position: keyIndex,
            source: this.pressSource,
            deviceId: this.deviceId
          }
        })
      });

      if (response.ok) {
        const result = await response.json().catch(() => ({}));
        console.log(`✅ Flow executed for StreamDeck button ${keyIndex} (${pressType})`, result?.empty ? '(empty)' : '');
        return;
      }
      const text = await response.text().catch(() => '');
      if (response.status !== 404 || !/API endpoint not found/.test(text)) {
        console.error(`❌ Flow press failed: ${response.status} ${text}`);
        return;
      }
      console.log('⚠️ /buttons/press no disponible, usando ejecución legacy por acción');
    } catch (error) {
      console.error(`❌ Error posting flow press:`, error);
      return;
    }
    await this.legacyExecuteActions(target);
  }

  /** Compat: runs `data.actions` in order (no rules) via /actions/execute. */
  private async legacyExecuteActions(target: { button: any; page: any; profile: any }): Promise<void> {
    const { button, page, profile } = target;
    const keyIndex = button.position;
    for (const action of button.data.actions ?? []) {
      try {
        console.log(`▶️ Executing action: ${action.type}`);

        const { API_PORT } = await import('../config');
        const response = await fetch(`http://localhost:${API_PORT}/api/v1/actions/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            action,
            context: {
              buttonId: button.id,
              pageId: page.id,
              profileId: profile.id,
              position: keyIndex,
              source: this.pressSource,
              deviceId: this.deviceId
            }
          })
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`❌ Failed to execute action ${action.type}: ${response.status} ${errorText}`);
        } else {
          const result = await response.json();
          console.log(`✅ Action executed successfully: ${action.type}`, result);
        }
      } catch (error) {
        console.error(`❌ Error executing action ${action.type}:`, error);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Multi-deck registry (item 234)
//
// Each connection is a full `StreamDeckDriver` instance (handle,
// HW session, PressTrackers, painting signatures, HID cooldowns and idle/display
// of its own: no session state remains in module globals except the
// native-library loading cache, which is stateless with respect to
// sessions). The `streamDeckDriver` singleton remains the primary physical
// connection (`streamdeck-local`) for full compat with single-deck
// behaviour; the registry resolves deviceId/path → instance for
// per-device navigation, assignments and painting.
// ---------------------------------------------------------------------------

/** Live connections by HW session deviceId (primary always present). */
const deckConnections = new Map<string, StreamDeckDriver>();

export function registerDeckConnection(driver: StreamDeckDriver): void {
  deckConnections.set(driver.getDeviceId(), driver);
}

export function unregisterDeckConnection(driver: StreamDeckDriver): void {
  const id = driver.getDeviceId();
  if (deckConnections.get(id) === driver) deckConnections.delete(id);
}

/** Every registered connection (primary included, connected or not). */
export function listDeckConnections(): StreamDeckDriver[] {
  return [...deckConnections.values()];
}

/** Connection by EXACT session deviceId (e.g. 'virtual-plus-1'). */
export function getDeckConnection(deviceId: string): StreamDeckDriver | null {
  return deckConnections.get(String(deviceId ?? '')) ?? null;
}

/**
 * Connection serving a deviceId/path: first by exact deviceId;
 * otherwise by connected USB path (a logical HW row may reference the
 * deck by its `hw_path`). Null if no registered connection matches.
 */
export function getDeckDriverForDevice(deviceIdOrPath: string): StreamDeckDriver | null {
  const key = String(deviceIdOrPath ?? '');
  if (!key) return null;
  const byId = deckConnections.get(key);
  if (byId) return byId;
  for (const drv of deckConnections.values()) {
    try {
      if (drv.getConnectedDevice?.() === key) return drv;
    } catch { /* noop */ }
  }
  return null;
}

/** Is there already a connection serving this USB path? */
export function findDeckConnectionByPath(path: string): StreamDeckDriver | null {
  if (!path) return null;
  for (const drv of deckConnections.values()) {
    try {
      if (drv.deckKind === 'physical' && drv.getConnectedDevice?.() === path) return drv;
    } catch { /* noop */ }
  }
  return null;
}

/** Stable deviceId for a secondary physical connection from its path. */
export function secondaryDeckDeviceId(usbPath: string): string {
  let h = 5381;
  const s = String(usbPath ?? '');
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `streamdeck-${h.toString(36)}`;
}

/**
 * Connects the physical deck of `usbPath` on ITS connection: the existing one if the
 * path is already open; the primary if free; or a new secondary
 * instance (deviceId derived from the path) if the primary already serves
 * another deck. It never closes another connection to open this one (multi-deck).
 * Returns the connection or null if it could not be opened.
 */
export async function connectDeckAtPath(usbPath: string): Promise<StreamDeckDriver | null> {
  const existing = findDeckConnectionByPath(usbPath);
  if (existing) return existing;
  if (!streamDeckDriver.isConnected()) {
    const ok = await streamDeckDriver.connect(usbPath);
    return ok ? streamDeckDriver : null;
  }
  const drv = new StreamDeckDriver({ deviceId: secondaryDeckDeviceId(usbPath), kind: 'physical' });
  registerDeckConnection(drv);
  try {
    const ok = await drv.connect(usbPath);
    if (!ok) {
      unregisterDeckConnection(drv);
      return null;
    }
    return drv;
  } catch {
    unregisterDeckConnection(drv);
    return null;
  }
}

/**
 * Syncs physical connections with USB enumeration: opens one connection
 * per enumerated path not yet served (primary first). Best-effort
 * per path: a failure opening one deck does not crash the others. Meant for the
 * boot watchdog (two real USBs: verified by tests with mocks;
 * simultaneous real hardware pending physical verification).
 */
export async function syncAdditionalPhysicalDecks(): Promise<StreamDeckDriver[]> {
  const opened: StreamDeckDriver[] = [];
  try {
    const devices = await streamDeckDriver.listDevices();
    for (const dev of devices ?? []) {
      const p = String((dev as any)?.path ?? '');
      if (!p || findDeckConnectionByPath(p)) continue;
      const drv = await connectDeckAtPath(p).catch(() => null);
      if (drv) opened.push(drv);
    }
  } catch { /* best-effort */ }
  return opened;
}

// Singleton instance — primary physical connection (historical compat).
export const streamDeckDriver = new StreamDeckDriver();
registerDeckConnection(streamDeckDriver);