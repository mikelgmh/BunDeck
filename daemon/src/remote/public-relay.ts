/**
 * BunDeck public relay.
 *
 * By default all daemons use the public relay
 * (`wss://relay.bundeck.app`) with no need to configure anything:
 * pairing between devices and the remote UI work as soon as it
 * starts. To use your own relay (or disable it):
 *
 * - `RELAY_URL` env or setting `remote.relay.url` → own relay.
 * - Setting `remote.relay.url` to a sentinel ('off'/'none'/'disabled') →
 *   disabled (effective `''`; the rest of the remote module keeps
 *   working locally).
 * - Missing setting (or `null`: deleted row) → public relay
 *   by default. Note: `DatabaseService.getSetting` coerces '' to
 *   `null`, so '' never disables: it is treated as missing.
 * - `RELAY_TOKEN` env or setting `remote.relay.token` → shared secret
 *   if the relay requires it (the public one does not).
 */

export const DEFAULT_PUBLIC_RELAY_URL = 'wss://relay.bundeck.app';

/** Key of the setting that configures the relay URL. */
export const RELAY_URL_KEY = 'remote.relay.url';

export interface RelaySettingsLike {
  getSetting: (key: string) => string | null;
}

/** Values of the `remote.relay.url` setting that disable the relay. */
const DISABLED_VALUES = new Set(['off', 'none', 'disabled']);

/** `true` if the value (setting or PUT body) means "relay off". */
export function isRelayDisabledValue(value: string | null | undefined): boolean {
  if (value == null) return false;
  return DISABLED_VALUES.has(String(value).trim().toLowerCase());
}

/**
 * Normalizes a relay URL to its canonical `ws(s)://` form.
 * - Accepts `ws://` / `wss://` as-is.
 * - Accepts `http://` / `https://` only to normalize them to `ws://` / `wss://`.
 * - Accepts the `off` / `none` / `disabled` sentinels (returns the
 *   sentinel lowercased).
 * - Returns `null` if it is invalid (including `''`).
 */
export function normalizeRelayUrl(input: string): string | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (DISABLED_VALUES.has(lower)) return lower;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  let protocol = u.protocol.toLowerCase();
  if (protocol === 'http:') protocol = 'ws:';
  else if (protocol === 'https:') protocol = 'wss:';
  else if (protocol !== 'ws:' && protocol !== 'wss:') return null;
  try {
    const out = new URL(u.toString());
    out.protocol = protocol;
    out.hash = '';
    return out.toString();
  } catch {
    return null;
  }
}

/**
 * `true` if the value is assignable to the setting (sentinel or normalizable
 * ws(s)/http(s) URL). `''`, `null` and other schemes → `false`.
 */
export function isValidRelayUrl(input: string | null | undefined): boolean {
  if (input == null) return false;
  if (typeof input !== 'string') return false;
  return normalizeRelayUrl(input) !== null;
}

/** Effective URL: env > settings > default public relay. */
export function resolveRelayUrl(db: RelaySettingsLike): string {
  const raw = process.env.RELAY_URL ?? db.getSetting(RELAY_URL_KEY) ?? DEFAULT_PUBLIC_RELAY_URL;
  // Note: DatabaseService.getSetting coerces '' to null, so
  // explicit off uses a sentinel ('off'/'none'/'disabled').
  if (DISABLED_VALUES.has(raw.trim().toLowerCase())) return '';
  return raw;
}

/** Effective token (may be '' on public relays). */
export function resolveRelayToken(db: RelaySettingsLike): string {
  return process.env.RELAY_TOKEN ?? db.getSetting('remote.relay.token') ?? '';
}

/** Key of the setting that stores the relay device-token (SECRET). */
export const DEVICE_TOKEN_KEY = 'remote.relay.deviceToken';

/** Effective device-token ('' if the device is not linked yet). */
export function resolveDeviceToken(db: RelaySettingsLike): string {
  try {
    return db.getSetting(DEVICE_TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * Provision for `POST /api/device-claim`: env `RELAY_PROVISION_TOKEN` at
 * runtime, or value baked into the binary (`--define
 * process.env.BUNDECK_RELAY_PROVISION_TOKEN=...`, empty in dev).
 * NEVER persisted in settings or exposed via REST/WS/logs.
 */
export function resolveProvisionToken(): string {
  return process.env.RELAY_PROVISION_TOKEN ?? process.env.BUNDECK_RELAY_PROVISION_TOKEN ?? '';
}

/**
 * Settings keys with relay secrets: NEVER expose via REST/WS or put
 * them in logs/broadcasts. NOTE: `GET /api/v1/settings` (api/system.ts,
 * outside this module's scope) dumps settings unredacted: not storing
 * anything sensitive there is the caller's responsibility; here it is redacted in
 * `api/remote.ts`.
 */
export const RELAY_SECRET_SETTING_KEYS: ReadonlySet<string> = new Set([
  DEVICE_TOKEN_KEY,
  'remote.relay.token',
  'remote.relay.signPriv',
]);

/** `true` if the key is a relay secret (not serializable). */
export function isRelaySecretSetting(key: string): boolean {
  return RELAY_SECRET_SETTING_KEYS.has(String(key ?? ''));
}

/**
 * `http(s)://` origin of the relay from its `ws(s)://` URL
 * (for `/api/caps` and `/api/device-*`). Returns `null` if it is not
 * a valid relay URL.
 */
export function relayHttpOrigin(wsUrl: string): string | null {
  try {
    const u = new URL(String(wsUrl ?? '').trim());
    if (u.protocol === 'ws:') u.protocol = 'http:';
    else if (u.protocol === 'wss:') u.protocol = 'https:';
    else return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Adds `?token=` to the WS URL when a token is configured.
 * The relay accepts it via query, `Authorization: Bearer` or `x-relay-token`;
 * for WS in the browser/Bun the simple, compatible option is the query.
 */
export function withRelayToken(url: string, token: string): string {
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}
