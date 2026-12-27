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
 * ¿Debe el daemon abrir el navegador solo al arrancar?
 * No cuando lo gestiona el launcher (BUNDECK_MANAGED=1, el panel lo abre el
 * usuario desde "Panel web") ni durante un apply (BUNDECK_NO_AUTO_OPEN=1,
 * que pone el launcher al spawnear: una pestaña por update era el síntoma
 * de "el front se queda levantado"/se duplica).
 */
export function shouldAutoOpenBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (DEV_MODE) return false;
  const managed = env.BUNDECK_MANAGED === '1';
  const noAutoOpen = env.BUNDECK_NO_AUTO_OPEN === '1';
  return !managed && !noAutoOpen;
}

/**
 * Backoff del retry de StreamDeck en autostart (testeable sin timers).
 *
 * El USB/HID puede no estar listo cuando el launcher arranca el daemon
 * (Elgato abierto en exclusiva, hub sin enumerar): un solo intento dejaba
 * el deck desconectado para siempre. Secuencia: intento inmediato tras el
 * boot-delay, luego 5s, 15s, 30s y cada 60s indefinido hasta conectar.
 * `BUNDECK_HW_RETRY_DELAY_MS` (>=1000) fija un intervalo único (tests/lab).
 *
 * OJO KVM: una vez conectado el loop NO para (ver `hwWatchMs`): cada
 * `attemptStreamDeckConnect` con HW conectado verifica presencia USB y
 * reabre el handle si el KVM lo movió, en vez de dar el deck por bueno.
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
 * Intervalo del watchdog con HW conectado (testeable sin timers).
 * Cada X ms se comprueba que el path USB siga listado; si el KVM movió el
 * deck se reabre y repinta solo. `BUNDECK_HW_WATCH_MS` (>=2000) lo ajusta.
 */
export function hwWatchMs(env: NodeJS.ProcessEnv = process.env): number {
  const override = Number(env.BUNDECK_HW_WATCH_MS);
  if (Number.isFinite(override) && override >= 2000) return Math.floor(override);
  return 10_000;
}

