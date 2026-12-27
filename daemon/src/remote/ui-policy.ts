/**
 * Remote UI access policy (approval on the host).
 *
 * Design (settings, no new tables):
 * - `remote.ui.enabled` ("0"/"1", default "0"): master switch.
 * - `remote.ui.code`: JSON `{code, urlCode, createdAt, expiresAt}` (a single
 *   browser: consumed when approved).
 * - `remote.ui.consumed.<urlCode>`: tombstone with expiry (single use).
 * - `remote.ui.session.<token>`: JSON `{createdAt, exp, ua, ip, revoked}`.
 *   Convention: `exp = 0` means NO expiry (perennial sessions: they only
 *   die by explicit revocation by the owner). Approved ones start with
 *   `exp = 0`; older ones with a future numeric exp stay valid until
 *   their exp (no migration).
 *
 * Pending queue (browsers waiting for approval): the LIVE queue is kept
 * by the TunnelClient (`remote/tunnel.ts`: `getPending()` /
 * `decideUiRequest()`, max 20, TTL 120 s, broadcast
 * `ui-approval-requested`). The REST layer (`api/remote.ts`) delegates to it via
 * `listUiPendingCombined` / `approveUiPending` / `denyUiPending` in THIS
 * module. A local in-memory store (same shape) also remains here as a
 * fallback for tests and a daemon without a tunnel (`enqueueUiRequest`,
 * `listUiPending`, `resolveUiPending`); sessions ARE always persisted
 * in settings so they survive restarts (`GET /ui-sessions`,
 * `validateUiSession`). Each later UI request presents its token; the
 * tunnel-client validates it with `validateUiSession(db, token)`.
 *
 * Security: ua+ip are stored as-is so the owner decides. UI traffic
 * is seen by the relay operator (TLS+token, explicit opt-in,
 * default OFF). Full tokens are shown only ONCE (on approval);
 * the listing only exposes the prefix (8 chars).
 */
import { randomBytes } from 'node:crypto';
import { DatabaseService } from '../db';
import { API_PORT, FRONTEND_PORT, DEV_MODE } from '../config';
import { createLanInvite, getLanInviteMeta, LAN_INVITE_KEY } from './lan-invites';
import { publicIdentity } from './identity';

export const UI_ENABLED_KEY = 'remote.ui.enabled';
/**
 * Explicit tunnel consent (GDPR 6.1.a): JSON `{version, acceptedAt}`.
 * Keep `UI_PRIVACY_VERSION` in sync with `relay/src/legal.ts:LEGAL_VERSION` and
 * `docs/legal/*.md`. The panel sends `version` when enabling; the daemon stores it
 * as-is and exposes it in `GET status` (`uiPrivacy`).
 */
export const UI_PRIVACY_KEY = 'remote.ui.privacy';
export const UI_PRIVACY_VERSION = '1.0.0';

export interface UiPrivacyConsent {
  version: string;
  acceptedAt: number;
}

