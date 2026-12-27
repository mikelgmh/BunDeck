/**
 * LAN invites via QR/link (invite-only access on the local network).
 *
 * Model (reuses the `remote/ui-policy.ts` patterns, with no second
 * relay system: different keys with the same design):
 * - `remote.lan.invite` = JSON `{code, createdAt, expiresAt, label}`. Only
 *   ONE current invite exists (like `ui.code`): generating it replaces the
 *   previous one. The QR and the copyable link carry the SAME URL with the SAME
 *   `?invite=<code>`; there are not two systems.
 * - The code is SINGLE USE with a short expiry (15 min): when redeemed
 *   (`redeemLanInvite`) it is consumed (tombstone `remote.lan.consumed.<code>`)
 *   and a session is created.
 * - `remote.lan.session.<token>` = JSON `{createdAt, exp, ua, ip, label,
 *   revoked}`. Bearer session of 24 h, revocable, listable by
 *   prefix (the full token NEVER leaves the server except on redeem).
 *
 * Security:
 * - Code: 16 random bytes (128 bits) in base64url; session: 32 bytes
 *   (256 bits) in hex. `node:crypto` (available in Bun).
 * - Comparison with `timingSafeEqual` (like `relay/src/relay.ts`).
 * - Audit with prefixes (8 chars), NEVER the full secret.
 * - No new tables: `settings` (the migrations already exist).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseService } from '../db';

export const LAN_INVITE_KEY = 'remote.lan.invite';
const LAN_CONSUMED_PREFIX = 'remote.lan.consumed.';
const LAN_SESSION_PREFIX = 'remote.lan.session.';

export const LAN_INVITE_TTL_MS = 15 * 60 * 1000; // 15 min, like pairing/urlCode
export const LAN_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 h, like ui sessions
export const LAN_PENDING_TTL_MS = 2 * 60 * 1000; // same window as UI approval (ui-policy UI_PENDING_TTL_MS)
export const LAN_APPROVAL_PENDING_CODE = 'LAN_APPROVAL_PENDING';

export interface LanInvite {
  code: string;
  createdAt: number;
  expiresAt: number;
  label: string;
}

export interface LanInviteMeta {
  present: boolean;
  createdAt: number | null;
  expiresAt: number | null;
  redeemed: boolean;
  label: string;
}

export interface LanSession {
  createdAt: number;
  exp: number;
  ua: string;
  ip: string;
  label: string;
  revoked: boolean;
}

export interface LanSessionView {
  tokenPrefix: string; // 8 chars, NEVER the full token
  createdAt: number;
  exp: number;
  ua: string;
  ip: string;
  label: string;
  revoked: boolean;
}

function consumedKey(code: string): string {
  return `${LAN_CONSUMED_PREFIX}${code}`;
}

function sessionKey(token: string): string {
  return `${LAN_SESSION_PREFIX}${token}`;
}

function audit(db: DatabaseService, message: string, meta?: Record<string, unknown>): void {
  try {
    db.addLog({ level: 'info', message, meta: { ...(meta ?? {}), lan: true }, ts: Date.now() });
  } catch { /* noop */ }
  try {
    (globalThis as any).__bundeckWs?.broadcast?.('remote.lan-audit', { message, ts: Date.now() }, 'remote');
  } catch { /* noop */ }
}

/** Constant-time comparison (avoids timing oracles). */
export function safeEqual(a: string, b: string): boolean {
  try {
    const ab = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    return ab.length === bb.length && timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}

function readInvite(db: DatabaseService): LanInvite | null {
  let raw: string | null = null;
  try { raw = db.getSetting(LAN_INVITE_KEY); } catch { return null; }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as LanInvite;
    if (typeof v.code !== 'string' || !v.code) return null;
    return v;
  } catch { return null; }
}

function isConsumed(db: DatabaseService, code: string): boolean {
  let raw: string | null = null;
  try { raw = db.getSetting(consumedKey(code)); } catch { return false; }
  if (!raw) return false;
  const until = Number(raw);
  if (Number.isFinite(until) && until > Date.now()) return true;
  try { db.deleteSetting(consumedKey(code)); } catch { /* noop */ }
  return false;
}

function markConsumed(db: DatabaseService, code: string): void {
  try { db.setSetting(consumedKey(code), String(Date.now() + LAN_INVITE_TTL_MS)); } catch { /* noop */ }
}

/**
 * Creates (or regenerates) the current LAN invite. Replaces the previous one
 * (a single valid QR/link at a time). Only called by the local host.
 */
