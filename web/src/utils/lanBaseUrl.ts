/**
 * lanBaseUrl — resolución de la URL base LAN compartida entre el QR de la
 * barra superior (QrDialog) y el paso connect del wizard (Fase 1, 1.4).
 *
 * Extraído VERBATIM de QrDialog (getDaemonLanIp/getLocalIP/ensureLocal):
 * ip LAN rankeada por el daemon (/network/ips) o hostname actual, escapando
 * a RTC solo para IPs no-localhost, siempre con `?kiosk=1` para que el
 * escaneo aterrice en modo uso. Compartir esta función (y buildLanInviteUrl
 * de lanInvite.ts) garantiza que wizard y barra superior generan
 * EXACTAMENTE la misma URL de invitación ante las mismas respuestas.
 */
import { getTunnelToken, tunnelApiBase } from '../composables/useTunnel'
import { withKioskParam } from '../composables/useKiosk'
import { buildLanInviteUrl } from './lanInvite'

export const getDaemonLanIp = async (): Promise<string | null> => {
  try {
    const tunnelToken = getTunnelToken()
    const daemonBase = tunnelToken
      ? tunnelApiBase(tunnelToken)
      : `${window.location.protocol}//${window.location.hostname}:3001/api/v1`
    const res = await fetch(`${daemonBase}/network/ips`)
    if (!res.ok) return null
    const data = await res.json()
    const ips: string[] = Array.isArray(data?.ips) ? data.ips : []
    const rank = (ip: string) =>
      ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3
    ips.sort((a, b) => rank(a) - rank(b))
    return ips[0] ?? null
  } catch {
    return null
  }
}

export const getLocalIP = () => {
  return new Promise<string>((resolve, reject) => {
    if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      resolve(window.location.hostname)
      return
    }
    getDaemonLanIp().then((daemonIp) => {
      if (daemonIp) {
        resolve(daemonIp)
        return
      }
      // Sin WebRTC (jsdom/SSR): rechazar para que el llamador use el
      // fallback (origen actual) en vez de dejar la promesa colgada.
      if (typeof RTCPeerConnection === 'undefined') {
        reject(new Error('Sin WebRTC: no se puede detectar la IP local'))
        return
      }
      const pc = new RTCPeerConnection({ iceServers: [] })
      pc.createDataChannel('')
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          const ipMatch = event.candidate.candidate.match(/(\d+\.\d+\.\d+)/)
          if (ipMatch && ipMatch[1] !== '127.0.0.1') {
            resolve(ipMatch[1])
            pc.close()
          }
        }
      }
      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .catch(reject)
      setTimeout(() => reject(new Error('Timeout getting local IP')), 3000)
    })
  })
}

/** URL base de red con ?kiosk=1 (la misma que usa el QR de la barra superior). */
export async function resolveLanNetworkUrl(): Promise<string> {
  try {
    const localIP = await getLocalIP()
    // El escaneo local aterriza ya en kiosco (?kiosk=1).
    return withKioskParam(`${window.location.protocol}//${localIP}:${window.location.port}`)
  } catch {
    return withKioskParam(window.location.origin)
  }
}

export interface LanInviteInfo {
  code: string
  url: string
  expiresAt: number
}

/** Ms sin confirmar conexión antes de mostrar NetHelp en el paso connect (4.4). */
export const CONNECT_HELP_MS = 20000

export interface LanInviteMetaInfo {
  present: boolean
  expiresAt: number | null
  redeemed: boolean
}

/**
 * Metadatos de la invitación vigente SIN el código (GET /remote/lan-invite):
 * el paso connect lo sondea para saber si el móvil ya canjeó (la invitación
 * desaparece al canjearse/revocarse/caducar) y cancelar la ayuda a tiempo.
 */
export async function fetchLanInviteMeta(apiBase: string): Promise<LanInviteMetaInfo> {
  const res = await fetch(`${apiBase}/remote/lan-invite`)
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  const data = await res.json().catch(() => ({}))
  return {
    present: data?.present === true,
    expiresAt: typeof data?.expiresAt === 'number' ? data.expiresAt : null,
    redeemed: data?.redeemed === true,
  }
}

/**
 * Pide una invitación LAN al daemon (mismo endpoint que QrDialog) y construye
 * su URL con buildLanInviteUrl sobre la base compartida: misma URL exacta.
 * Lanza Error con `.status` si el daemon responde no-ok (p. ej. 403 sin
 * sesión host; el wizard lo muestra como error con Reintentar).
 */
export async function fetchLanInvite(apiBase: string, networkUrl: string): Promise<LanInviteInfo> {
  const res = await fetch(`${apiBase}/remote/lan-invite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  if (!res.ok) {
    let detail = `HTTP ${res.status}`
    try {
      const j = await res.json()
      detail = String((j as any)?.error ?? detail)
    } catch { /* noop */ }
    const err = new Error(detail) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  const data = await res.json()
  const base = networkUrl.split('?')[0]
  const code = String(data.code ?? '')
  return {
    code,
    url: buildLanInviteUrl(base || window.location.origin, code),
    expiresAt: Number(data.expiresAt ?? 0),
  }
}
