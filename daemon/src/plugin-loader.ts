import { DatabaseService, getDatabase } from './db';
import chokidar from 'chokidar';
import { getPluginsDir } from './paths';
import path from 'path';
import fs from 'fs';
import { createHash } from 'node:crypto';
import { validateManifest, assertValidManifest, satisfiesEngine, compareSemver } from './plugin-system/validator';
import { BUNDECK_ENGINE_VERSION, secretFieldsOf } from './plugin-system/types';
import { ExternalPluginWorker } from './plugin-system/plugin-worker';
import type { PluginManifestV2, PluginActionV2, LoadedPluginV2 } from './plugin-system/types';
import { getNativeManifests } from './plugins/index';
import { ensureActionI18n } from './plugins/plugin-i18n';
import { isVersionRangeRef, pickBestTag, invalidateCatalog } from './catalog';
import { isBuiltinOverrideEnabled, shouldPreferExternalOverride } from './plugin-overrides';
import { getPluginConfiguredStatus } from './plugins/connection-status';
import { isDiscordTokenExpired, resolveDiscordClientId } from './plugins/discord-rpc';
import { getTuyaLinkStatus } from './plugins/tuya.plugin';
import { ensureShimBridge, isShimEnabled, SHIM_BRIDGE_VERSION, SHIM_IDLE_MS } from './elgato/shim/loader-shim';

// Re-export for compatibility
export interface PluginManifest extends PluginManifestV2 {}
export interface PluginAction extends PluginActionV2 {}
export interface LoadedPlugin extends LoadedPluginV2 {
  module: any;
}

/** Minimal WebSocketManager signature needed to propagate plugin events. */
export interface PluginEventBroadcaster {
  broadcast(eventType: string, payload: any, topic?: string): void;
}

/**
 * Real Discord state for the settings bundle (synchronous read-only
 * of saved values, no network or RPC).
 * - `not-configured`: there is not even a resolvable Client ID (zero-config unavailable).
 * - `needs-auth`: never authorized (no access token).
 * - `token-expired`: there is a token but it expired (needs re-authorization).
 * - `authorized`: there is a valid token (the live `connected`/`discord-closed`
 *   distinction is made by the `discord.status` action).
 */
export type DiscordBundleStatus = 'not-configured' | 'needs-auth' | 'token-expired' | 'authorized';

/** Tuya linking state (read-only of saved settings, no network). */
export type TuyaBundleStatus = 'linked' | 'needs-auth';

export function getDiscordBundleStatus(values: Record<string, any> | null | undefined): {
  configured: boolean;
  missing: string[];
  requiresConfiguration: boolean;
  status: DiscordBundleStatus;
} {
  const vals = values ?? {};
  const clientId = resolveDiscordClientId(
    typeof vals.clientId === 'string' ? vals.clientId : '',
  );
  if (!clientId) {
    return { configured: false, missing: ['clientId'], requiresConfiguration: true, status: 'not-configured' };
  }
  const token = typeof vals.accessToken === 'string' ? vals.accessToken.trim() : '';
  if (!token) {
    return { configured: false, missing: ['accessToken'], requiresConfiguration: true, status: 'needs-auth' };
  }
  if (isDiscordTokenExpired({ tokenExpiresAt: vals.tokenExpiresAt })) {
    return { configured: false, missing: ['accessToken'], requiresConfiguration: true, status: 'token-expired' };
  }
  return { configured: true, missing: [], requiresConfiguration: false, status: 'authorized' };
}

export const BUILT_IN_IDS = new Set([
  'shell', 'http', 'hotkey', 'type-text', 'multimedia',
  'open-app', 'page', 'utility', 'browser', 'pc-vitals',
  'obs', 'homeassistant', 'spotify', 'weather', 'email',
]);

/**
 * IDs of all native plugins (those in `plugins/index.ts`).
 * The static list above stopped at 15 and left out 27 natives
 * (discord, timer, flow, ...): `loadPlugin` treated them as
 * external, failed ("registrado pero sin carpeta") and their actions did not
 * appear in `/api/v1/plugins/actions`. It is lazily completed from
 * the native manifests so as not to drift out of sync when adding plugins.
 */
let nativeIdsCache: Set<string> | null = null;
function nativePluginIds(): Set<string> {
  if (nativeIdsCache) return nativeIdsCache;
  try {
    const ids = getNativeManifests()
      .map((m: any) => m?.id)
      .filter((id: any) => typeof id === 'string' && id.length > 0);
    if (ids.length > 0) {
      nativeIdsCache = new Set(ids);
      for (const id of ids) BUILT_IN_IDS.add(id);
      return nativeIdsCache;
    }
  } catch { /* fallback to the static list */ }
  nativeIdsCache = new Set(BUILT_IN_IDS);
  return nativeIdsCache;
}

export function isBuiltIn(id: string): boolean {
  if (BUILT_IN_IDS.has(id)) return true;
  return nativePluginIds().has(id);
}