export function createLanInvite(db: DatabaseService, label = ''): LanInvite {
  const cur = readInvite(db);
  if (cur) {
    try { db.deleteSetting(LAN_INVITE_KEY); } catch { /* noop */ }
    markConsumed(db, cur.code);
  }
  const now = Date.now();
  const invite: LanInvite = {
    code: randomBytes(16).toString('base64url'), // 128 bits
    createdAt: now,
    expiresAt: now + LAN_INVITE_TTL_MS,
    label: String(label ?? ''),
  };
  db.setSetting(LAN_INVITE_KEY, JSON.stringify(invite));
  audit(db, '[lan] invitación creada (expira ' + new Date(invite.expiresAt).toISOString() + ')');
  return invite;
}

/** Metadata of the current invite (WITHOUT the code: the secret only leaves on creation). */
export function getLanInviteMeta(db: DatabaseService): LanInviteMeta {
  const cur = readInvite(db);
  if (!cur) return { present: false, createdAt: null, expiresAt: null, redeemed: false, label: '' };
  if (cur.expiresAt < Date.now()) {
    try { db.deleteSetting(LAN_INVITE_KEY); } catch { /* noop */ }
    markConsumed(db, cur.code);
    return { present: false, createdAt: null, expiresAt: null, redeemed: false, label: '' };
  }
  return { present: true, createdAt: cur.createdAt, expiresAt: cur.expiresAt, redeemed: false, label: cur.label };
}

/** Revokes the current invite. Returns true if there was one. */
export function revokeLanInvite(db: DatabaseService): boolean {
  const cur = readInvite(db);
  try { db.deleteSetting(LAN_INVITE_KEY); } catch { /* noop */ }
  if (!cur) return false;
  markConsumed(db, cur.code);
  audit(db, '[lan] invitación revocada por el anfitrión');
  return true;
}

/**
 * Checks whether an invite code is currently redeemable WITHOUT consuming it.
 * Read-only: never creates sessions, never marks consumed, never deletes the
 * invite. Used by the UI/document guard so serving the HTML shell does not
 * burn the single-use code before the guest JS redeems it explicitly via
 * POST /api/v1/remote/lan-redeem (which is the only path that consumes).
 */
export function peekLanInvite(
  db: DatabaseService,
  code: string,
): { ok: boolean; reason?: string } {
  const c = String(code ?? '');
  if (!c) return { ok: false, reason: 'missing' };
  if (isConsumed(db, c)) return { ok: false, reason: 'consumed' };
  const cur = readInvite(db);
  if (!cur || !safeEqual(cur.code, c)) return { ok: false, reason: 'unknown' };
  if (cur.expiresAt < Date.now()) return { ok: false, reason: 'expired' };
  return { ok: true };
}

/**
 * Redeems an invite code for a bearer session. Single use:
 * success or expiry consume the code. Returns the FULL token (show
 * ONCE / set as a cookie ONCE); the listing only exposes prefixes.
 */
export function redeemLanInvite(
  db: DatabaseService,
  code: string,
  input?: { ua?: string; ip?: string; label?: string },
): { ok: boolean; token?: string; exp?: number; error?: string } {
  const c = String(code ?? '');
  if (!c) return { ok: false, error: 'Código requerido' };
  if (isConsumed(db, c)) {
    audit(db, '[lan] canje rechazado: código ya utilizado');
    return { ok: false, error: 'Código ya utilizado o caducado: pide un QR nuevo al anfitrión' };
  }
  const cur = readInvite(db);
  if (!cur || !safeEqual(cur.code, c)) {
    return { ok: false, error: 'Código denegado o expirado: pide el QR al anfitrión' };
  }
  if (cur.expiresAt < Date.now()) {
    try { db.deleteSetting(LAN_INVITE_KEY); } catch { /* noop */ }
    markConsumed(db, c);
    audit(db, '[lan] canje rechazado: código caducado');
    return { ok: false, error: 'Código caducado: pide un QR nuevo al anfitrión' };
  }
  // Single use: consume BEFORE creating the session.
  try { db.deleteSetting(LAN_INVITE_KEY); } catch { /* noop */ }
  markConsumed(db, c);
  const token = randomBytes(32).toString('hex'); // 256 bits
  const now = Date.now();
  const session: LanSession = {
    createdAt: now,
    exp: now + LAN_SESSION_TTL_MS,
    ua: String(input?.ua ?? ''),
    ip: String(input?.ip ?? ''),
    label: String(input?.label ?? cur.label ?? ''),
    revoked: false,
  };
  db.setSetting(sessionKey(token), JSON.stringify(session));
  audit(db, `[lan] invitado aceptado (sesión ${token.slice(0, 8)}…)`);
  return { ok: true, token, exp: session.exp };
}

