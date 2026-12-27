import { initDatabase } from './db';
import { WebSocketManager } from './ws';
import { PluginLoader } from './plugin-loader';
import { ActionRunner } from './action-runner';
import { windowWatcher } from './window-watcher';
import { DatabaseService } from './db';
import { streamDeckDriver, syncAdditionalPhysicalDecks } from './hw-driver/streamdeck-driver';
import { virtualDeckManager } from './hw-driver/virtual-deck-manager';
import { API_PORT as PORT, WS_PORT, FRONTEND_PORT, DEV_MODE, BIND_HOST, effectiveBindHost } from './config';
import { buildCorsHeaders, isPreflight, preflightResponse } from './http/cors';
import { evaluateLanAccess, lanDeniedResponse, withLanCookie, getPeerIp } from './http/lan-guard';
import { createDaemonFetch } from './http/handler';
import {
  getContentType,
  findWebDistFile,
  findWebDistIndex,
  resolveWebDistIndexCandidates,
  webDistCacheHeaders,
} from './http/static';
import { stopServers, requestShutdown, abortStartup, installSignalHandlers } from './lifecycle';

import fs from 'fs';

/**
 * Should the daemon open the browser on its own at startup?
 * No when the launcher manages it (BUNDECK_MANAGED=1, the panel is opened by the
 * user from "Panel web") nor during an apply (BUNDECK_NO_AUTO_OPEN=1,
 * set by the launcher when spawning: one tab per update was the symptom
 * of "the front end stays up"/getting duplicated).
 */
export function shouldAutoOpenBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (DEV_MODE) return false;
  const managed = env.BUNDECK_MANAGED === '1';
  const noAutoOpen = env.BUNDECK_NO_AUTO_OPEN === '1';
  return !managed && !noAutoOpen;
}

/**
 * StreamDeck autostart retry backoff (testable without timers).
 *
 * USB/HID may not be ready when the launcher starts the daemon
 * (Elgato open exclusively, hub not yet enumerated): a single attempt left
 * the deck disconnected forever. Sequence: immediate attempt after the
 * boot-delay, then 5s, 15s, 30s and every 60s indefinitely until connected.
 * `BUNDECK_HW_RETRY_DELAY_MS` (>=1000) fixes a single interval (tests/lab).
 *
 * NOTE KVM: once connected the loop does NOT stop (see `hwWatchMs`): each
 * `attemptStreamDeckConnect` with HW connected checks USB presence and
 * reopens the handle if the KVM moved it, instead of trusting the deck.
 */
export function hwRetryDelayMsForAttempt(
  attempt: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const override = Number(env.BUNDECK_HW_RETRY_DELAY_MS);
  if (Number.isFinite(override) && override >= 1000) return Math.floor(override);
  if (attempt <= 1) return 0;
  if (attempt === 2) return 5_000;
  if (attempt === 3) return 15_000;
  if (attempt === 4) return 30_000;
  return 60_000;
}

/**
 * Connected-HW watchdog interval (testable without timers).
 * Every X ms it checks that the USB path is still listed; if the KVM moved the
 * deck it reopens it and repaints on its own. `BUNDECK_HW_WATCH_MS` (>=2000) adjusts it.
 */
export function hwWatchMs(env: NodeJS.ProcessEnv = process.env): number {
  const override = Number(env.BUNDECK_HW_WATCH_MS);
  if (Number.isFinite(override) && override >= 2000) return Math.floor(override);
  return 10_000;
}

/**
 * Initial delay only for autostart/minimized (`BUNDECK_BOOT_DELAY_SECS`,
 * cap 120s). On manual start it is 0: attempt 1 is immediate.
 */
