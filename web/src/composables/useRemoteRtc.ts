/**
 * useRemoteRtc - WebRTC P2P for tunnel mode (/t/<token>/).
 *
 * Attempts a direct connection with the daemon (DataChannel `bundeck-rpc`).
 * Signaling over the existing tunneled WS (`rtc-offer/rtc-answer/rtc-ice`
 * as `type:` messages inside the `ws-msg` bridge).
 * If P2P fails (8s) -> silent fallback to the relay transport (HTTP+WS).
 */
import { ref } from 'vue'
import { getTunnelToken, tunnelWsUrl } from './useTunnel'
import type { ConnEntry, ConnKind } from '../utils/kioskConnLog'
import type { Ref } from 'vue'

export type RtcStatus = 'idle' | 'signaling' | 'connected' | 'fallback'

const STUN_URLS = ['stun:stun.l.google.com:19302']

interface PendingApi {
  resolve: (r: Response) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function b64encodeText(s: string): string {
  return btoa(unescape(encodeURIComponent(s)))
}

function b64decodeText(b64: string): string {
  return decodeURIComponent(escape(atob(b64)))
}

export function useRemoteRtc() {
  const status = ref<RtcStatus>('idle')
  const detail = ref<string>('')
  // Attempt history (read-only for the kiosk dialog, cap 50).
  const log: Ref<ConnEntry[]> = ref([])
  const pushLog = (kind: ConnKind, detail?: string) => {
    try {
      const e: ConnEntry =
        detail === undefined ? { ts: Date.now(), kind } : { ts: Date.now(), kind, detail }
      log.value = [...log.value.slice(-49), e]
    } catch {
      /* history never breaks the connection */
    }
  }
  // Origin for the answer/ok ms (fixed at each connect start).
  let connectT0 = 0
  let pc: RTCPeerConnection | null = null
  let dc: RTCDataChannel | null = null
  let signalWs: WebSocket | null = null
  let sessionToken = ''
  const pending = new Map<string, PendingApi>()
  const eventListeners = new Set<(raw: string) => void>()
  let helloOk = false

  function onEvent(cb: (raw: string) => void): () => void {
    eventListeners.add(cb)
    return () => eventListeners.delete(cb)
  }

  function cleanupSignal() {
    try {
      signalWs?.close()
    } catch {
      /* noop */
    }
    signalWs = null
  }

  async function connect(): Promise<boolean> {
    const tok = getTunnelToken()
    if (!tok) {
      console.debug('[rtc] connect omitido: sin token de túnel en la URL')
      return false
    }
    if (pc) {
      console.debug('[rtc] connect omitido: ya hay RTCPeerConnection')
      return false
    }
    // 64-hex (sessionToken) or 12-char urlCode (/ui/<code>); accept
    // url-safe alphanumeric >=8 so as not to stay in `idle` trying nothing.
    if (!/^[A-Za-z0-9_-]{8,}$/.test(tok)) {
      console.debug('[rtc] connect omitido: token con formato inesperado')
      return false
    }
    sessionToken = tok
    status.value = 'signaling'
    detail.value = 'signaling'
    connectT0 = Date.now()
    pushLog('rtc-start')
    try {
      const ok = await signalingHandshake(tok)
      if (!ok) throw new Error('handshake failed')
      const opened = await waitDcOpen(8000)
      if (!opened) throw new Error('dc timeout')
      pushLog('rtc-dc')
      const welcomed = await dcHello(5000)
      if (!welcomed) throw new Error('hello rejected')
      status.value = 'connected'
      detail.value = 'p2p'
      pushLog('rtc-ok', JSON.stringify({ ms: Date.now() - connectT0 }))
      // Subscribes main events over the DataChannel (besides the existing WS).
      dcSubscribe(['profiles', 'pages', 'buttons', 'plugins', 'devices', 'remote', 'settings'])
      return true
    } catch (e) {
      const reason = e instanceof Error ? e.message.slice(0, 80) : 'failed'
      detail.value = reason
      pushLog('rtc-fallback', reason)
      status.value = 'fallback'
      closePeer()
      // Leaves the signaling WS closed; the relay transport stays intact.
      cleanupSignal()
      return false
    }
  }

  function signalingHandshake(tok: string): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const url = tunnelWsUrl(tok)
        const ws = new WebSocket(url)
        signalWs = ws
        let done = false
        const finish = (v: boolean) => {
          if (!done) {
            done = true
            resolve(v)
          }
        }
        const to = setTimeout(() => {
          pushLog('rtc-timeout', JSON.stringify({ phase: 'signaling', ms: 10000 }))
          finish(false)
        }, 10000)
        ws.onopen = async () => {
          try {
            pc = new RTCPeerConnection({ iceServers: [{ urls: STUN_URLS }] })
            dc = pc.createDataChannel('bundeck-rpc', { ordered: true })
            wireDc()
            pc.onicecandidate = (ev) => {
              if (ev.candidate) {
                try {
                  ws.send(JSON.stringify({ type: 'rtc-ice', payload: { candidate: ev.candidate } }))
                } catch {
                  /* noop */
                }
              }
            }
            const offer = await pc.createOffer()
            await pc.setLocalDescription(offer)
            ws.send(JSON.stringify({ type: 'rtc-offer', payload: { sdp: offer.sdp } }))
            pushLog('rtc-signaling', JSON.stringify({ phase: 'offer' }))
          } catch {
            clearTimeout(to)
            finish(false)
          }
        }
        ws.onmessage = async (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as { type?: string; payload?: { sdp?: string; candidate?: RTCIceCandidateInit; error?: string } }
            if (msg.type === 'rtc-answer' && msg.payload?.sdp && pc) {
              await pc.setRemoteDescription({ type: 'answer', sdp: msg.payload.sdp } as RTCSessionDescriptionInit)
              clearTimeout(to)
              pushLog('rtc-answer', JSON.stringify({ ms: Date.now() - connectT0 }))
              finish(true)
            } else if (msg.type === 'rtc-answer' && msg.payload?.error) {
              clearTimeout(to)
              finish(false)
            } else if (msg.type === 'rtc-ice' && msg.payload?.candidate && pc) {
              try {
                await pc.addIceCandidate(msg.payload.candidate)
              } catch {
                /* noop */
              }
            }
          } catch {
            /* normal WS-protocol messages: ignore on the signaling socket */
          }
        }
        ws.onerror = () => {
          clearTimeout(to)
          finish(false)
        }
        ws.onclose = () => {
          if (!done) {
            clearTimeout(to)
            finish(false)
          }
        }
      } catch {
        resolve(false)
      }
    })
  }

  function wireDc() {
    if (!dc) return
    dc.onmessage = (ev) => {
      try {
        const raw = typeof ev.data === 'string' ? ev.data : String(ev.data)
        const msg = JSON.parse(raw) as { t?: string; id?: string; status?: number; headers?: Record<string, string>; bodyB64?: string; data?: string }
        if (msg.t === 'api-res' && typeof msg.id === 'string') {
          const p = pending.get(msg.id)
          if (p) {
            pending.delete(msg.id)
            clearTimeout(p.timer)
            const body = msg.bodyB64 ? Uint8Array.from(atob(msg.bodyB64), (c) => c.charCodeAt(0)) : new Uint8Array()
            const headers = new Headers(msg.headers ?? {})
            p.resolve(new Response(body as BodyInit, { status: msg.status ?? 200, headers }))
          }
          return
        }
        if (msg.t === 'event' && typeof msg.data === 'string') {
          for (const cb of [...eventListeners]) {
            try {
              cb(msg.data)
            } catch {
              /* noop */
            }
          }
          return
        }
        // welcome/pong/subbed: ignore (or future log)
      } catch {
        /* noop */
      }
    }
  }

  function waitDcOpen(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (!dc) return resolve(false)
      if (dc.readyState === 'open') return resolve(true)
      const to = setTimeout(() => {
        const open = dc?.readyState === 'open'
        if (!open) pushLog('rtc-timeout', JSON.stringify({ phase: 'dc', ms: timeoutMs }))
        resolve(open)
      }, timeoutMs)
      dc.onopen = () => {
        clearTimeout(to)
        wireDc()
        resolve(true)
      }
    })
  }

  function dcSend(obj: unknown): boolean {
    try {
      if (dc && dc.readyState === 'open') {
        dc.send(JSON.stringify(obj))
        return true
      }
    } catch {
      /* noop */
    }
    return false
  }

  function dcHello(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const handler = (ev: MessageEvent) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { t?: string }
          if (msg.t === 'welcome') {
            helloOk = true
            dc?.removeEventListener('message', handler as EventListener)
            clearTimeout(to)
            resolve(true)
          } else if (msg.t === 'bye') {
            dc?.removeEventListener('message', handler as EventListener)
            clearTimeout(to)
            resolve(false)
          }
        } catch {
          /* noop */
        }
      }
      const to = setTimeout(() => {
        try {
          dc?.removeEventListener('message', handler as EventListener)
        } catch {
          /* noop */
        }
        if (!helloOk) pushLog('rtc-timeout', JSON.stringify({ phase: 'hello', ms: timeoutMs }))
        resolve(helloOk)
      }, timeoutMs)
      try {
        dc?.addEventListener('message', handler as EventListener)
      } catch {
        /* noop */
      }
      if (!dcSend({ t: 'hello', sessionToken })) {
        clearTimeout(to)
        resolve(false)
      }
    })
  }

  function dcSubscribe(topics: string[]): void {
    dcSend({ t: 'sub', topics })
  }

  /** API over DataChannel if P2P is connected; otherwise null so the caller fetches. */
  function rtcFetch(path: string, init?: RequestInit): Promise<Response | null> {
    if (status.value !== 'connected' || !dc || dc.readyState !== 'open' || !helloOk) {
      return Promise.resolve(null)
    }
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers: Record<string, string> = {}
    try {
      new Headers(init?.headers).forEach((v, k) => {
        headers[k] = v
      })
    } catch {
      /* noop */
    }
    // Body -> base64 (5MB limit like the HTTP tunnel).
    const readBody = async (): Promise<string | null> => {
      const b = init?.body
      if (!b || method === 'GET' || method === 'HEAD') return null
      if (typeof b === 'string') return b64encodeText(b)
      if (b instanceof Uint8Array) {
        let s = ''
        for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i])
        return btoa(s)
      }
      return null
    }
    return (async () => {
      const bodyB64 = await readBody()
      const id = `rtc-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`
      return new Promise<Response | null>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          resolve(null) // timeout -> fetch fallback
        }, 8000)
        pending.set(id, {
          resolve: (r) => {
            clearTimeout(timer)
            resolve(r)
          },
          reject: () => {
            clearTimeout(timer)
            resolve(null)
          },
          timer,
        })
        const ok = dcSend({ t: 'api-req', id, method, path, headers, bodyB64 })
        if (!ok) {
          clearTimeout(timer)
          pending.delete(id)
          resolve(null)
        }
      })
    })()
  }

  function closePeer() {
    for (const [, p] of [...pending]) {
      try {
        clearTimeout(p.timer)
      } catch {
        /* noop */
      }
    }
    pending.clear()
    try {
      dc?.close()
    } catch {
      /* noop */
    }
    try {
      pc?.close()
    } catch {
      /* noop */
    }
    dc = null
    pc = null
    helloOk = false
  }

  function disconnect() {
    closePeer()
    cleanupSignal()
    status.value = 'idle'
  }

  return { status, detail, log, connect, disconnect, rtcFetch, onEvent, dcSubscribe }
}

/** Shared singleton so apiRequest can use P2P with no prop drilling. */
let singleton: ReturnType<typeof useRemoteRtc> | null = null

export function getRtcSingleton(): ReturnType<typeof useRemoteRtc> {
  if (!singleton) singleton = useRemoteRtc()
  return singleton
}

/** P2P attempt for an /api/v1/... endpoint if RTC is connected; null otherwise. */
export async function rtcFetchIfConnected(endpoint: string, options: RequestInit = {}): Promise<Response | null> {
  try {
    const rtc = getRtcSingleton()
    if (rtc.status.value !== 'connected') return null
    // endpoint arrives as `/profiles` etc. from apiRequest; ensure `/api/v1` outside.
    // useStreamDeck calls with a relative endpoint; here we receive a full path.
    const path = endpoint.startsWith('/api/') ? endpoint : `/api/v1${endpoint.startsWith('/') ? '' : '/'}${endpoint}`
    return await rtc.rtcFetch(path, options)
  } catch {
    return null
  }
}

export function decodeTunnelBody(b64: string): string {
  try {
    return b64decodeText(b64)
  } catch {
    return ''
  }
}