function readSession(db: DatabaseService, token: string): { key: string; session: LanSession } | null {
  const t = String(token ?? '');
  if (!t) return null;
  // Constant-time comparison against each candidate (few sessions).
  let all: Record<string, string> = {};
  try { all = db.getAllSettings(); } catch { return null; }
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(LAN_SESSION_PREFIX)) continue;
    const candidate = k.slice(LAN_SESSION_PREFIX.length);
    if (!safeEqual(candidate, t)) continue;
    try {
      return { key: k, session: JSON.parse(v) as LanSession };
    } catch { return null; }
  }
  return null;
}

/** Validates a bearer session. Expired → invalid + audit; otherwise → silent. */
export function validateLanSession(db: DatabaseService, token: string): { ok: boolean; reason?: string } {
  const hit = readSession(db, String(token ?? ''));
  if (!hit) return { ok: false, reason: 'desconocida' };
  if (hit.session.revoked) return { ok: false, reason: 'revocada' };
  if (hit.session.exp < Date.now()) {
    audit(db, '[lan] sesión expirada usada (denegada)');
    return { ok: false, reason: 'expirada' };
  }
  return { ok: true };
}

/** Lists active sessions WITHOUT the full token (8-char prefix only).
 *  Revoked ones are not listed: they no longer work and would only clutter the panel. */
export function listLanSessions(db: DatabaseService): LanSessionView[] {
  const out: LanSessionView[] = [];
  let all: Record<string, string> = {};
  try { all = db.getAllSettings(); } catch { return out; }
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(LAN_SESSION_PREFIX)) continue;
    const token = k.slice(LAN_SESSION_PREFIX.length);
    try {
      const s = JSON.parse(v) as LanSession;
      if (s.revoked) continue;
      out.push({
        tokenPrefix: token.slice(0, 8),
        createdAt: s.createdAt,
        exp: s.exp,
        ua: s.ua,
        ip: s.ip,
        label: s.label,
        revoked: s.revoked,
      });
    } catch { /* corrupt: ignore */ }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/** Revokes by prefix (8 chars). */
export function revokeLanSessionByPrefix(db: DatabaseService, prefix: string): boolean {
  let all: Record<string, string> = {};
  try { all = db.getAllSettings(); } catch { return false; }
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(LAN_SESSION_PREFIX)) continue;
    const token = k.slice(LAN_SESSION_PREFIX.length);
    if (token.slice(0, 8) !== prefix) continue;
    try {
      const s = JSON.parse(v) as LanSession;
      db.setSetting(k, JSON.stringify({ ...s, revoked: true } satisfies LanSession));
      audit(db, `[lan] sesión revocada (prefijo ${prefix})`);
      return true;
    } catch { return false; }
  }
  return false;
}

/** Tests only: purges LAN invites/sessions. */
export function clearLanForTests(db: DatabaseService): void {
  try {
    for (const k of Object.keys(db.getAllSettings())) {
      if (k === LAN_INVITE_KEY || k.startsWith(LAN_CONSUMED_PREFIX) || k.startsWith(LAN_SESSION_PREFIX)) {
        db.deleteSetting(k);
      }
    }
  } catch { /* noop */ }
  clearLanPendingForTests();
}

// ---------- Pending approval (host must approve QR/link attempts) ----------
//
// LAN invites no longer mint a session on redeem. A QR/link attempt creates a
// PENDING request on the host (same model as internet UI approval in
// `remote/ui-policy.ts`): the host dialog approves/denies, approve mints the
// session, deny blocks control without consuming the invite. Direct access
// (no code, no session) stays denied via the LAN guard.

export interface LanPendingRequest {
  reqId: string;
  /** Invite code this attempt arrived with (single-use, consumed on approve). */
  code: string;
  ua: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
}

export interface LanPendingView {
  reqId: string;
  ua: string;
  ip: string;
  createdAt: number;
  kind: 'lan';
}

const lanPending = new Map<string, LanPendingRequest>();
const lanApproved = new Map<string, { token: string; exp: number; expiresAt: number }>();
const lanDeniedIds = new Map<string, number>();

const LAN_APPROVAL_RESULT_TTL_MS = 5 * 60 * 1000;

function pruneLanPending(): void {
  const now = Date.now();
  for (const [id, p] of lanPending) {
    if (p.expiresAt < now) lanPending.delete(id);
  }
  for (const [id, exp] of lanDeniedIds) {
    if (exp < now) lanDeniedIds.delete(id);
  }
  for (const [id, v] of lanApproved) {
    if (v.expiresAt < now) lanApproved.delete(id);
  }
}

/** Tests only: empties the LAN pending queue. */
export function clearLanPendingForTests(): void {
  lanPending.clear();
  lanApproved.clear();
  lanDeniedIds.clear();
}

