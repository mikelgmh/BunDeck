import { join } from 'path';

function parsePort(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseLimit(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export interface RelayConfig {
  port: number;
  token: string;
  domain: string;
  dataDir: string;
  version: string;
  rateLimitT: number;
  rateLimitUi: number;
  rateLimitWs: number;
  rateLimitWsData: number;
  rateLimitPair: number;
  trustProxy: boolean;
  /** Maintainer's Discord app (zero-config): the secret NEVER leaves the server. */
  discordClientId: string;
  discordClientSecret: string;
  /** Provisioning secret for POST /api/device-claim. Empty = claim disabled. */
  provisionToken: string;
  /** Per-IP, per-day claim quota (default 200). */
  claimPerDay: number;
  /** Per-IP, per-hour claim burst (default 50). */
  claimBurstPerHour: number;
  /** Grace window after rotating: the old token stays valid for this long (default 5 min). */
  rotateGraceMs: number;
  /**
   * Grace window for unknown tokens after startup (default 90 s):
   * a `/t/<token>/` or `/s/<sid>/` that is not in memory BUT the relay
   * has just started (redeploy with an empty/ephemeral database) replies
   * `502 daemon-offline` + `Retry-After` (retryable) instead of a definitive
   * 401. Covers the time the daemon takes to reconnect and
   * re-emit `ui-rebind` (backoff 1s→30s). After the window, unknown =
   * 401 `invalid-token` (ask for a fresh QR). 0 = disable (tests only).
   */
  unknownTokenGraceMs: number;
}

export const VERSION = '0.2.0';

/**
 * Relay configuration, via environment variables only
 * (same convention as daemon/src/config.ts).
 *
 * - RELAY_PORT (default 8787). PORT takes precedence (openship/openpanel inject $PORT).
 * - RELAY_TOKEN: shared secret to connect (WS and POST /pair). Empty = open (dev only).
 * - RELAY_DOMAIN: informational only, for logs (e.g. relay.bundeck.app).
 * - DATA_DIR / RELAY_DATA_DIR: where relay.db lives (default relay/data).
 * - RELAY_RATE_LIMIT_T (default 600): /t/* quota per token (data plane). Was 60 global before.
 * - RELAY_RATE_LIMIT_UI (default 120): /ui/* quota per IP.
 * - RELAY_RATE_LIMIT_WS (default 120): control WS message quota per IP.
 * - RELAY_RATE_LIMIT_WS_DATA (default 600): daemon→relay data-traffic quota
 *   (`http-res`, `ws-msg`, `ws-close`, `tunnel-pong`) per IP. An initial
 *   load after approval exceeds 120 msg/min and the single limiter used to throw
 *   `http-res` in the trash (request hung for 30 s until 504).
 * - RELAY_RATE_LIMIT_PAIR (default 30): POST /pair quota per IP.
 * - RELAY_PROVISION_TOKEN: provisioning secret for POST
 *   /api/device-claim (self-provisioning of device tokens). Empty = claim
 *   disabled (POST /api/device-claim replies 503 claim-disabled).
 * - RELAY_CLAIM_PER_DAY (default 200): per-IP, per-day claim quota.
 * - RELAY_CLAIM_BURST_PER_HOUR (default 50): per-IP, per-hour claim burst.
 * - RELAY_ROTATE_GRACE_MS (default 300000 = 5 min): after POST /api/device-rotate
 *   the old token is still accepted for this long and then dies.
 * - TRUST_PROXY=1: honours X-Forwarded-For / X-Real-IP / CF-Connecting-IP for rate limits
 *   (only enable behind a trusted proxy such as openship; otherwise all IPs collapse).
 * - DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET: maintainer's Discord app for
 *   the OAuth proxy `POST /api/discord/rpc-token` (the secret NEVER leaves the
 *   server; see docs/discord-app-setup.md). Without them the proxy replies
 *   `discord-not-configured` (500) and the https callback keeps serving the
 *   auto-capture / manual-copy page.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const token = (env.RELAY_TOKEN ?? '').trim();
  const trustProxy = ['1', 'true', 'yes', 'on'].includes((env.TRUST_PROXY ?? '').trim().toLowerCase());
  return {
    port: parsePort(env.PORT ?? env.RELAY_PORT, 8787),
    token,
    domain: (env.RELAY_DOMAIN ?? '').trim(),
    dataDir:
      env.RELAY_DATA_DIR?.trim() ||
      env.DATA_DIR?.trim() ||
      join(import.meta.dir, '..', 'data'),
    version: VERSION,
    rateLimitT: parseLimit(env.RELAY_RATE_LIMIT_T, 600),
    rateLimitUi: parseLimit(env.RELAY_RATE_LIMIT_UI, 120),
    rateLimitWs: parseLimit(env.RELAY_RATE_LIMIT_WS, 120),
    rateLimitWsData: parseLimit(env.RELAY_RATE_LIMIT_WS_DATA, 600),
    rateLimitPair: parseLimit(env.RELAY_RATE_LIMIT_PAIR, 30),
    trustProxy,
    discordClientId: (env.DISCORD_CLIENT_ID ?? '').trim(),
    discordClientSecret: (env.DISCORD_CLIENT_SECRET ?? '').trim(),
    provisionToken: (env.RELAY_PROVISION_TOKEN ?? '').trim(),
    claimPerDay: parseLimit(env.RELAY_CLAIM_PER_DAY, 200),
    claimBurstPerHour: parseLimit(env.RELAY_CLAIM_BURST_PER_HOUR, 50),
    rotateGraceMs: parseLimit(env.RELAY_ROTATE_GRACE_MS, 5 * 60_000),
    unknownTokenGraceMs: parseLimit(env.RELAY_UNKNOWN_TOKEN_GRACE_MS, 90_000),
  };
}