/** Stored consent (null = never accepted). Never throws. */
export function getUiPrivacy(db: DatabaseService): UiPrivacyConsent | null {
  try {
    const raw = db.getSetting(UI_PRIVACY_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<UiPrivacyConsent>;
    if (typeof p?.version !== 'string' || !p.version || typeof p?.acceptedAt !== 'number') return null;
    return { version: p.version, acceptedAt: p.acceptedAt };
  } catch {
    return null;
  }
}

/** Stores acceptance of the indicated version. Returns the consent. */
export function setUiPrivacy(db: DatabaseService, version: string): UiPrivacyConsent {
  const c: UiPrivacyConsent = { version, acceptedAt: Date.now() };
  db.setSetting(UI_PRIVACY_KEY, JSON.stringify(c));
  return c;
}
export const UI_CODE_KEY = 'remote.ui.code';
const UI_CONSUMED_PREFIX = 'remote.ui.consumed.';
/** Prefix of persisted UI sessions (reused by the TunnelClient to re-announce them on reconnect). */
export const UI_SESSION_PREFIX = 'remote.ui.session.';
/**
 * Revocation tombstones (`remote.ui.unbind-pending.<token>` = exp epochMs).
 * They cover revoking while the relay is down: the best-effort `ui-unbind` is lost,
 * but `resyncUiState` re-emits it on every (re)connection until it expires
 * (idempotent: the relay ignores unknown tokens). Without this, deleting the
 * session row made the relay keep the session for 24 h and the tablet
 * kept operating in Relay mode after revocation.
 */
export const UI_UNBIND_PENDING_PREFIX = 'remote.ui.unbind-pending.';

export const UI_CODE_TTL_MS = 10 * 60 * 1000; // 10 min, like pairing
export const UI_PENDING_TTL_MS = 2 * 60 * 1000; // same as the relay approval window
export const UI_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 h

export interface UiCode {
  code: string; // 6 digits (mobile types it or QR)
  urlCode: string; // 12 chars url-safe (browser opens /ui/<urlCode>)
  createdAt: number;
  expiresAt: number;
}

export interface UiPendingRequest {
  reqId: string;
  urlCode: string;
  ua: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
}

export interface UiSession {
  createdAt: number;
  exp: number;
  ua: string;
  ip: string;
  revoked: boolean;
  /** Name proposed by the owner on approval (used as the device name). */
  deviceName?: string;
  /** Split-token: plaintext secret (local daemon DB only) + its hash. */
  secret?: string;
  secretHash?: string;
}

export interface UiSessionView {
  tokenPrefix: string; // 8 chars, NEVER the full token
  createdAt: number;
  exp: number;
  ua: string;
  ip: string;
  revoked: boolean;
  /** Device name proposed on approval (null if not set). */
  deviceName: string | null;
}

/** Master switch. Default OFF ("0") if absent. */
export function isUiEnabled(db: DatabaseService): boolean {
  try {
    return db.getSetting(UI_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Sets the master switch (`remote.ui.enabled` = "1"/"0"). Returns the
 * resulting state. Used by `POST/PUT /api/v1/remote/ui-enabled`.
 */
export function setUiEnabled(db: DatabaseService, enabled: boolean): boolean {
  const on = enabled === true;
  db.setSetting(UI_ENABLED_KEY, on ? '1' : '0');
  audit(db, on
    ? '[remote-ui] UI remota HABILITADA por el dueño (opt-in: el operador del relay ve el tráfico UI; TLS+token)'
    : '[remote-ui] UI remota deshabilitada por el dueño');
  return on;
}

/** Live TunnelClient (registered by server.ts in `__bundeckRemote.tunnel`). */
export function getTunnelClient(): any {
  try {
    return (globalThis as any).__bundeckRemote?.tunnel
      ?? (globalThis as any).__bundeckRemote?.tunnelClient
      ?? null;
  } catch {
    return null;
  }
}

import { resolveRelayUrl } from '../remote/public-relay';

/**
 * Public relay HTTPS (effective URL: env, settings or public relay):
 * wss→https, ws→http. `""` if the relay is explicitly disabled.
 */
export function relayHttpsUrl(db: { getSetting: (key: string) => string | null }): string {
  let raw = '';
  try {
    raw = resolveRelayUrl(db).trim();
  } catch {
    return '';
  }
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol === 'wss:') u.protocol = 'https:';
    else if (u.protocol === 'ws:') u.protocol = 'http:';
    else if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    u.hash = '';
    u.search = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function random6(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function randomUrlCode(): string {
  // 9 bytes → 12 chars base64url (A–Z a–z 0–9 - _).
  return randomBytes(9).toString('base64url');
}

function consumedKey(urlCode: string): string {
  return `${UI_CONSUMED_PREFIX}${urlCode}`;
}

function sessionKey(token: string): string {
  return `${UI_SESSION_PREFIX}${token}`;
}

function audit(db: DatabaseService, message: string, meta?: Record<string, unknown>): void {  try {
    db.addLog({ level: 'info', message, meta: { ...(meta ?? {}), remote: true }, ts: Date.now() });
  } catch {
    /* noop */
  }
  // Best-effort for the tunnel-client path (no access to the wsManager):
  // the API layer also broadcasts via services.wsManager with topic `remote`.
  try {
    (globalThis as any).__bundeckWs?.broadcast?.('remote.ui-audit', { message, ts: Date.now() }, 'remote');
  } catch {
    /* noop */
  }
}

function readCode(db: DatabaseService): UiCode | null {
  let raw: string | null = null;
  try {
    raw = db.getSetting(UI_CODE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UiCode;
  } catch {
    return null;
  }
}

function isConsumed(db: DatabaseService, urlCode: string): boolean {
  let raw: string | null = null;
  try {
    raw = db.getSetting(consumedKey(urlCode));
  } catch {
    return false;
  }
  if (!raw) return false;
  const until = Number(raw);
  if (Number.isFinite(until) && until > Date.now()) return true;
  try {
    db.deleteSetting(consumedKey(urlCode));
  } catch {
    /* noop */
  }
  return false;
}

function markConsumed(db: DatabaseService, urlCode: string): void {
  try {
    db.setSetting(consumedKey(urlCode), String(Date.now() + UI_CODE_TTL_MS));
  } catch {
    /* noop */
  }
}

// ---------- Fast-path LAN (paired ui+lan credentials) ----------

/** Extended `ui-publish` `lan` object (fixed contract with the relay). */
export interface UiFastPathLan {
  code: string; // LAN invite 128 bits (redeemable once on LAN)
  ips: string[]; // max 4 RFC1918 IPv4 addresses of the host, ranked
  port: number; // LAN UI (lanUiPort: embedded in prod, Astro in dev)
  apiPort: number; // API (identity verification via /config)
  fp: string; // public fingerprint (already public in QR/status)
  dev: string; // public deviceId (already public in QR/status)
}

/** LAN UI port that the fast-path redirects to (where the kiosk opens). */
export const DEV_FRONTEND_PORT = 4321; // Astro dev fijo (ver web/astro.config.mjs)

/**
 * UI port of the `lan`: in prod the embedded one (`FRONTEND_PORT`, serves web-dist
 * + `/config`); in DEV the embedded one is disabled and the UI lives in Astro
 * (`DEV_FRONTEND_PORT`). Publishing 3002 in dev pointed at a dead port.
 */
export function lanUiPort(devMode = DEV_MODE): number {
  return devMode ? DEV_FRONTEND_PORT : FRONTEND_PORT;
}

/** Grace margin to reuse the current lan-invite instead of rotating it. */
export const UI_FASTPATH_LAN_REUSE_MS = 60_000;

/** LAN IP rank (same logic as `QrDialog.getDaemonLanIp` in web). */
export function rankLanIp(ip: string): number {
  if (ip.startsWith('192.168.')) return 0;
  if (ip.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
  return 3;
}

function isRfc1918Ip(ip: string): boolean {
  if (typeof ip !== 'string' || !ip) return false;
  if (ip.startsWith('192.168.')) {
    return /^192\.168\.\d{1,3}\.\d{1,3}$/.test(ip);
  }
  if (ip.startsWith('10.')) {
    return /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip);
  }
  const m = /^(172)\.(1[6-9]|2\d|3[01])\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  return m !== null;
}

/**
 * Filters (RFC1918 only, no loopback/IPv6) + ranks + top 4.
 * Pure (testable without network): `getHostLanIps` passes it the host's IPs.
 */
export function filterAndRankLanIps(ips: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ip of ips ?? []) {
    if (typeof ip !== 'string' || !ip) continue;
    const clean = ip.trim();
    if (!clean || seen.has(clean)) continue;
    if (clean === '127.0.0.1' || clean.includes(':')) continue; // outside loopback/IPv6
    if (!isRfc1918Ip(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  out.sort((a, b) => rankLanIp(a) - rankLanIp(b));
  return out.slice(0, 4);
}

/** Host LAN IPv4 already filtered/ranked (max 4). `[]` if none. */
export function getHostLanIps(): string[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { networkInterfaces } = require('node:os') as typeof import('node:os');
    const nets = networkInterfaces();
    const raw: string[] = [];
    for (const addrs of Object.values(nets)) {
      for (const a of addrs ?? []) {
        try {
          if ((a as { family?: unknown }).family === 'IPv4' && !(a as { internal?: unknown }).internal) {
            raw.push((a as { address?: unknown }).address as string);
          }
        } catch { /* odd entry: ignore */ }
      }
    }
    return filterAndRankLanIps(raw);
  } catch {
    return [];
  }
}

/** Reads the current lan-invite WITHOUT creating it (null if absent/expired). */
export function readExistingLanInvite(db: DatabaseService): { code: string; expiresAt: number } | null {
  let meta: { present: boolean; expiresAt: number | null };
  try {
    meta = getLanInviteMeta(db);
  } catch {
    return null;
  }
  if (!meta.present || typeof meta.expiresAt !== 'number') return null;
  let raw: string | null = null;
  try {
    raw = db.getSetting(LAN_INVITE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { code?: unknown; expiresAt?: unknown };
    if (typeof v.code !== 'string' || !v.code) return null;
    const exp = typeof v.expiresAt === 'number' ? v.expiresAt : meta.expiresAt;
    if (!Number.isFinite(exp) || (exp as number) <= Date.now()) return null;
    return { code: v.code, expiresAt: exp as number };
  } catch {
    return null;
  }
}

/**
 * Snapshot of the fast-path `lan` WITHOUT creating invites (for `resyncUiState`:
 * re-announcing after reconnecting must not rotate the LAN QR).
 * `undefined` if there is no current invite or no IPs (sanitizes at the source).
 */
export function readUiFastPathLan(
  db: DatabaseService,
  opts?: { ips?: string[] },
): UiFastPathLan | undefined {
  const ips = filterAndRankLanIps(opts?.ips ?? getHostLanIps());
  if (ips.length === 0) return undefined;
  const existing = readExistingLanInvite(db);
  if (!existing) return undefined;
  let pub: { deviceId: string; fingerprint: string };
  try {
    pub = publicIdentity(db);
  } catch {
    return undefined;
  }
  if (!pub?.deviceId || !pub?.fingerprint) return undefined;
  return {
    code: existing.code,
    ips,
    port: lanUiPort(),
    apiPort: API_PORT,
    fp: pub.fingerprint,
    dev: pub.deviceId,
  };
}

/**
 * Builds the fast-path `lan` ENSURING an invite: reuses the current one with
 * >60 s of life left; otherwise creates a fresh one (`ui-fastpath`).
 * `undefined` if there are no IPs (sanitizes at the source: the field is omitted and the
 * old relay would ignore it anyway) or no public identity.
 */
export function buildUiFastPathLan(
  db: DatabaseService,
  opts?: { ips?: string[]; now?: number },
): UiFastPathLan | undefined {
  const ips = filterAndRankLanIps(opts?.ips ?? getHostLanIps());
  if (ips.length === 0) return undefined;
  let pub: { deviceId: string; fingerprint: string };
  try {
    pub = publicIdentity(db);
  } catch {
    return undefined;
  }
  if (!pub?.deviceId || !pub?.fingerprint) return undefined;
  const now = typeof opts?.now === 'number' ? opts.now : Date.now();
  try {
    const existing = readExistingLanInvite(db);
    if (existing && existing.expiresAt - now > UI_FASTPATH_LAN_REUSE_MS) {
      return {
        code: existing.code,
        ips,
        port: lanUiPort(),
        apiPort: API_PORT,
        fp: pub.fingerprint,
        dev: pub.deviceId,
      };
    }
  } catch { /* no reusable one: create a fresh one */ }
  let fresh: { code: string };
  try {
    fresh = createLanInvite(db, 'ui-fastpath');
  } catch {
    return undefined;
  }
  if (!fresh?.code) return undefined;
  return {
    code: fresh.code,
    ips,
    port: lanUiPort(),
    apiPort: API_PORT,
    fp: pub.fingerprint,
    dev: pub.deviceId,
  };
}

/**
 * Creates (or regenerates) the mobile access code. Overwrites the previous one.
 * Does not validate `enabled`: the API layer does that (master 403).
 *
 * Fast-path LAN (paired ui+lan credentials for the relay): besides the
 * ui-code, a current lan-invite is ensured (`remote.lan.invite`). If one remains
 * with >60 s of life it is REUSED (the LAN QR/link is not rotated on every
 * regeneration of the internet QR); otherwise a fresh one is created with label
 * `ui-fastpath`. NOTE single-use: `POST /ui-code` (requestUiCode) rotates the
 * current internet QR just as regenerating does today — the previous one stops
 * being valid; the shared lan-invite can only be redeemed once on LAN.
 * SECURITY post-approval: the invite `code` is returned ONLY to the host
 * (local response) and kept in TunnelClient memory; onto the relay wire
 * (`ui-publish`) only hints WITHOUT `code` go out (see `toPublishLan` in
 * `remote/tunnel.ts`). The `code` travels to the relay ONCE in the `ui-bind`
 * on approval (generated with `buildUiFastPathLan` in `decideUiRequest`).
 */
export function createUiCode(db: DatabaseService): UiCode & { lan?: UiFastPathLan } {
  // There must be only one QR code pending use. If the previous one was already
  // consumed on approval, UI_CODE_KEY is empty and its publication is kept
  // in the relay solely so the mobile can finish the handshake.
  if (readCode(db)) revokeUiCode(db);
  const now = Date.now();
  const code: UiCode = {
    code: random6(),
    urlCode: randomUrlCode(),
    createdAt: now,
    expiresAt: now + UI_CODE_TTL_MS,
  };
  db.setSetting(UI_CODE_KEY, JSON.stringify(code));
  audit(db, `[remote-ui] código UI creado (expira ${new Date(code.expiresAt).toISOString()})`);
  // Paired LAN fast-path (best-effort: without IPs there is no `lan` and the relay
  // old one ignores the field anyway). It is published next to the ui-code as
  // hints WITHOUT `code` so the pre-approved mobile can try direct LAN without
  // waiting for the relay (the invite travels on approval, in the `ui-bind`).
  let lan: UiFastPathLan | undefined;
  try {
    lan = buildUiFastPathLan(db);
  } catch {
    lan = undefined;
  }
  // Best-effort: let the relay know the code (the tunnel republishes it on reconnect).
  try { getTunnelClient()?.publishUiCode?.(code.urlCode, code.expiresAt, lan); } catch { /* noop */ }
  return lan ? { ...code, lan } : code;
}

/** Revokes the current code. Returns true if there was a code. */
export function revokeUiCode(db: DatabaseService): boolean {
  const cur = readCode(db);
  try {
    db.deleteSetting(UI_CODE_KEY);
  } catch {
    /* noop */
  }
  if (!cur) return false;
  markConsumed(db, cur.urlCode);
  try { getTunnelClient()?.unpublishUiCode?.(cur.urlCode); } catch { /* noop */ }
  audit(db, '[remote-ui] código UI revocado por el dueño');
  return true;
}

/** Consumes the urlCode (single browser). Idempotent. */
export function consumeUrlCode(db: DatabaseService, urlCode: string, unpublish = true): void {
  const cur = readCode(db);
  if (cur && cur.urlCode === urlCode) {
    try {
      db.deleteSetting(UI_CODE_KEY);
    } catch {
      /* noop */
    }
  }
  markConsumed(db, urlCode);
  // Do not withdraw from the relay on approval: the browser still needs to query
  // /status to receive the token and be redirected to the session. The relay
  // invalidates it when the session expires or is revoked.
  if (unpublish) {
    try { getTunnelClient()?.unpublishUiCode?.(urlCode); } catch { /* noop */ }
  } else {
    try { getTunnelClient()?.consumeUiCode?.(urlCode); } catch { /* noop */ }
  }
}

// ---------- Pending queue (in-memory with TTL) ----------

const pending = new Map<string, UiPendingRequest>();

function prunePendingMem(): void {
  const now = Date.now();
  for (const [id, p] of pending) {
    if (p.expiresAt < now) pending.delete(id);
  }
}

/** Tests only: empties the in-memory queue. */
export function clearUiPendingForTests(): void {
  pending.clear();
}

/**
 * Enqueues a browser request (called by the tunnel-client).
 * Throws if the UI is disabled or the urlCode is unknown, already
 * consumed (single use) or expired: the tunnel must reply deny.
 * NOTE: stores ua+ip as-is so the owner decides; UI traffic
 * is seen by the relay operator (TLS+token, explicit opt-in, OFF by default).
 */
export function enqueueUiRequest(
  db: DatabaseService,
  input: { urlCode: string; ua?: string; ip?: string },
): UiPendingRequest {
  prunePendingMem();
  const urlCode = String(input.urlCode ?? '');
  if (!isUiEnabled(db)) throw new Error('UI remota deshabilitada (remote.ui.enabled=0)');
  if (isConsumed(db, urlCode)) {
    audit(db, '[remote-ui] navegador rechazado: código de un solo uso ya consumido');
    throw new Error('Código denegado o expirado (un solo uso)');
  }
  const cur = readCode(db);
  if (!cur || cur.urlCode !== urlCode) {
    throw new Error('Código denegado o expirado');
  }
  if (cur.expiresAt < Date.now()) {
    try {
      db.deleteSetting(UI_CODE_KEY);
    } catch {
      /* noop */
    }
    markConsumed(db, urlCode);
    audit(db, '[remote-ui] navegador rechazado: código caducado');
    throw new Error('Código denegado o expirado');
  }
  const now = Date.now();
  const entry: UiPendingRequest = {
    reqId: randomBytes(8).toString('hex'),
    urlCode,
    ua: String(input.ua ?? ''),
    ip: String(input.ip ?? ''),
    createdAt: now,
    expiresAt: Math.min(cur.expiresAt, now + UI_PENDING_TTL_MS),
  };
  pending.set(entry.reqId, entry);
  return entry;
}

/** Lists current pending requests (opportunistic prune). For the panel and tests. */
export function listUiPending(): UiPendingRequest[] {
  prunePendingMem();
  return [...pending.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** Takes and removes a pending request (allow/deny). null if unknown/expired. */
export function resolveUiPending(reqId: string): UiPendingRequest | null {
  const p = pending.get(reqId) ?? null;
  if (p) pending.delete(reqId);
  else prunePendingMem();
  if (!p) return null;
  if (p.expiresAt < Date.now()) return null;
  return p;
}

// ---------- Sessions ----------

/** Creates a PERENNIAL session (`exp = 0`: no expiry, only explicit
 *  revocation) and returns the FULL token (show only once). */
export function createUiSession(
  db: DatabaseService,
  input: { ua?: string; ip?: string },
): { token: string; session: UiSession } {
  const token = randomBytes(32).toString('hex'); // 32 B → 64 hex
  const now = Date.now();
  const session: UiSession = {
    createdAt: now,
    exp: 0,
    ua: String(input.ua ?? ''),
    ip: String(input.ip ?? ''),
    revoked: false,
  };
  db.setSetting(sessionKey(token), JSON.stringify(session));
  return { token, session };
}

function readSession(db: DatabaseService, token: string): UiSession | null {
  let raw: string | null = null;
  try {
    raw = db.getSetting(sessionKey(token));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UiSession;
  } catch {
    return null;
  }
}

/**
 * Validates a token presented by a browser (used by the tunnel-client).
 * `exp = 0`/falsy = perennial: never expires. A future numeric exp that has expired →
 * invalid + `expired use` audit. Revoked/nonexistent → silently
 * invalid (no log, to avoid amplifying scans).
 */
export function validateUiSession(
  db: DatabaseService,
  token: string,
): { ok: boolean; reason?: string } {
  const s = readSession(db, String(token ?? ''));
  if (!s) return { ok: false, reason: 'desconocida' };
  if (s.revoked) return { ok: false, reason: 'revocada' };
  const exp = Number(s.exp);
  if (Number.isFinite(exp) && exp !== 0 && exp < Date.now()) {
    audit(db, '[remote-ui] sesión expirada usada (denegada)');
    return { ok: false, reason: 'expirada' };
  }
  return { ok: true };
}

/** Lists current sessions WITHOUT the full token (8-char prefix only).
 * Revoked and expired ones are not listed (they disappear from the panel); on
 * revocation the row is deleted so it does not reappear. `exp = 0` is
 * perennial: always listed (never pruned). */
export function listUiSessions(db: DatabaseService): UiSessionView[] {
  const out: UiSessionView[] = [];
  let all: Record<string, string> = {};
  try {
    all = db.getAllSettings();
  } catch {
    return out;
  }
  const now = Date.now();
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(UI_SESSION_PREFIX)) continue;
    const token = k.slice(UI_SESSION_PREFIX.length);
    try {
      const s = JSON.parse(v) as UiSession;
      const exp = (s as { exp?: unknown })?.exp;
      const expired = typeof exp === 'number' && Number.isFinite(exp) && exp !== 0 && exp <= now;
      if (s.revoked || expired || typeof exp !== 'number' || !Number.isFinite(exp)) {
        // Opportunistic hygiene: dead rows are neither listed nor kept.
        // (exp = 0 is perennial: it does not enter here.)
        try { db.deleteSetting(k); } catch { /* noop */ }
        continue;
      }
      out.push({
        tokenPrefix: token.slice(0, 8),
        createdAt: s.createdAt,
        exp: s.exp,
        ua: s.ua,
        ip: s.ip,
        revoked: false,
        deviceName: typeof s.deviceName === 'string' && s.deviceName ? s.deviceName : null,
      });
    } catch {
      /* corrupt: ignore */
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/** Revokes by prefix (8 chars). Deletes the row so it disappears from the
 * list (the token no longer validates anyway). Returns the full token
 * for unbind. */
export function revokeUiSessionByPrefix(
  db: DatabaseService,
  prefix: string,
): { token: string; session: UiSession } | null {
  let all: Record<string, string> = {};
  try {
    all = db.getAllSettings();
  } catch {
    return null;
  }
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(UI_SESSION_PREFIX)) continue;
    const token = k.slice(UI_SESSION_PREFIX.length);
    if (token.slice(0, 8) !== prefix) continue;
    try {
      const s = JSON.parse(v) as UiSession;
      try { db.deleteSetting(k); } catch { /* noop */ }
      audit(db, `[remote-ui] sesión revocada (prefijo ${prefix})`);
      return { token, session: s };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Locates a session by prefix (8 chars) WITHOUT modifying it.
 * null if it does not exist or is corrupt.
 */
export function findUiSessionByPrefix(
  db: DatabaseService,
  prefix: string,
): { token: string; session: UiSession } | null {
  const want = String(prefix ?? '').slice(0, 8);
  if (!want) return null;
  let all: Record<string, string> = {};
  try {
    all = db.getAllSettings();
  } catch {
    return null;
  }
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(UI_SESSION_PREFIX)) continue;
    const token = k.slice(UI_SESSION_PREFIX.length);
    if (token.slice(0, 8) !== want) continue;
    try {
      return { token, session: JSON.parse(v) as UiSession };
    } catch {
      return null;
    }
  }
  return null;
}

/** Reads a session by FULL token (only whoever owns it knows it). */
export function readUiSessionByToken(db: DatabaseService, token: string): UiSession | null {
  return readSession(db, String(token ?? ''));
}

/**
 * Stores the device name proposed by the owner on approval.
 * Persists it in the session (the mobile adopts it on startup with its token)
 * and returns the full token to rename immediately if the
 * device already connected. Only validates length; the API layer decides
 * who may call (same as allow/deny).
 */
export function setUiSessionDeviceName(
  db: DatabaseService,
  prefix: string,
  name: string,
): { ok: boolean; token?: string; error?: string } {
  const clean = String(name ?? '').trim();
  if (!clean) return { ok: false, error: 'Nombre vacío' };
  if (clean.length > 80) return { ok: false, error: 'Nombre demasiado largo (máx 80)' };
  const hit = findUiSessionByPrefix(db, prefix);
  if (!hit) return { ok: false, error: 'Sesión desconocida' };
  try {
    const next: UiSession = { ...hit.session, deviceName: clean };
    db.setSetting(`${UI_SESSION_PREFIX}${hit.token}`, JSON.stringify(next));
  } catch {
    return { ok: false, error: 'No se pudo guardar' };
  }
  audit(db, `[remote-ui] nombre de dispositivo propuesto (prefijo ${hit.token.slice(0, 8)}): ${clean}`);
  return { ok: true, token: hit.token };
}

/** Persists in settings a session whose token was generated by the tunnel (ui-bind). */
export function persistUiSession(db: DatabaseService, token: string, session: UiSession): void {
  db.setSetting(sessionKey(token), JSON.stringify(session));
}

export interface UiPendingView {
  reqId: string;
  urlCode: string;
  ua: string;
  ip: string;
  createdAt: number;
}

/**
 * Combined pending requests for the panel: first the TunnelClient's LIVE
 * queue (the one fed by the relay; `receivedAt` → `createdAt`) and
 * then the local fallback store (tests / daemon without tunnel).
 * No duplicates by reqId.
 */
export function listUiPendingCombined(db: DatabaseService): UiPendingView[] {
  void db;
  const seen = new Set<string>();
  const out: UiPendingView[] = [];
  try {
    const arr = getTunnelClient()?.getPending?.();
    if (Array.isArray(arr)) {
      for (const p of arr) {
        const reqId = String(p?.reqId ?? '');
        if (!reqId || seen.has(reqId)) continue;
        seen.add(reqId);
        out.push({
          reqId,
          urlCode: String(p?.urlCode ?? ''),
          ua: String(p?.ua ?? ''),
          ip: String(p?.ip ?? ''),
          createdAt: Number(p?.receivedAt ?? p?.createdAt ?? Date.now()),
        });
      }
    }
  } catch { /* without tunnel: local store only */ }
  for (const p of listUiPending()) {
    if (seen.has(p.reqId)) continue;
    seen.add(p.reqId);
    out.push({ reqId: p.reqId, urlCode: p.urlCode, ua: p.ua, ip: p.ip, createdAt: p.createdAt });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

function findTunnelPending(reqId: string): any | null {
  try {
    const arr = getTunnelClient()?.getPending?.();
    if (Array.isArray(arr)) {
      const hit = arr.find((p: any) => String(p?.reqId ?? '') === reqId);
      return hit ?? null;
    }
  } catch { /* noop */ }
  return null;
}

/**
 * Approves a pending request. If the reqId lives in the TunnelClient, it decides through it
 * (emits `ui-decision` + `ui-bind` to the relay) and persists the session in
 * settings so `GET /ui-sessions` and `validateUiSession` can see it;
 * otherwise it uses the local store. In both cases the urlCode is consumed to
 * prevent another request, but the relay publication is kept to
 * complete the browser's approval poll.
 */
export function approveUiPending(
  db: DatabaseService,
  reqId: string,
): { ok: boolean; sessionToken?: string; sid?: string; error?: string } {
  const hit = findTunnelPending(reqId);
  if (hit) {
    const exp = 0; // Perennial sessions: no expiry (the QR and the approval window do expire, the approved session does not).
    let d: any = null;
    try {
      d = getTunnelClient()?.decideUiRequest?.(reqId, true, exp);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (!d?.ok) return { ok: false, error: String(d?.error ?? 'Solicitud desconocida o caducada') };
    if (!d?.allowed || !d?.sessionToken) return { ok: false, error: 'Túnel no disponible: la aprobación no se pudo entregar al relay' };
    const token = String(d.sessionToken);
    const sid = typeof d.sid === 'string' ? d.sid : null;
    const secret = typeof d.secret === 'string' ? d.secret : null;
    if (sid && secret) {
      // Split-token: the key is the public sid; the secret goes inside the JSON
      // (local daemon DB, never leaves it except on authenticated rebind).
      // The legacy entry is also kept for compatibility with old relays.
      const { createHash } = require('node:crypto') as typeof import('node:crypto');
      persistUiSession(db, sid, {
        createdAt: Date.now(),
        exp,
        ua: String(hit?.ua ?? ''),
        ip: String(hit?.ip ?? ''),
        revoked: false,
        secret,
        secretHash: createHash('sha256').update(secret, 'utf8').digest('hex'),
      } as UiSession);
      persistUiSession(db, token, {
        createdAt: Date.now(),
        exp,
        ua: String(hit?.ua ?? ''),
        ip: String(hit?.ip ?? ''),
        revoked: false,
      });
      consumeUrlCode(db, String(hit?.urlCode ?? ''), false);
      audit(db, `[remote-ui] navegador aprobado (req ${reqId}, vía túnel, prefijo ${sid.slice(0, 8)})`);
      return { ok: true, sessionToken: token, sid };
    }
    persistUiSession(db, token, {
      createdAt: Date.now(),
      exp,
      ua: String(hit?.ua ?? ''),
      ip: String(hit?.ip ?? ''),
      revoked: false,
    });
    consumeUrlCode(db, String(hit?.urlCode ?? ''), false);
    audit(db, `[remote-ui] navegador aprobado (req ${reqId}, vía túnel, prefijo ${token.slice(0, 8)})`);
    return { ok: true, sessionToken: token };
  }
  const p = resolveUiPending(reqId);
  if (!p) return { ok: false, error: 'Solicitud desconocida o caducada' };
  // Local approval WITHOUT tunnel: there is no relay to hand anything to (the
  // phone cannot be waiting on `status` without a relay), so no
  // LAN invite is generated or sent: local session + consumption only.
  // Single browser per code: on approval the urlCode is consumed.
  consumeUrlCode(db, p.urlCode);
  const { token } = createUiSession(db, { ua: p.ua, ip: p.ip });
  audit(db, `[remote-ui] navegador aprobado (req ${reqId}, prefijo ${token.slice(0, 8)})`);
  return { ok: true, sessionToken: token };
}

/** Denies a pending request (tunnel if it has it; otherwise local store). */
export function denyUiPending(db: DatabaseService, reqId: string): { ok: boolean; error?: string } {
  if (findTunnelPending(reqId)) {
    try {
      getTunnelClient()?.decideUiRequest?.(reqId, false);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    audit(db, `[remote-ui] navegador denegado (req ${reqId}, vía túnel)`);
    return { ok: true };
  }
  const p = resolveUiPending(reqId);
  if (!p) return { ok: false, error: 'Solicitud desconocida o caducada' };
  audit(db, `[remote-ui] navegador denegado (req ${reqId})`);
  return { ok: true };
}
/** Best-effort hooks towards the tunnel-client (if it exists). Never throw. */
export function notifyTunnelUiAllow(reqId: string, sessionToken: string): void {
  try {
    getTunnelClient()?.approveUiRequest?.(reqId, sessionToken);
  } catch {
    /* noop: the main path already decided via decideUiRequest */
  }
}

export function notifyTunnelUiDeny(reqId: string): void {
  try {
    getTunnelClient()?.denyUiRequest?.(reqId);
  } catch {
    /* noop */
  }
}

export function notifyTunnelUiUnbind(sessionToken: string): void {
  try {
    const t = getTunnelClient();
    if (!t) return;
    // Future name (`unbindUiSession`) or current TunnelClient one (`revokeUiSession`, emits ui-unbind).
    if (typeof t.unbindUiSession === 'function') t.unbindUiSession(sessionToken);
    else if (typeof t.revokeUiSession === 'function') t.revokeUiSession(sessionToken);
  } catch {
    /* noop */
  }
}

/**
 * Enqueues a durable `ui-unbind` (tombstone with session expiry).
 * ALWAYS call it on revocation, besides `notifyTunnelUiUnbind`: if the tunnel
 * is down the best-effort send is lost and `resyncUiState` retries it
 * on every reconnection until it expires. `exp = 0` (perennial) is stored
 * as `"0"`: never expires and is re-emitted on every reconnection (one extra
 * ui-unbind per reconnection, negligible compared to guaranteeing revocation).
 */
export function queueUiUnbind(db: DatabaseService, sessionToken: string, exp: number): void {
  const token = String(sessionToken ?? '');
  if (!/^[0-9a-fA-F]{32,}$/.test(token)) return;
  if (Number(exp) === 0) {
    try {
      db.setSetting(`${UI_UNBIND_PENDING_PREFIX}${token}`, '0');
    } catch { /* noop */ }
    return;
  }
  const ttl = Number.isFinite(exp) ? exp : Date.now() + UI_SESSION_TTL_MS;
  if (ttl <= Date.now()) return;
  try {
    db.setSetting(`${UI_UNBIND_PENDING_PREFIX}${token}`, String(ttl));
  } catch { /* noop */ }
}

/** Current tombstones (opportunistic prune of expired ones; `0` = perennial, never expires). For `resyncUiState`. */
export function listUiUnbindPending(db: { getAllSettings?: () => Record<string, string>; deleteSetting?: (k: string) => void }): Array<{ token: string; exp: number }> {
  const out: Array<{ token: string; exp: number }> = [];
  let all: Record<string, string> = {};
  try {
    all = typeof db.getAllSettings === 'function' ? db.getAllSettings() : {};
  } catch {
    return out;
  }
  const now = Date.now();
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(UI_UNBIND_PENDING_PREFIX)) continue;
    const token = k.slice(UI_UNBIND_PENDING_PREFIX.length);
    const exp = Number(v);
    if (exp === 0) {
      if (!/^[0-9a-fA-F]{32,}$/.test(token)) {
        try { db.deleteSetting?.(k); } catch { /* noop */ }
        continue;
      }
      out.push({ token, exp: 0 });
      continue;
    }
    if (!/^[0-9a-fA-F]{32,}$/.test(token) || !Number.isFinite(exp) || exp <= now) {
      try { db.deleteSetting?.(k); } catch { /* noop */ }
      continue;
    }
    out.push({ token, exp });
  }
  return out;
}
