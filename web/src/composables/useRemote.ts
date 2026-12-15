import { ref } from 'vue'
import { getTunnelToken, tunnelApiBase, tunnelConfigUrl, tunnelWsUrl } from './useTunnel'
import { withKioskParam } from './useKiosk'

export interface RemoteDeviceView {
  deviceId: string
  name: string
  pubKeyPrefix: string
  allowedActions: string[]
  createdAt: number
  revoked: boolean
}

export type RelayAuthStatus = 'ok' | 'auth-required' | 'invalid-token' | 'rate-limited' | 'unreachable' | 'unsupported'

/** Causa visible del aviso de túnel/relay (auth distinta de `ok`, o caída de red). */
export type RelayWarningCause = 'auth-required' | 'invalid-token' | 'rate-limited' | 'unreachable' | 'unsupported'

export interface RemoteStatusView {
  deviceId: string
  fingerprint: string
  publicKey: string
  relay: { url: string; status: string; envOverride?: boolean; auth?: RelayAuthStatus; deviceLinked?: boolean }
  pending: number
  trusted: number
  policy: string[]
  /** UI remota vía relay (nuevo backend). Ausente en daemons antiguos. */
  uiEnabled?: boolean
  /** Consentimiento del túnel guardado {version, acceptedAt} (GDPR 6.1.a). */
  uiPrivacy?: { version: string; acceptedAt: number } | null
  /** Versión legal vigente que el daemon exige para activar. */
  privacyVersion?: string
  /** Estado del túnel UI (nuevo backend). Ausente en daemons antiguos. */
  tunnel?: { status: string }
}

/** Versión legal de privacidad/términos del túnel (sincronizar con relay/src/legal.ts y docs/legal). */
export const UI_PRIVACY_VERSION = '1.0.0'

/**
 * Normaliza el campo `relay.auth` del daemon (daemons antiguos: ausente).
 * Devuelve `undefined` si no es un valor conocido.
 */
export function normalizeRelayAuth(value: unknown): RelayAuthStatus | undefined {
  if (value === 'ok' || value === 'auth-required' || value === 'invalid-token' ||
    value === 'rate-limited' || value === 'unreachable' || value === 'unsupported') {
    return value
  }
  return undefined
}

/**
 * Causa del aviso de túnel/relay para un estado dado. Lógica espejo en
 * `QrDialog.vue` / `RemotePane.vue` (computadas locales, sin importar este
 * helper, para no romper los mocks de `useRemote` en tests existentes).
 * - `auth` distinta de `ok` (o ausente→`undefined`) manda sobre el túnel.
 * - Sin auth problemática y con UI habilitada + túnel no conectado → `unreachable`.
 * - En otro caso no hay aviso (`null`).
 */
export function resolveRelayCause(
  relay?: { auth?: unknown } | null,
  tunnelStatus?: string | null,
  uiEnabled?: boolean
): RelayWarningCause | null {
  const auth = normalizeRelayAuth((relay as { auth?: unknown } | undefined)?.auth)
  if (auth && auth !== 'ok') return auth as RelayWarningCause
  if (auth === undefined && relay && typeof (relay as { auth?: unknown }).auth === 'string') {
    // Valor de auth desconocido (daemon futuro): tratarlo como caída genérica.
    return 'unreachable'
  }
  if (uiEnabled && tunnelStatus && tunnelStatus !== 'connected') return 'unreachable'
  return null
}

export interface UiPendingItem {
  reqId: string
  urlCode: string
  ua: string
  ip: string
  createdAt: number
  kind?: 'ui' | 'lan'
}

export interface LanPendingItem {
  reqId: string
  ua: string
  ip: string
  createdAt: number
  kind: 'lan'
}

export interface UiSessionItem {
  tokenPrefix: string
  createdAt: number
  exp: number
  ua: string
  ip: string
  revoked: boolean
  deviceName?: string | null
}

export interface UiCodeData {
  code: string
  urlCode: string
  url: string
  expiresAt: number
}

export interface RemoteEvent {
  kind: string
  from?: string
  detail?: string
  ts: number
}

/** El código de emparejamiento son 6 dígitos (lo genera el daemon). */
export function isValidPairCode(code: string): boolean {
  return /^\d{6}$/.test(String(code ?? '').trim())
}

