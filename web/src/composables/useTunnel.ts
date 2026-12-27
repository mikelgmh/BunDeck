/**
 * useTunnel - pure helpers to detect the relay tunnel mode.
 *
 * When the phone opens `/t/<sessionToken>/` (legacy) or `/s/<sid>/`
 * (split-token: public sid in URL + secret in HttpOnly cookie), the
 * frontend runs under the relay proxy and CANNOT use `host:3001/api`
 * nor `host:3003/ws` (LAN ports unreachable from outside). In that mode
 * the API and WS go over the same origin under the matching prefix.
 */

/** Tunnel prefix: `/t/<token>` (legacy, secret in URL) or `/s/<sid>` (new, cookie). */
export interface TunnelPrefix {
  kind: 't' | 's';
  id: string;
}

/** Detects the tunnel prefix from the pathname. */
export function getTunnelPrefix(pathname?: string): TunnelPrefix | null {
  const path =
    pathname ??
    (typeof window !== 'undefined' ? window.location.pathname : '/')
  const mt = /^\/t\/([^/]+)(?:\/|$)/.exec(path)
  if (mt?.[1]) {
    try {
      return { kind: 't', id: decodeURIComponent(mt[1]) }
    } catch {
      return { kind: 't', id: mt[1] }
    }
  }
  const ms = /^\/s\/([^/]+)(?:\/|$)/.exec(path)
  if (ms?.[1]) {
    try {
      return { kind: 's', id: decodeURIComponent(ms[1]) }
    } catch {
      return { kind: 's', id: ms[1] }
    }
  }
  return null
}

/** Relay tunnel session token.
 *
 * Covers the daemon route (`/t/<sessionToken>/...`, 64-hex) and the new
 * (`/s/<sid>/...`) one, and, best-effort, the real relay URL:
 * - `/ui/<urlCode>` (page served by the relay before/after approval),
 * - query `?token=|?sessionToken=|?session=|?t=` (relay links with token),
 * - hash `#token=...` (some relays propagate it in the fragment).
 *
 * For `/ui/<code>` the `urlCode` is returned: the P2P/signaling attempt will
 * use it as token and, if the relay does not map it, fall back to `fallback` (relay)
 * instead of staying in `idle` forever showing nothing.
 *
 * On `/s/<sid>/` the public `sid` is returned: the secret travels in an HttpOnly cookie
 * and JS never sees it.
 */
export function getTunnelToken(pathname?: string, search?: string): string | null {
  const prefix = getTunnelPrefix(pathname)
  if (prefix) return prefix.id
  const path =
    pathname ??
    (typeof window !== 'undefined' ? window.location.pathname : '/')
  const ui = /^\/ui\/([^/]+)(?:\/|$)/.exec(path)
  if (ui?.[1]) {
    try {
      return decodeURIComponent(ui[1])
    } catch {
      return ui[1]
    }
  }
  try {
    const qs = search ?? (typeof window !== 'undefined' ? window.location.search : '')
    if (qs) {
      const q = new URLSearchParams(qs)
      for (const k of ['token', 'sessionToken', 'session', 't']) {
        const v = q.get(k)
        if (v) return v
      }
    }
  } catch {
    /* no URLSearchParams: no query token */
  }
  try {
    const h = typeof window !== 'undefined' ? window.location.hash : ''
    const hm = /[#&?](?:token|sessionToken|session|t)=([^&#]+)/.exec(h)
    if (hm?.[1]) return decodeURIComponent(hm[1])
  } catch {
    /* no valid hash */
  }
  return null
}

/** Does the frontend run inside the relay tunnel? */
export function isTunnelMode(pathname?: string): boolean {
  return getTunnelToken(pathname) !== null
}

/** API base when in the tunnel (detects `/t/` or `/s/` from the current pathname). */
export function tunnelApiBase(token: string, origin?: string, pathname?: string): string {
  const o =
    origin ?? (typeof window !== 'undefined' ? window.location.origin : '')
  const prefix = getTunnelPrefix(pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/'))
  if (prefix?.kind === 's') return `${o}/s/${encodeURIComponent(token)}/api/v1`
  return `${o}/t/${encodeURIComponent(token)}/api/v1`
}

/** Tunneled WS URL (detects `/t/` or `/s/`; the cookie is sent by itself in the handshake). */
export function tunnelWsUrl(token: string, location?: { protocol: string; host: string; pathname?: string }): string {
  const loc =
    location ??
    (typeof window !== 'undefined'
      ? { protocol: window.location.protocol, host: window.location.host, pathname: window.location.pathname }
      : { protocol: 'http:', host: 'localhost', pathname: '/' })
  const wsProtocol = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  const prefix = getTunnelPrefix((loc as { pathname?: string }).pathname)
  if (prefix?.kind === 's') return `${wsProtocol}//${loc.host}/s/${encodeURIComponent(token)}/ws`
  return `${wsProtocol}//${loc.host}/t/${encodeURIComponent(token)}/ws`
}

/** `/config` URL through the tunnel (detects `/t/` or `/s/`). */
export function tunnelConfigUrl(token: string, origin?: string, pathname?: string): string {
  const o =
    origin ?? (typeof window !== 'undefined' ? window.location.origin : '')
  const prefix = getTunnelPrefix(pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/'))
  if (prefix?.kind === 's') return `${o}/s/${encodeURIComponent(token)}/config`
  return `${o}/t/${encodeURIComponent(token)}/config`
}
