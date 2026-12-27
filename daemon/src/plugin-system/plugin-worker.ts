/**
 * plugin-worker.ts — PARENT manager of ONE external plugin isolated in a Bun Worker.
 *
 * Responsibilities:
 * - Spawn/terminate/re-spawn of the Worker (clean reload, no module leaks).
 * - `invoke()` with a REAL timeout: once the deadline expires, `terminate()` is called,
 *   it is re-spawned in the background and the action fails with a timeout error.
 * - Per-action cooldown in the parent (survives re-spawns).
 * - Permissions enforced in the parent via `PluginSandbox.runOp` (the Worker only
 *   asks; it never touches SQLite or the FS directly).
 * - A plugin crash (throw in register/handler, Worker error) NEVER
 *   brings down the daemon: the plugin is marked as errored, logged and re-spawned
 *   lazily on the next invocation.
 */

import { DatabaseService } from '../db';
import { checkShellPermission } from './permissions';
import { PluginSandbox, type PluginEventSink } from './sandbox';
import type { PluginManifestV2 } from './types';
import { PLUGIN_API_VERSION } from './types';
import type { ParentToWorkerMsg, WorkerOpName, WorkerToParentMsg } from './protocol';
import { nextMsgId } from './protocol';

export interface PluginWorkerOptions {
  /** `emitEvent` destination (typically wsManager.broadcast). */
  emitEvent?: PluginEventSink;
  /** Timeout for the init/register handshake (ms). */
  handshakeTimeoutMs?: number;
  /** Default timeout for actions (ms) if the manifest does not define one. */
  defaultTimeoutMs?: number;
}

interface PendingInvoke {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  actionId: string;
}

const WORKER_HOST_URL = new URL('./worker-host.ts', import.meta.url).href;

export class ExternalPluginWorker {
  private worker: Worker | null = null;
  private workerGeneration = 0;
  private readyReceived = false;
  private startSettled: { resolve: (a: string[]) => void; reject: (e: Error) => void } | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private starting: Promise<string[]> | null = null;
  private registeredActions: string[] = [];
  private pendingInvokes = new Map<string, PendingInvoke>();
  private pendingOps = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private lastExecution = new Map<string, number>();
  private status: 'ok' | 'error' = 'ok';
  private lastError: string | null = null;
  private respawns = 0;
  private terminated = false;
  private sandbox = new PluginSandbox();
  private db: DatabaseService;
  private handshakeTimeoutMs: number;
  private defaultTimeoutMs: number;

  constructor(
    private manifest: PluginManifestV2,
    private mainPath: string,
    opts: PluginWorkerOptions = {}
  ) {
    this.db = new DatabaseService();
    if (opts.emitEvent) this.sandbox.setEventSink(opts.emitEvent);
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 15000;
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? 30000;
  }

  // -- state ---------------------------------------------------------------

