/**
 * Message protocol between the daemon (parent) and each external plugin's Worker.
 *
 * Design:
 * - ONE Worker (Bun `Worker`) per external plugin. The plugin's `main.js` is
 *   imported INSIDE the worker; the daemon never does `import()` of the plugin.
 * - The Worker only REQUESTS operations (settings, log, http, fs, events); the
 *   PARENT runs them and applies the manifest permissions. The Worker never opens the DB.
 * - Every response is correlated by `callId` / `opId`.
 */

/** Parent -> Worker */
export type ParentToWorkerMsg =
  | { kind: 'init'; pluginId: string; mainPath: string; apiVersion: string }
  | { kind: 'invoke'; callId: string; actionId: string; params: any; context: any }
  | { kind: 'op-result'; opId: string; ok: boolean; result?: any; error?: string }
  | { kind: 'shutdown' };

/** Worker -> Parent */
export type WorkerToParentMsg =
  | { kind: 'ready' }
  | { kind: 'register-actions'; actions: string[] }
  | { kind: 'register-error'; error: string }
  | { kind: 'invoke-result'; callId: string; ok: boolean; result?: any; error?: string }
  | { kind: 'op'; opId: string | null; op: WorkerOpName; args: any };

export type WorkerOpName =
  | 'get-setting'
  | 'set-setting'
  | 'delete-setting'
  | 'get-settings'
  | 'log'
  | 'emit-event'
  | 'button-state'
  | 'widget-update'
  | 'http-fetch'
  | 'fs-read'
  | 'fs-write'
  | 'fs-exists';

/** Button state emitted by an external plugin (v2.2 contract). */
export interface WorkerButtonState {
  buttonId: string;
  state: string;
  label?: string;
  icon?: string;
  value?: string | number;
}

/** Widget update emitted by an external plugin (v2.2 contract). */
export interface WorkerWidgetUpdate {
  widgetId: string;
  data: unknown;
}

/** Serializable response from a fetch made by the parent */
export interface ParentFetchResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyText: string;
}

let msgSeq = 0;

/** Generates correlation ids unique per process. */
export function nextMsgId(prefix: string): string {
  msgSeq += 1;
  return `${prefix}_${Date.now()}_${msgSeq}_${Math.floor(Math.random() * 1e6)}`;
}
