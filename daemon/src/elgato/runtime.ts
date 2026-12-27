/**
 * runtime.ts — Facade for the Elgato compatibility runtime (phase 2, per-process).
 *
 * @deprecated See `elgato/shim/`: the in-Worker shim is the default path
 * (zero `node` processes, zero `Bun.serve` per plugin). This manager is only
 * used with `BUNDECK_ELGATO_SHIM=0` and receives no maintenance.
 *
 * Keeps one `ElgatoHost` per plugin and normalizes the Elgato manifest's
 * `CodePath` by platform (`CodePathWin` / `CodePathMac` /
 * `CodePath`). The `PluginLoader` (another agent) will integrate it to start
 * enabled `needs-manual` plugins.
 */

import { ElgatoHost, type ElgatoActionState, type ElgatoStateCallback } from './host';
import { DatabaseService } from '../db';
import { getPluginsDir } from '../paths';
import type { ElgatoManifest } from './manifest';

export interface ElgatoRuntimeOptions {
  pluginsDir: string;
  db: DatabaseService;
  onStateChange?: ElgatoStateCallback;
  registerTimeoutMs?: number;
  maxRestarts?: number;
  noOpen?: boolean;
}

/**
 * Chooses the plugin's Node executable by platform.
 * Windows prefers `CodePathWin`, macOS `CodePathMac`, the rest `CodePath`
 * (with cross-fallback if the specific one is missing).
 */
export function resolveCodePath(
  manifest: ElgatoManifest | any,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (!manifest || typeof manifest !== 'object') return null;
  if (platform === 'win32') {
    return manifest.CodePathWin ?? manifest.CodePath ?? null;
  }
  if (platform === 'darwin') {
    return manifest.CodePathMac ?? manifest.CodePath ?? null;
  }
  return manifest.CodePath ?? manifest.CodePathMac ?? manifest.CodePathWin ?? null;
}

export class ElgatoRuntimeManager {
  private hosts = new Map<string, ElgatoHost>();
  private opts: ElgatoRuntimeOptions;

  constructor(opts: ElgatoRuntimeOptions) {
    this.opts = opts;
  }

  private hostFor(pluginId: string): ElgatoHost {
    let host = this.hosts.get(pluginId);
    if (!host) {
      host = new ElgatoHost({
        pluginsDir: this.opts.pluginsDir,
        db: this.opts.db,
        onStateChange: this.opts.onStateChange,
        registerTimeoutMs: this.opts.registerTimeoutMs,
        maxRestarts: this.opts.maxRestarts,
        noOpen: this.opts.noOpen,
      });
      this.hosts.set(pluginId, host);
    }
    return host;
  }

  /** Starts the Elgato plugin (idempotent if already running). */
  public async start(pluginId: string, elgatoManifest: ElgatoManifest | any): Promise<void> {
    console.warn(
      `[DEPRECATED] ElgatoRuntimeManager.start(${pluginId}): runtime por proceso en desuso; ` +
      `el shim en-Worker (elgato/shim/) es el camino. Solo con BUNDECK_ELGATO_SHIM=0.`
    );
    const code = resolveCodePath(elgatoManifest);
    if (!code) throw new Error(`Plugin Elgato ${pluginId} sin CodePath ejecutable`);
    await this.hostFor(pluginId).startPlugin(pluginId, elgatoManifest);
  }

  public async stop(pluginId: string): Promise<void> {
    const host = this.hosts.get(pluginId);
    if (!host) return;
    try {
      await host.stopPlugin(pluginId);
    } finally {
      this.hosts.delete(pluginId);
    }
  }

  public async stopAll(): Promise<void> {
    for (const [id, host] of [...this.hosts.entries()]) {
      try {
        await host.stopPlugin(id);
      } catch {}
      this.hosts.delete(id);
    }
  }

  public isRunning(pluginId: string): boolean {
    return this.hosts.get(pluginId)?.isRunning(pluginId) ?? false;
  }

  /** Last known visual state (setTitle/setImage/setState) for a context. */
  public getStateForAction(pluginId: string, context: string): ElgatoActionState | null {
    return this.hosts.get(pluginId)?.getActionState(pluginId, context) ?? null;
  }