  public getStatus(): 'ok' | 'error' {
    return this.status;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  public getRespawnCount(): number {
    return this.respawns;
  }

  public isAlive(): boolean {
    return this.worker !== null && !this.terminated;
  }

  private markError(message: string): void {
    this.status = 'error';
    this.lastError = message;
    try {
      this.db.addLog({ level: 'error', message: `[${this.manifest.id}] ${message}`, meta: { pluginId: this.manifest.id }, ts: Date.now() });
    } catch {}
  }

  // -- lifecycle ----------------------------------------------------------

  private spawnWorker(): Worker {
    const w: any = new Worker(WORKER_HOST_URL);
    w.onmessage = (ev: any) => this.handleMessage((ev?.data ?? ev) as WorkerToParentMsg);
    w.onerror = (ev: any) => this.handleWorkerError(ev);
    return w as Worker;
  }

  /**
   * Starts the Worker and waits for the plugin to register.
   * Resolves with the actionIds registered via `api.onAction`.
   * Concurrent calls share the same startup (no duplicate workers).
   */
  public start(): Promise<string[]> {
    if (this.terminated) return Promise.reject(new Error(`Worker de ${this.manifest.id} terminado`));
    if (this.worker && this.readyReceived && this.registeredActions.length > 0 && !this.starting) {
      return Promise.resolve([...this.registeredActions]);
    }
    if (this.starting) return this.starting;
    this.starting = this.doStart().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async doStart(): Promise<string[]> {
    this.workerGeneration += 1;
    const generation = this.workerGeneration;
    this.readyReceived = false;
    this.worker = this.spawnWorker();

    return new Promise<string[]>((resolve, reject) => {
      this.startSettled = { resolve, reject };
      this.startTimer = setTimeout(() => {
        if (this.workerGeneration !== generation) return;
        this.startSettled = null;
        const msg = `Timeout registrando plugin ${this.manifest.id} (${this.handshakeTimeoutMs}ms)`;
        this.markError(msg);
        this.killWorker();
        reject(new Error(msg));
      }, this.handshakeTimeoutMs);
    });
  }

  /** Terminates the current Worker without re-spawn (used by unload/dispose/timeout). */
  public terminate(): void {
    this.terminated = true;
    this.failAllPending(new Error(`Worker de ${this.manifest.id} terminado`));
    if (this.startSettled) {
      const s = this.startSettled;
      this.startSettled = null;
      if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = null; }
      s.reject(new Error(`Worker de ${this.manifest.id} terminado durante el arranque`));
    }
    this.starting = null;
    this.killWorker();
  }

  private killWorker(): void {
    const w = this.worker;
    this.worker = null;
    try { (w as any)?.terminate(); } catch {}
  }

  /** Re-spawn after timeout: kill the hung worker and bring up a fresh one. */
  private async respawn(reason: string): Promise<string[]> {
    if (this.terminated) throw new Error(`Worker de ${this.manifest.id} terminado`);
    // If a startup is already in progress (e.g. another concurrent timeout), join it.
    if (this.starting) return this.starting;
    this.killWorker();
    this.respawns += 1;
    try {
      this.db.addLog({
        level: 'warn',
        message: `[${this.manifest.id}] re-spawn del worker (${reason})`,
        meta: { pluginId: this.manifest.id, reason },
        ts: Date.now(),
      });
    } catch {}
    const actions = await this.start();
    // A re-spawn with successful registration clears the error state.
    this.status = 'ok';
    this.lastError = null;
    return actions;
  }

  // -- invocation ---------------------------------------------------------------

  private actionMeta(actionId: string): { timeoutMs: number; cooldownMs: number } {
    const def = this.manifest.actions.find(a => a.id === actionId);
    return { timeoutMs: def?.timeoutMs ?? this.defaultTimeoutMs, cooldownMs: def?.cooldownMs ?? 0 };
  }

  /**
   * Invokes an action in the Worker with a REAL timeout. If it expires:
   * terminate + re-spawn in the background, and the action fails with a timeout.
   */
  public async invoke(actionId: string, params: any, context: any, timeoutOverrideMs?: number): Promise<any> {
    if (this.terminated) throw new Error(`Plugin ${this.manifest.id} descargado`);

    // Lazy self-heal: if the worker died, re-spawn before invoking.
    if (!this.worker) {
      try {
        await this.respawn('lazy-respawn');
      } catch (e) {
        throw new Error(`Plugin ${this.manifest.id} en error: ${this.lastError ?? (e as Error).message}`);
      }
    }

    const { timeoutMs: metaTimeout, cooldownMs } = this.actionMeta(actionId);
    const timeoutMs = timeoutOverrideMs ?? metaTimeout;

    if (cooldownMs > 0) {
      const last = this.lastExecution.get(actionId);
      if (last && Date.now() - last < cooldownMs) {
        throw new Error(`Action ${this.manifest.id}.${actionId} en cooldown (${cooldownMs}ms)`);
      }
    }

    // Shell policy over params (denylist, documented in permissions.ts).
    if (params?.command && typeof params.command === 'string') {
      checkShellPermission(this.manifest, params.command);
    }

    const callId = nextMsgId('call');
    const post = (msg: ParentToWorkerMsg): void => {
      const w = this.worker;
      if (!w) throw new Error(`Worker de ${this.manifest.id} no disponible`);
      (w as any).postMessage(msg);
    };

    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingInvokes.delete(callId);
        const msg = `Timeout ${timeoutMs}ms en ${this.manifest.id}.${actionId}`;
        // REAL timeout: kill the hung worker and re-spawn in the background.
        this.markError(msg);
        const old = this.worker;
        this.worker = null;
        try { (old as any)?.terminate(); } catch {}
        this.failAllPendingExcept(callId, new Error(msg));
        reject(new Error(msg));
        this.respawn('timeout').catch(() => {});
      }, timeoutMs);