/**
 * Delay inicial solo para autostart/minimizado (`BUNDECK_BOOT_DELAY_SECS`,
 * tope 120s). En arranque manual vale 0: el intento 1 es inmediato.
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
      // Inicializar base de datos
      await initDatabase();
      console.log('✓ Database initialized');

      // Bind efectivo: el env explícito manda, si no el setting persistente
      // `network.lan_enabled` (Ajustes → Acceso remoto). Por defecto loopback
      // para no disparar el firewall de Windows sin necesidad.
      // Se calcula aquí (tras initDatabase) y se usa para WS + API + frontend.
      let bindHost = BIND_HOST;
      try {
        const dbForBind = new DatabaseService();
        bindHost = effectiveBindHost((k) => dbForBind.getSetting(k));
      } catch { bindHost = BIND_HOST; }
      (this as any).bindHost = bindHost;
      if (process.env.BUNDECK_LOG_BIND === '1' || DEV_MODE) {
        console.log(`[config] effective BIND_HOST=${bindHost}`);
      }

      // Crear perfil inicial si no existe ninguno
      await this.initializeDefaultProfile();

      // Inicializar sistemas
      this.pluginLoader = new PluginLoader();
      this.actionRunner = new ActionRunner(this.pluginLoader);

      // Cargar plugins
      await this.pluginLoader.loadAllPlugins();

      // StreamDeck en background: conectar el HW (HID + repintado inicial)
      // puede tardar segundos y no debe retrasar que la API/WS escuchen.
      void this.initializeStreamDeck();

      // Configurar WebSocket (con el bind efectivo: loopback salvo LAN opt-in)
      this.wsManager = new WebSocketManager(WS_PORT, (this as any).bindHost ?? BIND_HOST);
      // Exponer el manager para broadcast best-effort (p.ej. db.addLog → 'log.created').
      (globalThis as any).__bundeckWs = this.wsManager;
      // Propagar eventos de plugins externos (api.emitEvent) por WS
      this.pluginLoader.setWebSocketManager(this.wsManager);

      // Chequeo periódico de updates de plugins externos (opt-in por settings:
      // plugins.updateCheckEnabled=1 por defecto, plugins.autoUpdate=0).
      // Solo avisa por WS (`plugin.update-available` / `plugin.updates-checked`);
      // el auto-update solo corre si plugins.autoUpdate=1.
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

      // Módulo remoto E2E (relay client + pairing + allowlist). Por defecto
      // usa el relay público; el centinela `remote.relay.url` =
      // 'off'/'none'/'disabled' lo deja en 'disabled' (el pairing
      // local/QR y la policy siguen por REST). `null`/ausente (getSetting
      // coacciona '' a null) = relay público por defecto.
      try {
        const { initRemote } = await import('./remote/index');
        const dbForRemote = new DatabaseService();
        (globalThis as any).__bundeckRemote = initRemote({
          db: dbForRemote,
          wsManager: this.wsManager,
          actionRunner: this.actionRunner,
        });
        // El túnel sirve la MISMA respuesta que el Bun.serve local
        // (http/handler.ts): se inyecta aquí porque necesita los servicios
        // ya inicializados (ws/plugin/actionRunner/windowWatcher).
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
        } catch { /* best-effort: el túnel responde 503 sin handler */ }
        console.log('✓ Remote E2E module initialized');
      } catch (e) {
        console.error('⚠️ Remote E2E module failed to init (sigue sin relay):', e);
      }

      // Inicializar auto-profile switching si hay configuración guardada
      await this.initializeAutoProfileSwitching();

      // Servicio daemon de variables + bus de eventos persistente:
      // el store usa la BD real, el FlowEngine ejecuta flujos del
      // ActionRunner ante eventos, y el WS puentea el bus a topics.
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

      // Motor de flujos persistente (nodos If/Else/Switch/Repeat, scripts
      // reutilizables, automatizaciones por evento/timer/variable y triggers
      // short/long/double/touch): arranca timers, marca runs interrumpidos
      // y sincroniza reglas load/timer/var de las teclas.
      (globalThis as any).__bundeckRunner = this.actionRunner;
      try {
        await this.actionRunner!.initFlows();
        console.log('✓ Flow engine initialized');
      } catch (e) {
        console.error('⚠️ Flow engine failed to init (sigue sin flujos):', e);
      }

      // Keypads externos ("Stream Deck sin pantallas"): helper bundeck-input
      // por stdio. Sin binario queda degradado con estado claro (la API
      // /input/status lo informa); nunca tumba el arranque.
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

      // DEV: vigilar web/src y reconstruir web-dist al guardar (el túnel y el
      // frontend embebido sirven web/dist; sin esto la UI remota quedaba
      // obsoleta hasta el siguiente .html + rebuild perezoso en caliente).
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
            // Cambio global (auto-perfil): reasigna por dispositivo en vez de
            // solo difundir. Sin WS se degrada al camino antiguo.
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

  /** Detiene el loop de reintento (tests / shutdown). */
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
    // Watchdog persistente (KVM): aunque `isConnected()` sea true, el path
    // USB puede haber desaparecido (KVM al otro PC) o cambiado al volver.
    // `checkHwPresenceAndReconnect` cierra el handle muerto, reabre y
    // repinta vía connect() → applyProfileAssignment; emite online/offline
    // para que la UI se refresque sin re-asignar a mano.
    if (streamDeckDriver.isConnected()) {
      try {
        const stillOk = await streamDeckDriver.checkHwPresenceAndReconnect();
        // Multi-deck (item 234): reponer conexiones secundarias cuyo path
        // reaparezca (best-effort; con un solo deck es no-op si ya está).
        try { await syncAdditionalPhysicalDecks(); } catch { /* noop */ }
        // Siguiente vuelta del watchdog (el contador de intentos solo cuenta
        // para el backoff sin HW: con HW se mantiene para no deformarlo).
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
      // tryReconnectIfNeeded = load real del binding + list ligero dentro
      // de connect() (devuelve false sin abrir si no hay dispositivos).
      const ok = await streamDeckDriver.tryReconnectIfNeeded();
      if (ok || streamDeckDriver.isConnected()) {
        console.log(`✓ StreamDeck conectado en el intento ${attempt}`);
        try {
          (globalThis as any).__bundeckWs?.broadcast?.(
            'device.online',
            { deviceId: streamDeckDriver.getDeviceId(), online: true, late: attempt > 1, attempt },
            'devices',
          );
        } catch { /* best-effort: la UI refresca por polling de status */ }
        // Segundo deck físico enumerado: su propia conexión (item 234).
        try { void syncAdditionalPhysicalDecks(); } catch { /* noop */ }
        // Seguir vigilando (KVM): el watchdog pasa a intervalo corto.
        this.scheduleStreamDeckAttempt(attempt);
        return;
      }
      // Fallo: pista de conflicto (cacheada 30s, no spawnea de más) o USB
      // aún no listo. Solo se loguea; el siguiente intento ya está en cola.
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
      // Delay inicial solo en autostart/minimizado: da tiempo al SO a
      // enumerar el USB antes del primer intento (en manual es 0).
      const bootDelay = hwBootDelayMs();
      if (bootDelay > 0) {
        console.log(`⏳ StreamDeck: esperando ${Math.round(bootDelay / 1000)}s (BUNDECK_BOOT_DELAY_SECS) antes del primer intento`);
        await sleep(bootDelay);
      }
      // Loop con backoff 0/5s/15s/30s y luego cada 60s indefinido hasta
      // conectar, y watchdog cada `hwWatchMs()` (10 s) una vez conectado
      // (KVM: reabre el handle y repinta solo). No bloquea el arranque.
      this.scheduleStreamDeckAttempt(1);
      // Virtual Deck SIMULADOR dev (item 234): SOLO con
      // BUNDECK_VIRTUAL_DECK=1. Con flag conecta el modelo por defecto
      // (coexiste con el físico); sin flag limpia restos de sesiones
      // anteriores para que nunca aparezca en la home del usuario final.
      try {
        if (virtualDeckManager.isEnabled()) {
          void virtualDeckManager.autoConnect();
        } else {
          virtualDeckManager.cleanupStaleWithoutFlag();
        }
      } catch { /* best-effort: jamás tumba el arranque */ }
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

  /** Apagado diferido (el host/la ruta admin responden antes de morir). */
  public requestShutdown(delayMs: number = 2000) {
    requestShutdown(() => this.serversSnapshot(), delayMs);
  }

  public async start() {
    await this.initializeServices();
    const bindHost: string = (this as any).bindHost ?? BIND_HOST;

    // Crear servidor API (fetch compartido con el túnel: ver http/handler.ts)
    this.httpServer = Bun.serve({
      // Bind efectivo (config.ts): loopback por defecto; 0.0.0.0 solo con
      // LAN opt-in (`network.lan_enabled=1` o BUNDECK_BIND_LAN=1 / BUNDECK_BIND).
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

    // Crear servidor frontend (solo en producción)
    if (!DEV_MODE) {
      this.frontendServer = Bun.serve({
        hostname: bindHost,
        port: FRONTEND_PORT,
        fetch: async (req: Request, server?: any) => {
          const url = new URL(req.url);
          const origin = req.headers.get('origin');
          const corsHeaders = buildCorsHeaders(origin);

          // Manejar preflight OPTIONS
          if (isPreflight(req)) {
            return preflightResponse(req);
          }

          // Guardia LAN solo-por-invitación (misma que la API): sin
          // invitación la UI embebida responde "Sin permiso".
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

          // Servir config (puertos + identidad pública fp/dev, sin secretos).
          if (url.pathname === '/config') {
            let fp = '';
            let dev = '';
            try {
              const { publicIdentity } = await import('../remote/identity');
              const pub = publicIdentity(new DatabaseService());
              fp = pub.fingerprint;
              dev = pub.deviceId;
            } catch { /* sin BD: config sin identidad */ }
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

          // Servir web-dist (UI embebida) — candidatos centralizados en http/static.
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

          // Fallback a index.html para SPA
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

          // Debug info si no se encuentra nada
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
      // Fail-loud en arranque: si el embebido no encuentra la UI, el panel
      // muestra la página de diagnóstico en vez de la interfaz. Avisar aquí
      // (una vez) en lugar de descubrirlo al abrir el navegador.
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

    // Abrir navegador automáticamente solo en producción (siempre localhost;
    // el bind LAN opt-in no cambia: solo afecta a la URL abierta, no a la escucha).
    // El launcher es el dueño del ciclo de vida: cuando el daemon lo spawnea
    // él (BUNDECK_MANAGED=1) o durante un apply (BUNDECK_NO_AUTO_OPEN=1), no
    // abre pestañas solo — el panel lo abre el usuario desde el launcher.
    if (shouldAutoOpenBrowser()) {
      const { spawn } = require('child_process');
      try {
        const url = `http://localhost:${FRONTEND_PORT}`;
        const platform = process.platform;
        // Windows: `cmd /c start`, macOS: `open`, Linux: `xdg-open`.
        // Antes era solo `cmd`, que en macOS/Linux moría con
        // "Executable not found in $PATH: cmd" DESPUÉS de levantar los
        // servidores (el error del hijo no lo pilla el try/catch).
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

// Manejo de señales del sistema — solo auto-arranca si es entrypoint directo (no cuando es importado por Electrobun)
export const daemon = new BunDeckDaemon();

installSignalHandlers(() => ({
  httpServer: (daemon as any).httpServer,
  frontendServer: (daemon as any).frontendServer,
  wsManager: (daemon as any).wsManager,
}));

import { getUpdateChannel, getVersion, isVersionFlag, formatVersionLine } from './version';

// Iniciar daemon solo si este archivo es el entrypoint (Bun --watch / bun run)
if (import.meta.main) {
  // `--version` / `-V`: imprime la versión horneada y sale SIN arrancar
  // servidores ni tocar la DB (lo usa el gate fail-fast de CI: un binario
  // que mienta sobre su versión no debe publicarse nunca más).
  // `process.argv` en dev = [bun, server.ts, ...flags]; en binario
  // compilado = [exe, ...flags]: mirar desde el índice 1 cubre ambos.
  if (isVersionFlag(process.argv.slice(1))) {
    console.log(formatVersionLine('bundeck-daemon', getVersion(), getUpdateChannel()));
    process.exit(0);
  }
  daemon.start().catch(console.error);
}