/** Folder on disk for an id (scoped ones use __ instead of /). */
export function folderForId(id: string): string {
  return id.replace(/^@/, '').replace(/\//g, '__');
}

function isTempEntry(name: string): boolean {
  return name.startsWith('.staging_') || name.startsWith('.backup_')
    || name.startsWith('.tmp_') || name.startsWith('.download_');
}

export interface LoadOptions {
  force?: boolean;
  /** Internal: the shim uses it to activate the Worker without re-delegating. */
  skipElgatoDelegation?: boolean;
}
export interface InstallOptions {
  force?: boolean; // allows an incompatible engine or a downgrade
  enabled?: boolean; // true by default
  sourceType?: string;
  origin?: string;
  ref?: string;
  /** Fine-grained progress (in addition to the plugin.install-progress WS broadcast). */
  onProgress?: (stage: string, message: string) => void;
}

export type InstallStage = 'download' | 'clone' | 'extract' | 'detect' | 'validate' | 'activate' | 'load' | 'done' | 'error';

export class PluginLoader {
  private loadedPlugins: Map<string, LoadedPlugin> = new Map();
  private pluginActions: Map<string, PluginAction> = new Map();
  // Real handlers for external plugins (fullActionId -> handler)
  private externalHandlers: Map<string, Function> = new Map();
  // One Worker per external plugin (real isolation; see plugin-system/plugin-worker.ts)
  private externalWorkers: Map<string, ExternalPluginWorker> = new Map();
  // Elgato plugins with a phase-2 runtime underway (Elgato host, no Worker).
  // LEGACY (deprecated): only used with BUNDECK_ELGATO_SHIM=0. The shim
  // runs the plugins in the current Worker (see elgato/shim/).
  private elgatoRunning: Set<string> = new Set<string>();
  // Shim: last press per plugin (stopped due to inactivity), visuals
  // cached per context (for getElgatoState without an extra channel) and
  // activations in progress (avoids a double spawn on concurrent presses).
  private elgatoLastUsed: Map<string, number> = new Map();
  private elgatoIdleTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private elgatoVisuals: Map<string, Map<string, any>> = new Map();
  private elgatoLazy: Set<string> = new Set();
  private elgatoActivating: Map<string, Promise<void>> = new Map();
  // External plugins that failed to register/crashed (fullActionId -> error)
  private pluginErrors: Map<string, string> = new Map();
  private broadcaster: PluginEventBroadcaster | null = null;
  private db: DatabaseService;
  private watcher?: chokidar.FSWatcher;
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private installing = new Set<string>();
  // Callbacks to integrate with ActionRunner
  private onExternalActionRegistered?: (fullId: string, handler: Function) => void;
  private onExternalActionUnregistered?: (fullId: string) => void;

  constructor(opts?: {
    onActionRegistered?: (fullId: string, handler: Function) => void;
    onActionUnregistered?: (fullId: string) => void;
  }) {
    this.db = new DatabaseService();
    this.onExternalActionRegistered = opts?.onActionRegistered;
    this.onExternalActionUnregistered = opts?.onActionUnregistered;
    this.setupPluginWatcher();
  }

  // Allows ActionRunner to inject callbacks after construction (avoids a cycle)
  public setActionCallbacks(
    onRegistered: (fullId: string, handler: Function) => void,
    onUnregistered: (fullId: string) => void
  ) {
    this.onExternalActionRegistered = onRegistered;
    this.onExternalActionUnregistered = onUnregistered;
    // Re-register already-loaded handlers
    for (const [fullId, handler] of this.externalHandlers.entries()) {
      onRegistered(fullId, handler);
    }
  }

  /**
   * Injects the WebSocketManager so that `api.emitEvent` from external
   * plugins really propagates (it used to be a no-op). Without this, events
   * are only recorded in the DB logs.
   */
  public setWebSocketManager(ws: PluginEventBroadcaster | null): void {
    this.broadcaster = ws;
  }

  /** Last known error for an external plugin (registration/crash/timeout). */
  public getPluginError(pluginId: string): string | null {
    if (this.pluginErrors.has(pluginId)) return this.pluginErrors.get(pluginId)!;
    try {
      const rec = this.db.getPlugin(pluginId) as any;
      return rec?.last_error ?? null;
    } catch { return null; }
  }

  /**
   * Installation/import progress: WS broadcast
   * (`plugin.install-progress`, plugins topic) + optional callback.
   * The UI uses it to show download/installation/errors live.
   */
  public emitProgress(key: string, stage: string, message: string, cb?: (stage: string, message: string) => void): void {
    try { cb?.(stage, message); } catch {}
    try {
      this.broadcaster?.broadcast('plugin.install-progress', { key, stage, message, ts: Date.now() }, 'plugins');
    } catch {}
  }

  private setupPluginWatcher() {
    const pluginsDir = getPluginsDir();
    // Ensure it exists (uses bun:sqlite ensure, but just in case)
    try { fs.mkdirSync(pluginsDir, { recursive: true }); } catch {}
    this.watcher = chokidar.watch(pluginsDir, {
      ignored: /(^|[\/\\])\../,
      persistent: true,
      ignoreInitial: true,
      depth: 2,
    });

    this.watcher
      .on('add', (p) => this.handlePluginFileChange(p, 'add'))
      .on('change', (p) => this.handlePluginFileChange(p, 'change'))
      .on('unlink', (p) => this.handlePluginFileChange(p, 'unlink'));
  }

  private async handlePluginFileChange(filePath: string, event: string) {
    // 300ms debounce per plugin to avoid chokidar loops
    const isRelevant = filePath.includes('manifest.json') || filePath.includes('main.js') || filePath.includes('main.mjs');
    if (!isRelevant) return;

    // Fix Windows: use path.sep
    const normalized = filePath.split(path.sep).join('/');
    const parts = normalized.split('/');
    // .../plugins/<id>/manifest.json -> <id> is second-to-last
    const pluginDir = parts[parts.length - 2];
    if (!pluginDir || pluginDir === 'plugins') return;
    if (isTempEntry(pluginDir)) return;
    if (this.installing.has(pluginDir)) return;

    const key = `${pluginDir}:${event}`;
    if (this.debounceTimers.has(key)) clearTimeout(this.debounceTimers.get(key)!);
    const timer = setTimeout(async () => {
      this.debounceTimers.delete(key);
      console.log(`Plugin file ${event}: ${filePath} -> reload ${pluginDir}`);
      try {
        await this.reloadPlugin(pluginDir);
      } catch (e) {
        console.error(`Watcher reload failed for ${pluginDir}:`, e);
      }
    }, 300);
    this.debounceTimers.set(key, timer);
  }

  public async loadAllPlugins(): Promise<void> {
    console.log('🔌 Loading plugins...');
    // 1) Load only enabled ones from the DB. Disabled ones are NOT loaded:
    // previously filesystem discovery could run disabled plugins.
    let records: any[] = [];
    try { records = this.db.getPlugins(); }
    catch (e) { console.error('Failed to read plugins DB:', e); }
    for (const rec of records) {
      if (isBuiltIn(rec.id)) {
        try { await this.loadPlugin(rec.id); }
        catch (e) { console.error(`Failed to load plugin ${rec.id}:`, e); }
        continue;
      }
      if (Number(rec.enabled) !== 1) {
        // Ensure it is not left loaded from a previous session
        if (this.loadedPlugins.has(rec.id)) this.unloadPlugin(rec.id);
        continue;
      }
      try {
        await this.loadPlugin(rec.id);
      } catch (e) {
        console.error(`Failed to load plugin ${rec.id}:`, e);
      }
    }
    // 2) Discover plugins on the filesystem that are not in the DB (dev, not installed):
    // they are registered as DISABLED and are not loaded until the user
    // enables them. Avoids surprise code execution.
    try {
      const pluginsDir = getPluginsDir();
      const entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const folder = ent.name;
        if (isTempEntry(folder)) continue;
        const manifestPath = path.join(pluginsDir, folder, 'manifest.json');
        if (!fs.existsSync(manifestPath)) continue;
        let manifest: any = null;
        try {
          manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
        } catch { continue; }
        const id = manifest?.id ?? folder;
        if (this.loadedPlugins.has(id)) continue;
        let existing: any = null;
        try { existing = this.db.getPlugin(id); } catch {}
        if (existing) continue;
        const vr = validateManifest(manifest);
        if (!vr.valid) {
          console.warn(`Plugin FS ${folder} con manifest inválido, no se registra: ${vr.errors.join('; ')}`);
          continue;
        }
        // Register disabled by default
        try {
          this.db.upsertPluginRecord({
            id, name: manifest.name, version: manifest.version, manifest,
            enabled: 0, source_type: 'directory', origin: 'filesystem',
            status: 'disabled',
          } as any);
          console.log(`Descubierto plugin FS no en DB: ${id} (registrado deshabilitado)`);
        } catch {}
        if (process.env.BUNDECK_AUTOLOAD_FS === '1') {
          try { await this.loadExternalPlugin(id, { force: true }); } catch {}
        }
      }
    } catch {}
    console.log(`✓ Loaded ${this.loadedPlugins.size} plugins (${this.pluginActions.size} actions)`);
  }

  public async loadPlugin(pluginId: string, opts: LoadOptions = {}): Promise<boolean> {
    // Built-ins: load from DB/ActionRunner, unless a valid external override
    // (`<data>/plugins/<id>/` with a higher version + opt-in
    // `plugins.allowBuiltinOverride=1`, or an already-installed override).
    let rec: any = null;
    try { rec = this.db.getPlugin(pluginId); } catch {}
    if (rec && isBuiltIn(pluginId)) {
      try {
        const builtinManifest = typeof rec.manifest === 'string' ? JSON.parse(rec.manifest) : rec.manifest;
        const diskManifest = this.readDiskManifest(pluginId);
        const overrideEnabled = isBuiltinOverrideEnabled((k) => this.db.getSetting(k));
        const check = shouldPreferExternalOverride({
          builtinManifest,
          diskManifest,
          recordSourceType: rec.source_type ?? null,
          overrideEnabled,
        });
        if (check.overridden && diskManifest) {
          if (Number(rec.enabled) !== 1 && !opts.force) {
            if (this.loadedPlugins.has(pluginId)) this.unloadPlugin(pluginId);
            return false;
          }
          console.log(`🔀 Built-in ${pluginId} con override externo v${check.diskVersion} (${check.reason}): cargando externo`);
          return await this.loadExternalPlugin(pluginId, { force: true, skipElgatoDelegation: opts.skipElgatoDelegation });
        }
      } catch (e) {
        console.warn(`Override check falló para ${pluginId}, usando built-in:`, e instanceof Error ? e.message : e);
      }
      return this.loadBuiltInPlugin(rec);
    }
    if (rec && Number(rec.enabled) !== 1 && !opts.force) {
      // Disabled: ensure it is unloaded and do not load it
      if (this.loadedPlugins.has(pluginId)) this.unloadPlugin(pluginId);
      return false;
    }
    if (rec && !isBuiltIn(pluginId)) {
      // Elgato delegation: manifest with x-elgato → shim in the current Worker
      // (loadElgatoPlugin; legacy per-process only with SHIM=0). Reads the DB and,
      // if they don't match, the manifest on disk.
      try {
        let m: any = null;
        try { m = typeof rec.manifest === 'string' ? JSON.parse(rec.manifest) : rec.manifest; } catch {}
        if (!this.isElgatoPlugin(m)) m = this.readDiskManifest(pluginId);
        if (m && this.isElgatoPlugin(m)) return await this.loadElgatoPlugin((m as any).id ?? pluginId);
      } catch (e) {
        console.error(`Failed to load Elgato plugin ${pluginId}:`, e);
        return false;
      }
      const pluginsDir = getPluginsDir();
      const folder = folderForId(pluginId);
      const fsManifest = path.join(pluginsDir, folder, 'manifest.json');
      if (fs.existsSync(fsManifest)) {
        return this.loadExternalPlugin(pluginId, opts);
      }
      // Registration without a folder (failed zip, etc.): mark error
      throw new Error(`Plugin ${pluginId} registrado pero sin carpeta en ${folder}`);
    }
    return this.loadExternalPlugin(pluginId, { force: true });
  }

  private async loadBuiltInPlugin(pluginRecord: any): Promise<boolean> {
    const manifest = typeof pluginRecord.manifest === 'string'
      ? JSON.parse(pluginRecord.manifest) : pluginRecord.manifest;
    const vr = validateManifest(manifest);
    if (!vr.valid) throw new Error(`Invalid manifest ${pluginRecord.id}: ${vr.errors.join('; ')}`);

    // If it was disabled in the DB, do not register actions (but keep it visible)
    if (Number(pluginRecord.enabled) !== 1) {
      if (this.loadedPlugins.has(pluginRecord.id)) this.unloadPlugin(pluginRecord.id);
      return false;
    }

    // Dummy module — real handlers live in ActionRunner (natives)
    const loadedPlugin: LoadedPlugin = {
      manifest,
      module: {
        register: () => console.log(`Built-in ${pluginRecord.id} registered (handlers en ActionRunner)`),
      },
      path: `built-in/${pluginRecord.id}`,
      enabled: true,
      installedAt: pluginRecord.installed_at || Date.now(),
      updatedAt: Date.now(),
    };

    // Avoid duplicates when reloading
    for (const [k] of this.pluginActions) {
      if (k.startsWith(`${pluginRecord.id}.`)) this.pluginActions.delete(k);
    }
    manifest.actions.forEach((action: PluginAction) => {
      const fullActionId = `${pluginRecord.id}.${action.id}`;
      this.pluginActions.set(fullActionId, ensureActionI18n({ ...action, id: fullActionId }) as any);
    });

    this.loadedPlugins.set(pluginRecord.id, loadedPlugin as any);
    console.log(`✓ Loaded built-in plugin: ${manifest.name} v${manifest.version}`);
    return true;
  }

  private resolveMain(mainPath: string, manifest: PluginManifestV2): string | null {
    const candidates = manifest.main
      ? [manifest.main, 'main.js', 'main.mjs', 'index.js']
      : ['main.js', 'main.mjs', 'index.js'];
    for (const c of candidates) {
      if (!c || c.includes('..')) continue;
      if (fs.existsSync(path.join(mainPath, c))) return path.join(mainPath, c);
    }
    return null;
  }

  private async loadExternalPlugin(pluginId: string, opts: LoadOptions = {}): Promise<boolean> {
    const pluginsDir = getPluginsDir();
    const folder = folderForId(pluginId);
    const pluginPath = path.join(pluginsDir, folder);

    const manifestFile = Bun.file(path.join(pluginPath, 'manifest.json'));
    if (!(await manifestFile.exists())) {
      throw new Error(`Plugin manifest not found: ${pluginPath}/manifest.json`);
    }
    const manifestText = (await manifestFile.text()).replace(/^\uFEFF/, '');
    const manifest = JSON.parse(manifestText);
    assertValidManifest(manifest);
    if (manifest.id !== pluginId && folderForId(manifest.id) !== folder) {
      throw new Error(`Manifest id ${manifest.id} no coincide con carpeta ${folder}`);
    }
    // Check enabled unless force (explicit installation/enabling)
    if (!opts.force) {
      try {
        const rec = this.db.getPlugin(manifest.id) as any;
        if (rec && Number(rec.enabled) !== 1) {
          if (this.loadedPlugins.has(manifest.id)) this.unloadPlugin(manifest.id);
          return false;
        }
      } catch {}
    }

    // Elgato delegation to the shim (before looking for main.js). The shim activates the
    // Worker directly with skipElgatoDelegation so as not to re-enter here.
    if (this.isElgatoPlugin(manifest) && !opts.skipElgatoDelegation) {
      return this.loadElgatoPlugin(manifest.id ?? pluginId);
    }

    const mainPath = this.resolveMain(pluginPath, manifest);
    if (!mainPath) throw new Error(`Plugin main not found in ${pluginPath} (manifest.main o main.js/main.mjs/index.js)`);

    // Engine compatibility (warning, not a hard block except on install, which does validate)
    if (manifest.engine && !satisfiesEngine(manifest.engine, BUNDECK_ENGINE_VERSION)) {
      console.warn(`Plugin ${pluginId} pide engine ${manifest.engine}, daemon es ${BUNDECK_ENGINE_VERSION}`);
    }

    // PHASE 2: the plugin's main runs in ITS OWN Bun Worker. The daemon
    // never does import() of the plugin: no accumulated module in memory and with
    // real timeout/crash (terminate + re-spawn).
    // If there was a previous worker (reload), terminate it first: goodbye module leak.
    const prev = this.externalWorkers.get(manifest.id);
    if (prev) {
      try { prev.terminate(); } catch {}
      this.externalWorkers.delete(manifest.id);
    }

    const worker = new ExternalPluginWorker(manifest, mainPath, {
      emitEvent: (eventName, payload, pid) => {
        this.broadcaster?.broadcast('plugin.event', { pluginId: pid, eventName, payload }, 'plugins');
      },
    });

    let registered: string[];
    try {
      registered = await worker.start();
    } catch (e) {
      // A crash during registration does NOT bring down the loader: it is marked as error and logged.
      // The manifest actions are registered with handlers that report the error,
      // so that the action index stays complete.
      const errMsg = e instanceof Error ? e.message : String(e);
      this.pluginErrors.set(manifest.id, errMsg);
      try {
        this.db.addLog({ level: 'error', message: `Plugin externo ${manifest.id} en error: ${errMsg}`, meta: { pluginId: manifest.id }, ts: Date.now() });
      } catch {}
      try { this.db.setPluginStatus(manifest.id, 'error', errMsg); } catch {}
      console.error(`Plugin externo ${manifest.id} en error (loader sigue vivo):`, errMsg);
      this.externalWorkers.set(manifest.id, worker);
      this.registerErrorHandlers(manifest.id, manifest, errMsg);
      this.loadedPlugins.set(manifest.id, this.makeLoadedPlugin(manifest.id, manifest, pluginPath));
      try {
        this.broadcaster?.broadcast('plugin.status', { pluginId: manifest.id, status: 'error', error: errMsg }, 'plugins');
      } catch {}
      return false;
    }

    this.pluginErrors.delete(manifest.id);
    try { this.db.setPluginStatus(manifest.id, 'active', null); } catch {}
    this.externalWorkers.set(manifest.id, worker);

    // Action index from the manifest.
    for (const [k] of [...this.pluginActions.keys()]) {
      if (k.startsWith(`${manifest.id}.`)) this.pluginActions.delete(k);
    }
    manifest.actions.forEach((action: PluginAction) => {
      const fullActionId = `${manifest.id}.${action.id}`;
      this.pluginActions.set(fullActionId, ensureActionI18n({ ...action, id: fullActionId }) as any);
    });

    // Handlers: each action delegates to the worker (permissions/cooldown/timeout in the parent).
    // Only actions declared in the manifest are exposed; if the plugin registered
    // any undeclared ones, they are ignored with a warning.
    const declared = new Set(manifest.actions.map((a: PluginAction) => a.id));
    for (const actionId of registered) {
      if (!declared.has(actionId)) {
        console.warn(`Plugin ${manifest.id} registró acción no declarada '${actionId}': ignorada`);
        continue;
      }
      const fullId = `${manifest.id}.${actionId}`;
      // Clear the previous handler if it existed (reload)
      if (this.externalHandlers.has(fullId)) {
        this.externalHandlers.delete(fullId);
        this.onExternalActionUnregistered?.(fullId);
      }
      const handler = (params: any, context: any) => worker.invoke(actionId, params, context);
      this.externalHandlers.set(fullId, handler);
      this.onExternalActionRegistered?.(fullId, handler);
      console.log(`Registered external action handler: ${fullId}`);
    }

    this.loadedPlugins.set(manifest.id, this.makeLoadedPlugin(manifest.id, manifest, pluginPath));
    console.log(`✓ Loaded external plugin (worker): ${manifest.name} v${manifest.version} (${registered.length} actions)`);
    return true;
  }

  /** Is it a converted Elgato manifest (it carries x-elgato)? */
  public isElgatoPlugin(manifest: any): boolean {
    return !!manifest && typeof manifest === 'object' && !!(manifest as any)['x-elgato'];
  }

  /** Reads a plugin's manifest from disk (the DB may be out of sync). */
  private readDiskManifest(pluginId: string): any | null {
    try {
      const p = path.join(getPluginsDir(), folderForId(pluginId), 'manifest.json');
      if (!fs.existsSync(p)) return null;
      return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    } catch { return null; }
  }

  // Singleton manager for the Elgato runtime (phase 2). `any` + dynamic import:
  // `elgato/runtime.ts` is created by another agent and this must not break if it is missing.
  private elgatoManager: any = null;

  /**
   * Locates or creates the Elgato runtime manager (phase 2).
   * Dynamic import + `any` on purpose: does not break if the module does not exist yet.
   */
  private async getElgatoManager(): Promise<any> {
    if (this.elgatoManager) return this.elgatoManager;
    const mod: any = await import('./elgato/runtime');
    const Cls = mod?.ElgatoRuntimeManager ?? mod?.default;
    if (typeof Cls !== 'function') {
      throw new Error('runtime Elgato sin ElgatoRuntimeManager (fase 2 aún no disponible)');
    }
    this.elgatoManager = new Cls({
      pluginsDir: getPluginsDir(),
      db: this.db,
      // setTitle/setImage/setState from the plugin → broadcast for the UI.
      onStateChange: (cbPluginId: string, context: string, state: any) => {
        try {
          this.broadcaster?.broadcast('elgato.state', { pluginId: cbPluginId, context, state, running: true }, 'plugins');
        } catch {}
      },
    });
    return this.elgatoManager;
  }

  /**
   * Starts an Elgato plugin.
   *
   * With the shim (default): lazy registration in the current Worker, without
   * `node` processes or `Bun.serve`. The Worker is created on the first
   * press and released after 60s without use. The context is unique per button
   * (`ld:<plugin>:<action>:<buttonId>`), with no divergence between `:deck` and the button.
   *
   * With `BUNDECK_ELGATO_SHIM=0`: delegates to the legacy per-process runtime
   * (Elgato host, deprecated).
   */
  public async loadElgatoPlugin(pluginId: string): Promise<boolean> {
    if (isShimEnabled()) {
      return this.loadElgatoPluginShim(pluginId);
    }
    return this.loadElgatoPluginLegacy(pluginId);
  }

  /**
   * Lazy shim registration: publishes the action index + handlers
   * that activate the Worker on the first press (spawns nothing).
   */
  public async loadElgatoPluginShim(pluginId: string): Promise<boolean> {
    let manifest = this.readDiskManifest(pluginId);
    if (!manifest || !this.isElgatoPlugin(manifest)) return false;
    const id = manifest.id ?? pluginId;
    const pluginsDir = getPluginsDir();
    const pluginDir = path.join(pluginsDir, folderForId(id));
    // Lazy migration: installation from the host era without a bridge (or
    // with a stale bridge format) → regenerate.
    if (manifest.main !== 'shim-bridge.js' || manifest?.['x-elgato']?.shim?.version !== SHIM_BRIDGE_VERSION) {
      this.emitProgress(id, 'load', 'Migrando plugin Elgato al shim…');
      try {
        if (!ensureShimBridge(pluginDir)) throw new Error('sin bridge regenerable');
        manifest = this.readDiskManifest(id) ?? manifest;
      } catch (e) {
        const msg = `Plugin Elgato ${id} sin bridge ejecutable: ${e instanceof Error ? e.message : String(e)} (needs-manual)`;
        try { this.db.setPluginStatus(id, 'needs-manual', msg); } catch {}
        try {
          this.broadcaster?.broadcast('plugin.status', { pluginId: id, status: 'needs-manual', error: msg }, 'plugins');
          this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: false, reason: 'no-shim-bridge' }, 'plugins');
        } catch {}
        this.emitProgress(id, 'error', msg);
        this.registerErrorHandlers(id, manifest, msg);
        this.loadedPlugins.set(id, this.makeLoadedPlugin(id, manifest, pluginDir));
        return false;
      }
    }
    for (const [k] of [...this.pluginActions.keys()]) {
      if (k.startsWith(`${id}.`)) this.pluginActions.delete(k);
    }
    manifest.actions.forEach((action: PluginAction) => {
      const fullActionId = `${id}.${action.id}`;
      this.pluginActions.set(fullActionId, ensureActionI18n({ ...action, id: fullActionId }) as any);
    });
    this.registerLazyHandlers(id, manifest);
    this.elgatoLazy.add(id);
    this.elgatoVisuals.set(id, new Map());
    this.elgatoLastUsed.set(id, Date.now());
    this.loadedPlugins.set(id, this.makeLoadedPlugin(id, manifest, pluginDir));
    this.pluginErrors.delete(id);
    try { this.db.setPluginStatus(id, 'active', null); } catch {}
    try {
      this.broadcaster?.broadcast('plugin.status', { pluginId: id, status: 'active', runtime: 'elgato-shim' }, 'plugins');
      this.broadcaster?.broadcast('plugin.install-progress', { key: id, stage: 'done', message: 'Elgato listo (shim perezoso)', ts: Date.now() }, 'plugins');
      this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: false, loaded: true, lazy: true }, 'plugins');
    } catch {}
    console.log(`✓ Loaded Elgato plugin (shim perezoso): ${manifest.name} v${manifest.version}`);
    return true;
  }

  /** Handlers that activate the Worker on the first press. */
  private registerLazyHandlers(id: string, manifest: any): void {
    for (const action of (manifest?.actions ?? []) as any[]) {
      const fullActionId = `${id}.${(action as any).id}`;
      if (this.externalHandlers.has(fullActionId)) {
        this.externalHandlers.delete(fullActionId);
        this.onExternalActionUnregistered?.(fullActionId);
      }
      const lazy = async (params: any, context: any) => {
        if (this.elgatoLazy.has(id)) {
          await this.activateElgatoWorker(id);
        }
        const current = this.externalHandlers.get(fullActionId);
        if (!current || (current as any).__ldLazy) {
          throw new Error(`Plugin Elgato ${id} no disponible (Worker sin activar)`);
        }
        return (current as Function)(params, context);
      };
      (lazy as any).__ldLazy = true;
      this.externalHandlers.set(fullActionId, lazy);
      this.onExternalActionRegistered?.(fullActionId, lazy);
      console.log(`Registered Elgato (shim) lazy action handler: ${fullActionId}`);
    }
  }

  /** Creates the shim Worker (once; concurrent calls share the flight). */
  private async activateElgatoWorker(id: string): Promise<void> {
    const inflight = this.elgatoActivating.get(id);
    if (inflight) {
      await inflight;
      return;
    }
    const p = this.doActivateElgatoWorker(id);
    this.elgatoActivating.set(id, p);
    try {
      await p;
    } finally {
      this.elgatoActivating.delete(id);
    }
  }

  private async doActivateElgatoWorker(id: string): Promise<void> {
    this.elgatoLazy.delete(id);
    const ok = await this.loadExternalPlugin(id, { force: true, skipElgatoDelegation: true });
    if (!ok) {
      // The worker failed: loadExternalPlugin already registered error handlers.
      throw new Error(this.getPluginError(id) ?? `No se pudo activar el Worker de ${id}`);
    }
    this.wrapElgatoHandlers(id);
    this.touchElgato(id);
    try {
      this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: true, lazy: false }, 'plugins');
    } catch {}
  }

  /** Wraps the real handlers: activity touch + visuals cache. */
  private wrapElgatoHandlers(id: string): void {
    const plugin = this.loadedPlugins.get(id);
    const actions = plugin?.manifest.actions ?? this.readDiskManifest(id)?.actions ?? [];
    for (const action of actions as any[]) {
      const fullActionId = `${id}.${(action as any).id}`;
      const real = this.externalHandlers.get(fullActionId);
      if (!real || (real as any).__ldLazy || (real as any).__ldWrapped) continue;
      const wrapped = async (params: any, context: any) => {
        this.touchElgato(id);
        let res: any;
        try {
          res = await (real as Function)(params, context);
        } finally {
          this.touchElgato(id);
        }
        try {
          // The bridge returns { visuals, context }: cache for elgato-state
          // without an extra channel to the Worker.
          if (res && typeof res === 'object' && (res as any).visuals && (res as any).context) {
            let byCtx = this.elgatoVisuals.get(id);
            if (!byCtx) {
              byCtx = new Map();
              this.elgatoVisuals.set(id, byCtx);
            }
            byCtx.set(String((res as any).context), (res as any).visuals);
          }
        } catch {}
        return res;
      };
      (wrapped as any).__ldWrapped = true;
      this.externalHandlers.delete(fullActionId);
      this.onExternalActionUnregistered?.(fullActionId);
      this.externalHandlers.set(fullActionId, wrapped);
      this.onExternalActionRegistered?.(fullActionId, wrapped);
    }
  }

  /** Activity: rearms the inactivity stop (60s without use). */
  private touchElgato(id: string): void {
    this.elgatoLastUsed.set(id, Date.now());
    const prev = this.elgatoIdleTimers.get(id);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.elgatoIdleTimers.delete(id);
      void this.reapElgatoWorker(id);
    }, SHIM_IDLE_MS);
    try { (timer as any)?.unref?.(); } catch {}
    this.elgatoIdleTimers.set(id, timer);
  }

  /**
   * Inactivity stop: terminates the Worker and returns to lazy handlers
   * (the index and visuals are preserved). The next
   * press reactivates it without intervention.
   */
  private async reapElgatoWorker(id: string): Promise<void> {
    try {
      if (Date.now() - (this.elgatoLastUsed.get(id) ?? 0) < SHIM_IDLE_MS) return;
      const worker = this.externalWorkers.get(id);
      if (!worker) return;
      try { worker.terminate(); } catch {}
      this.externalWorkers.delete(id);
      this.elgatoLazy.add(id);
      const manifest = this.readDiskManifest(id);
      if (manifest) this.registerLazyHandlers(id, manifest);
      try {
        this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: false, idle: true }, 'plugins');
      } catch {}
      console.log(`Elgato shim ${id}: Worker liberado por inactividad`);
    } catch (e) {
      console.error(`reapElgatoWorker ${id} falló:`, e);
    }
  }

  /**
   * Legacy per-process startup (Elgato phase-2 host). DEPRECATED: only with
   * `BUNDECK_ELGATO_SHIM=0`. Unmaintained: the shim is the path.
   */
  public async loadElgatoPluginLegacy(pluginId: string): Promise<boolean> {
    const manifest = this.readDiskManifest(pluginId);
    if (!manifest || !this.isElgatoPlugin(manifest)) return false;
    const id = manifest.id ?? pluginId;
    const pluginsDir = getPluginsDir();
    const pluginDir = path.join(pluginsDir, folderForId(id));
    this.emitProgress(id, 'load', 'Arrancando runtime Elgato…');
    try { this.db.setPluginStatus(id, 'elgato-starting', null); } catch {}

    let manager: any = null;
    try {
      manager = await this.getElgatoManager();
    } catch (e) {
      const msg = `Runtime Elgato aún no disponible: ${e instanceof Error ? e.message : String(e)} (listo para activar con runtime Elgato)`;
      try { this.db.setPluginStatus(id, 'elgato-stopped', msg); } catch {}
      try {
        this.broadcaster?.broadcast('plugin.status', { pluginId: id, status: 'elgato-stopped', error: msg }, 'plugins');
        this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: false, reason: 'runtime-missing' }, 'plugins');
      } catch {}
      this.emitProgress(id, 'error', msg);
      return false;
    }

    // Original Elgato manifest (for action UUIDs and CodePath).
    let elgatoRaw: any = null;
    try {
      const p = path.join(pluginDir, 'elgato-manifest.json');
      if (fs.existsSync(p)) elgatoRaw = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    } catch {}
    // BunDeck actionId -> Elgato UUID map (recomputed from the original manifest).
    let uuidOf = new Map<string, string>();
    try {
      const { analyzeElgatoManifest } = (await import('./elgato/manifest')) as any;
      if (elgatoRaw && typeof analyzeElgatoManifest === 'function') {
        const rep = analyzeElgatoManifest(elgatoRaw);
        for (const a of rep?.actions ?? []) {
          if (a?.status === 'ok' && a?.id && a?.uuid) uuidOf.set(a.id, a.uuid);
        }
      }
    } catch {}
    if (uuidOf.size === 0 && Array.isArray(manifest['x-elgato']?.originalActions)) {
      // Fallback: align by order with the original UUIDs.
      const origs = manifest['x-elgato'].originalActions as string[];
      manifest.actions?.forEach((a: any, i: number) => {
        if (a?.id && origs[i]) uuidOf.set(a.id, origs[i]);
      });
    }

    const pushState = (extra: any = {}) => {
      try {
        const live = typeof manager?.isRunning === 'function' ? manager.isRunning(id) : true;
        this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: live, ...extra }, 'plugins');
      } catch {}
    };

    try {
      // The host resolves CodePath per platform from the original manifest.
      const rawForStart = elgatoRaw ?? { CodePath: manifest['x-elgato']?.codePath };
      await manager.start(id, rawForStart);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.pluginErrors.set(id, msg);
      try { this.db.setPluginStatus(id, 'error', msg); } catch {}
      try {
        this.broadcaster?.broadcast('plugin.status', { pluginId: id, status: 'error', error: msg }, 'plugins');
        this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: false, error: msg }, 'plugins');
      } catch {}
      this.emitProgress(id, 'error', msg);
      this.registerErrorHandlers(id, manifest, msg);
      this.loadedPlugins.set(id, this.makeLoadedPlugin(id, manifest, pluginDir));
      console.error(`Plugin Elgato ${id} en error (loader sigue vivo):`, msg);
      return false;
    }

    // Action index + keyDown+keyUp handlers delegated to the runtime.
    for (const [k] of [...this.pluginActions.keys()]) {
      if (k.startsWith(`${id}.`)) this.pluginActions.delete(k);
    }
    const fireKey = async (actionId: string, params: any, context: any) => {
      const elgatoUuid = uuidOf.get(actionId) ?? actionId;
      // Stable Elgato context per button+action: the first send triggers
      // willAppear in the host and subsequent ones reuse the context.
      const buttonId = (context as any)?.buttonId ?? 'deck';
      const ctx = `ld:${id}:${actionId}:${buttonId}`;
      const down = manager.sendKey(id, elgatoUuid, ctx, 'keyDown');
      const up = manager.sendKey(id, elgatoUuid, ctx, 'keyUp');
      if (!down || !up) {
        throw new Error(`Plugin Elgato ${id} no aceptó la pulsación (¿runtime detenido?)`);
      }
      return { ok: true };
    };
    manifest.actions.forEach((action: PluginAction) => {
      const fullActionId = `${id}.${action.id}`;
      this.pluginActions.set(fullActionId, ensureActionI18n({ ...action, id: fullActionId }) as any);
      if (this.externalHandlers.has(fullActionId)) {
        this.externalHandlers.delete(fullActionId);
        this.onExternalActionUnregistered?.(fullActionId);
      }
      const handler = (params: any, context: any) => fireKey(action.id, params, context);
      this.externalHandlers.set(fullActionId, handler);
      this.onExternalActionRegistered?.(fullActionId, handler);
      console.log(`Registered Elgato action handler: ${fullActionId}`);
    });

    this.pluginErrors.delete(id);
    this.elgatoRunning.add(id);
    this.loadedPlugins.set(id, this.makeLoadedPlugin(id, manifest, pluginDir));
    // Announce a virtual context per action (willAppear without pressing) so that
    // the plugin starts its render as soon as it is activated (DeckCal does
    // polling and setTitle/setImage as soon as it sees willAppear).
    try {
      if (typeof manager.ensureContext === 'function') {
        for (const [actionId, elgatoUuid] of uuidOf.entries()) {
          try { manager.ensureContext(id, elgatoUuid, `ld:${id}:${actionId}:deck`); } catch {}
        }
      }
    } catch {}
    try { this.db.setPluginStatus(id, 'active', null); } catch {}
    try {
      this.broadcaster?.broadcast('plugin.status', { pluginId: id, status: 'active', runtime: 'elgato' }, 'plugins');
      this.broadcaster?.broadcast('plugin.install-progress', { key: id, stage: 'done', message: 'Runtime Elgato activo', ts: Date.now() }, 'plugins');
    } catch {}
    pushState();
    console.log(`✓ Loaded Elgato plugin (runtime fase 2): ${manifest.name} v${manifest.version}`);
    return true;
  }

  /** Stops an Elgato plugin and cleans up its index. Does not drop it if the runtime is missing. */
  public unloadElgatoPlugin(pluginId: string): void {
    const id = this.resolveCanonicalId(pluginId);
    if (isShimEnabled()) {
      // Shim: stop the timer, terminate the Worker if it exists and remove
      // the index. No per-process manager.
      const timer = this.elgatoIdleTimers.get(id);
      if (timer) {
        clearTimeout(timer);
        this.elgatoIdleTimers.delete(id);
      }
      const worker = this.externalWorkers.get(id);
      if (worker) {
        try { worker.terminate(); } catch (e) { console.error(`Error terminating Elgato worker ${id}:`, e); }
        this.externalWorkers.delete(id);
      }
      this.elgatoLazy.delete(id);
      this.elgatoLastUsed.delete(id);
      this.elgatoVisuals.delete(id);
      this.elgatoActivating.delete(id);
      try {
        const plugin = this.loadedPlugins.get(id);
        const actions = plugin?.manifest.actions ?? this.readDiskManifest(id)?.actions ?? [];
        for (const action of actions as any[]) {
          const fullActionId = `${id}.${(action as any).id}`;
          this.pluginActions.delete(fullActionId);
          if (this.externalHandlers.has(fullActionId)) {
            this.externalHandlers.delete(fullActionId);
            this.onExternalActionUnregistered?.(fullActionId);
          }
        }
      } catch {}
      this.pluginErrors.delete(id);
      this.elgatoRunning.delete(id);
      this.loadedPlugins.delete(id);
      try {
        this.broadcaster?.broadcast('plugin.status', { pluginId: id, status: 'elgato-stopped' }, 'plugins');
        this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: false }, 'plugins');
      } catch {}
      console.log(`✓ Unloaded Elgato plugin (shim): ${id}`);
      return;
    }
    // Legacy stop of the per-process runtime (best-effort, no import if there is no manager).
    const m = this.elgatoManager;
    if (m && typeof m.stop === 'function') {
      void (async () => { try { await m.stop(id); } catch {} })();
    }
    try {
      const plugin = this.loadedPlugins.get(id);
      const actions = plugin?.manifest.actions ?? this.readDiskManifest(id)?.actions ?? [];
      for (const action of actions as any[]) {
        const fullActionId = `${id}.${(action as any).id}`;
        this.pluginActions.delete(fullActionId);
        if (this.externalHandlers.has(fullActionId)) {
          this.externalHandlers.delete(fullActionId);
          this.onExternalActionUnregistered?.(fullActionId);
        }
      }
    } catch {}
    this.pluginErrors.delete(id);
    this.elgatoRunning.delete(id);
    this.loadedPlugins.delete(id);
    try {
      this.broadcaster?.broadcast('plugin.status', { pluginId: id, status: 'elgato-stopped' }, 'plugins');
      this.broadcaster?.broadcast('elgato.state', { pluginId: id, running: false }, 'plugins');
    } catch {}
    console.log(`✓ Unloaded Elgato plugin: ${id}`);
  }

  /**
   * Elgato state for the UI.
   * - Shim: `running` = live Worker (lazy/inactivity), `state` =
   *   visuals cached per context from the last press (no
   *   extra channel to the Worker).
   * - Legacy (`BUNDECK_ELGATO_SHIM=0`): snapshot from the per-process manager.
   * Only reads the already-created manager: no side effects or new imports.
   */
  public async getElgatoState(pluginId: string, actionUUID?: string): Promise<any> {
    const id = this.resolveCanonicalId(pluginId);
    if (isShimEnabled()) {
      const byCtx = this.elgatoVisuals.get(id) ?? new Map<string, any>();
      const running = this.externalWorkers.has(id) && !this.elgatoLazy.has(id);
      const contexts = [...byCtx.entries()].map(([context, state]) => ({ context, state }));
      let manifest: any = null;
      try { manifest = this.readDiskManifest(id); } catch {}
      return {
        pluginId: id,
        elgato: this.isElgatoPlugin(manifest),
        running,
        loaded: this.loadedPlugins.has(id),
        lazy: this.elgatoLazy.has(id),
        shim: true,
        lastUsed: this.elgatoLastUsed.get(id) ?? null,
        action: actionUUID ?? null,
        state: { contexts },
      };
    }
    const manager = this.elgatoManager;
    let running = this.elgatoRunning.has(id);
    let runtimeState: any = null;
    try {
      if (manager && typeof manager.isRunning === 'function') running = manager.isRunning(id);
      if (manager && actionUUID !== undefined && typeof manager.getStateForAction === 'function') {
        runtimeState = manager.getStateForAction(id, actionUUID);
      } else if (manager && typeof manager.getContexts === 'function') {
        const ctxs = manager.getContexts(id) ?? [];
        runtimeState = {
          contexts: ctxs.map((c: string) => ({
            context: c,
            state: typeof manager.getStateForAction === 'function'
              ? manager.getStateForAction(id, c)
              : null,
          })),
        };
      }
    } catch { runtimeState = null; }
    let manifest: any = null;
    try { manifest = this.readDiskManifest(id); } catch {}
    return {
      pluginId: id,
      elgato: this.isElgatoPlugin(manifest),
      running,
      loaded: this.loadedPlugins.has(id),
      action: actionUUID ?? null,
      state: runtimeState,
    };
  }

  /** Handlers that fail with the registration error: the plugin exists but does not run. */
  private registerErrorHandlers(pluginId: string, manifest: PluginManifestV2, errMsg: string): void {
    manifest.actions.forEach((action: PluginAction) => {
      const fullActionId = `${pluginId}.${action.id}`;
      this.pluginActions.set(fullActionId, ensureActionI18n({ ...action, id: fullActionId }) as any);
      const handler = async () => { throw new Error(`Plugin ${pluginId} en error: ${errMsg}`); };
      if (this.externalHandlers.has(fullActionId)) this.onExternalActionUnregistered?.(fullActionId);
      this.externalHandlers.set(fullActionId, handler);
      this.onExternalActionRegistered?.(fullActionId, handler);
    });
  }

  private makeLoadedPlugin(pluginId: string, manifest: PluginManifestV2, pluginPath: string): LoadedPlugin {
    return {
      manifest,
      module: { unload: () => this.unloadPlugin(pluginId) },
      path: pluginPath,
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as LoadedPlugin;
  }

  public async reloadPlugin(pluginId: string): Promise<boolean> {
    if (this.installing.has(folderForId(pluginId))) return false;
    const id = this.resolveCanonicalId(pluginId);
    if (this.loadedPlugins.has(id)) this.unloadPlugin(id);
    return this.loadPlugin(id, { force: true });
  }

  private resolveCanonicalId(input: string): string {
    // Accepts both an id and a folder name
    if (this.loadedPlugins.has(input)) return input;
    try {
      const rec = this.db.getPlugin(input) as any;
      if (rec) return rec.id;
    } catch {}
    // Search by sanitized folder
    try {
      const all = this.db.getPlugins();
      const found = all.find((p: any) => folderForId(p.id) === input);
      if (found) return found.id;
    } catch {}
    return input;
  }

  public unloadPlugin(pluginId: string): void {
    const id = this.resolveCanonicalId(pluginId);
    // Elgato phase-2 delegation (by running set or by manifest on disk).
    if (this.elgatoRunning.has(id)) { this.unloadElgatoPlugin(id); return; }
    try {
      const m = this.readDiskManifest(id);
      if (m && this.isElgatoPlugin(m) && this.loadedPlugins.has(id)) { this.unloadElgatoPlugin(id); return; }
    } catch {}
    const plugin = this.loadedPlugins.get(id);
    if (!plugin) return;

    // Terminate the worker: clean reload/unload, no accumulated modules in memory.
    const worker = this.externalWorkers.get(id);
    if (worker) {
      try { worker.terminate(); } catch (e) { console.error(`Error terminating worker ${id}:`, e); }
      this.externalWorkers.delete(id);
    }
    this.pluginErrors.delete(id);

    // Remove actions from the index and external handlers
    try {
      plugin.manifest.actions.forEach((action) => {
        const fullActionId = `${id}.${action.id}`;
        this.pluginActions.delete(fullActionId);
        if (this.externalHandlers.has(fullActionId)) {
          this.externalHandlers.delete(fullActionId);
          this.onExternalActionUnregistered?.(fullActionId);
        }
      });
    } catch {}

    this.loadedPlugins.delete(id);
    console.log(`✓ Unloaded plugin: ${id}`);
  }

  // For ActionRunner: get the external handler if it exists
  public getExternalHandler(fullActionId: string): Function | undefined {
    return this.externalHandlers.get(fullActionId);
  }

  public getExternalHandlers(): Map<string, Function> {
    return new Map(this.externalHandlers);
  }

  // Public getters (compat)
  public getLoadedPlugins(): Map<string, LoadedPlugin> { return this.loadedPlugins; }
  public getPluginActions(): Map<string, PluginAction> { return this.pluginActions; }
  public getPlugin(pluginId: string): LoadedPlugin | undefined { return this.loadedPlugins.get(this.resolveCanonicalId(pluginId)); }
  public getAction(actionId: string): PluginAction | undefined { return this.pluginActions.get(actionId); }

  // ---------- marketplace lifecycle ----------

  public async enablePlugin(pluginId: string): Promise<boolean> {
    if (isBuiltIn(pluginId)) {
      this.db.setPluginEnabled(pluginId, true);
      try { this.db.setPluginStatus(pluginId, 'active', null); } catch {}
      await this.loadPlugin(pluginId, { force: true });
      this.broadcaster?.broadcast('plugin.enabled', { pluginId, enabled: true }, 'plugins');
      // External override: notify as installed to refresh actions.
      try {
        const rec = this.db.getPlugin(pluginId) as any;
        if ((rec?.source_type && rec.source_type !== 'builtin') || this.readDiskManifest(pluginId)) {
          this.broadcaster?.broadcast('plugin.installed', { pluginId, plugin: this.db.getPlugin(pluginId) }, 'plugins');
        }
      } catch {}
      return true;
    }
    const rec = this.db.getPlugin(pluginId) as any;
    if (!rec) throw new Error(`Plugin desconocido: ${pluginId}`);
    // Elgato delegation: the shim uses the current Worker (legacy per-process
    // only with BUNDECK_ELGATO_SHIM=0).
    try {
      let m: any = null;
      try { m = typeof rec.manifest === 'string' ? JSON.parse(rec.manifest) : rec.manifest; } catch {}
      if (!this.isElgatoPlugin(m)) m = this.readDiskManifest(pluginId);
      if (m && this.isElgatoPlugin(m)) {
        this.db.setPluginEnabled(pluginId, true);
        const elgOk = await this.loadElgatoPlugin((m as any).id ?? pluginId);
        // loadElgatoPlugin already emitted plugin.status/elgato.state + install-progress.
        this.broadcaster?.broadcast('plugin.enabled', { pluginId, enabled: true }, 'plugins');
        if (elgOk) {
          this.broadcaster?.broadcast('plugin.installed', { pluginId, plugin: this.db.getPlugin(pluginId) }, 'plugins');
        } else {
          // Safety: if startup failed without progress (early return),
          // close the "Starting…" banner with a visible error.
          const err = this.getPluginError((m as any).id ?? pluginId) ?? 'fallo al arrancar el runtime Elgato';
          this.emitProgress((m as any).id ?? pluginId, 'error', err);
        }
        return elgOk;
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`Failed to enable Elgato plugin ${pluginId}:`, e);
      try { this.db.setPluginStatus(pluginId, 'error', msg); } catch {}
      this.emitProgress(pluginId, 'error', msg);
      return false;
    }
    this.db.setPluginEnabled(pluginId, true);
    const ok = await this.loadPlugin(pluginId, { force: true });
    if (ok) {
      try { this.db.setPluginStatus(pluginId, 'active', null); } catch {}
      this.broadcaster?.broadcast('plugin.enabled', { pluginId, enabled: true }, 'plugins');
      this.broadcaster?.broadcast('plugin.installed', { pluginId, plugin: this.db.getPlugin(pluginId) }, 'plugins');
    } else {
      const err = this.getPluginError(pluginId) ?? 'fallo al cargar';
      try { this.db.setPluginStatus(pluginId, 'error', err); } catch {}
      this.broadcaster?.broadcast('plugin.status', { pluginId, status: 'error', error: err }, 'plugins');
      this.emitProgress(pluginId, 'error', err);
    }
    return ok;
  }

  public async disablePlugin(pluginId: string): Promise<boolean> {
    // Elgato phase-2 delegation: stop the runtime instead of the Worker.
    const cid = this.resolveCanonicalId(pluginId);
    let isElg = this.elgatoRunning.has(cid);
    if (!isElg) {
      try {
        const m = this.readDiskManifest(cid);
        isElg = !!(m && this.isElgatoPlugin(m));
      } catch { isElg = false; }
    }
    if (isElg) this.unloadElgatoPlugin(cid);
    else this.unloadPlugin(cid);
    try {
      this.db.setPluginEnabled(pluginId, false);
      try { this.db.setPluginStatus(pluginId, 'disabled', null); } catch {}
    } catch (e) {
      throw e;
    }
    this.broadcaster?.broadcast('plugin.enabled', { pluginId, enabled: false }, 'plugins');
    return true;
  }

  public listDetailed(): any[] {
    let records: any[] = [];
    try { records = this.db.getPlugins(); } catch { records = []; }
    return records.map((r: any) => {
      const manifest = typeof r.manifest === 'string' ? JSON.parse(r.manifest) : r.manifest;
      const loaded = this.loadedPlugins.has(r.id);
      const actions = manifest?.actions ?? [];
      const elgato = this.isElgatoPlugin(manifest);
      // Generic configuration state (future-proof):
      // any plugin with settingsSchema.required enters the gating.
      let configured = true;
      let missing: string[] = [];
      let requiresConfiguration = false;
      try {
        const values = this.db.getPluginSettings(manifest?.id ?? r.id);
        const st = getPluginConfiguredStatus(manifest, values);
        configured = st.configured;
        missing = st.missing;
        requiresConfiguration = st.requiresConfiguration;
      } catch { /* no DB: assumed configured */ }
      return {
        id: r.id,
        name: r.name ?? manifest?.name ?? r.id,
        version: r.version ?? manifest?.version ?? '?',
        description: manifest?.description ?? '',
        author: manifest?.author ?? '',
        enabled: Number(r.enabled) === 1,
        loaded,
        elgato,
        elgatoRunning: this.elgatoRunning.has(r.id),
        status: r.status ?? (loaded ? 'active' : (Number(r.enabled) === 1 ? 'active' : 'disabled')),
        lastError: r.last_error ?? this.pluginErrors.get(r.id) ?? null,
        sourceType: r.source_type ?? (isBuiltIn(r.id) ? 'builtin' : null),
        origin: r.origin ?? null,
        ref: r.ref ?? null,
        commit: r.commit_sha ?? r.commit ?? null,
        checksum: r.checksum ?? null,
        previousVersion: r.previous_version ?? null,
        updates: manifest?.updates ?? null,
        updateUrl: manifest?.updates?.url ?? manifest?.updateUrl ?? (typeof manifest?.repository === 'string' ? manifest.repository : (manifest?.repository?.url ?? null)),
        overridden: isBuiltIn(r.id) && !!r.source_type && r.source_type !== 'builtin',
        builtinVersion: isBuiltIn(r.id) && r.source_type !== 'builtin'
          ? (getNativeManifests().find((m: any) => m?.id === r.id) as any)?.version ?? null
          : null,
        actionsCount: actions.length,
        actions: actions.map((a: any) => a.id),
        manifest,
        privileged: (manifest?.permissions ?? []).some((p: string) => p === 'shell' || p === 'system' || p === 'filesystem'),
        hasSettings: !!(manifest?.settingsSchema ?? manifest?.ui?.settingsSchema),
        hasInstructions: typeof manifest?.instructions === 'string' && manifest.instructions.length > 0,
        configured,
        missing,
        requiresConfiguration,
        oauth: manifest?.oauth ?? null,
        installedAt: r.installed_at ?? null,
        updatedAt: r.updated_at ?? null,
      };
    });
  }

  /** General plugin settings: schema + instructions + current values. */
  public getPluginSettingsBundle(pluginId: string): { schema: any | null; values: Record<string, string>; instructions: string | null; configured: boolean; missing: string[]; requiresConfiguration: boolean; oauth: any | null; secretFields: string[]; discordStatus?: DiscordBundleStatus | null; tuyaStatus?: TuyaBundleStatus | null } {
    const id = this.resolveCanonicalId(pluginId);
    const loaded = this.loadedPlugins.get(id);
    let manifest: any = loaded?.manifest;
    if (!manifest) {
      try {
        const rec = this.db.getPlugin(id) as any;
        manifest = rec ? (typeof rec.manifest === 'string' ? JSON.parse(rec.manifest) : rec.manifest) : null;
      } catch { manifest = null; }
    }
    if (!manifest) {
      // Fallback: the native's static manifest (empty DB or no record)
      try {
        manifest = getNativeManifests().find((m: any) => m.id === id) ?? null;
      } catch { manifest = null; }
    }
    if (!manifest) throw new Error(`Plugin desconocido: ${pluginId}`);
    const schema = manifest.settingsSchema ?? manifest.ui?.settingsSchema ?? null;
    const values = this.db.getPluginSettings(manifest.id ?? id);
    const st = getPluginConfiguredStatus(manifest, values);
    // Discord: REAL state instead of the generic one (the schema does not declare
    // `required`, so the generic would always say configured:true even though
    // it was never authorized). Read-only of saved settings, no network:
    // - no resolvable clientId → not-configured (not even zero-config applies)
    // - no token → needs-auth · expired token → token-expired
    // - with a valid token → authorized (the live `connected` vs `discord-closed`
    //   is resolved by the discord.status action via POST .../key).
    // Other plugins (Spotify included) use the generic contract intact.
    let configured = st.configured;
    let missing = st.missing;
    let requiresConfiguration = st.requiresConfiguration;
    let discordStatus: DiscordBundleStatus | null = null;
    let tuyaStatus: TuyaBundleStatus | null = null;
    try {
      if (manifest?.id === 'discord' || manifest?.oauth?.provider === 'discord') {
        const ds = getDiscordBundleStatus(values);
        configured = ds.configured;
        missing = ds.missing;
        requiresConfiguration = ds.requiresConfiguration;
        discordStatus = ds.status;
      } else if (manifest?.id === 'tuya' || manifest?.oauth?.provider === 'tuya') {
        // Tuya: linked = saved session (access+refresh+endpoint). Without
        // userCode the setting is missing; with userCode but no session it must be
        // linked via QR (the dialog shows its own section).
        const ts = getTuyaLinkStatus(values);
        const userCode = typeof values?.userCode === 'string' ? values.userCode.trim() : '';
        tuyaStatus = ts.status;
        missing = userCode ? [] : ['userCode'];
        configured = ts.linked && userCode.length > 0;
      }
    } catch { /* best-effort: falls back to the generic one */ }
    // Secure config flows: the UI uses `secretFields` to render password inputs
    // and not autocomplete/echo them in logs (they never travel in clear text over WS).
    let secretFields: string[] = [];
    try {
      secretFields = secretFieldsOf(schema);
    } catch { secretFields = []; }
    return {
      schema,
      values,
      instructions: typeof manifest.instructions === 'string' ? manifest.instructions : null,
      configured,
      missing,
      requiresConfiguration,
      oauth: manifest?.oauth ?? null,
      secretFields,
      ...(discordStatus !== null ? { discordStatus } : {}),
      ...(tuyaStatus !== null ? { tuyaStatus } : {}),
    };
  }

  /** Validates against the settingsSchema (required + types/enum) and saves. */
  public savePluginSettings(pluginId: string, values: Record<string, any>): Record<string, string> {
    for (const key of Object.keys(values ?? {})) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) throw new Error(`Clave de ajuste inválida: ${key}`);
    }
    const bundle = this.getPluginSettingsBundle(pluginId);
    const schema = bundle.schema;
    const merged = { ...bundle.values, ...Object.fromEntries(Object.entries(values ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== '')) };
    if (schema) {
      const required = Array.isArray(schema.required) ? schema.required : [];
      for (const key of required) {
        if (merged[key] === undefined || String(merged[key]).trim() === '') {
          throw new Error(`Ajuste requerido: ${key}`);
        }
      }
      const props = schema.properties ?? {};
      for (const [key, value] of Object.entries(values ?? {})) {
        if (value === null || value === undefined || value === '') continue; // delete: allowed
        const prop = props[key];
        if (!prop) continue; // extra key: saved anyway (compat)
        const t = prop.type;
        if (t === 'number' || t === 'integer') {
          const n = Number(value);
          if (!Number.isFinite(n)) throw new Error(`Ajuste ${key} debe ser número`);
          if (t === 'integer' && !Number.isInteger(n)) throw new Error(`Ajuste ${key} debe ser entero`);
          if (prop.minimum !== undefined && n < prop.minimum) throw new Error(`Ajuste ${key} mínimo ${prop.minimum}`);
          if (prop.maximum !== undefined && n > prop.maximum) throw new Error(`Ajuste ${key} máximo ${prop.maximum}`);
        } else if (t === 'boolean') {
          if (typeof value !== 'boolean' && value !== 'true' && value !== 'false' && value !== 0 && value !== 1) {
            throw new Error(`Ajuste ${key} debe ser booleano`);
          }
        } else if (t === 'string' && prop.enum && !(prop.enum as any[]).includes(value)) {
          throw new Error(`Ajuste ${key} debe ser uno de: ${(prop.enum as any[]).join(', ')}`);
        }
      }
    }
    const id = this.resolveCanonicalId(pluginId);
    const rec = this.db.getPlugin(id) as any;
    const canonicalId = rec?.id ?? (this.loadedPlugins.get(id)?.manifest.id ?? id);
    this.db.setPluginSettings(canonicalId, values ?? {});
    try {
      this.broadcaster?.broadcast('plugin.settings', { pluginId: canonicalId }, 'plugins');
    } catch {}
    // Home Assistant: reconnect the realtime watcher with the new config
    // (baseUrl/token). Best-effort: never breaks saving settings.
    if (canonicalId === 'homeassistant') {
      try {
        const mod = require('./plugins/homeassistant-watcher') as typeof import('./plugins/homeassistant-watcher');
        void mod.homeAssistantWatcher?.restart?.().catch(() => {});
      } catch {
        try {
          void (globalThis as any).__bundeckHAWatcher?.restart?.()?.catch?.(() => {});
        } catch { /* noop */ }
      }
    }
    // Smart-home LAN watcher: rescan targets + re-read settings when any of
    // the seven watched integrations changes (host/token/credentials).
    // Best-effort: never breaks saving settings.
    if (['tuya', 'tapo', 'hue-extra', 'govee', 'wled', 'shelly', 'nanoleaf'].includes(canonicalId)) {
      try {
        const mod = require('./plugins/smarthome-lan-watcher') as typeof import('./plugins/smarthome-lan-watcher');
        void mod.smartHomeLanWatcher?.restart?.().catch(() => {});
      } catch {
        try {
          void (globalThis as any).__bundeckSmartHomeWatcher?.restart?.()?.catch?.(() => {});
        } catch { /* noop */ }
      }
    }
    // Discord: reconnect the voice watcher with the new token/settings.
    // Best-effort: never breaks saving settings.
    if (canonicalId === 'discord') {
      try {
        const mod = require('./plugins/discord-voice-watcher') as typeof import('./plugins/discord-voice-watcher');
        void mod.discordVoiceWatcher?.restart?.().catch(() => {});
      } catch {
        try {
          void (globalThis as any).__bundeckDiscordVoiceWatcher?.restart?.()?.catch?.(() => {});
        } catch { /* noop */ }
      }
    }
    // OBS: reconnect the event watcher with the new settings
    // (host/port/password). Best-effort: never breaks saving settings.
    if (canonicalId === 'obs') {
      try {
        const mod = require('./plugins/obs-watcher') as typeof import('./plugins/obs-watcher');
        void mod.obsEventWatcher?.restart?.().catch(() => {});
      } catch {
        try {
          void (globalThis as any).__bundeckObsWatcher?.restart?.()?.catch?.(() => {});
        } catch { /* noop */ }
      }
    }
    return this.db.getPluginSettings(canonicalId);
  }

  public getStatus(pluginId: string): any {    const rec = this.db.getPlugin(pluginId) as any;
    if (!rec) return null;
    const manifest = typeof rec.manifest === 'string' ? JSON.parse(rec.manifest) : rec.manifest;
    return {
      id: rec.id,
      enabled: Number(rec.enabled) === 1,
      loaded: this.loadedPlugins.has(rec.id),
      elgato: this.isElgatoPlugin(manifest),
      elgatoRunning: this.elgatoRunning.has(rec.id),
      status: rec.status ?? (this.loadedPlugins.has(rec.id) ? 'active' : 'disabled'),
      lastError: rec.last_error ?? this.getPluginError(rec.id),
      version: rec.version,
      previousVersion: rec.previous_version ?? null,
      sourceType: rec.source_type ?? null,
      origin: rec.origin ?? null,
      ref: rec.ref ?? null,
      commit: rec.commit_sha ?? rec.commit ?? null,
      updates: manifest?.updates ?? null,
      updateUrl: manifest?.updates?.url ?? manifest?.updateUrl ?? (typeof manifest?.repository === 'string' ? manifest.repository : (manifest?.repository?.url ?? null)),
      overridden: isBuiltIn(rec.id) && !!rec.source_type && rec.source_type !== 'builtin',
      builtinVersion: isBuiltIn(rec.id) && rec.source_type !== 'builtin'
        ? (getNativeManifests().find((m: any) => m?.id === rec.id) as any)?.version ?? null
        : null,
      manifest,
      actions: (manifest?.actions ?? []).map((a: any) => a.id),
    };
  }

  // ----- atomic installation with staging -----

  private stageDirFor(folder: string): string {
    return path.join(getPluginsDir(), `.staging_${folder}_${Date.now()}`);
  }

  private backupDirFor(folder: string): string {
    return path.join(getPluginsDir(), `.backup_${folder}`);
  }

  private checksumOfFile(filePath: string): string {
    const data = fs.readFileSync(filePath);
    return createHash('sha256').update(data).digest('hex');
  }

  private checksumOfDir(dir: string): string {
    const h = createHash('sha256');
    const files = listFilesRecursive(dir).sort();
    for (const f of files) {
      const rel = path.relative(dir, f);
      h.update(rel);
      h.update(fs.readFileSync(f));
    }
    return h.digest('hex');
  }

  private readAndValidateStaged(stageDir: string, expectedId?: string): { manifest: PluginManifestV2; folder: string } {
    const found = findFileRecursive(stageDir, 'manifest.json');
    if (!found) throw new Error('Paquete sin manifest.json');
    const manifest = JSON.parse(fs.readFileSync(found, 'utf8').replace(/^\uFEFF/, ''));
    assertValidManifest(manifest);
    const folder = folderForId(manifest.id);
    if (expectedId && manifest.id !== expectedId && folderForId(expectedId) !== folder && expectedId !== folder) {
      throw new Error(`Manifest id ${manifest.id} no coincide con ${expectedId}`);
    }
    // The code must live next to the manifest (the same folder that contains it)
    const codeRoot = path.dirname(found);
    const mainCandidates = manifest.main ? [manifest.main, 'main.js', 'main.mjs', 'index.js'] : ['main.js', 'main.mjs', 'index.js'];
    const hasMain = mainCandidates.some((c: string) => !c.includes('..') && fs.existsSync(path.join(codeRoot, c)));
    if (!hasMain) throw new Error(`Paquete sin main (buscado ${mainCandidates.join(',')})`);
    // If the manifest is in a staging subfolder (zip with a root folder),
    // flatten: move the contents to the staging root for uniform activation
    if (path.resolve(codeRoot) !== path.resolve(stageDir)) {
      for (const ent of fs.readdirSync(codeRoot, { withFileTypes: true })) {
        const s = path.join(codeRoot, ent.name);
        const d = path.join(stageDir, ent.name);
        if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
        fs.renameSync(s, d);
      }
    }
    return { manifest, folder };
  }

  private checkEngine(manifest: PluginManifestV2, force?: boolean): void {
    if (manifest.engine && !satisfiesEngine(manifest.engine, BUNDECK_ENGINE_VERSION)) {
      const msg = `Plugin ${manifest.id} requiere BunDeck ${manifest.engine} (daemon ${BUNDECK_ENGINE_VERSION})`;
      if (!force) throw new Error(msg);
      console.warn(msg + ' — continuando por force');
    }
  }

  /**
   * Activates a BunDeck staging or delegates to the Elgato importer if the
   * package is a .sdPlugin (automatic detection: pasting an Elgato GitHub
   * URL works without a separate endpoint).
   */
  private async activateStagedOrElgato(
    stageDir: string,
    label: string,
    opts: InstallOptions & { expectedId?: string }
  ): Promise<string> {
    const { detectStagedType } = await import('./elgato/manifest');
    let detected: { kind: string };
    try {
      detected = detectStagedType(stageDir);
    } catch {
      detected = { kind: 'bundeck' };
    }
    if (detected.kind === 'elgato') {
      this.emitProgress(label, 'detect', 'Paquete Elgato detectado (.sdPlugin): importando…', opts.onProgress);
      const { importElgatoPlugin } = await import('./elgato/import');
      try {
        const res = await importElgatoPlugin(this.db, { dir: stageDir }, {
          onProgress: (s, m) => this.emitProgress(label, s, m, opts.onProgress),
        });
        try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
        this.emitProgress(res.pluginId, 'done', `Importado ${res.pluginId} (habilitado por defecto)`, opts.onProgress);
        // Auto-registration in the background (without blocking the HTTP response):
        // real progress (load → done/error) arrives over WS. With the shim,
        // registration is lazy (no Worker until the first press);
        // needs-manual stays enabled=0 for diagnostics.
        try {
          const rec = this.db.getPlugin(res.pluginId) as any;
          if (rec && Number(rec.enabled) === 1 && (rec.status === 'active' || rec.status === 'elgato-stopped')) {
            const m = this.readDiskManifest(res.pluginId);
            if (m && this.isElgatoPlugin(m)) void this.loadElgatoPlugin(res.pluginId).catch(() => {});
          }
        } catch {}
        return res.pluginId;
      } catch (e) {
        try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
        const msg = e instanceof Error ? e.message : String(e);
        this.emitProgress(label, 'error', msg, opts.onProgress);
        throw e;
      }
    }
    if (detected.kind === 'none') {
      const msg = 'Paquete sin manifest.json reconocible (ni BunDeck ni Elgato)';
      this.emitProgress(label, 'error', msg, opts.onProgress);
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
      throw new Error(msg);
    }
    try {
      return await this.activateStaged(stageDir, opts);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.emitProgress(label, 'error', msg, opts.onProgress);
      try { if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
      throw e;
    }
  }

  private async activateStaged(stageDir: string, opts: InstallOptions & { expectedId?: string }): Promise<string> {
    const { manifest, folder } = this.readAndValidateStaged(stageDir, opts.expectedId);
    const pluginId = manifest.id;
    this.emitProgress(pluginId, 'validate', `Manifest válido: ${manifest.name} v${manifest.version}`, opts.onProgress);
    if (isBuiltIn(pluginId)) {
      console.warn(`⚠️ Instalando override externo para built-in ${pluginId} v${manifest.version} (requiere plugins.allowBuiltinOverride=1 para cargarlo)`);
    }
    this.checkEngine(manifest, opts.force);
    const pluginsDir = getPluginsDir();
    const dest = path.join(pluginsDir, folder);
    const backup = this.backupDirFor(folder);
    const prevRec = this.db.getPlugin(pluginId) as any;
    const prevVersion = prevRec?.version ?? null;
    const prevManifest = prevRec?.manifest ?? null;
    const checksum = this.checksumOfDir(stageDir);

    if (prevRec && !opts.force && prevVersion && compareSemver(manifest.version, prevVersion) < 0) {
      throw new Error(`Downgrade ${prevVersion} → ${manifest.version} bloqueado (usa force para permitirlo)`);
    }

    this.installing.add(folder);
    this.installing.add(pluginId);
    this.emitProgress(pluginId, 'activate', 'Activando nueva versión…', opts.onProgress);
    // Unload the active version before touching disk
    if (this.loadedPlugins.has(pluginId)) this.unloadPlugin(pluginId);
    // Save a backup of the previous version (a single one)
    const hadDest = fs.existsSync(dest);
    try {
      if (hadDest) {
        if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true, force: true });
        fs.renameSync(dest, backup);
      }
      fs.renameSync(stageDir, dest);
    } catch (e) {
      // Immediate rollback if the swap fails
      try {
        if (fs.existsSync(dest) && !hadDest) fs.rmSync(dest, { recursive: true, force: true });
        if (hadDest && fs.existsSync(backup) && !fs.existsSync(dest)) fs.renameSync(backup, dest);
      } catch {}
      this.installing.delete(folder);
      this.installing.delete(pluginId);
      throw e;
    }

    // Persist the record
    const now = Date.now();
    const wantEnabled = opts.enabled ?? (prevRec ? Number(prevRec.enabled) === 1 : true);
    try {
      this.db.upsertPluginRecord({
        id: pluginId, name: manifest.name, version: manifest.version, manifest,
        enabled: wantEnabled ? 1 : 0,
        source_type: opts.sourceType ?? prevRec?.source_type ?? 'zip',
        origin: opts.origin ?? prevRec?.origin ?? null,
        ref: opts.ref ?? prevRec?.ref ?? null,
        commit: (opts as any).commit ?? prevRec?.commit ?? prevRec?.commit_sha ?? null,
        checksum,
        status: 'active',
        last_error: null,
        previous_version: prevVersion,
        previous_manifest: prevManifest,
      } as any);
      // explicit updated_at
      try { getDatabase().prepare('UPDATE plugins SET updated_at = ? WHERE id = ?').run(now, pluginId); } catch {}
    } catch (e) {
      // Revert the swap if the DB fails
      try {
        fs.rmSync(dest, { recursive: true, force: true });
        if (hadDest && fs.existsSync(backup)) fs.renameSync(backup, dest);
      } catch {}
      this.installing.delete(folder);
      this.installing.delete(pluginId);
      throw e;
    }
    this.installing.delete(folder);
    this.installing.delete(pluginId);

    // Load and verify: if startup fails, rollback to the backup
    const shouldEnable = opts.enabled ?? (prevRec ? Number(prevRec.enabled) === 1 : true);
    if (shouldEnable) {
      this.emitProgress(pluginId, 'load', 'Arrancando plugin…', opts.onProgress);
      const ok = await this.loadPlugin(pluginId, { force: true });
      if (!ok) {
        const err = this.getPluginError(pluginId) ?? 'fallo al arrancar tras instalar';
        console.error(`Activación falló para ${pluginId}, rollback: ${err}`);
        await this.rollbackPlugin(pluginId).catch(() => {});
        const msg = `Instalación revertida: ${err}`;
        this.emitProgress(pluginId, 'error', msg, opts.onProgress);
        throw new Error(msg);
      }
      this.broadcaster?.broadcast('plugin.installed', { pluginId, plugin: this.db.getPlugin(pluginId) }, 'plugins');
    } else {
      this.db.setPluginEnabled(pluginId, false);
    }
    // Clean up residual staging
    try { if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
    console.log(`✓ Installed plugin: ${pluginId} v${manifest.version}`);
    try { invalidateCatalog(); } catch {}
    this.emitProgress(pluginId, 'done', `Instalado ${manifest.name} v${manifest.version}`, opts.onProgress);
    return pluginId;
  }

  public async installPluginFromZip(zipPath: string, opts: InstallOptions = {}): Promise<string> {
    const pluginsDir = getPluginsDir();
    await fs.promises.mkdir(pluginsDir, { recursive: true });
    if (!fs.existsSync(zipPath)) throw new Error(`ZIP no encontrado: ${zipPath}`);

    const checksum = this.checksumOfFile(zipPath);
    if (opts.checksum && opts.checksum !== checksum) {
      throw new Error('Checksum del ZIP no coincide');
    }

    // Extract to staging (adm-zip if available, otherwise the system tar)
    const stage = path.join(pluginsDir, `.staging_zip_${Date.now()}`);
    fs.mkdirSync(stage, { recursive: true });
    const label = `file:${path.basename(zipPath)}`;
    try {
      this.emitProgress(label, 'extract', 'Extrayendo ZIP…', opts.onProgress);
      let AdmZip: any = null;
      try { AdmZip = (await import('adm-zip')).default; } catch {}
      if (AdmZip) {
        const zip = new AdmZip(zipPath);
        zip.extractAllTo(stage, true);
      } else {
        const proc = Bun.spawn(['tar', '-xf', zipPath, '-C', stage], { windowsHide: true,  stdout: 'pipe', stderr: 'pipe' });
        await proc.exited;
        if (proc.exitCode !== 0) {
          const err = await new Response(proc.stderr).text();
          throw new Error(`Extracción ZIP falló (instala adm-zip): ${err}`);
        }
      }
      const id = await this.activateStagedOrElgato(stage, label, {
        ...opts, sourceType: opts.sourceType ?? 'zip', origin: opts.origin ?? label,
      });
      // Save the package checksum
      try { getDatabase().prepare('UPDATE plugins SET checksum = ? WHERE id = ?').run(checksum, id); } catch {}
      return id;
    } catch (e) {
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch {}
      throw e;
    }
  }

  /** Installs from a local folder (useful for dev and tests): copies to staging and activates. */
  public async installPluginFromDirectory(srcDir: string, opts: InstallOptions = {}): Promise<string> {
    if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
      throw new Error(`Directorio no encontrado: ${srcDir}`);
    }
    const pluginsDir = getPluginsDir();
    await fs.promises.mkdir(pluginsDir, { recursive: true });
    const stage = path.join(pluginsDir, `.staging_dir_${Date.now()}`);
    fs.mkdirSync(stage, { recursive: true });
    const label = srcDir;
    try {
      this.emitProgress(label, 'extract', 'Copiando a staging…', opts.onProgress);
      copyRecursiveSync(srcDir, stage);
      return await this.activateStagedOrElgato(stage, label, {
        ...opts, sourceType: opts.sourceType ?? 'directory', origin: opts.origin ?? srcDir,
      });
    } catch (e) {
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch {}
      throw e;
    }
  }

  /** Installs/updates from a git repo (marketplace with pull). Clones to staging, does not pull over the active directory. */
  public async installPluginFromGit(url: string, opts: InstallOptions & { ref?: string } = {}): Promise<string> {
    if (!url || typeof url !== 'string') throw new Error('URL git requerida');
    if (url.includes('..') && !url.includes('://') && !url.startsWith('/') && !/^[A-Za-z]:\\/.test(url)) {
      throw new Error('URL git inválida');
    }
    const pluginsDir = getPluginsDir();
    await fs.promises.mkdir(pluginsDir, { recursive: true });
    const stage = path.join(pluginsDir, `.staging_git_${Date.now()}`);
    this.emitProgress(url, 'clone', `Clonando ${url}…`, opts.onProgress);
    // Versioned installation: if `ref` is a range (^1.0.0, >=2.0.0, *) it is
    // fully cloned, the best tag is chosen and checkout is done. If it is a
    // literal branch/tag it is cloned with --depth 1 as before.
    const wantsRange = typeof opts.ref === 'string' && isVersionRangeRef(opts.ref);
    const args = wantsRange ? ['clone', url, stage] : ['clone', '--depth', '1'];
    if (!wantsRange && opts.ref) args.push('--branch', opts.ref);
    if (!wantsRange) args.push(url, stage);
    let proc: any;
    try {
      proc = Bun.spawn(['git', ...args], { windowsHide: true,  stdout: 'pipe', stderr: 'pipe' });
      await proc.exited;
    } catch (e) {
      const msg = `No se pudo ejecutar git: ${e instanceof Error ? e.message : String(e)}`;
      this.emitProgress(url, 'error', msg, opts.onProgress);
      throw new Error(msg);
    }
    if (proc.exitCode !== 0) {
      const err = await new Response(proc.stderr).text();
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch {}
      const msg = `git clone falló: ${err.slice(0, 500)}`;
      this.emitProgress(url, 'error', msg, opts.onProgress);
      throw new Error(msg);
    }
    // Checkout of the best tag when a version range was requested.
    if (wantsRange) {
      try {
        const tagProc = Bun.spawn(['git', '-C', stage, 'tag', '--list'], { windowsHide: true,  stdout: 'pipe', stderr: 'pipe' });
        await tagProc.exited;
        const tags = tagProc.exitCode === 0 ? (await new Response(tagProc.stdout).text()).split('\n').map((t) => t.trim()).filter(Boolean) : [];
        const best = pickBestTag(tags, opts.ref!);
        if (best) {
          this.emitProgress(url, 'clone', `Fijando versión ${best} (rango ${opts.ref})…`, opts.onProgress);
          const coProc = Bun.spawn(['git', '-C', stage, 'checkout', '--quiet', best], { windowsHide: true,  stdout: 'pipe', stderr: 'pipe' });
          await coProc.exited;
          if (coProc.exitCode !== 0) {
            const err = await new Response(coProc.stderr).text();
            throw new Error(`checkout de ${best} falló: ${err.slice(0, 200)}`);
          }
        } else {
          this.emitProgress(url, 'clone', `Sin tags para el rango ${opts.ref}: usando HEAD`, opts.onProgress);
        }
      } catch (e) {
        // Best-effort: if checkout fails, continue with HEAD but with a warning.
        this.emitProgress(url, 'clone', `No se pudo fijar el rango ${opts.ref}, usando HEAD`, opts.onProgress);
      }
    }
    let commit: string | null = null;
    try {
      const p2 = Bun.spawn(['git', '-C', stage, 'rev-parse', 'HEAD'], { windowsHide: true,  stdout: 'pipe', stderr: 'pipe' });
      await p2.exited;
      if (p2.exitCode === 0) commit = (await new Response(p2.stdout).text()).trim() || null;
    } catch {}
    // Remove .git from staging so as not to drag history into the active directory
    try { fs.rmSync(path.join(stage, '.git'), { recursive: true, force: true }); } catch {}
    try {
      return await this.activateStagedOrElgato(stage, url, {
        ...opts, sourceType: 'git', origin: url, ref: opts.ref ?? null,
        ...(commit ? { commit } as any : {}),
      });
    } catch (e) {
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch {}
      throw e;
    }
  }

  /** Downloads a ZIP from a URL (marketplace) to a temp location and installs it, with real progress. */
  public async installPluginFromUrl(zipUrl: string, opts: InstallOptions = {}): Promise<string> {
    if (!/^https?:\/\//i.test(zipUrl)) throw new Error('URL debe ser http(s)');
    const prog = (s: string, m: string) => this.emitProgress(zipUrl, s, m, opts.onProgress);
    await fs.promises.mkdir(getPluginsDir(), { recursive: true });
    prog('download', 'Conectando…');
    let res: Response;
    try {
      res = await fetch(zipUrl);
    } catch (e) {
      const msg = `Descarga falló: ${e instanceof Error ? e.message : String(e)}`;
      this.emitProgress(zipUrl, 'error', msg, opts.onProgress);
      throw new Error(msg);
    }
    if (!res.ok) {
      const msg = `Descarga falló: HTTP ${res.status}`;
      this.emitProgress(zipUrl, 'error', msg, opts.onProgress);
      throw new Error(msg);
    }
    const total = Number(res.headers.get('content-length') ?? 0);
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    let lastPct = -1;
    try {
      const reader = res.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        if (loaded > 50 * 1024 * 1024) throw new Error('Paquete excede 50MB');
        if (total > 0) {
          const pct = Math.floor((loaded / total) * 100);
          if (pct !== lastPct && (pct % 5 === 0 || pct === 100)) {
            lastPct = pct;
            prog('download', `Descargando… ${pct}%`);
          }
        } else if (loaded % (1024 * 1024) < 64 * 1024) {
          prog('download', `Descargando… ${(loaded / 1048576).toFixed(1)} MB`);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.emitProgress(zipUrl, 'error', msg, opts.onProgress);
      throw e instanceof Error ? e : new Error(msg);
    }
    prog('download', `Descarga completa (${(loaded / 1048576).toFixed(1)} MB)`);
    const tmp = path.join(getPluginsDir(), `.download_${Date.now()}.zip`);
    const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    await fs.promises.writeFile(tmp, buf);
    try {
      return await this.installPluginFromZip(tmp, { ...opts, sourceType: opts.sourceType ?? 'marketplace', origin: opts.origin ?? zipUrl });
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  }

  /** Updates an already-installed plugin from git/URL/directory. */
  public async updatePlugin(pluginId: string, source: { url?: string; ref?: string; dir?: string; zipPath?: string; version?: string; force?: boolean; onProgress?: (stage: string, message: string) => void } = {}): Promise<string> {
    const rec = this.db.getPlugin(pluginId) as any;
    if (!rec) throw new Error(`Plugin desconocido: ${pluginId}`);
    // Built-ins: blocked unless a valid external override exists (already installed or
    // a folder on disk). The override is updated like a normal external one.
    if (isBuiltIn(pluginId)) {
      const diskManifest = this.readDiskManifest(pluginId);
      const hasOverride = (rec.source_type && rec.source_type !== 'builtin') || !!diskManifest;
      if (!hasOverride) throw new Error('Los built-in se actualizan con BunDeck, no desde marketplace');
    }
    const prog = source.onProgress;
    this.emitProgress(pluginId, 'clone', 'Buscando actualización…', prog);
    const prevVersion = rec.version;
    // Fallback: manifest.updates.url / updateUrl / repository if no url is passed
    let manifestUpdates: { url?: string; ref?: string } | null = null;
    try {
      const m = typeof rec.manifest === 'string' ? JSON.parse(rec.manifest) : rec.manifest;
      const u = (m as any)?.updates;
      const repo = (m as any)?.repository;
      const repoUrl = typeof repo === 'string' ? repo : (repo?.url ?? null);
      const url = (typeof u?.url === 'string' && u.url) || (typeof (m as any)?.updateUrl === 'string' && (m as any).updateUrl) || repoUrl || null;
      const ref = (typeof u?.ref === 'string' && u.ref) || null;
      if (url) manifestUpdates = { url, ref: ref ?? undefined };
    } catch { /* no manifest: continue with origin */ }
    const effUrl = source.url ?? manifestUpdates?.url ?? null;
    const effRef = source.ref ?? manifestUpdates?.ref ?? rec.ref ?? undefined;
    let id: string;
    if (source.zipPath) id = await this.installPluginFromZip(source.zipPath, { force: source.force, origin: rec.origin, sourceType: rec.source_type ?? 'zip', onProgress: prog });
    else if (source.dir) id = await this.installPluginFromDirectory(source.dir, { force: source.force, origin: rec.origin, sourceType: rec.source_type ?? 'directory', onProgress: prog });
    else if (effUrl && /\.zip(\?|#|$)/i.test(effUrl)) id = await this.installPluginFromUrl(effUrl, { force: source.force, origin: effUrl, sourceType: 'marketplace', onProgress: prog });
    else if (effUrl) id = await this.installPluginFromGit(effUrl, { force: source.force, ref: effRef, onProgress: prog });
    else if (rec.source_type === 'git' && rec.origin) id = await this.installPluginFromGit(rec.origin, { force: source.force, ref: source.ref ?? rec.ref ?? undefined, onProgress: prog });
    else throw new Error('Sin origen para actualizar: indica url, dir o zipPath');
    // Notice if there was no version change
    try {
      const now = this.db.getPlugin(id) as any;
      if (now && prevVersion && now.version === prevVersion) {
        console.log(`Update de ${id}: misma versión ${prevVersion} (reinstalado)`);
      }
    } catch {}
    return id;
  }

  /** Reverts to the previous version saved in the backup. */
  public async rollbackPlugin(pluginId: string): Promise<boolean> {
    const rec = this.db.getPlugin(pluginId) as any;
    if (!rec) throw new Error(`Plugin desconocido: ${pluginId}`);
    const folder = folderForId(pluginId);
    const dest = path.join(getPluginsDir(), folder);
    const backup = this.backupDirFor(folder);
    if (!rec.previous_version || !fs.existsSync(backup)) {
      throw new Error(`Sin versión previa para ${pluginId}`);
    }
    this.unloadPlugin(pluginId);
    this.installing.add(folder);
    try {
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(backup, dest);
    } finally {
      this.installing.delete(folder);
    }
    const manifestFile = path.join(dest, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, ''));
    this.db.upsertPluginRecord({
      id: pluginId, name: manifest.name, version: manifest.version, manifest,
      enabled: 1, status: 'active', last_error: null,
      previous_version: null, previous_manifest: null,
    } as any);
    const ok = await this.loadPlugin(pluginId, { force: true });
    this.broadcaster?.broadcast('plugin.installed', { pluginId, plugin: this.db.getPlugin(pluginId), rolledBack: true }, 'plugins');
    return ok;
  }

  public async uninstallPlugin(pluginId: string): Promise<boolean> {
    // Protect built-ins, except for an external override: uninstalling the override
    // restores the native one (does not delete the built-in).
    if (isBuiltIn(pluginId)) {
      const rec = this.db.getPlugin(pluginId) as any;
      const hasOverride =
        (rec?.source_type && rec.source_type !== 'builtin') || !!this.readDiskManifest(pluginId);
      if (!hasOverride) throw new Error(`No se puede desinstalar plugin built-in ${pluginId} (desactívalo si quieres)`);
      this.unloadPlugin(pluginId);
      const pluginsDir = getPluginsDir();
      for (const f of new Set([folderForId(pluginId), pluginId])) {
        try {
          const p = path.join(pluginsDir, f);
          if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
        } catch {}
      }
      try {
        for (const ent of fs.readdirSync(pluginsDir)) {
          if (ent.includes(folderForId(pluginId)) && isTempEntry(ent)) {
            fs.rmSync(path.join(pluginsDir, ent), { recursive: true, force: true });
          }
        }
      } catch {}
      // Restore the native one from code (without going through the seed).
      try {
        const native = getNativeManifests().find((m: any) => m?.id === pluginId) ?? null;
        if (native) {
          const prevEnabled = rec ? Number(rec.enabled) === 1 : true;
          this.db.upsertPluginRecord({
            id: pluginId, name: (native as any).name, version: (native as any).version, manifest: native,
            enabled: prevEnabled ? 1 : 0,
            source_type: 'builtin', origin: 'builtin', ref: null, commit: null, checksum: null,
            status: prevEnabled ? 'active' : 'disabled', last_error: null,
            previous_version: null, previous_manifest: null,
          } as any);
        } else {
          getDatabase().prepare('DELETE FROM plugins WHERE id = ?').run(pluginId);
        }
      } catch {}
      try { invalidateCatalog(); } catch {}
      await this.loadPlugin(pluginId, { force: true }).catch(() => false);
      try {
        this.broadcaster?.broadcast('plugin.uninstalled', { pluginId, restoredBuiltin: true }, 'plugins');
      } catch {}
      console.log(`✓ Uninstalled override, restaurado built-in: ${pluginId}`);
      return true;
    }

    this.unloadPlugin(pluginId);
    getDatabase().prepare('DELETE FROM plugins WHERE id = ?').run(pluginId);

    const pluginsDir = getPluginsDir();
    const folders = [folderForId(pluginId), pluginId];
    for (const f of new Set(folders)) {
      const pluginPath = path.join(pluginsDir, f);
      try {
        if (fs.existsSync(pluginPath)) {
          fs.rmSync(pluginPath, { recursive: true, force: true });
        }
      } catch (e) { console.warn(`No se pudo borrar archivos de ${pluginId}:`, e); }
    }
    // Clean up residual staging/backup
    try {
      for (const ent of fs.readdirSync(pluginsDir)) {
        if (ent.includes(folderForId(pluginId)) && isTempEntry(ent)) {
          fs.rmSync(path.join(pluginsDir, ent), { recursive: true, force: true });
        }
      }
    } catch {}
    try {
      // Clean up namespaced settings
      getDatabase().prepare("DELETE FROM settings WHERE key LIKE ?").run(`plugin.${pluginId}.%`);
    } catch (e) { console.warn(`No se pudo limpiar settings de ${pluginId}:`, e); }
    try { invalidateCatalog(); } catch {}

    try {
      this.broadcaster?.broadcast('plugin.uninstalled', { pluginId }, 'plugins');
    } catch {}
    console.log(`✓ Uninstalled plugin: ${pluginId}`);
    return true;
  }

  public dispose(): void {
    if (this.watcher) this.watcher.close();
    for (const id of [...this.elgatoRunning]) {
      try { this.unloadElgatoPlugin(id); } catch {}
    }
    this.elgatoRunning.clear();
    const m = this.elgatoManager;
    this.elgatoManager = null;
    if (m && typeof m.stopAll === 'function') {
      void (async () => { try { await m.stopAll(); } catch {} })();
    }
    for (const id of [...this.loadedPlugins.keys()]) this.unloadPlugin(id);
    for (const [, w] of this.externalWorkers) {
      try { w.terminate(); } catch {}
    }
    this.externalWorkers.clear();
    this.debounceTimers.forEach(t => clearTimeout(t));
    this.debounceTimers.clear();
  }
}

function findFileRecursive(dir: string, name: string): string | null {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return full;
    if (e.isDirectory() && !isTempEntry(e.name) && e.name !== '.git') {
      const found = findFileRecursive(full, name);
      if (found) return found;
    }
  }
  return null;
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === '.git' || isTempEntry(ent.name)) continue;
      out.push(...listFilesRecursive(full));
    } else out.push(full);
  }
  return out;
}

function copyRecursiveSync(src: string, dest: string) {
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === '.git') continue;
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) { fs.mkdirSync(d, { recursive: true }); copyRecursiveSync(s, d); }
    else fs.copyFileSync(s, d);
  }
}