      this.pendingInvokes.set(callId, { resolve, reject, timer, actionId });
      try {
        post({ kind: 'invoke', callId, actionId, params, context });
      } catch (e) {
        this.pendingInvokes.delete(callId);
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    }).then(
      (result) => {
        if (cooldownMs > 0) this.lastExecution.set(actionId, Date.now());
        return result;
      },
      (e) => { throw e; }
    );
  }

  private failAllPending(err: Error): void {
    for (const [id, p] of this.pendingInvokes) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pendingInvokes.delete(id);
    }
  }

  private failAllPendingExcept(exceptId: string, err: Error): void {
    for (const [id, p] of this.pendingInvokes) {
      if (id === exceptId) continue;
      clearTimeout(p.timer);
      p.reject(new Error(`Worker reiniciado: ${err.message}`));
      this.pendingInvokes.delete(id);
    }
  }

  // -- worker messages ------------------------------------------------------

  private handleMessage(msg: WorkerToParentMsg): void {
    switch (msg.kind) {
      case 'ready':
        this.readyReceived = true;
        try {
          (this.worker as any)?.postMessage({ kind: 'init', pluginId: this.manifest.id, mainPath: this.mainPath, apiVersion: PLUGIN_API_VERSION } satisfies ParentToWorkerMsg);
        } catch (e) {
          this.settleStartError(e instanceof Error ? e : new Error(String(e)));
        }
        break;
      case 'register-actions':
        this.settleStartOk(msg.actions);
        break;
      case 'register-error':
        this.settleStartError(new Error(msg.error));
        break;
      case 'invoke-result': {
        const pending = this.pendingInvokes.get(msg.callId);
        if (pending) {
          this.pendingInvokes.delete(msg.callId);
          clearTimeout(pending.timer);
          if (msg.ok) pending.resolve(msg.result);
          else pending.reject(new Error(msg.error ?? 'Error en plugin'));
        }
        break;
      }
      case 'op':
        void this.handleOp(msg.opId, msg.op, msg.args);
        break;
    }
  }

  private settleStartOk(actions: string[]): void {
    if (!this.startSettled) return;
    const s = this.startSettled;
    this.startSettled = null;
    if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = null; }
    this.status = 'ok';
    this.lastError = null;
    this.registeredActions = [...actions];
    s.resolve(actions);
  }

  private settleStartError(e: Error): void {
    if (!this.startSettled) {
      // Error outside the handshake (e.g. late register): mark it and continue.
      this.markError(e.message);
      return;
    }
    const s = this.startSettled;
    this.startSettled = null;
    if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = null; }
    this.markError(`Registro fallido: ${e.message}`);
    this.killWorker();
    s.reject(new Error(`Plugin ${this.manifest.id} falló al registrarse: ${e.message}`));
  }

  private handleWorkerError(ev: any): void {
    const message = ev?.message ?? ev?.error?.message ?? String(ev ?? 'Worker error');
    // If we were in the handshake, fail the start; otherwise, mark error and reject pending ones.
    if (this.startSettled) {
      this.settleStartError(new Error(message));
    } else {
      this.markError(`Worker error: ${message}`);
      this.failAllPending(new Error(`Plugin ${this.manifest.id} falló: ${message}`));
      this.killWorker();
    }
  }

  private async handleOp(opId: string | null, op: WorkerOpName, args: any): Promise<void> {
    const reply = (ok: boolean, result?: any, error?: string): void => {
      if (opId === null) return;
      try {
        (this.worker as any)?.postMessage({ kind: 'op-result', opId, ok, result, error } satisfies ParentToWorkerMsg);
      } catch {}
    };
    try {
      const result = await this.sandbox.runOp(this.manifest, op, args);
      reply(true, result);
    } catch (e) {
      reply(false, undefined, e instanceof Error ? e.message : String(e));
    }
  }

  /** Sends pending op-results on close (avoids hung promises in the worker). */
  public dispose(): void {
    this.terminate();
    this.pendingOps.clear();
  }
}