/** Huella de clave pública: 8 grupos de 4 hex separados por `:` (daemon remote/crypto.ts). */
export function isValidFingerprint(fp: string): boolean {
  return /^[0-9a-f]{4}(:[0-9a-f]{4}){7}$/i.test(String(fp ?? '').trim())
}

/** Contenido del QR de emparejamiento: `GET /api/v1/remote/qr` → campo `qr`. */
export interface RemoteQrPayload {
  v: number
  relay: string
  code: string
  dev: string
  pub: string
  fp: string
  exp: number
}

export interface RemoteQrData {
  code: string
  fingerprint: string
  deviceId: string
  publicKey: string
  expiresAt: number
  relayUrl: string
  qr: string
}

export type QrParseError = 'malformed' | 'version' | 'fields' | 'fingerprint' | 'expired'

export type QrParseResult = { ok: true; payload: RemoteQrPayload } | { ok: false; error: QrParseError }

/**
 * Valida el contenido escaneado/pegado de un QR de emparejamiento.
 * No lanza: devuelve `{ ok, payload | error }` para mapear a i18n en el panel.
 */
export function parseRemoteQr(text: string, now: number = Date.now()): QrParseResult {
  let obj: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(String(text ?? ''))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'malformed' }
    obj = parsed as Record<string, unknown>
  } catch {
    return { ok: false, error: 'malformed' }
  }
  if (obj.v !== 1) return { ok: false, error: 'version' }
  const payload = obj as unknown as RemoteQrPayload
  if (
    typeof payload.relay !== 'string' ||
    !isValidPairCode(String(payload.code ?? '')) ||
    typeof payload.dev !== 'string' ||
    !payload.dev ||
    typeof payload.pub !== 'string' ||
    !payload.pub ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp)
  ) {
    return { ok: false, error: 'fields' }
  }
  if (!isValidFingerprint(String(payload.fp ?? ''))) return { ok: false, error: 'fingerprint' }
  if (payload.exp <= now) return { ok: false, error: 'expired' }
  return { ok: true, payload }
}

/**
 * Heurística móvil: UA móvil/tablet, o puntero grueso + táctil (iPad en modo escritorio).
 * Acepta overrides para tests (jsdom no tiene matchMedia ni touch reales).
 */
export function isMobileLike(
  input: { userAgent?: string; coarsePointer?: boolean; touchPoints?: number } = {}
): boolean {
  const ua =
    input.userAgent ?? (typeof navigator !== 'undefined' ? String(navigator.userAgent ?? '') : '')
  const coarse =
    input.coarsePointer ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false)
  const touch =
    input.touchPoints ??
    (typeof navigator !== 'undefined' ? Number((navigator as any)?.maxTouchPoints ?? 0) : 0)
  if (/android|iphone|ipad|ipod|mobile|tablet/i.test(ua)) return true
  return coarse && touch > 0
}

export function toggleInList(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
}

/**
 * Valida una URL de relay en el cliente (espejo de `isValidRelayUrl` del daemon).
 * Acepta `ws(s)://`, `http(s)://` (el daemon la normaliza a ws/wss) y los
 * centinelas `off`/`none`/`disabled`. Rechaza `''` y otros esquemas.
 */
export function isValidRelayUrlInput(input: string | null | undefined): boolean {
  if (input == null || typeof input !== 'string') return false
  const raw = input.trim()
  if (!raw) return false
  if (/^(off|none|disabled)$/i.test(raw)) return true
  let protocol = ''
  try {
    protocol = new URL(raw).protocol.toLowerCase()
  } catch {
    return false
  }
  return protocol === 'ws:' || protocol === 'wss:' || protocol === 'http:' || protocol === 'https:'
}

/** Centinela de relay desactivado (espejo de `isRelayDisabledValue` del daemon). */
export function isRelayDisabledInput(input: string | null | undefined): boolean {
  if (input == null) return false
  return /^(off|none|disabled)$/i.test(String(input).trim())
}