/**
 * Request host approval for a LAN invite code. Validates the code with
 * `peekLanInvite` (never consumes here). Idempotent by code: a second attempt
 * with the same valid code returns the existing pending request instead of
 * spamming the host dialog.
 */
export function requestLanApproval(
  db: DatabaseService,
  code: string,
  input?: { ua?: string; ip?: string },
): { ok: boolean; reqId?: string; expiresAt?: number; error?: string; reason?: string } {
  pruneLanPending();
  const c = String(code ?? '');
  if (!c) return { ok: false, error: 'Invite code required', reason: 'missing' };
  const peek = peekLanInvite(db, c);
  if (!peek.ok) {
    const reason = peek.reason ?? 'unknown';
    if (reason === 'consumed') return { ok: false, error: 'Invite already used: ask the host for a new QR', reason };
    if (reason === 'expired') return { ok: false, error: 'Invite expired: ask the host for a new QR', reason };
    return { ok: false, error: 'Invite denied or expired: ask the host for the QR', reason };
  }
  for (const p of lanPending.values()) {
    if (safeEqual(p.code, c) && p.expiresAt > Date.now()) {
      return { ok: true, reqId: p.reqId, expiresAt: p.expiresAt };
    }
  }
  const now = Date.now();
  const entry: LanPendingRequest = {
    reqId: `lan_${randomBytes(8).toString('hex')}`,
    code: c,
    ua: String(input?.ua ?? ''),
    ip: String(input?.ip ?? ''),
    createdAt: now,
    expiresAt: now + LAN_PENDING_TTL_MS,
  };
  while (lanPending.size >= 20) {
    const oldest = lanPending.keys().next().value as string | undefined;
    if (!oldest) break;
    lanPending.delete(oldest);
  }
  lanPending.set(entry.reqId, entry);
  audit(db, `[lan] approval requested (req ${entry.reqId})`);
  return { ok: true, reqId: entry.reqId, expiresAt: entry.expiresAt };
}

/** Pending LAN approval requests for the host dialog (prunes expired). */
export function listLanPending(): LanPendingView[] {
  pruneLanPending();
  return [...lanPending.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((p) => ({ reqId: p.reqId, ua: p.ua, ip: p.ip, createdAt: p.createdAt, kind: 'lan' as const }));
}

/**
 * Approve a pending LAN request: consumes the single-use invite and mints
 * the bearer session. The guest fetches the token via status poll by reqId.
 */
export function approveLanPending(
  db: DatabaseService,
  reqId: string,
): { ok: boolean; token?: string; exp?: number; error?: string } {
  pruneLanPending();
  const id = String(reqId ?? '');
  const p = lanPending.get(id) ?? null;
  if (!p) return { ok: false, error: 'Unknown or expired request' };
  lanPending.delete(id);
  if (p.expiresAt < Date.now()) return { ok: false, error: 'Unknown or expired request' };
  const r = redeemLanInvite(db, p.code, { ua: p.ua, ip: p.ip });
  if (!r.ok || !r.token || !r.exp) {
    return { ok: false, error: r.error ?? 'Invite no longer valid' };
  }
  lanApproved.set(id, { token: r.token, exp: r.exp, expiresAt: Date.now() + LAN_APPROVAL_RESULT_TTL_MS });
  return { ok: true, token: r.token, exp: r.exp };
}

/** Deny a pending LAN request. The invite stays valid; control stays blocked. */
export function denyLanPending(
  db: DatabaseService,
  reqId: string,
): { ok: boolean; error?: string } {
  pruneLanPending();
  const id = String(reqId ?? '');
  const p = lanPending.get(id) ?? null;
  if (!p) return { ok: false, error: 'Unknown or expired request' };
  lanPending.delete(id);
  lanDeniedIds.set(id, Date.now() + LAN_APPROVAL_RESULT_TTL_MS);
  audit(db, `[lan] guest denied (req ${id})`);
  return { ok: true };
}

/** Guest poll status for a LAN approval request. */
export function lanApprovalStatus(
  _db: DatabaseService,
  reqId: string,
): { status: 'pending' | 'approved' | 'denied' | 'unknown'; token?: string; exp?: number } {
  pruneLanPending();
  const id = String(reqId ?? '');
  if (!id) return { status: 'unknown' };
  const p = lanPending.get(id);
  if (p) {
    if (p.expiresAt < Date.now()) {
      lanPending.delete(id);
      return { status: 'unknown' };
    }
    return { status: 'pending' };
  }
  const a = lanApproved.get(id);
  if (a) {
    if (a.expiresAt < Date.now()) {
      lanApproved.delete(id);
      return { status: 'unknown' };
    }
    return { status: 'approved', token: a.token, exp: a.exp };
  }
  if (lanDeniedIds.has(id)) return { status: 'denied' };
  return { status: 'unknown' };
}
