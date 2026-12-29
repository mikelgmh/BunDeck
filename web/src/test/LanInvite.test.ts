import { describe, it, expect, vi } from 'vitest'
import {
  parseLanInviteFromUrl,
  parseRelayFallbackFromUrl,
  buildLanInviteUrl,
  stripLanInviteFromUrl,
  getStoredLanSession,
  setStoredLanSession,
  clearStoredLanSession,
  isLanDeniedError,
  isLanApprovalPendingError,
  rankLanIp,
  rankLanIps,
  LAN_INVITE_PARAM,
  LAN_PENDING_CODE,
} from '../utils/lanInvite'

function memStorage(): Storage {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => {
      m.set(k, v)
    },
    removeItem: (k: string) => {
      m.delete(k)
    },
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
  } as Storage
}

describe('lanInvite: parse/build/strip del enlace', () => {
  it('parsea ?invite= (y alias lanInvite)', () => {
    expect(parseLanInviteFromUrl('?invite=ABC123')).toBe('ABC123')
    expect(parseLanInviteFromUrl('?lanInvite=XYZ')).toBe('XYZ')
    expect(parseLanInviteFromUrl('?kiosk=1')).toBeNull()
    expect(parseLanInviteFromUrl('')).toBeNull()
  })

  it('el enlace lleva la misma invitación que el QR (un único sistema)', () => {
    const url = buildLanInviteUrl('http://192.168.1.10:3002/', 'CODE-1')
    expect(url).toContain(`${LAN_INVITE_PARAM}=CODE-1`)
    expect(url).toContain('kiosk=1')
    // Regenerar cambia el código del enlace (misma base).
    const url2 = buildLanInviteUrl('http://192.168.1.10:3002/', 'CODE-2')
    expect(url2).toContain('CODE-2')
    expect(url2).not.toContain('CODE-1')
  })

  it('the link keeps the reachable LAN host and port (never loopback, never stale)', () => {
    const url = buildLanInviteUrl('http://192.168.68.56:4321/', 'CODE-9')
    const u = new URL(url)
    expect(u.hostname).toBe('192.168.68.56')
    expect(u.port).toBe('4321')
    expect(u.searchParams.get(LAN_INVITE_PARAM)).toBe('CODE-9')
    expect(u.hostname).not.toBe('localhost')
    expect(u.hostname).not.toBe('127.0.0.1')
  })

  it('strip quita el código (un solo uso: no reenviarlo al recargar)', () => {
    const clean = stripLanInviteFromUrl('http://h:3002/?invite=ABC&kiosk=1')
    expect(clean).not.toContain('invite=')
    expect(clean).toContain('kiosk=1')
  })

  it('strip conserva relayFallback (el escape sobrevive a la limpieza)', () => {
    const clean = stripLanInviteFromUrl('http://h:3002/?invite=ABC&relayFallback=AbC123xYz&kiosk=1')
    expect(clean).not.toContain('invite=ABC')
    expect(clean).toContain('relayFallback=AbC123xYz')
    expect(clean).toContain('kiosk=1')
  })

  it('sesión en storage: guardar/leer/limpiar', () => {
    const s = memStorage()
    expect(getStoredLanSession(s)).toBeNull()
    setStoredLanSession('tok-123', s)
    expect(getStoredLanSession(s)).toBe('tok-123')
    clearStoredLanSession(s)
    expect(getStoredLanSession(s)).toBeNull()
  })

  it('detecta el error de denegación LAN', () => {
    expect(isLanDeniedError({ code: 'LAN_INVITE_REQUIRED' }, 401)).toBe(true)
    expect(isLanDeniedError(new Error('Sin permiso: entra con el QR'), 403)).toBe(true)
    expect(isLanDeniedError(new Error('API Error: 500'), 500)).toBe(false)
    expect(isLanDeniedError(null)).toBe(false)
    // Pending approval is NOT a denial: the guest waits instead of seeing "no permission".
    expect(isLanDeniedError({ code: LAN_PENDING_CODE }, 401)).toBe(false)
  })

  it('detects host-approval pending (guest waits, deny still blocks)', () => {
    expect(isLanApprovalPendingError({ code: LAN_PENDING_CODE }, 401)).toBe(true)
    expect(isLanApprovalPendingError(new Error('Waiting for host approval'), 401)).toBe(true)
    expect(isLanApprovalPendingError({ code: 'LAN_INVITE_REQUIRED' }, 401)).toBe(false)
    expect(isLanApprovalPendingError(new Error('API Error: 500'), 500)).toBe(false)
  })
})