export function useRemote() {
  const apiPort = ref(3001)
  const apiBase = () => {
    if (typeof window !== 'undefined') {
      const tunnelToken = getTunnelToken()
      if (tunnelToken) return tunnelApiBase(tunnelToken)
      return `${window.location.protocol}//${window.location.hostname}:${apiPort.value}/api/v1`
    }
    return 'http://localhost:3001/api/v1'
  }

  const status = ref<RemoteStatusView | null>(null)
  const devices = ref<RemoteDeviceView[]>([])
  const pair = ref<{ code: string; fingerprint: string; expiresAt: number } | null>(null)
  const events = ref<RemoteEvent[]>([])
  const loading = ref(false)
  const error = ref('')
  const qr = ref<RemoteQrData | null>(null)
  const qrDataUrl = ref('')
  const qrUnsupported = ref(false)
  const qrError = ref('')

  // --- Relay público configurable (PUT /api/v1/remote/relay) ---
  /** URL efectiva del relay (la de `GET /status`). `''` = desactivado. */
  const relayUrl = ref('')
  /** `true` si `RELAY_URL` en env ignora lo guardado en Ajustes. */
  const relayEnvOverride = ref(false)
  const relayLoading = ref(false)
  const relayError = ref('')

  // --- UI remota vía relay (contrato nuevo; degradación si 404) ---
  const uiEnabled = ref(false)
  const uiUnsupported = ref(false)
  const uiLoading = ref(false)
  const uiError = ref('')
  /** Consentimiento del túnel conocido por el daemon (null = jamás aceptado). */
  const uiPrivacy = ref<{ version: string; acceptedAt: number } | null>(null)
  const uiCode = ref<UiCodeData | null>(null)
  const uiCodeDataUrl = ref('')
  const uiPending = ref<UiPendingItem[]>([])
  const uiSessions = ref<UiSessionItem[]>([])
  /** Token de sesión recién creado: se muestra UNA vez y se limpia al descartar. */
  const uiJustToken = ref('')

  // ---------- Invitaciones LAN (QR/enlace solo-por-invitación) ----------
  // Same approval model as internet UI: a QR/link attempt creates a PENDING
  // host approval (lan-pending). Approve mints the session, deny blocks it.
  const lanInvite = ref<{ code: string; expiresAt: number } | null>(null)
  const lanSessions = ref<UiSessionItem[]>([])
  const lanPending = ref<LanPendingItem[]>([])
  const lanLoading = ref(false)
  const lanError = ref('')

  /** Genera (o regenera) la invitación LAN vigente. Devuelve código + caducidad. */
  const requestLanInvite = async () => {
    lanError.value = ''
    lanLoading.value = true
    try {
      const data = await api('/remote/lan-invite', { method: 'POST', body: JSON.stringify({}) })
      lanInvite.value = { code: String(data.code ?? ''), expiresAt: Number(data.expiresAt ?? 0) }
      return lanInvite.value
    } catch (e) {
      lanError.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      lanLoading.value = false
    }
  }

  const revokeLanInvite = async () => {
    lanError.value = ''
    lanLoading.value = true
    try {
      await api('/remote/lan-invite', { method: 'DELETE' })
    } catch (e) {
      lanError.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      lanInvite.value = null
      lanLoading.value = false
    }
  }

  const loadLanSessions = async () => {
    const data = await api('/remote/lan-sessions')
    lanSessions.value = Array.isArray(data.sessions) ? data.sessions : []
    return lanSessions.value
  }

  const revokeLanSession = async (prefix: string) => {
    lanError.value = ''
    await api(`/remote/lan-sessions/${encodeURIComponent(prefix)}`, { method: 'DELETE' })
    await loadLanSessions().catch(() => {})
  }

  const loadLanPending = async () => {
    const data = await api('/remote/lan-pending').catch(() => ({ pending: [] }))
    lanPending.value = Array.isArray((data as { pending?: unknown }).pending)
      ? ((data as { pending: LanPendingItem[] }).pending ?? [])
      : []
    return lanPending.value
  }

  const allowLanPending = async (reqId: string) => {
    lanError.value = ''
    await api(`/remote/lan-pending/${encodeURIComponent(reqId)}/allow`, { method: 'POST' })
    await Promise.all([loadLanPending().catch(() => {}), loadLanSessions().catch(() => {})])
  }

  const denyLanPending = async (reqId: string) => {
    lanError.value = ''
    await api(`/remote/lan-pending/${encodeURIComponent(reqId)}/deny`, { method: 'POST' })
    await loadLanPending().catch(() => {})
  }
  const remoteListeners = new Set<(msg: { type: string; payload: unknown }) => void>()

  const notifyRemote = (msg: { type: string; payload: unknown }) => {
    remoteListeners.forEach((cb) => {
      try {
        cb(msg)
      } catch {
        /* noop */
      }
    })
  }

  /** Suscripción a eventos `remote.*` del WS (además del log interno). */
  const onRemoteEvent = (cb: (msg: { type: string; payload: unknown }) => void) => {
    remoteListeners.add(cb)
    return () => {
      remoteListeners.delete(cb)
    }
  }

  let ws: WebSocket | null = null
  let wsPort = 3003

  const pushEvent = (kind: string, payload: any) => {
    events.value.unshift({
      kind,
      from: payload?.from ?? payload?.deviceId,
      detail: payload?.type ?? payload?.error ?? payload?.name ?? '',
      ts: Date.now()
    })
    events.value = events.value.slice(0, 30)
  }

  const syncConfig = async () => {
    try {
      const tunnelToken = getTunnelToken()
      const hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost'
      const url = tunnelToken
        ? tunnelConfigUrl(tunnelToken)
        : typeof window !== 'undefined' && window.location.port !== '3001'
          ? `${window.location.protocol}//${hostname}:3001/config`
          : '/config'
      const res = await fetch(url)
      if (res.ok) {
        const cfg = await res.json()
        if (cfg.apiPort) apiPort.value = cfg.apiPort
        if (cfg.wsPort) wsPort = cfg.wsPort
      }
    } catch {
      /* puertos por defecto */
    }
  }

  const api = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${apiBase()}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...init
    })
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const j = await res.json()
        detail = String((j as any)?.error ?? detail)
      } catch {
        /* noop */
      }
      throw new Error(detail)
    }
    return res.json()
  }

  const loadStatus = async () => {
    await syncConfig()
    const data = await api('/remote/status')
    status.value = data
    relayUrl.value = String(data?.relay?.url ?? '')
    relayEnvOverride.value = (data as { relay?: { envOverride?: unknown } })?.relay?.envOverride === true
    if (typeof (data as { uiEnabled?: unknown })?.uiEnabled === 'boolean') {
      uiEnabled.value = !!(data as { uiEnabled?: boolean }).uiEnabled
    } else {
      // Daemon antiguo sin uiEnabled: por defecto OFF (no asumir habilitado).
      uiEnabled.value = false
    }
    const priv = (data as { uiPrivacy?: unknown })?.uiPrivacy
    uiPrivacy.value = priv && typeof priv === 'object' ? (priv as { version: string; acceptedAt: number }) : null
  }

  const loadDevices = async () => {
    const data = await api('/remote/devices')
    devices.value = Array.isArray(data.devices) ? data.devices : []
  }

  const refresh = async () => {
    loading.value = true
    error.value = ''
    try {
      await loadStatus()
      await loadDevices()
      // UI remota: precargar pendientes/sesiones si está habilitada; 404 → aviso.
      if (uiEnabled.value && !uiUnsupported.value) {
        await loadUiPending().catch((e) => {
          if (!/ui-unsupported/.test(e instanceof Error ? e.message : String(e))) throw e
        })
        await loadUiSessions().catch(() => {})
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  const genCode = async () => {
    error.value = ''
    const data = await api('/remote/pair-code', { method: 'POST', body: JSON.stringify({}) })
    pair.value = { code: data.code, fingerprint: data.fingerprint, expiresAt: data.expiresAt }
    return pair.value
  }

  /**
   * Pide `GET /remote/qr` (cada llamada genera un código nuevo en el daemon) y
   * renderiza el string `qr` a data-URL PNG con `qrcode` (dynamic import: el
   * encoder solo se carga cuando el usuario abre la sección QR).
   * Si el daemon aún no expone el endpoint (404) marca `qrUnsupported` para que
   * el panel muestre el aviso de actualización en vez de la sección QR.
   */
  const fetchQr = async () => {
    qrError.value = ''
    await syncConfig()
    let res: Response
    try {
      res = await fetch(`${apiBase()}/remote/qr`)
    } catch (e) {
      qrError.value = e instanceof Error ? e.message : String(e)
      throw e
    }
    if (res.status === 404) {
      qrUnsupported.value = true
      qr.value = null
      qrDataUrl.value = ''
      throw new Error('qr-unsupported')
    }
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const j = await res.json()
        detail = String((j as any)?.error ?? detail)
      } catch {
        /* noop */
      }
      qrError.value = detail
      throw new Error(detail)
    }
    const data = await res.json()
    qr.value = {
      code: data.code,
      fingerprint: data.fingerprint,
      deviceId: data.deviceId,
      publicKey: data.publicKey,
      expiresAt: data.expiresAt,
      relayUrl: String(data.relayUrl ?? data.relay ?? ''),
      qr: String(data.qr ?? '')
    }
    const { default: QRCode } = await import('qrcode')
    qrDataUrl.value = await QRCode.toDataURL(qr.value.qr, { width: 280, margin: 2 })
    return qr.value
  }

  const acceptCode = async (code: string, remoteDeviceId: string, remotePubKey: string, name: string) => {
    error.value = ''
    if (!isValidPairCode(code)) throw new Error('code: 6 dígitos')
    const data = await api('/remote/pair-accept', {
      method: 'POST',
      body: JSON.stringify({ code: code.trim(), remoteDeviceId, remotePubKey, name })
    })
    await loadDevices()
    return data
  }

  const revoke = async (deviceId: string) => {
    await api(`/remote/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' })
    await loadDevices()
  }

  const savePolicy = async (deviceId: string, allowedActions: string[]) => {
    await api('/remote/policy', {
      method: 'PUT',
      body: JSON.stringify({ deviceId, allowedActions })
    })
    await loadDevices()
  }

  const rotate = async () => {
    const data = await api('/remote/rotate', { method: 'POST' })
    pair.value = null
    await refresh()
    return data
  }

  /**
   * Guarda la URL del relay (`PUT /api/v1/remote/relay { url }`) y refresca
   * el estado. `null` = relay público por defecto; `'off'` = desactivado.
   * El daemon valida (400 si inválida) y reinicia relay+túnel.
   */
  const setRelayUrl = async (url: string | null) => {
    relayError.value = ''
    relayLoading.value = true
    try {
      const data = await api('/remote/relay', {
        method: 'PUT',
        body: JSON.stringify({ url }),
      })
      relayUrl.value = String(data?.url ?? '')
      await loadStatus()
      return relayUrl.value
    } catch (e) {
      relayError.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      relayLoading.value = false
    }
  }

  // --- Vínculo con el relay (daemon auto-claim; la UI nunca muestra tokens) ---
  const relayLinkLoading = ref(false)
  const relayLinkError = ref('')

  /**
   * Desvincula este equipo del relay (`POST /api/v1/remote/relay-unlink`)
   * y refresca el estado. Nunca expone tokens (ni en UI ni en logs).
   */
  const unlinkRelay = async () => {
    relayLinkError.value = ''
    relayLinkLoading.value = true
    try {
      await api('/remote/relay-unlink', { method: 'POST', body: JSON.stringify({}) })
      await loadStatus()
    } catch (e) {
      relayLinkError.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      relayLinkLoading.value = false
    }
  }

  /**
   * Rota el token del relay (`POST /api/v1/remote/relay-rotate`) y refresca
   * el estado. El token nuevo nunca se muestra en la UI.
   */
  const rotateRelayToken = async () => {
    relayLinkError.value = ''
    relayLinkLoading.value = true
    try {
      await api('/remote/relay-rotate', { method: 'POST', body: JSON.stringify({}) })
      await loadStatus()
    } catch (e) {
      relayLinkError.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      relayLinkLoading.value = false
    }
  }

  /** Suscripción WS al topic `remote` (mismo patrón que useStreamDeck). */
  const connectWs = () => {
    try {
      if (typeof WebSocket === 'undefined') return
      const tunnelToken = getTunnelToken()
      const url = tunnelToken
        ? tunnelWsUrl(tunnelToken)
        : (() => {
            const protocol =
              typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:'
            const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost'
            return `${protocol}//${host}:${wsPort}`
          })()
      ws = new WebSocket(url)
      ws.onopen = () => {
        ws?.send(JSON.stringify({ type: 'subscribe', payload: { topics: ['remote', 'logs'] } }))
      }
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String((ev as MessageEvent).data))
          if (typeof msg?.type === 'string' && msg.type.startsWith('remote.')) {
            pushEvent(msg.type, msg.payload ?? {})
            notifyRemote({ type: msg.type, payload: msg.payload ?? {} })
          } else if (msg?.type === 'log.created' && (msg.payload as any)?.meta?.remote) {
            pushEvent('remote.log', {
              from: (msg.payload as any)?.meta?.from,
              type: (msg.payload as any)?.message
            })
          }
        } catch {
          /* mensaje no JSON: ignorar */
        }
      }
      ws.onclose = () => {
        ws = null
      }
    } catch {
      /* sin WS (tests): el panel sigue funcionando por REST */
    }
  }

  const disconnectWs = () => {
    try {
      ws?.close()
    } catch {
      /* noop */
    }
    ws = null
  }

  // ---------- UI remota vía relay ----------
  const isUi404 = (e: unknown) =>
    /HTTP 404|^404\b|ui-unsupported|not found/i.test(e instanceof Error ? e.message : String(e ?? ''))

  const uiFetch = async (path: string, init?: RequestInit) => {
    await syncConfig()
    const res = await fetch(`${apiBase()}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...init
    })
    if (res.status === 404) {
      uiUnsupported.value = true
      throw new Error('ui-unsupported')
    }
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const j = await res.json()
        detail = String((j as any)?.error ?? detail)
      } catch {
        /* noop */
      }
      throw new Error(detail)
    }
    return res.json()
  }

  /**
   * Toggle maestro de UI remota. Contrato: el backend expone
   * `POST /api/v1/remote/ui-enabled { enabled }` (también se acepta PUT
   * por compatibilidad). Si el daemon es antiguo (404) se marca
   * `uiUnsupported` para mostrar el aviso de actualización.
   * Activar exige consentimiento explícito: `setUiEnabled(true, { accept: true })`.
   */
  const setUiEnabled = async (enabled: boolean, opts?: { accept?: boolean; version?: string }) => {
    uiError.value = ''
    uiLoading.value = true
    try {
      const body: Record<string, unknown> = { enabled }
      if (enabled) {
        body.accept = opts?.accept === true
        body.version = opts?.version ?? UI_PRIVACY_VERSION
      }
      let data: { uiEnabled?: boolean; uiPrivacy?: { version: string; acceptedAt: number } | null }
      try {
        data = await uiFetch('/remote/ui-enabled', { method: 'POST', body: JSON.stringify(body) })
      } catch (e) {
        if (!isUi404(e)) throw e
        // Fallback: algunos daemons podrían exponer PUT en vez de POST.
        data = await uiFetch('/remote/ui-enabled', { method: 'PUT', body: JSON.stringify(body) })
      }
      uiEnabled.value = typeof data?.uiEnabled === 'boolean' ? data.uiEnabled : enabled
      if (data?.uiPrivacy) uiPrivacy.value = data.uiPrivacy
      if (uiEnabled.value) {
        await Promise.all([loadUiPending().catch(() => {}), loadUiSessions().catch(() => {})])
      } else {
        uiPending.value = []
        uiSessions.value = []
        uiCode.value = null
        uiCodeDataUrl.value = ''
        uiJustToken.value = ''
      }
      return uiEnabled.value
    } catch (e) {
      if (isUi404(e)) uiUnsupported.value = true
      uiError.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      uiLoading.value = false
    }
  }

  /** Pide un código de UI (`POST /ui-code`) y renderiza la `url` a QR (reutiliza `qrcode`). */
  const requestUiCode = async () => {
    uiError.value = ''
    // No seguir mostrando un QR de un solo uso mientras se obtiene el nuevo.
    uiCode.value = null
    uiCodeDataUrl.value = ''
    uiLoading.value = true
    try {
      const data = await uiFetch('/remote/ui-code', { method: 'POST', body: JSON.stringify({}) })
      uiCode.value = {
        code: String(data.code ?? ''),
        urlCode: String(data.urlCode ?? ''),
        url: String(data.url ?? ''),
        expiresAt: Number(data.expiresAt ?? 0)
      }
      if (uiCode.value.url) {
        const { default: QRCode } = await import('qrcode')
        // El escaneo aterriza ya en kiosco (?kiosk=1). La sala de espera del
        // relay (/ui/<code>) ignora el query y, tras aprobar, redirige a
        // /t/<token>/ (sin param): esa entrada cae en modo uso por túnel.
        uiCodeDataUrl.value = await QRCode.toDataURL(withKioskParam(uiCode.value.url), { width: 280, margin: 2 })
      } else {
        uiCodeDataUrl.value = ''
      }
      return uiCode.value
    } catch (e) {
      if (isUi404(e)) uiUnsupported.value = true
      uiError.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      uiLoading.value = false
    }
  }

  const revokeUiCode = async () => {
    uiError.value = ''
    await uiFetch('/remote/ui-code', { method: 'DELETE' })
    uiCode.value = null
    uiCodeDataUrl.value = ''
  }

  const loadUiPending = async () => {
    const data = await uiFetch('/remote/ui-pending')
    uiPending.value = Array.isArray(data.pending) ? data.pending : []
    return uiPending.value
  }

  const loadUiSessions = async () => {
    const data = await uiFetch('/remote/ui-sessions')
    uiSessions.value = Array.isArray(data.sessions) ? data.sessions : []
    return uiSessions.value
  }

  const loadUiAll = async () => {
    await Promise.all([loadUiPending(), loadUiSessions()])
  }

  /** Aprueba un pendiente: devuelve el `sessionToken` (mostrar UNA vez). */
  const allowPending = async (reqId: string) => {
    uiError.value = ''
    const data = await uiFetch(`/remote/ui-pending/${encodeURIComponent(reqId)}/allow`, { method: 'POST' })
    const token = String(data.sessionToken ?? '')
    uiJustToken.value = token
    await Promise.all([loadUiPending().catch(() => {}), loadUiSessions().catch(() => {})])
    return token
  }

  const denyPending = async (reqId: string) => {
    uiError.value = ''
    await uiFetch(`/remote/ui-pending/${encodeURIComponent(reqId)}/deny`, { method: 'POST' })
    await loadUiPending().catch(() => {})
  }

  const revokeSession = async (prefix: string) => {
    uiError.value = ''
    await uiFetch(`/remote/ui-sessions/${encodeURIComponent(prefix)}`, { method: 'DELETE' })
    await loadUiSessions().catch(() => {})
  }

  /** Guarda el nombre propuesto para una sesión aprobada (vista de éxito). */
  const setSessionDeviceName = async (prefix: string, name: string) => {
    uiError.value = ''
    await uiFetch(`/remote/ui-sessions/${encodeURIComponent(prefix)}/device-name`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    })
    await loadUiSessions().catch(() => {})
  }

  const clearJustToken = () => {
    uiJustToken.value = ''
  }

  return {
    status,
    devices,
    pair,
    events,
    loading,
    error,
    qr,
    qrDataUrl,
    qrUnsupported,
    qrError,
    apiBase,
    refresh,
    loadStatus,
    loadDevices,
    genCode,
    fetchQr,
    acceptCode,
    revoke,
    savePolicy,
    rotate,
    setRelayUrl,
    relayUrl,
    relayEnvOverride,
    relayLoading,
    relayError,
    unlinkRelay,
    rotateRelayToken,
    relayLinkLoading,
    relayLinkError,
    connectWs,
    disconnectWs,
    pushEvent,
    // UI remota
    uiEnabled,
    uiUnsupported,
    uiLoading,
    uiError,
    uiCode,
    uiCodeDataUrl,
    uiPending,
    uiSessions,
    uiJustToken,
    uiPrivacy,
    UI_PRIVACY_VERSION,
    setUiEnabled,
    requestUiCode,
    revokeUiCode,
    loadUiPending,
    loadUiSessions,
    loadUiAll,
    allowPending,
    denyPending,
    revokeSession,
    setSessionDeviceName,
    clearJustToken,
    onRemoteEvent,
    // Invitaciones LAN (QR/enlace)
    lanInvite,
    lanSessions,
    lanPending,
    lanLoading,
    lanError,
    requestLanInvite,
    revokeLanInvite,
    loadLanSessions,
    loadLanPending,
    allowLanPending,
    denyLanPending,
    revokeLanSession
  }
}
