/**
 * tunnelRetry - pure decision for the `tunnel-gone` card auto-retry.
 *
 * The relay distinguishes (see relay/src/relay.ts):
 * - `502 daemon-offline` -> RETRYABLE: known session but daemon
 *   reconnecting, or unknown token in the post-redeploy grace window
 *   (the daemon has not re-announced with `ui-rebind` yet). Backoff poll to
 *   `/config` through the tunnel and self-reload on 200.
 * - `401 expired` / `401 invalid-token` -> DEFINITIVE: ask for a new QR, do not
 *   retry (the session will not resurrect).
 */

/** Poll backoff (ms): 2s, 3s, 5s, 8s, 13s, 20s (cap). */
export const TUNNEL_RETRY_DELAYS = [2000, 3000, 5000, 8000, 13000, 20000] as const

/** Max attempts (~4 min window: covers the daemon backoff 1s->30s). */
export const TUNNEL_RETRY_MAX = 20

/** Delay before attempt `attempt` (1-based; cap in the last stretch). */
export function tunnelRetryDelayMs(attempt: number): number {
  const i = Math.max(0, Math.min(attempt - 1, TUNNEL_RETRY_DELAYS.length - 1))
  return TUNNEL_RETRY_DELAYS[i]
}

export type TunnelGoneReason = 'invalid-token' | 'expired' | 'daemon-offline'

/** What to do on a tunnel error: retry, ask for a new QR, or ignore. */
export type TunnelErrorAction = 'retry' | 'qr-new' | 'ignore'

/**
 * Classifies a tunnel HTTP error by status + body `error`.
 * Only `502 daemon-offline` retries; `401 expired/invalid-token` ask for a QR.
 */
export function classifyTunnelError(status: number, error: string): TunnelErrorAction {
  if (status === 502 && error === 'daemon-offline') return 'retry'
  if (status === 401 && (error === 'expired' || error === 'invalid-token')) return 'qr-new'
  return 'ignore'
}

/** Should the dead-session card auto-retry? daemon-offline only. */
export function shouldAutoRetryTunnelGone(reason: TunnelGoneReason | null): boolean {
  return reason === 'daemon-offline'
}