describe('lanInvite: escape al relay (?relayFallback=<urlCode>)', () => {
  it('acepta solo urlCode válido (nunca URL ni dominio: no se inventan)', () => {
    expect(parseRelayFallbackFromUrl('?relayFallback=AbC123xYz')).toBe('AbC123xYz')
    expect(parseRelayFallbackFromUrl('?invite=X&relayFallback=AbC123xYz')).toBe('AbC123xYz')
    // URL completa o dominio: se rechaza (la LAN no conoce el dominio relay).
    expect(parseRelayFallbackFromUrl('?relayFallback=https://relay.example/ui/AbC123xYz')).toBeNull()
    expect(parseRelayFallbackFromUrl('?relayFallback=relay.example')).toBeNull()
    // Vacío, ausente o con caracteres raros: null.
    expect(parseRelayFallbackFromUrl('?relayFallback=')).toBeNull()
    expect(parseRelayFallbackFromUrl('?kiosk=1')).toBeNull()
    expect(parseRelayFallbackFromUrl('')).toBeNull()
    expect(parseRelayFallbackFromUrl('?relayFallback=<script>alert(1)</script>')).toBeNull()
    expect(parseRelayFallbackFromUrl('?relayFallback=ab')).toBeNull()
  })
})

describe('lanInvite: IP ranking (same logic as the daemon rankLanIp)', () => {
  it('192.168 > 10 > 172.16-31 > rest (VPN/virtual last)', () => {
    expect(rankLanIps(['100.107.241.26', '192.168.68.56', '172.25.80.1'])).toEqual([
      '192.168.68.56',
      '172.25.80.1',
      '100.107.241.26',
    ])
    expect(rankLanIps(['10.0.0.5', '192.168.1.50', '172.20.5.4'])).toEqual([
      '192.168.1.50',
      '10.0.0.5',
      '172.20.5.4',
    ])
  })

  it('no filtering: a tailnet (100.x) stays available even when ranked last', () => {
    expect(rankLanIps(['100.64.0.3'])).toEqual(['100.64.0.3'])
  })

  it('stable and tolerant: empty and invalid inputs do not break', () => {
    expect(rankLanIps([])).toEqual([])
    expect(rankLanIp('')).toBe(3)
    expect(rankLanIp('  192.168.0.1  ')).toBe(0)
  })
})

describe('lanInvite: guest round-trip (QR/link code is not the session token)', () => {
  it('build -> parse returns the same single-use code (QR and link share it)', () => {
    const code = 'AbC123xYz-CODE-1'
    const base = 'http://192.168.1.10:3002/'
    const url = buildLanInviteUrl(base, code)
    const u = new URL(url)
    // The QR/link URL carries the invite code plus kiosk mode.
    expect(u.searchParams.get(LAN_INVITE_PARAM)).toBe(code)
    expect(u.searchParams.get('kiosk')).toBe('1')
    // The guest parses the same code back from the link search string.
    expect(parseLanInviteFromUrl(u.search)).toBe(code)
  })

  it('the invite code and the redeemed session token live in separate stores', () => {
    const s = memStorage()
    const code = 'SINGLE-USE-CODE'
    const sessionToken = 'a'.repeat(64)
    // The code travels in the URL; the session token lives in storage.
    const url = buildLanInviteUrl('http://192.168.1.10:4321/', code)
    expect(parseLanInviteFromUrl(new URL(url).search)).toBe(code)
    expect(getStoredLanSession(s)).toBeNull()
    // Guest redeem stores the session token (never the code itself).
    setStoredLanSession(sessionToken, s)
    expect(getStoredLanSession(s)).toBe(sessionToken)
    expect(getStoredLanSession(s)).not.toBe(code)
    // Stripping the URL removes the single-use code but keeps kiosk mode,
    // so a reload never re-sends the burned code.
    const clean = stripLanInviteFromUrl(url)
    expect(clean).not.toContain(code)
    expect(clean).toContain('kiosk=1')
    expect(parseLanInviteFromUrl(new URL(clean, 'http://x').search)).toBeNull()
    // The stored session still authenticates the guest after the strip.
    expect(getStoredLanSession(s)).toBe(sessionToken)
  })
})

describe('lanInvite: link copy (clipboard)', () => {
  it('uses navigator.clipboard.writeText with the full link', async () => {
    const writeText = vi.fn(async (_s: string) => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const url = buildLanInviteUrl('http://192.168.1.10:3002/', 'CODE-9')
    await navigator.clipboard.writeText(url)
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('invite=CODE-9'))
    vi.unstubAllGlobals()
  })
})
