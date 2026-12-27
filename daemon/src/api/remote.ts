/**
 * E2E remote REST (`/api/v1/remote/*`).
 *
 * - `GET status`: public identity (NEVER the private one) + relay state.
 * - `POST pair-code`: generates a 6-digit code (TTL 10 min) with fingerprint.
 * - `POST pair-accept`: validates the code and registers the peer as trusted.
 * - `GET devices` / `DELETE devices/:id` (revokes: deletes key + closes
 *   session) / `PUT policy` (toggle of allowed actions).
 * - `POST rotate`: rotates the key pair (invalidates previous sessions).
 * - `POST send` (optional/dev): encrypts a command to the peer and emits it via the
 *   relay — useful for testing E2E between two local daemons without a mobile app.
 */
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';
import { DatabaseService } from '../db';
import { publicIdentity, rotateKeys, getIdentity } from '../remote/identity';
import { generatePairCode, acceptInvite, listDevices, listPending, revokeDevice, updatePolicy } from '../remote/pairing';
import {
  isUiEnabled, setUiEnabled, getUiPrivacy, setUiPrivacy, UI_PRIVACY_VERSION, relayHttpsUrl, createUiCode, revokeUiCode, listUiPendingCombined,
  approveUiPending, denyUiPending, listUiSessions, revokeUiSessionByPrefix,
  setUiSessionDeviceName, readUiSessionByToken, validateUiSession,
  notifyTunnelUiUnbind, queueUiUnbind,
} from '../remote/ui-policy';
import {
  createLanInvite, getLanInviteMeta, revokeLanInvite,
  listLanSessions, revokeLanSessionByPrefix,
  requestLanApproval, listLanPending, approveLanPending, denyLanPending,
  lanApprovalStatus,
} from '../remote/lan-invites';
import { devicesForTokenPrefix } from '../remote/device-bindings';
import { forgetDeviceEverywhere } from './devices';
import { allowLanRedeem, getLanContext } from '../http/lan-guard';
import { RateLimiter } from '../http/rate-limit';
import { DEFAULT_POLICY, isAllowlisted } from '../remote/remote-actions';
import { encryptTo } from '../remote/crypto';
import { resolveRelayUrl, RELAY_URL_KEY, isValidRelayUrl, isRelayDisabledValue, normalizeRelayUrl, DEFAULT_PUBLIC_RELAY_URL, resolveDeviceToken, DEVICE_TOKEN_KEY } from '../remote/public-relay';
import { revokeDeviceToken, rotateDeviceToken } from '../remote/device-claim';
import type { RelayAuthState } from '../remote/relay-auth';

// Anti-brute-force for the pairing code (6 digits): 10 attempts/min
// per real socket IP. Only applies with a LanContext with known peerIp
// (the relay tunnel already authenticates on its own; direct calls
// to the handler without context —tests— do not go through here).
const pairAcceptLimiter = new RateLimiter(10, 60_000);
/** For tests: resets the pair-accept limiter. */
export function resetPairAcceptLimiter(): void {
  pairAcceptLimiter.clear();
}
/** Tests / API layer only: allows pinning the limiter. */
export function allowPairAccept(ip: string): boolean {
  return pairAcceptLimiter.allow(`pair-accept:${ip || 'unknown'}`);
}