  public sendKey(
    pluginId: string,
    actionUUID: string,
    contextOrEvent: string,
    eventOrPayload?: any
  ): boolean {
    // Canonical signature: (pluginId, actionUUID, context, event)
    // Phase-2 loader signature: (id, elgatoUuid, 'keyDown'|'keyUp', { params, context })
    let context: string;
    let event: 'keyDown' | 'keyUp';
    if (contextOrEvent === 'keyDown' || contextOrEvent === 'keyUp') {
      event = contextOrEvent;
      const p = eventOrPayload as any;
      const c = p?.context;
      context =
        (typeof c === 'object' ? (c?.buttonId ?? c?.button_id ?? null) : (typeof c === 'string' ? c : null)) ??
        p?.contextId ?? p?.context?.id ?? `ld-${actionUUID}`;
      if (typeof context !== 'string' || !context) context = `ld-${actionUUID}`;
    } else {
      context = contextOrEvent;
      event = (eventOrPayload === 'keyUp' ? 'keyUp' : 'keyDown') as any;
    }
    return this.hosts.get(pluginId)?.sendKey(pluginId, actionUUID, context, event) ?? false;
  }

  public setSettings(pluginId: string, context: string, settings: any): boolean {
    return this.hosts.get(pluginId)?.setSettings(pluginId, context, settings) ?? false;
  }

  public getContexts(pluginId: string): string[] {
    return this.hosts.get(pluginId)?.getContexts(pluginId) ?? [];
  }

  /** Announces a virtual context (willAppear without pressing) to start the render. */
  public ensureContext(pluginId: string, actionUUID: string, context: string): boolean {
    return this.hosts.get(pluginId)?.ensureContext(pluginId, actionUUID, context) ?? false;
  }

  /** Alias compat loader: startPlugin({ pluginId, elgatoManifest, manifest, ... }) */
  public async startPlugin(args: any, maybeManifest?: any): Promise<void> {
    if (typeof args === 'string') return this.start(args, maybeManifest);
    const pluginId = args?.pluginId ?? args?.id;
    const elgatoManifest = args?.elgatoManifest ?? args?.manifest?.['x-elgato']?.raw ?? maybeManifest ?? args?.manifest;
    // The host needs the ORIGINAL Elgato manifest (CodePath...); if only
    // the converted one is available, rebuild CodePath from x-elgato.
    let raw = elgatoManifest;
    if (raw && !raw.CodePath && !raw.CodePathWin && !raw.CodePathMac) {
      const x = args?.manifest?.['x-elgato'];
      if (x?.codePath) raw = { ...raw, CodePath: x.codePath };
    }
    if (args?.onEvent && typeof args.onEvent === 'function' && !this.opts.onStateChange) {
      this.opts = { ...this.opts, onStateChange: (pid: string, ctx: string, state: any) => {
        try { (args.onEvent as any)({ pluginId: pid, context: ctx, state }); } catch {}
      } };
    }
    return this.start(pluginId, raw ?? args?.manifest);
  }

  /** Alias compat loader: load(startArgs) */
  public async load(args: any): Promise<void> {
    return this.startPlugin(args);
  }

  /** Alias compat loader: stopPlugin(id) */
  public async stopPlugin(pluginId: string): Promise<void> {
    return this.stop(pluginId);
  }

  /** Alias compat loader: getState(id, action?) */
  public getState(pluginId: string, context?: string): any {
    if (context) return this.getStateForAction(pluginId, context);
    return {
      running: this.isRunning(pluginId),
      contexts: this.getContexts(pluginId),
    };
  }

  public getStates(pluginId: string): any {
    return this.getState(pluginId);
  }

  /** Live hosts (for diagnostics). */
  public runningPlugins(): string[] {
    return [...this.hosts.keys()].filter((id) => this.hosts.get(id)?.isRunning(id));
  }
}

let singleton: ElgatoRuntimeManager | null = null;

/** Lazy singleton for the PluginLoader (dynamic import). */
export function getElgatoRuntimeManager(): ElgatoRuntimeManager {
  if (singleton) return singleton;
  const db = new DatabaseService();
  singleton = new ElgatoRuntimeManager({ pluginsDir: getPluginsDir(), db });
  return singleton;
}

/** Aliases the loader tries by name. */
export const getElgatoRuntime = getElgatoRuntimeManager;
export const getManager = getElgatoRuntimeManager;
export const getInstance = getElgatoRuntimeManager;
