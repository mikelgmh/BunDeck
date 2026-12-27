/**
 * Daemon lifecycle: orderly shutdown of all servers.
 *
 * Extracted from server.ts so shutdown (SIGINT/SIGTERM signals and
 * `POST /api/v1/admin/shutdown`) shares the same path:
 * stop httpServer → stop frontendServer → close WS → (optional) process.exit.
 *
 * The admin/shutdown route keeps its contract: it replies `{success:true}`
 * IMMEDIATELY and shuts down deferred (2 s) so the CLI/web
 * process the response before the process dies.
 *
 * Note: the daemon has no tray icon of its own. The sole owner of the
 * tray is the GPUI launcher (launcher/src/tray.rs).
 */

export interface ManagedServers {
  httpServer?: { stop: (...args: any[]) => void } | null;
  frontendServer?: { stop: (...args: any[]) => void } | null;
  wsManager?: { close: () => void } | null;
}

/** Orderly shutdown. Never throws: every step is guarded. */
export async function stopServers(servers: ManagedServers): Promise<void> {
  if (servers.httpServer) {
    try {
      servers.httpServer.stop();
    } catch (error) {
      console.error('Error stopping API server:', error);
    }
  }
  if (servers.frontendServer) {
    try {
      servers.frontendServer.stop();
    } catch (error) {
      console.error('Error stopping frontend server:', error);
    }
  }
  if (servers.wsManager) {
    try {
      servers.wsManager.close();
    } catch (error) {
      console.error('Error closing WebSocket manager:', error);
    }
  }
  console.log('🛑 BunDeck daemon stopped');
}

/**
 * Deferred shutdown: replies to the caller first and stops everything after
 * `delayMs`, terminating the process with code 0.
 */
export function requestShutdown(
  getServers: () => ManagedServers,
  delayMs: number = 2000
): void {
  console.log('Shutdown requested, stopping gracefully...');
  setTimeout(() => {
    void stopServers(getServers()).finally(() => process.exit(0));
  }, delayMs);
}

/** Immediate exit on initialization failure (nothing to stop). */
export function abortStartup(error: unknown): never {
  console.error('Failed to initialize services:', error);
  process.exit(1);
}

let signalsInstalled = false;

/** Registers SIGINT/SIGTERM only once (idempotent across re-imports). */
export function installSignalHandlers(getServers: () => ManagedServers): void {
  if (signalsInstalled) return;
  signalsInstalled = true;

  process.on('SIGINT', async () => {
    console.log('\nReceived SIGINT, shutting down gracefully...');
    await stopServers(getServers());
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    console.log('\nReceived SIGTERM, shutting down gracefully...');
    await stopServers(getServers());
    process.exit(0);
  });
}