export const handleRemote: ApiHandler = async (req, { url, method, path, db, services }) => {
  const remote: any = (globalThis as any).__bundeckRemote;

  if (path === '/api/v1/remote/status' && method === 'GET') {
    const pub = publicIdentity(db);
    // Device-token link state: derived from what was observed by the
    // RelayClient (tracker); if the remote module exposes no tracker, minimal
    // honest heuristic (connected → ok; otherwise unreachable). Never exposed
    // here are deviceToken or provision (see RELAY_SECRET_SETTING_KEYS).
    const trackerAuth: RelayAuthState | undefined = (() => {
      try { return remote?.relay?.getAuthState?.(); } catch { return undefined; }
    })();
    const relayConnState: string = (() => {
      try { return remote?.relay?.getState?.() ?? 'unknown'; } catch { return 'unknown'; }
    })();
    const relayAuth: RelayAuthState = trackerAuth
      ?? (relayConnState === 'connected' ? 'ok' : 'unreachable');
    return jsonResponse({
      deviceId: pub.deviceId,
      fingerprint: pub.fingerprint,
      publicKey: pub.publicKey,
      relay: {
        url: resolveRelayUrl(db),
        status: relayConnState,
        envOverride: typeof process.env.RELAY_URL === 'string' && process.env.RELAY_URL.length > 0,
        auth: relayAuth,
        deviceLinked: !!resolveDeviceToken(db),
      },
      tunnel: {
        status: remote?.tunnel?.getState?.() ?? 'unknown',
      },
      pending: listPending(db).length,
      trusted: listDevices(db).filter((d) => !d.revoked).length,
      policy: [...DEFAULT_POLICY],
      uiEnabled: isUiEnabled(db),
      uiPrivacy: getUiPrivacy(db),
      privacyVersion: UI_PRIVACY_VERSION,
    });
  }

  // Master toggle of the remote UI (NOT gated: it is the switch itself).
  // POST and PUT as aliases; body {enabled: boolean} → {ok, uiEnabled}.
  // Enabling (enabled=true) requires explicit consent from the tunnel
  // (GDPR 6.1.a): body {accept: true, version: "1.0.0"} (the panel sends the
  // legal version it showed). Without it → 400 PRIVACY_REQUIRED. Disabling does not require it.
  if (path === '/api/v1/remote/ui-enabled' && (method === 'POST' || method === 'PUT')) {
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    if (typeof body?.enabled !== 'boolean') {
      return jsonResponse({ error: 'enabled (boolean) requerido' }, 400);
    }
    if (body.enabled === true) {
      const accepted = body?.accept === true || body?.accepted === true;
      const version = typeof body?.version === 'string' && body.version ? body.version : (typeof body?.privacyVersion === 'string' ? body.privacyVersion : '');
      if (!accepted || !version) {
        return jsonResponse({ error: 'Activa la casilla de privacidad del túnel para continuar.', code: 'PRIVACY_REQUIRED', privacyVersion: UI_PRIVACY_VERSION }, 400);
      }
      setUiPrivacy(db, version);
    }
    const uiEnabled = setUiEnabled(db, body.enabled);
    try { services.wsManager?.broadcast('remote.ui-enabled', { uiEnabled, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, uiEnabled, uiPrivacy: getUiPrivacy(db), privacyVersion: UI_PRIVACY_VERSION });
  }

  if (path === '/api/v1/remote/pair-code' && method === 'POST') {
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const pub = publicIdentity(db);
    const pending = generatePairCode(db, {
      deviceId: pub.deviceId,
      pubKey: pub.publicKey,
      fingerprint: pub.fingerprint,
      name: typeof body?.name === 'string' ? body.name : undefined,
      allowedActions: Array.isArray(body?.allowedActions) ? body.allowedActions.filter((a: unknown) => typeof a === 'string' && isAllowlisted(a)) : undefined,
    });
    try { services.wsManager?.broadcast('remote.paired', { code: pending.code, expiresAt: pending.expiresAt }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ code: pending.code, fingerprint: pending.fingerprint, expiresAt: pending.expiresAt, deviceId: pub.deviceId, publicKey: pub.publicKey });
  }

  if (path === '/api/v1/remote/qr' && method === 'GET') {
    const pub = publicIdentity(db);
    const pending = generatePairCode(db, {
      deviceId: pub.deviceId,
      pubKey: pub.publicKey,
      fingerprint: pub.fingerprint,
    });
    const relayUrl = resolveRelayUrl(db);
    const payload = {
      v: 1,
      relay: relayUrl,
      code: pending.code,
      dev: pub.deviceId,
      pub: pub.publicKey,
      fp: pub.fingerprint,
      exp: pending.expiresAt,
    };
    try { services.wsManager?.broadcast('remote.paired', { code: pending.code, expiresAt: pending.expiresAt }, 'remote'); } catch { /* noop */ }
    return jsonResponse({
      code: pending.code,
      fingerprint: pub.fingerprint,
      deviceId: pub.deviceId,
      publicKey: pub.publicKey,
      expiresAt: pending.expiresAt,
      relayUrl,
      qr: JSON.stringify(payload),
    });
  }

  if (path === '/api/v1/remote/pair-accept' && method === 'POST') {
    const peerIp = getLanContext(req)?.peerIp ?? null;
    if (peerIp !== null && !allowPairAccept(peerIp)) {
      return jsonResponse({ error: 'Demasiados intentos: espera un minuto.', code: 'REMOTE_RATE_LIMITED' }, 429);
    }
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    try {
      const device = acceptInvite(db, {
        code: String(body?.code ?? ''),
        remoteDeviceId: String(body?.remoteDeviceId ?? ''),
        remotePubKey: String(body?.remotePubKey ?? ''),
        name: typeof body?.name === 'string' ? body.name : undefined,
        allowedActions: Array.isArray(body?.allowedActions)
          ? body.allowedActions.filter((a: unknown) => typeof a === 'string' && isAllowlisted(a))
          : undefined,
      });
      try { services.wsManager?.broadcast('remote.paired', { deviceId: device.deviceId, name: device.name, ts: Date.now() }, 'remote'); } catch { /* noop */ }
      return jsonResponse({ ok: true, device: { ...device, pubKey: device.pubKey ? `${device.pubKey.slice(0, 8)}…` : '' } });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  if (path === '/api/v1/remote/devices' && method === 'GET') {
    const devices = listDevices(db).map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      // The full key is NOT exposed: prefix only, for identification.
      pubKeyPrefix: d.pubKey ? `${d.pubKey.slice(0, 12)}…` : '',
      allowedActions: d.allowedActions,
      createdAt: d.createdAt,
      revoked: d.revoked,
    }));
    return jsonResponse({ devices });
  }

  const delMatch = path.match(/^\/api\/v1\/remote\/devices\/([^/]+)$/);
  if (delMatch && method === 'DELETE') {
    const id = decodeURIComponent(delMatch[1]);
    const ok = revokeDevice(db, id);
    if (!ok) return jsonResponse({ error: 'Dispositivo desconocido' }, 404);
    try { services.wsManager?.broadcast('remote.paired', { deviceId: id, revoked: true, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, revoked: id });
  }

  if (path === '/api/v1/remote/policy' && method === 'PUT') {
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const deviceId = String(body?.deviceId ?? '');
    const allowed = Array.isArray(body?.allowedActions) ? body.allowedActions.filter((a: unknown) => typeof a === 'string') : null;
    if (!deviceId || !allowed) return jsonResponse({ error: 'deviceId y allowedActions[] requeridos' }, 400);
    for (const a of allowed) {
      if (!isAllowlisted(a)) return jsonResponse({ error: `acción no permitida por el motor: ${a}` }, 400);
    }
    try {
      const next = updatePolicy(db, deviceId, allowed);
      return jsonResponse({ ok: true, deviceId, allowedActions: next.allowedActions });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  if (path === '/api/v1/remote/rotate' && method === 'POST') {
    const next = rotateKeys(db);
    try { remote?.relay?.updateIdentity?.(next.deviceId, next.publicKeyB64); } catch { /* noop */ }
    try { services.wsManager?.broadcast('remote.paired', { rotated: true, fingerprint: next.fingerprint, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, deviceId: next.deviceId, fingerprint: next.fingerprint, publicKey: next.publicKeyB64 });
  }

  // Configurable public relay (`PUT /api/v1/remote/relay { url }`):
  // - `url: null` (or absent) → deletes the setting → falls back to the public relay
  //   default (`DEFAULT_PUBLIC_RELAY_URL`).
  // - `url: 'off'/'none'/'disabled'` → deactivates the relay ('' effective).
  // - `ws(s)://` URL (or `http(s)://`, normalized to `ws(s)://`) →
  //   custom relay. Anything else (including `''`) → 400.
  // After persisting, restarts relay+tunnel so they re-read the effective URL.
  if (path === '/api/v1/remote/relay' && method === 'PUT') {
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const hasUrl = body != null && Object.prototype.hasOwnProperty.call(body, 'url');
    const url = hasUrl ? (body as any).url : null;
    if (url === null || url === undefined) {
      try { db.deleteSetting(RELAY_URL_KEY); } catch { /* noop */ }
    } else if (typeof url !== 'string') {
      return jsonResponse({ error: 'url debe ser string o null' }, 400);
    } else if (!isValidRelayUrl(url)) {
      return jsonResponse({ error: 'URL de relay inválida: usa ws(s):// (o http(s)://), "off" para desactivar o null para el relay público' }, 400);
    } else if (isRelayDisabledValue(url)) {
      try { db.setSetting(RELAY_URL_KEY, String(url).trim().toLowerCase()); } catch { /* noop */ }
    } else {
      try { db.setSetting(RELAY_URL_KEY, normalizeRelayUrl(url) as string); } catch { /* noop */ }
    }
    const effective = resolveRelayUrl(db);
    try { remote?.relay?.stop?.(); } catch { /* noop */ }
    try { remote?.tunnel?.stop?.(); } catch { /* noop */ }
    try { remote?.relay?.start?.(); } catch { /* noop */ }
    try { remote?.tunnel?.start?.(); } catch { /* noop */ }
    try {
      services.wsManager?.broadcast('remote.relay-changed', {
        url: effective,
        status: remote?.relay?.getState?.() ?? 'unknown',
        ts: Date.now(),
      }, 'remote');
    } catch { /* noop */ }
    return jsonResponse({ ok: true, url: effective, default: DEFAULT_PUBLIC_RELAY_URL });
  }

  // ---------- Device-token link with the relay ----------
  // POST /api/v1/remote/relay-unlink: revokes on the relay (best-effort) and
  // deletes the local device-token → {ok:true, linked:false}.
  // POST /api/v1/remote/relay-rotate: rotates the device-token (5 min grace of the
  // old one on the relay) and stores the new one → {ok:true}.
  // No response or broadcast includes secrets (flags only).
  if (path === '/api/v1/remote/relay-unlink' && method === 'POST') {
    const token = resolveDeviceToken(db);
    if (token) {
      try {
        await revokeDeviceToken({ relayUrl: resolveRelayUrl(db), deviceToken: token });
      } catch { /* best-effort: the local deletion is what unlinks */ }
      try { db.deleteSetting(DEVICE_TOKEN_KEY); } catch { /* noop */ }
    }
    try { services.wsManager?.broadcast('remote.relay-link', { linked: false, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, linked: false });
  }

  if (path === '/api/v1/remote/relay-rotate' && method === 'POST') {
    const token = resolveDeviceToken(db);
    if (!token) return jsonResponse({ error: 'sin device-token vinculado' }, 400);
    let res: Awaited<ReturnType<typeof rotateDeviceToken>>;
    try {
      res = await rotateDeviceToken({ relayUrl: resolveRelayUrl(db), deviceToken: token });
    } catch {
      return jsonResponse({ error: 'relay inalcanzable' }, 502);
    }
    if (!res.ok) {
      if (res.error === 'rate-limited') {
        return jsonResponse({ error: 'relay rate-limited', ...(res.retryAfterMs != null ? { retryAfterMs: res.retryAfterMs } : {}) }, 429);
      }
      if (res.error === 'unreachable') return jsonResponse({ error: 'relay inalcanzable' }, 502);
      return jsonResponse({ error: `rotación rechazada (${res.error})` }, 400);
    }
    try { db.setSetting(DEVICE_TOKEN_KEY, res.deviceToken); } catch { /* noop */ }
    try { services.wsManager?.broadcast('remote.relay-link', { linked: true, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true });
  }

  // Dev/E2E: encrypt a command to the peer and send it via the relay.
  // Also useful for testing E2E between two local daemons: the sender encrypts
  // with the destination's pubkey and the relay (or cross `pair-accept`) delivers it.
  if (path === '/api/v1/remote/send' && method === 'POST') {
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const to = String(body?.to ?? '');
    const type = String(body?.type ?? '');
    if (!to || !type) return jsonResponse({ error: 'to y type requeridos' }, 400);
    const me = getIdentity(db);
    const { getTrusted } = await import('../remote/pairing');
    const peer = getTrusted(db, to);
    if (!peer || peer.revoked || !peer.pubKey) return jsonResponse({ error: 'peer no emparejado' }, 400);
    if (!isAllowlisted(type)) return jsonResponse({ error: `acción no permitida: ${type}` }, 400);
    if (!peer.allowedActions.includes(type)) return jsonResponse({ error: 'fuera de la política del dispositivo' }, 403);
    const env = encryptTo(peer.pubKey, me.secretKeyB64, me.deviceId, to, { type, params: body?.params ?? {} });
    const sent = remote?.relay?.sendEnvelope?.(to, env) ?? false;
    // Local loopback (two daemons in the same test process or without a relay):
    // if relay delivery is unavailable, return the envelope
    // to deliver it manually to the other daemon (see docs in the test).
    return jsonResponse({ ok: true, sent, envelope: sent ? undefined : env });
  }

  if (path === '/api/v1/remote/inbox' && method === 'POST') {
    // Manual delivery of an envelope (E2E tests without a relay): decrypts and executes.
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const env = body?.envelope;
    if (!env?.from) return jsonResponse({ error: 'envelope.from requerido' }, 400);
    const me = getIdentity(new DatabaseService());
    void me;
    const { getTrusted: gt } = await import('../remote/pairing');
    const { decryptFrom: dec } = await import('../remote/crypto');
    const { executeRemoteAction: exec } = await import('../remote/remote-actions');
    const peer = gt(db, String(env.from));
    if (!peer || peer.revoked || !peer.pubKey) return jsonResponse({ error: 'peer no emparejado' }, 400);
    try {
      const meId = getIdentity(db);
      const cmd = dec(peer.pubKey, meId.secretKeyB64, env);
      const r = await exec({ db, actionRunner: services.actionRunner, wsManager: services.wsManager }, String(env.from), { type: String((cmd as any).type ?? ''), params: (cmd as any).params ?? {} });
      return jsonResponse(r);
    } catch (e) {
      return jsonResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  // ---------- Remote UI policy (approval on the host) ----------
  // Master switch: remote.ui.enabled ("0"/"1", default "0").
  // Everything below returns 403 if it is set to "0".
  // Security NOTE (also in the messages): UI traffic is seen by the
  // relay operator (TLS+token, explicit opt-in, default OFF). The
  // ua+ip are stored as-is so the owner can decide.
  const uiDisabled = () =>
    jsonResponse(
      { error: 'UI remota deshabilitada (remote.ui.enabled=0). Actívala solo si aceptas que el operador del relay ve el tráfico UI (TLS+token, opt-in explícito).' },
      403,
    );

  if (path === '/api/v1/remote/ui-code' && method === 'POST') {
    if (!isUiEnabled(db)) return uiDisabled();
    // LAN fast-path: `createUiCode` also ensures a paired lan-invite
    // (`ui-fastpath`, reused if it has >60 s left) and publishes it to the relay
    // as `ui-publish` with ONLY hints WITHOUT `code` (the invite travels
    // on approval, in `ui-bind`). Here ONLY the same `lan` object is returned
    // to the host (invite code + public IPs/ports/fp/dev, without a session
    // token); if the host has no LAN IPs, `lan` is omitted at the source.
    const c = createUiCode(db) as { code: string; urlCode: string; expiresAt: number; lan?: unknown };
    const https = relayHttpsUrl(db);
    const url = https ? `${https}/ui/${c.urlCode}` : '';
    try { services.wsManager?.broadcast('remote.ui-code', { expiresAt: c.expiresAt, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({
      code: c.code,
      urlCode: c.urlCode,
      url,
      expiresAt: c.expiresAt,
      ...(c.lan ? { lan: c.lan } : {}),
    });
  }

  if (path === '/api/v1/remote/ui-code' && method === 'DELETE') {
    if (!isUiEnabled(db)) return uiDisabled();
    const revoked = revokeUiCode(db);
    if (revoked) {
      try { services.wsManager?.broadcast('remote.ui-revoked', { scope: 'code', ts: Date.now() }, 'remote'); } catch { /* noop */ }
    }
    return jsonResponse({ ok: true, revoked });
  }

  if (path === '/api/v1/remote/ui-pending' && method === 'GET') {
    if (!isUiEnabled(db)) return uiDisabled();
    return jsonResponse({ pending: listUiPendingCombined(db) });
  }

  const allowMatch = path.match(/^\/api\/v1\/remote\/ui-pending\/([^/]+)\/allow$/);
  if (allowMatch && method === 'POST') {
    if (!isUiEnabled(db)) return uiDisabled();
    const reqId = decodeURIComponent(allowMatch[1]);
    // Delegates to the TunnelClient if it has the reqId (emits ui-decision +
    // ui-bind to the relay); otherwise, local store. In both cases the full
    // token is shown ONLY here, once.
    const r = approveUiPending(db, reqId);
    if (!r.ok) return jsonResponse({ error: r.error ?? 'Solicitud desconocida o caducada' }, 404);
    try { services.wsManager?.broadcast('remote.ui-allowed', { reqId, tokenPrefix: r.sessionToken!.slice(0, 8), ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, sessionToken: r.sessionToken });
  }

  const denyMatch = path.match(/^\/api\/v1\/remote\/ui-pending\/([^/]+)\/deny$/);
  if (denyMatch && method === 'POST') {
    if (!isUiEnabled(db)) return uiDisabled();
    const reqId = decodeURIComponent(denyMatch[1]);
    const r = denyUiPending(db, reqId);
    if (!r.ok) return jsonResponse({ error: r.error ?? 'Solicitud desconocida o caducada' }, 404);
    try { services.wsManager?.broadcast('remote.ui-denied', { reqId, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true });
  }

  if (path === '/api/v1/remote/ui-sessions' && method === 'GET') {
    if (!isUiEnabled(db)) return uiDisabled();
    // Prefixes only: the full token never leaves the server except on approval.
    return jsonResponse({ sessions: listUiSessions(db) });
  }

  // Device name proposed on approval (written by the owner in the
  // success view; the mobile adopts it on startup with its token). If the
  // device already connected, it is renamed immediately.
  const devNameMatch = path.match(/^\/api\/v1\/remote\/ui-sessions\/([^/]+)\/device-name$/);
  if (devNameMatch && method === 'POST') {
    if (!isUiEnabled(db)) return uiDisabled();
    const prefix = decodeURIComponent(devNameMatch[1]).slice(0, 8);
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const clean = String(body?.name ?? '').trim().slice(0, 80);
    const r = setUiSessionDeviceName(db, prefix, String(body?.name ?? ''));
    if (!r.ok) return jsonResponse({ error: r.error ?? 'No se pudo guardar' }, r.error === 'Sesión desconocida' ? 404 : 400);
    // Immediate rename if the device is already linked to the session.
    let renamed: string[] = [];
    try {
      for (const deviceId of devicesForTokenPrefix(db, 'ui', prefix)) {
        const updated = db.updateDevice(deviceId, { name: clean });
        if (updated) {
          try { db.upsertDeviceSession({ device_id: deviceId, name: updated.name }); } catch { /* noop */ }
          renamed.push(deviceId);
        }
      }
      if (renamed.length > 0) {
        try { services.wsManager?.broadcast('device.updated', { deviceIds: renamed, ts: Date.now() }, 'pages'); } catch { /* noop */ }
      }
    } catch { /* the session already stores the name: the mobile adopts it on startup */ }
    try { services.wsManager?.broadcast('remote.ui-device-name', { tokenPrefix: prefix, name: clean, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, tokenPrefix: prefix, renamed });
  }

  // Name proposed for the caller's session (the mobile asks for it on
  // startup with its full token: only whoever holds it knows it).
  if (path === '/api/v1/remote/ui-session/device-name' && method === 'GET') {
    if (!isUiEnabled(db)) return uiDisabled();
    const token = String(url.searchParams.get('token') ?? '');
    const v = validateUiSession(db, token);
    if (!v.ok) return jsonResponse({ error: `Sesión ${v.reason ?? 'desconocida'}` }, 404);
    const s = readUiSessionByToken(db, token);
    return jsonResponse({ deviceName: typeof s?.deviceName === 'string' && s.deviceName ? s.deviceName : null });
  }

  const sessDel = path.match(/^\/api\/v1\/remote\/ui-sessions\/([^/]+)$/);
  if (sessDel && method === 'DELETE') {
    if (!isUiEnabled(db)) return uiDisabled();
    const prefix = decodeURIComponent(sessDel[1]);
    const r = revokeUiSessionByPrefix(db, prefix);
    if (!r) return jsonResponse({ error: 'Sesión desconocida' }, 404);
    try { services.wsManager?.broadcast('remote.ui-revoked', { scope: 'session', tokenPrefix: prefix, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    // Durable tombstone + best-effort unbind: if the tunnel is down, the
    // send is lost, but resyncUiState re-emits it on reconnect.
    try { queueUiUnbind(db, r.token, r.session.exp); } catch { /* noop */ }
    notifyTunnelUiUnbind(r.token);
    // Direct P2P: the already-established DataChannel does not go through the relay.
    try { (globalThis as any).__bundeckRemote?.tunnel?.closeRtcForToken?.(r.token); } catch { /* noop */ }
    // Revoke = forbid + hide: forget the linked devices.
    try {
      for (const deviceId of devicesForTokenPrefix(db, 'ui', prefix)) {
        forgetDeviceEverywhere(db, services, deviceId, { revokeTokens: false });
      }
    } catch { /* noop */ }
    return jsonResponse({ ok: true, revoked: prefix });
  }

  // ---------- LAN invitations (QR/invite-only link) ----------
  // Management (invite/sessions): ONLY the host (loopback). The HTTP guard
  // already denied non-invitees (401) and invitees without rank (403); here it is
  // reinforced in case the dispatcher is reused without the guard.
  // Redemption (lan-redeem): public + rate-limit (the 128-bit code is the
  // only credential needed; success returns the session ONCE).
  const lanHostOnly = () =>
    jsonResponse(
      { error: 'Solo el anfitrión (localhost) puede gestionar invitaciones.', code: 'LAN_HOST_ONLY' },
      403,
    );
  const isLanHost = () => getLanContext(req)?.via === 'loopback';

  if (path === '/api/v1/remote/lan-invite' && method === 'POST') {
    if (!isLanHost()) return lanHostOnly();
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const invite = createLanInvite(db, typeof body?.label === 'string' ? body.label : '');
    return jsonResponse({ code: invite.code, expiresAt: invite.expiresAt, createdAt: invite.createdAt, label: invite.label });
  }

  if (path === '/api/v1/remote/lan-invite' && method === 'GET') {
    if (!isLanHost()) return lanHostOnly();
    return jsonResponse(getLanInviteMeta(db));
  }

  if (path === '/api/v1/remote/lan-invite' && method === 'DELETE') {
    if (!isLanHost()) return lanHostOnly();
    const revoked = revokeLanInvite(db);
    try { services.wsManager?.broadcast('remote.lan-revoked', { scope: 'invite', ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, revoked });
  }

  if (path === '/api/v1/remote/lan-redeem' && method === 'POST') {
    const ctx = getLanContext(req);
    const ip = ctx?.peerIp ?? 'unknown';
    if (!allowLanRedeem(ip)) {
      return jsonResponse({ error: 'Demasiados intentos: espera un minuto.', code: 'LAN_RATE_LIMITED' }, 429);
    }
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    // Approval flow: a QR/link attempt creates a PENDING request on the host
    // (same as internet UI approval). No session is minted here; the guest
    // polls lan-status by reqId until the host approves/denies.
    const r = requestLanApproval(db, String(body?.code ?? ''), {
      ua: req.headers.get('user-agent') ?? '',
      ip: ctx?.peerIp ?? '',
    });
    if (!r.ok) return jsonResponse({ error: r.error ?? 'Invite denied', code: 'LAN_INVITE_REQUIRED' }, 401);
    try { services.wsManager?.broadcast('lan-approval-requested', { reqId: r.reqId, ua: req.headers.get('user-agent') ?? '', ip: ctx?.peerIp ?? '', ts: Date.now() }, 'remote'); } catch { /* noop */ }
    try { services.wsManager?.broadcast('remote.lan-pending', { reqId: r.reqId, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, pending: true, reqId: r.reqId, expiresAt: r.expiresAt });
  }

  if (path === '/api/v1/remote/lan-status' && method === 'GET') {
    const reqId = String(url.searchParams.get('reqId') ?? '');
    const s = lanApprovalStatus(db, reqId);
    if (s.status === 'approved') {
      const res = jsonResponse({ ok: true, status: 'approved', sessionToken: s.token, exp: s.exp });
      try {
        const { buildLanSessionCookie } = await import('../http/lan-guard');
        res.headers.append('Set-Cookie', buildLanSessionCookie(s.token!, s.exp!));
      } catch { /* without cookie the body token is enough */ }
      return res;
    }
    if (s.status === 'pending') return jsonResponse({ ok: true, status: 'pending' });
    if (s.status === 'denied') return jsonResponse({ ok: true, status: 'denied' }, 403);
    return jsonResponse({ error: 'Unknown or expired request', code: 'LAN_INVITE_REQUIRED' }, 404);
  }

  if (path === '/api/v1/remote/lan-pending' && method === 'GET') {
    if (!isLanHost()) return lanHostOnly();
    return jsonResponse({ pending: listLanPending() });
  }

  const lanAllowMatch = path.match(/^\/api\/v1\/remote\/lan-pending\/([^/]+)\/allow$/);
  if (lanAllowMatch && method === 'POST') {
    if (!isLanHost()) return lanHostOnly();
    const reqId = decodeURIComponent(lanAllowMatch[1]);
    const r = approveLanPending(db, reqId);
    if (!r.ok) return jsonResponse({ error: r.error ?? 'Unknown or expired request' }, 404);
    try { services.wsManager?.broadcast('remote.lan-allowed', { tokenPrefix: r.token!.slice(0, 8), ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, reqId });
  }

  const lanDenyMatch = path.match(/^\/api\/v1\/remote\/lan-pending\/([^/]+)\/deny$/);
  if (lanDenyMatch && method === 'POST') {
    if (!isLanHost()) return lanHostOnly();
    const reqId = decodeURIComponent(lanDenyMatch[1]);
    const r = denyLanPending(db, reqId);
    if (!r.ok) return jsonResponse({ error: r.error ?? 'Unknown or expired request' }, 404);
    try { services.wsManager?.broadcast('remote.lan-denied', { reqId, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    return jsonResponse({ ok: true, reqId });
  }

  if (path === '/api/v1/remote/lan-sessions' && method === 'GET') {
    if (!isLanHost()) return lanHostOnly();
    // Prefixes only: the full token never leaves the server except on redemption.
    return jsonResponse({ sessions: listLanSessions(db) });
  }

  const lanSessDel = path.match(/^\/api\/v1\/remote\/lan-sessions\/([^/]+)$/);
  if (lanSessDel && method === 'DELETE') {
    if (!isLanHost()) return lanHostOnly();
    const prefix = decodeURIComponent(lanSessDel[1]);
    const ok = revokeLanSessionByPrefix(db, prefix);
    if (!ok) return jsonResponse({ error: 'Sesión desconocida' }, 404);
    try { services.wsManager?.broadcast('remote.lan-revoked', { scope: 'session', tokenPrefix: prefix, ts: Date.now() }, 'remote'); } catch { /* noop */ }
    // Revoke = forbid + hide: forget the linked devices.
    try {
      for (const deviceId of devicesForTokenPrefix(db, 'lan', prefix)) {
        forgetDeviceEverywhere(db, services, deviceId, { revokeTokens: false });
      }
    } catch { /* noop */ }
    return jsonResponse({ ok: true, revoked: prefix });
  }

  return null;
};