export function hwBootDelayMs(env: NodeJS.ProcessEnv = process.env): number {
  const secs = Number(env.BUNDECK_BOOT_DELAY_SECS ?? 0);
  if (!Number.isFinite(secs) || secs <= 0) return 0;
  return Math.min(Math.floor(secs * 1000), 120_000);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

class BunDeckDaemon {
  private httpServer?: any;
  private frontendServer?: any;
  private wsManager?: WebSocketManager;
  private pluginLoader?: PluginLoader;
  private actionRunner?: ActionRunner;

  constructor() {}

  private serversSnapshot() {
    return {
      httpServer: this.httpServer,
      frontendServer: this.frontendServer,
      wsManager: this.wsManager,
    };
  }

  private async initializeServices() {
    try {
      // Initialize database
      await initDatabase();
      console.log('✓ Database initialized');

      // Effective bind: an explicit env wins; otherwise the persistent setting
      // `network.lan_enabled` (Ajustes → Acceso remoto). Loopback by default
      // so as not to trigger the Windows firewall unnecessarily.
      // Computed here (after initDatabase) and used for WS + API + frontend.
      let bindHost = BIND_HOST;
      try {
        const dbForBind = new DatabaseService();
        bindHost = effectiveBindHost((k) => dbForBind.getSetting(k));
      } catch { bindHost = BIND_HOST; }
      (this as any).bindHost = bindHost;
      if (process.env.BUNDECK_LOG_BIND === '1' || DEV_MODE) {
        console.log(`[config] effective BIND_HOST=${bindHost}`);
      }

      // Create the initial profile if none exists
      await this.initializeDefaultProfile();

      // Initialize systems
      this.pluginLoader = new PluginLoader();
      this.actionRunner = new ActionRunner(this.pluginLoader);

      // Load plugins
      await this.pluginLoader.loadAllPlugins();

      // StreamDeck in the background: connect the HW (HID + initial repaint)
      // may take seconds and must not delay the API/WS from listening.
      void this.initializeStreamDeck();

      // Configure WebSocket (with the effective bind: loopback unless LAN opt-in)
      this.wsManager = new WebSocketManager(WS_PORT, (this as any).bindHost ?? BIND_HOST);
      // Expose the manager for best-effort broadcast (e.g. db.addLog → 'log.created').
      (globalThis as any).__bundeckWs = this.wsManager;
      // Propagate external plugin events (api.emitEvent) over WS
      this.pluginLoader.setWebSocketManager(this.wsManager);

      // Periodic check for external plugin updates (opt-in via settings:
      // plugins.updateCheckEnabled=1 by default, plugins.autoUpdate=0).
      // Only notifies over WS (`plugin.update-available` / `plugin.updates-checked`);
      // auto-update only runs if plugins.autoUpdate=1.
      try {
        const { startPluginUpdateChecker, isUpdateCheckEnabled, updateCheckIntervalMs } = await import('./plugin-updates');
        const dbForUpdates = new DatabaseService();
        if (isUpdateCheckEnabled(dbForUpdates)) {
          startPluginUpdateChecker({
            db: dbForUpdates,
            broadcaster: this.wsManager as any,
            pluginLoader: this.pluginLoader as any,
            intervalMs: updateCheckIntervalMs(dbForUpdates),
            runNow: false,
          });
          console.log('✓ Plugin update checker scheduled');
        }
      } catch (e) {
        console.warn('⚠️ Plugin update checker failed to start (sigue sin auto-check):', e);
      }

      // Remote module E2E (relay client + pairing + allowlist). By default it
      // uses the public relay; the sentinel `remote.relay.url` =
      // 'off'/'none'/'disabled' leaves it in 'disabled' (pairing
      // local/QR and the policy continue over REST). `null`/absent (getSetting
      // coerces '' to null) = public relay by default.
      try {
        const { initRemote } = await import('./remote/index');
        const dbForRemote = new DatabaseService();
        (globalThis as any).__bundeckRemote = initRemote({
          db: dbForRemote,
          wsManager: this.wsManager,
          actionRunner: this.actionRunner,
        });
        // The tunnel serves the SAME response as the local Bun.serve
        // (http/handler.ts): it is injected here because it needs the services
        // already initialized (ws/plugin/actionRunner/windowWatcher).
        try {
          (globalThis as any).__bundeckRemote?.tunnel?.setHttpHandler?.(
            createDaemonFetch({
              wsManager: this.wsManager!,
              pluginLoader: this.pluginLoader!,
              actionRunner: this.actionRunner!,
              windowWatcher: windowWatcher,
              onShutdown: () => this.requestShutdown(),
            }),
          );
        } catch { /* best-effort: the tunnel replies 503 without a handler */ }
        console.log('✓ Remote E2E module initialized');
      } catch (e) {
        console.error('⚠️ Remote E2E module failed to init (sigue sin relay):', e);
      }

      // Initialize auto-profile switching if there is saved configuration
      await this.initializeAutoProfileSwitching();

      // Daemon variables service + persistent event bus:
      // the store uses the real DB, the FlowEngine executes flows from the
      // ActionRunner on events, and WS bridges the bus to topics.
      try {
        const { VariableStore, setVariableStore } = await import('./variables/store');
        const { getFlowEngine } = await import('./automation/flows');
        const { getEventBus } = await import('./events/bus');
        const dbForVars = new DatabaseService();
        setVariableStore(new VariableStore(dbForVars));
        const bus = getEventBus();
        this.wsManager?.attachEventBus(bus);
        const flows = getFlowEngine().attach(dbForVars, this.actionRunner!);
        (globalThis as any).__bundeckFlows = getFlowEngine();
        console.log(`✓ Variables service initialized (${flows.length} flows)`);
      } catch (e) {
        console.error('⚠️ Variables service failed to init (sigue sin variables):', e);
      }

      // Persistent flow engine (If/Else/Switch/Repeat nodes, scripts
      // reusable, automations by event/timer/variable and triggers
      // short/long/double/touch): starts timers, marks interrupted runs as such
      // and syncs the keys' load/timer/var rules.
      (globalThis as any).__bundeckRunner = this.actionRunner;
      try {
        await this.actionRunner!.initFlows();
        console.log('✓ Flow engine initialized');
      } catch (e) {
        console.error('⚠️ Flow engine failed to init (sigue sin flujos):', e);
      }

      // External keypads ("Stream Deck without screens"): bundeck-input helper
      // over stdio. Without a binary it degrades with a clear state (the API
      // /input/status reports it); it never brings down startup.
      try {
        const { keypadManager } = await import('./input/keypad-manager');
        keypadManager.attachWs(this.wsManager!);
        (globalThis as any).__bundeckKeypad = keypadManager;
        keypadManager.start();
        console.log('✓ Keypad manager initialized');
      } catch (e) {
        console.error('⚠️ Keypad manager failed to init (sigue sin keypads):', e);
      }

      // Home Assistant realtime watcher: WS subscribe_events(state_changed)
      // + REST fallback. Without it external changes (mobile, automation)
      // never reached `ha_*` until the next press.
      try {
        const { homeAssistantWatcher } = await import('./plugins/homeassistant-watcher');
        (globalThis as any).__bundeckHAWatcher = homeAssistantWatcher;
        await homeAssistantWatcher.start();
        const st = homeAssistantWatcher.getStatus();
        console.log(
          st.configured
            ? `✓ Home Assistant watcher started (${st.tracked} entities tracked)`
            : '○ Home Assistant watcher idle (no baseUrl/token configured)'
        );
      } catch (e) {
        console.error('⚠️ Home Assistant watcher failed to start (sigue sin realtime):', e);
      }

      // Audio live-state watcher (HA-watcher style): master mute + volume
      // and mic mute follow external OS changes. Poll-based on all OSes
      // (see audio-state-provider.ts matrix); publishes through the same
      // VariableStore → `variable.changed` path. Idle with zero cost when no
      // audio button exists. Best-effort: never breaks boot.
      try {
        const { audioStateWatcher } = await import('./plugins/audio-state-watcher');
        (globalThis as any).__bundeckAudioWatcher = audioStateWatcher;
        const dbForAudio = new DatabaseService();
        await audioStateWatcher.start(dbForAudio, {
          // Lets the watcher converge when a press wrote the variable
          // without the OS changing (best-effort: cache-only without it).
          readStore: (name: string) => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const { getVariableStore } = require('./variables/store');
              return getVariableStore().get(name, 'global', '')?.value;
            } catch {
              return undefined;
            }
          },
        });
        const ast = audioStateWatcher.getStatus();
        console.log(
          ast.trackedMaster || ast.trackedMic
            ? `✓ Audio state watcher started (master:${ast.trackedMaster} mic:${ast.trackedMic})`
            : '○ Audio state watcher idle (no audio buttons tracked)'
        );
      } catch (e) {
        console.error('⚠️ Audio state watcher failed to start (buttons stay press-only):', e);
      }

      // Smart-home LAN watcher: per-integration polling for the `*On`
      // variables of tuya/tapo/hue/govee/wled/shelly/nanoleaf (Hue SSE +
      // Shelly WS push where offered, poll fallback otherwise). Without it
      // external changes (physical switch, vendor app) never reach the
      // buttons until the next press.
      try {
        const { smartHomeLanWatcher } = await import('./plugins/smarthome-lan-watcher');
        (globalThis as any).__bundeckSmartHomeWatcher = smartHomeLanWatcher;
        const dbForSmartHome = new DatabaseService();
        await smartHomeLanWatcher.start(dbForSmartHome);
        const sst = smartHomeLanWatcher.getStatus();
        console.log(
          sst.tracked > 0
            ? `✓ Smart-home LAN watcher started (${sst.tracked} devices tracked)`
            : '○ Smart-home LAN watcher idle (no smart-home buttons tracked)'
        );
      } catch (e) {
        console.error('⚠️ Smart-home LAN watcher failed to start (buttons stay press-only):', e);
      }

      // Discord voice live-sync watcher: VOICE_SETTINGS_UPDATE subscription
      // reusing the Discord RPC connection (auth-gated). Without it, mutes
      // done in the Discord app never reach `discordMuted`/`discordDeafened`
      // until the next press. Best-effort: never breaks boot.
      try {
        const { discordVoiceWatcher } = await import('./plugins/discord-voice-watcher');
        (globalThis as any).__bundeckDiscordVoiceWatcher = discordVoiceWatcher;
        const dbForDiscord = new DatabaseService();
        await discordVoiceWatcher.start(dbForDiscord);
        const dst = discordVoiceWatcher.getStatus();
        console.log(
          dst.trackedMute || dst.trackedDeafen
            ? `✓ Discord voice watcher started (mute:${dst.trackedMute} deafen:${dst.trackedDeafen} connected:${dst.connected})`
            : '○ Discord voice watcher idle (no discord voice buttons tracked or not authorized)'
        );
      } catch (e) {
        console.error('⚠️ Discord voice watcher failed to start (buttons stay press-only):', e);
      }

      // Brightness live-state watcher (same HA-watcher style): screen
      // brightness follows external Fn-key / OS-slider changes. Poll-based
      // (see brightness-state-provider.ts matrix); publishes through the
      // same VariableStore → `variable.changed` path. Idle with zero cost
      // when no brightness button exists. Best-effort: never breaks boot.
      try {
        const { brightnessStateWatcher } = await import('./plugins/brightness-state-watcher');
        (globalThis as any).__bundeckBrightnessWatcher = brightnessStateWatcher;
        const dbForBrightness = new DatabaseService();
        await brightnessStateWatcher.start(dbForBrightness, {
          // Lets the watcher converge when a press wrote the variable
          // without the OS changing (best-effort: cache-only without it).
          readStore: (name: string) => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const { getVariableStore } = require('./variables/store');
              return getVariableStore().get(name, 'global', '')?.value;
            } catch {
              return undefined;
            }
          },
        });
        const bst = brightnessStateWatcher.getStatus();
        console.log(
          bst.trackedBrightness
            ? '✓ Brightness state watcher started (brightness tracked)'
            : '○ Brightness state watcher idle (no brightness buttons tracked)'
        );
      } catch (e) {
        console.error('⚠️ Brightness state watcher failed to start (buttons stay press-only):', e);
      }

      // Net radio live-state watcher (HA-watcher style): WiFi, Bluetooth and
      // VPN switches follow external OS changes (settings app, hardware
      // switch). Poll-based on all OSes (see net-radio-provider.ts matrix);
      // publishes through the same VariableStore → `variable.changed` path.
      // Idle with zero cost when no net button exists. Best-effort: never
      // breaks boot.
      try {
        const { netRadioWatcher } = await import('./plugins/net-radio-watcher');
        (globalThis as any).__bundeckNetWatcher = netRadioWatcher;
        const dbForNet = new DatabaseService();
        await netRadioWatcher.start(dbForNet, {
          // Lets the watcher converge when a press wrote the variable
          // without the OS changing (best-effort: cache-only without it).
          readStore: (name: string) => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const { getVariableStore } = require('./variables/store');
              return getVariableStore().get(name, 'global', '')?.value;
            } catch {
              return undefined;
            }
          },
        });
        const nst = netRadioWatcher.getStatus();
        console.log(
          nst.trackedWifi || nst.trackedBluetooth || nst.trackedVpn
            ? `✓ Net radio watcher started (wifi:${nst.trackedWifi} bluetooth:${nst.trackedBluetooth} vpn:${nst.trackedVpn})`
            : '○ Net radio watcher idle (no net buttons tracked)'
        );
      } catch (e) {
        console.error('⚠️ Net radio watcher failed to start (buttons stay press-only):', e);
      }

      // OBS event-subscription watcher: persistent obs-websocket connection
      // with Outputs|Inputs subscriptions, so streaming/recording/mute
      // toggles in the OBS UI itself follow live on BunDeck keys (same
      // VariableStore → `variable.changed` path as HA/audio). Idle with
      // zero cost when no OBS button exists. Best-effort: never breaks boot.
      try {
        const { obsEventWatcher } = await import('./plugins/obs-watcher');
        (globalThis as any).__bundeckObsWatcher = obsEventWatcher;
        const dbForObs = new DatabaseService();
        await obsEventWatcher.start(dbForObs, {
          // Lets the watcher converge when a press wrote the variable
          // without OBS changing (best-effort: cache-only without it).
          readStore: (name: string) => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const { getVariableStore } = require('./variables/store');
              return getVariableStore().get(name, 'global', '')?.value;
            } catch {
              return undefined;
            }
          },
        });
        const obst = obsEventWatcher.getStatus();
        console.log(
          obst.connected
            ? `✓ OBS event watcher started (stream:${obst.trackedStream} record:${obst.trackedRecord} muted:${obst.trackedSources.length} sources)`
            : '○ OBS event watcher idle (no OBS buttons tracked)'
        );
      } catch (e) {
        console.error('⚠️ OBS event watcher failed to start (buttons stay press-only):', e);
      }

      console.log('✓ Services initialized');

      // DEV: watch web/src and rebuild web-dist on save (the tunnel and the
      // embedded frontend serve web/dist; without this the remote UI stayed
      // stale until the next .html + hot lazy rebuild).
      try {
        const { startWebDistWatcher } = await import('./http/handler');
        startWebDistWatcher();
      } catch (e) {
        console.error('⚠️ Web-dist watcher failed to init (sigue con rebuild perezoso):', e);
      }
    } catch (error) {
      abortStartup(error);
    }
  }

  private async initializeAutoProfileSwitching() {
    try {
      const db = new DatabaseService();
      const autoProfileConfig = db.getSetting('autoProfileSwitch');

      if (autoProfileConfig) {
        const config = JSON.parse(autoProfileConfig);
        if (config.enabled && config.rules && config.rules.length > 0) {
          // Connect window watcher events to WebSocket for profile switching
          windowWatcher.on('profile-switch', (profileId: string, window: any) => {
            // Update current profile in database and window watcher
            const db = new DatabaseService();
            // Global change (auto-profile): reassigns per device instead of
            // just broadcasting. Without WS it degrades to the old path.
            if (this.wsManager && typeof (this.wsManager as any).navigateProfileTo === 'function') {
              (this.wsManager as any).navigateProfileTo({
                profileId, originDeviceId: null, targets: { kind: 'all' as const },
                context: { via: 'window-watcher', window },
              });
            } else {
              db.setCurrentProfile(profileId);
              windowWatcher.setCurrentProfile(profileId);
              this.wsManager?.broadcast('profile.navigate', { profileId }, 'profiles');
            }
          });

          if (config.defaultProfileId !== undefined) windowWatcher.setDefaultProfile(config.defaultProfileId ?? null);
          windowWatcher.startWatching(config.rules);
        }
      }
    } catch (error) {
      console.error('❌ Failed to initialize auto-profile switching:', error);
    }
  }

  private streamDeckRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private streamDeckRetryStopped = false;

  /** Stops the retry loop (tests / shutdown). */
  public stopStreamDeckRetry(): void {
    this.streamDeckRetryStopped = true;
    if (this.streamDeckRetryTimer) {
      clearTimeout(this.streamDeckRetryTimer);
      this.streamDeckRetryTimer = null;
    }
  }

  private scheduleStreamDeckAttempt(attempt: number): void {
    if (this.streamDeckRetryStopped) return;
    const delay = streamDeckDriver.isConnected() ? hwWatchMs() : hwRetryDelayMsForAttempt(attempt);
    this.streamDeckRetryTimer = setTimeout(() => {
      this.streamDeckRetryTimer = null;
      void this.attemptStreamDeckConnect(attempt);
    }, delay);
    if (typeof (this.streamDeckRetryTimer as unknown as { unref?: () => void }).unref === 'function') {
      (this.streamDeckRetryTimer as unknown as { unref: () => void }).unref();
    }
  }

  private async attemptStreamDeckConnect(attempt: number): Promise<void> {
    if (this.streamDeckRetryStopped) return;
    // Persistent watchdog (KVM): even if `isConnected()` is true, the USB path
    // may have disappeared (KVM switched to the other PC) or changed on return.
    // `checkHwPresenceAndReconnect` closes the dead handle, reopens it and
    // repaints via connect() → applyProfileAssignment; emits online/offline
    // so the UI refreshes without manual reassignment.
    if (streamDeckDriver.isConnected()) {
      try {
        const stillOk = await streamDeckDriver.checkHwPresenceAndReconnect();
        // Multi-deck (item 234): reponer conexiones secundarias cuyo path
        // reappears (best-effort; with a single deck it is a no-op if already there).
        try { await syncAdditionalPhysicalDecks(); } catch { /* noop */ }
        // Next watchdog round (the attempt counter only counts
        // for the no-HW backoff: with HW it is kept so as not to distort it).
        this.scheduleStreamDeckAttempt(stillOk ? attempt : attempt + 1);
        return;
      } catch (error) {
        console.error(`❌ StreamDeck watchdog intento ${attempt} falló:`, error);
        this.scheduleStreamDeckAttempt(attempt + 1);
        return;
      }
    }
    console.log(`🔌 StreamDeck: intento de conexión ${attempt}...`);
    try {
      // tryReconnectIfNeeded = real load of the binding + light listing inside
      // connect() (returns false without opening if there are no devices).
      const ok = await streamDeckDriver.tryReconnectIfNeeded();
      if (ok || streamDeckDriver.isConnected()) {
        console.log(`✓ StreamDeck conectado en el intento ${attempt}`);
        try {
          (globalThis as any).__bundeckWs?.broadcast?.(
            'device.online',
            { deviceId: streamDeckDriver.getDeviceId(), online: true, late: attempt > 1, attempt },
            'devices',
          );
        } catch { /* best-effort: the UI refreshes by polling status */ }
        // Second physical deck enumerated: its own connection (item 234).
        try { void syncAdditionalPhysicalDecks(); } catch { /* noop */ }
        // Keep watching (KVM): the watchdog switches to a short interval.
        this.scheduleStreamDeckAttempt(attempt);
        return;
      }
      // Failure: conflict hint (cached 30s, does not spawn more) or USB
      // not yet ready. It is only logged; the next attempt is already queued.
      try {
        const { getConflictProcessesCached } = await import('./hw-driver/streamdeck-conflict');
        const conflicts = await getConflictProcessesCached();
        if (conflicts.length > 0) {
          console.warn(
            `⚠️ StreamDeck intento ${attempt}: app oficial en uso (${conflicts.map((c) => c.name).join(', ')}) — cierra Elgato o usa POST /api/v1/devices/streamdeck/close-official y reintenta`,
          );
        } else {
          console.log(`ℹ️ StreamDeck intento ${attempt}: sin dispositivos (USB aún no listo o sin HW; reintento programado)`);
        }
      } catch {
        console.log(`ℹ️ StreamDeck intento ${attempt}: sin dispositivos (reintento programado)`);
      }
    } catch (error) {
      console.error(`❌ StreamDeck intento ${attempt} falló:`, error);
    }
    this.scheduleStreamDeckAttempt(attempt + 1);
  }

  private async initializeStreamDeck() {
    try {
      // Initial delay only on autostart/minimized: gives the OS time to
      // enumerate the USB before the first attempt (0 on manual start).
      const bootDelay = hwBootDelayMs();
      if (bootDelay > 0) {
        console.log(`⏳ StreamDeck: esperando ${Math.round(bootDelay / 1000)}s (BUNDECK_BOOT_DELAY_SECS) antes del primer intento`);
        await sleep(bootDelay);
      }
      // Loop with backoff 0/5s/15s/30s and then every 60s indefinitely until
      // connected, and watchdog every `hwWatchMs()` (10 s) once connected
      // (KVM: reopens the handle and repaints on its own). Does not block startup.
      this.scheduleStreamDeckAttempt(1);
      // Virtual Deck dev SIMULATOR (item 234): ONLY with
      // BUNDECK_VIRTUAL_DECK=1. With the flag it connects the default model
      // (coexists with the physical deck); without the flag it cleans up remains of
      // previous sessions so it never appears in the end user's home.
      try {
        if (virtualDeckManager.isEnabled()) {
          void virtualDeckManager.autoConnect();
        } else {
          virtualDeckManager.cleanupStaleWithoutFlag();
        }
      } catch { /* best-effort: never brings down startup */ }
    } catch (error) {
      console.error('❌ Failed to initialize StreamDeck driver:', error);
      this.scheduleStreamDeckAttempt(1);
    }
  }

  private async initializeDefaultProfile() {
    try {
      const { ensureDefaultProfile } = await import('./default-profile');
      const db = new DatabaseService();
      const r = ensureDefaultProfile(db);
      if (!r) {
        console.log('ℹ️ Seed profiles dismissed by user, skipping');
        return;
      }
      console.log(`✅ Seed profiles ready: ${r.profileIds.join(', ')} (default deck=${r.deckPageId}, mini=${r.miniPageId}, neo=${r.neoPageId}, xl=${r.xlPageId}, libre=${r.freePageId}${r.seeded ? ', seeded' : ''})`);
    } catch (error) {
      console.error('❌ Failed to initialize default profile:', error);
    }
  }

  /** Deferred shutdown (the host/admin route respond before dying). */
  public requestShutdown(delayMs: number = 2000) {
    requestShutdown(() => this.serversSnapshot(), delayMs);
  }

  public async start() {
    await this.initializeServices();
    const bindHost: string = (this as any).bindHost ?? BIND_HOST;

    // Create the API server (fetch shared with the tunnel: see http/handler.ts)
    this.httpServer = Bun.serve({
      // Effective bind (config.ts): loopback by default; 0.0.0.0 only with
      // LAN opt-in (`network.lan_enabled=1` or BUNDECK_BIND_LAN=1 / BUNDECK_BIND).
      hostname: bindHost,
      port: PORT,
      fetch: createDaemonFetch({
        wsManager: this.wsManager!,
        pluginLoader: this.pluginLoader!,
        actionRunner: this.actionRunner!,
        windowWatcher: windowWatcher,
        onShutdown: () => this.requestShutdown(),
      }),

      error: (error) => {
        console.error('API Server error:', error);
        return new Response('Internal Server Error', { status: 500 });
      },
    });

    // Create the frontend server (production only)
    if (!DEV_MODE) {
      this.frontendServer = Bun.serve({
        hostname: bindHost,
        port: FRONTEND_PORT,
        fetch: async (req: Request, server?: any) => {
          const url = new URL(req.url);
          const origin = req.headers.get('origin');
          const corsHeaders = buildCorsHeaders(origin);

          // Handle preflight OPTIONS
          if (isPreflight(req)) {
            return preflightResponse(req);
          }

          // LAN invitation-only guard (same as the API's): without an
          // invitation the embedded UI replies "Sin permiso".
          const peerIp = getPeerIp(req, server);
          let verdict;
          try {
            verdict = evaluateLanAccess(new DatabaseService(), req, peerIp, { allowNullPeer: server == null });
          } catch {
            verdict = { ok: false as const, status: 401 as const, code: 'LAN_INVITE_REQUIRED', message: 'Sin permiso' };
            if (peerIp === null && server == null) verdict = { ok: true as const, via: 'tunnel' as const };
          }
          if (!verdict.ok) {
            const denied = lanDeniedResponse(req, verdict);
            return new Response(denied.body, { status: denied.status, headers: { ...corsHeaders, ...Object.fromEntries(denied.headers) } });
          }
          const finish = (res: Response): Response => {
            const withCookie = withLanCookie(res, verdict);
            const headers = new Headers(withCookie.headers);
            for (const [key, value] of Object.entries(corsHeaders)) headers.set(key, value);
            return new Response(withCookie.body, { status: withCookie.status, headers });
          };

          // Serve config (ports + public fp/dev identity, no secrets).
          if (url.pathname === '/config') {
            let fp = '';
            let dev = '';
            try {
              const { publicIdentity } = await import('../remote/identity');
              const pub = publicIdentity(new DatabaseService());
              fp = pub.fingerprint;
              dev = pub.deviceId;
            } catch { /* without DB: config without identity */ }
            const config: any = {
              wsPort: WS_PORT,
              apiPort: PORT,
              frontendPort: FRONTEND_PORT,
              fp,
              dev,
            };

            return finish(new Response(JSON.stringify(config), {
              headers: {
                ...corsHeaders,
                'Content-Type': 'application/json',
              },
            }));
          }

          // Serve web-dist (embedded UI) — candidates centralized in http/static.
          try {
            const filePath = url.pathname === '/' ? '/index.html' : url.pathname;
            const found = await findWebDistFile(filePath);
            if (found) {
              return finish(new Response(Bun.file(found), {
                headers: {
                  ...corsHeaders,
                  'Content-Type': getContentType(filePath),
                  ...webDistCacheHeaders(filePath),
                },
              }));
            }
          } catch (error) {
            console.error('Error serving web file:', error);
          }

          // Fallback to index.html for SPA
          const indexPath = await findWebDistIndex();
          if (indexPath) {
            return finish(new Response(Bun.file(indexPath), {
              headers: {
                ...corsHeaders,
                'Content-Type': 'text/html',
                'Cache-Control': 'no-store',
              },
            }));
          }

          // Debug info if nothing is found
          const debugInfo = resolveWebDistIndexCandidates()
            .map((p) => `${p}: ${fs.existsSync(p)}`)
            .join('<br>');
          return finish(new Response(
            `BunDeck Frontend Server<br>CWD: ${process.cwd()}<br>execPath: ${process.execPath}<br>execDir: ${require('path').dirname(process.execPath)}<br><br>Checked paths:<br>${debugInfo}`,
            {
              headers: {
                ...corsHeaders,
                'Content-Type': 'text/html',
              },
            }
          ));
        },
        error: (error) => {
          console.error('Frontend Server error:', error);
          return new Response('Internal Server Error', { status: 500 });
        },
      });
    }

    console.log(`🚀 BunDeck daemon started${DEV_MODE ? ' (DEV MODE)' : ''}`);
    console.log(`📡 API Server: http://localhost:${PORT}`);
    if (!DEV_MODE) {
      console.log(`🌐 Frontend Server: http://localhost:${FRONTEND_PORT}`);
      // Fail-loud at startup: if the embedded server does not find the UI, the panel
      // shows the diagnostic page instead of the interface. Warn here
      // (once) instead of discovering it when opening the browser.
      void findWebDistIndex().then((idx) => {
        if (!idx) {
          console.warn(
            `⚠️ web-dist no encontrado (el panel embebido servirá diagnóstico). ` +
            `Candidatos: ${resolveWebDistIndexCandidates().join(', ')}`,
          );
        }
      });
    } else {
      console.log(`🌐 Frontend Server: Disabled in DEV MODE (use npm run dev in web/)`);
    }
    console.log(`🔌 WebSocket: ws://localhost:${WS_PORT}`);
    console.log(`🩺 Health: http://localhost:${PORT}/health`);

    // Open the browser automatically in production only (always localhost;
    // the LAN opt-in bind does not change: it only affects the opened URL, not the listening).
    // The launcher owns the lifecycle: when it spawns the daemon
    // itself (BUNDECK_MANAGED=1) or during an apply (BUNDECK_NO_AUTO_OPEN=1), it does not
    // open tabs on its own — the user opens the panel from the launcher.
    if (shouldAutoOpenBrowser()) {
      const { spawn } = require('child_process');
      try {
        const url = `http://localhost:${FRONTEND_PORT}`;
        const platform = process.platform;
        // Windows: `cmd /c start`, macOS: `open`, Linux: `xdg-open`.
        // It used to be just `cmd`, which on macOS/Linux died with
        // "Executable not found in $PATH: cmd" AFTER bringing up the
        // servers (the child's error is not caught by the try/catch).
        const child =
          platform === 'win32'
            ? spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true } as any)
            : platform === 'darwin'
              ? spawn('open', [url], { detached: true, stdio: 'ignore' } as any)
              : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' } as any);
        child?.on?.('error', () => {});
        child?.unref?.();
      } catch (error) {
        console.error('Failed to open browser:', error);
      }
    }
  }

  public async stop() {
    try {
      (globalThis as any).__bundeckKeypad?.stop?.();
    } catch { /* noop */ }
    try {
      (globalThis as any).__bundeckHAWatcher?.stop?.();
    } catch { /* noop */ }
    try {
      (globalThis as any).__bundeckAudioWatcher?.stop?.();
    } catch { /* noop */ }
    try {
      (globalThis as any).__bundeckSmartHomeWatcher?.stop?.();
    } catch { /* noop */ }
    try {
      (globalThis as any).__bundeckBrightnessWatcher?.stop?.();
    } catch { /* noop */ }
    try {
      (globalThis as any).__bundeckDiscordVoiceWatcher?.stop?.();
    } catch { /* noop */ }
    try {
      (globalThis as any).__bundeckObsWatcher?.stop?.();
    } catch { /* noop */ }
    await stopServers(this.serversSnapshot());
  }
}

// System signal handling — auto-starts only if it is the direct entrypoint (not when imported by Electrobun)
export const daemon = new BunDeckDaemon();

installSignalHandlers(() => ({
  httpServer: (daemon as any).httpServer,
  frontendServer: (daemon as any).frontendServer,
  wsManager: (daemon as any).wsManager,
}));

import { getUpdateChannel, getVersion, isVersionFlag, formatVersionLine } from './version';

// Start the daemon only if this file is the entrypoint (Bun --watch / bun run)
if (import.meta.main) {
  // `--version` / `-V`: prints the baked-in version and exits WITHOUT starting
  // servers or touching the DB (used by CI's fail-fast gate: a binary
  // that lies about its version must never be published again).
  // `process.argv` in dev = [bun, server.ts, ...flags]; in a compiled
  // binary = [exe, ...flags]: looking from index 1 covers both.
  if (isVersionFlag(process.argv.slice(1))) {
    console.log(formatVersionLine('bundeck-daemon', getVersion(), getUpdateChannel()));
    process.exit(0);
  }
  daemon.start().catch(console.error);
}
