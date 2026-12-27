/**
 * Types shared by the dispatcher (api/routes.ts) and the submodules
 * (api/profiles.ts, pages.ts, buttons.ts, ...). No URLs or logic.
 */
import type { WebSocketManager } from '../ws';
import type { PluginLoader } from '../plugin-loader';
import type { ActionRunner } from '../action-runner';
import type { windowWatcher } from '../window-watcher';
import type { DatabaseService } from '../db';

export interface APIServices {
  wsManager: WebSocketManager;
  pluginLoader: PluginLoader;
  actionRunner: ActionRunner;
  windowWatcher: typeof windowWatcher;
  /**
   * Deferred orderly shutdown (injected by server.ts from lifecycle.ts).
   * The admin/shutdown route invokes it AFTER building its `{success:true}`
   * response; if missing (tests), the route still responds without shutting down.
   */
  onShutdown?: () => void;
}

export interface RouteContext {
  url: URL;
  method: string;
  path: string;
  db: DatabaseService;
  services: APIServices;
}

/**
 * A submodule returns `Response` if the route is its, or `null` to
 * yield to the next. The dispatcher (routes.ts) chains them in the same
 * order as the original if-chain, so contracts do not change.
 */
export type ApiHandler = (req: Request, ctx: RouteContext) => Promise<Response | null>;
