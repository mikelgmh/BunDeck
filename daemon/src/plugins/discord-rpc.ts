/**
 * Discord RPC transport — background voice control with no focused window.
 *
 * Replicates the official Elgato plugin's behaviour: instead of sending
 * keys to the focused window, it talks to the local Discord client through
 * its IPC pipe (`discord-ipc-0..9`, primary) with fallback to the RPC WebSocket
 * server on 127.0.0.1:6463-6472 using the SET_VOICE_SETTINGS / AUTHENTICATE /
 * SUBSCRIBE commands, with OAuth2 (scopes `identify`, `rpc` and `rpc.voice.write`).
 * Zero-config for the end user: they ONLY press Authorize. The Discord app
 * is created once by the maintainer (docs/discord-app-setup.md) and the
 * client_secret lives only in the relay (DEFAULT_DISCORD_PROXY_URL),
 * never in the binary. Power-user path intact: if the user puts their
 * own Client ID + Secret in settings, the exchange is direct with
 * discord.com. Discord asks for explicit permission ONCE ("Authorize" popup);
 * the token is stored locally and renewed.
 *
 * No external dependencies: built-ins only (WebSocket/fetch/node:net). Everything
 * Bun/Node-specific is injected so it can be tested without a network.
 */

export const DISCORD_RPC_PORTS = [6463, 6464, 6465, 6466, 6467, 6468, 6469, 6470, 6471, 6472] as const

export const DISCORD_API_BASE = 'https://discord.com/api'
export const DISCORD_OAUTH_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize'
export const DISCORD_TOKEN_URL = `${DISCORD_API_BASE}/oauth2/token`

/** Minimum scopes for background voice (the same ones Elgato requests). */
export const DISCORD_RPC_SCOPES = ['identify', 'rpc', 'rpc.voice.write'] as const

/** Default redirect: the relay's https callback with auto-delivery to the local daemon
 * (the designed flow: popup → https callback → POST to
 * 127.0.0.1:<apiPort>/api/v1/plugins/discord/token-capture, with fallback to
 * copying the code by hand). It must match EXACTLY the one registered in the portal.
 * The loopback URLs (`http://127.0.0.1:6463`, `http://localhost:6463`) remain
 * registered and are valid as a manual override, but 127.0.0.1:6463 is
 * also Discord's own RPC port and nothing listens there for OAuth,
 * so it is no longer the default. */
export const DISCORD_DEFAULT_REDIRECT_URI = 'https://relay.bundeck.app/api/discord/callback'

/**
 * Zero-config (BunDeck): the end user ONLY presses Authorize.
 *
 * The Discord app is created by the MAINTAINER exactly once
 * (see docs/discord-app-setup.md), who fills in the baked-in values below
 * and deploys the relay that custodies the client_secret. The daemon NEVER carries
 * the embedded secret (it would be extracted from the binary): the code→token exchange
 * and renewal go through the relay, never against discord.com with the secret.
 *
 * Resolution: the user's setting if set (power-user) ?? env ?? baked-in.
 */
export const DISCORD_MAINTAINER_CLIENT_ID = '1575201215791497256'
export const DEFAULT_DISCORD_CLIENT_ID = DISCORD_MAINTAINER_CLIENT_ID
/** Redirect registered in OAuth2 → app Redirects (see docs/discord-app-setup.md).
 * Default: the relay's https callback. Both loopbacks remain valid (registered). */
export const DEFAULT_DISCORD_REDIRECT_URI = DISCORD_DEFAULT_REDIRECT_URI
/** Valid redirects to register in the Discord portal (https callback + 2 loopbacks). */
export const DISCORD_VALID_REDIRECT_URIS = [
    DISCORD_DEFAULT_REDIRECT_URI,
    'http://127.0.0.1:6463',
    'http://localhost:6463',
] as const
/** Path of the relay's https callback: forwards the code to the local daemon (no secret). */
export const DISCORD_CALLBACK_PATH = '/api/discord/callback'
export const DEFAULT_DISCORD_CALLBACK_URL = 'https://relay.bundeck.app/api/discord/callback'
/** Relay that custodies the client_secret and exchanges code→token (or BUNDECK_DISCORD_PROXY_URL). */
export const DEFAULT_DISCORD_PROXY_URL = 'https://relay.bundeck.app/api/discord/rpc-token'
// TODO(maintainer): if you change the relay domain, update
// DEFAULT_DISCORD_PROXY_URL and DEFAULT_DISCORD_CALLBACK_URL (and register the
// new callback in OAuth2 → portal Redirects).

/** Safety margin before considering the token expired (60 s). */
export const DISCORD_TOKEN_EXPIRY_SKEW_MS = 60_000

export type DiscordRpcErrorCode =
    | 'discord-closed'
    | 'needs-auth'
    | 'discord-not-configured'
    | 'token-expired'
    | 'voice-locked'
    | 'rpc-error'

export class DiscordRpcError extends Error {
    public readonly code: DiscordRpcErrorCode
    public readonly retryable: boolean
    public readonly detail?: unknown

    constructor(code: DiscordRpcErrorCode, message: string, opts: { retryable?: boolean; detail?: unknown } = {}) {
        super(message)
        this.name = 'DiscordRpcError'
        this.code = code
        this.retryable = opts.retryable ?? (code === 'discord-closed')
        this.detail = opts.detail
    }
}

export interface DiscordAuthorizeParams {
    clientId: string
    redirectUri?: string
    scopes?: readonly string[] | string[]
    state?: string
}

/**
 * OAuth2 authorization URL. Open it in the browser: Discord shows the
 * explicit-permission popup ("Authorize") only once per app.
 */
export function buildDiscordAuthorizeUrl(params: DiscordAuthorizeParams): string {
    const clientId = String(params.clientId ?? '').trim()
    if (!clientId) throw new Error('Falta el Client ID de Discord (discord.com/developers/applications → OAuth2).')
    const redirectUri = String(params.redirectUri ?? DISCORD_DEFAULT_REDIRECT_URI).trim() || DISCORD_DEFAULT_REDIRECT_URI
    const scopes = (params.scopes ?? DISCORD_RPC_SCOPES).map((s) => String(s).trim()).filter(Boolean)
    if (scopes.length === 0) throw new Error('Falta al menos un scope de Discord (p. ej. "rpc rpc.voice.write identify").')
    const url = new URL(DISCORD_OAUTH_AUTHORIZE_URL)
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('scope', scopes.join(' '))
    if (params.state) url.searchParams.set('state', String(params.state))
    return url.toString()
}

export interface DiscordStoredToken {
    accessToken: string
    refreshToken: string
    tokenType: string
    obtainedAt: string
    expiresAt: string
    expiresIn: string
}

/**
 * Normalizes the token endpoint response (or a manual paste) to the
 * flat format stored in settings. Pure function, testable.
 */
export function normalizeDiscordTokenCapture(payload: any, nowMs: number = Date.now()): DiscordStoredToken {
    const accessToken = payload?.access_token ?? payload?.accessToken ?? payload?.token
    if (typeof accessToken !== 'string' || accessToken.trim().length < 10) {
        throw new Error('Token de Discord inválido: falta access_token (autoriza la app y pega el código de nuevo).')
    }
    const refreshToken = payload?.refresh_token ?? payload?.refreshToken ?? ''
    const expiresInRaw = Number(payload?.expires_in ?? payload?.expiresIn ?? 604800)
    const expiresIn = Number.isFinite(expiresInRaw) && expiresInRaw > 0 ? Math.floor(expiresInRaw) : 604800
    const obtainedAt = nowMs
    return {
        accessToken: accessToken.trim(),
        refreshToken: typeof refreshToken === 'string' ? refreshToken.trim() : '',
        tokenType: typeof payload?.token_type === 'string' ? payload.token_type : 'Bearer',
        obtainedAt: String(obtainedAt),
        expiresAt: String(obtainedAt + expiresIn * 1000),
        expiresIn: String(expiresIn),
    }
}

/** Is the stored token expired (with a safety margin)? */
export function isDiscordTokenExpired(values: Record<string, any>, nowMs: number = Date.now()): boolean {
    const exp = Number(values?.tokenExpiresAt ?? values?.expiresAt)
    if (!Number.isFinite(exp) || exp <= 0) return false // no metadata: do not block, the RPC will return 401
    return nowMs + DISCORD_TOKEN_EXPIRY_SKEW_MS >= exp
}

export interface DiscordTokenExchange {
    clientId: string
    clientSecret: string
    code: string
    redirectUri: string
    fetchFn?: typeof fetch
}

async function postTokenForm(body: Record<string, string>, fetchFn: typeof fetch, label: string): Promise<any> {
    const res = await fetchFn(DISCORD_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body).toString(),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
        const msg = typeof (data as any)?.error_description === 'string' && (data as any).error_description
            ? (data as any).error_description
            : typeof (data as any)?.error === 'string' ? (data as any).error : `HTTP ${res.status}`
        throw new DiscordRpcError(
            'needs-auth',
            `Discord rechazó el intercambio de código (${label}): ${msg}. Revisa Client ID/Secret y que el redirect coincida EXACTO con el del portal.`,
            { retryable: false, detail: data },
        )
    }
    return data
}

/** Exchanges the OAuth `code` for access+refresh tokens and normalizes them. */
export async function exchangeDiscordCode(ex: DiscordTokenExchange, nowMs: number = Date.now()): Promise<DiscordStoredToken> {
    const clientId = String(ex.clientId ?? '').trim()
    const clientSecret = String(ex.clientSecret ?? '').trim()
    const code = String(ex.code ?? '').trim()
    const redirectUri = String(ex.redirectUri ?? '').trim()
    if (!clientId || !clientSecret) {
        throw new DiscordRpcError('needs-auth', 'Falta el Client ID o el Client Secret en los ajustes del plugin de Discord.')
    }
    if (!code) throw new DiscordRpcError('needs-auth', 'Falta el código de autorización: abre la URL de autorización, acepta el permiso y pega el code.')
    if (!redirectUri) throw new DiscordRpcError('needs-auth', 'Falta el redirect URI: debe ser EXACTAMENTE el registrado en el portal de Discord.')
    const data = await postTokenForm(
        { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret },
        ex.fetchFn ?? fetch,
        'authorization_code',
    )
    return normalizeDiscordTokenCapture(data, nowMs)
}

/** Is the value an unfilled placeholder (`__BUNDECK_*__`) or empty? */
export function isDiscordPlaceholder(value: unknown): boolean {
    const v = String(value ?? '').trim()
    return v.length === 0 || /^__BUNDECK_.*__$/.test(v)
}

function readDiscordEnv(name: string): string | null {
    try {
        const v = (globalThis as any)?.process?.env?.[name]
        return typeof v === 'string' && v.trim() ? v.trim() : null
    } catch {
        return null
    }
}

function firstUsable(...candidates: Array<string | null | undefined>): string | null {
    for (const c of candidates) {
        const v = String(c ?? '').trim()
        if (v && !isDiscordPlaceholder(v)) return v
    }
    return null
}

/**
 * Zero-config resolution: user setting (power-user) ?? env ?? baked-in.
 * Returns null if the maintainer has not filled in the value yet (placeholder).
 */
export function resolveDiscordClientId(userValue?: unknown): string | null {
    return firstUsable(
        String(userValue ?? ''),
        readDiscordEnv('BUNDECK_DISCORD_CLIENT_ID'),
        DEFAULT_DISCORD_CLIENT_ID,
    )
}

/** Same as the Client ID; the redirect always has a local fallback. */
export function resolveDiscordRedirectUri(userValue?: unknown): string {
    return firstUsable(
        String(userValue ?? ''),
        readDiscordEnv('BUNDECK_DISCORD_REDIRECT_URI'),
        DEFAULT_DISCORD_REDIRECT_URI,
        DISCORD_DEFAULT_REDIRECT_URI,
    ) ?? DISCORD_DEFAULT_REDIRECT_URI
}

/** Relay URL for code→token: proxyUrl setting ?? env ?? baked-in. */
export function resolveDiscordProxyUrl(userValue?: unknown): string | null {
    return firstUsable(
        String(userValue ?? ''),
        readDiscordEnv('BUNDECK_DISCORD_PROXY_URL'),
        DEFAULT_DISCORD_PROXY_URL,
    )
}

/** Is there usable zero-config (a real Client ID available without settings)? */
export function isDiscordZeroConfigReady(userClientId?: unknown): boolean {
    return resolveDiscordClientId(userClientId) !== null
}

/** Standard message when the maintainer has not configured an app/relay yet. */
export function discordNotConfiguredMessage(): string {
    return 'Discord zero-config no disponible (discord-not-configured): el maintainer aún no rellenó '
        + 'DEFAULT_DISCORD_CLIENT_ID / DEFAULT_DISCORD_REDIRECT_URI / DEFAULT_DISCORD_PROXY_URL '
        + '(ver docs/discord-app-setup.md) ni definió BUNDECK_DISCORD_CLIENT_ID / BUNDECK_DISCORD_PROXY_URL por env. '
        + 'Mientras tanto usa el fallback de atajos globales (modo hotkey).'
}

export interface DiscordProxyExchange {
    code: string
    redirectUri: string
    proxyUrl: string
    fetchFn?: typeof fetch
}

async function postProxyJson(proxyUrl: string, payload: Record<string, unknown>, fetchFn: typeof fetch, label: string): Promise<any> {
    const res = await fetchFn(proxyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
        const msg = typeof (data as any)?.error_description === 'string' && (data as any).error_description
            ? (data as any).error_description
            : typeof (data as any)?.error === 'string' ? (data as any).error : `HTTP ${res.status}`
        throw new DiscordRpcError(
            'needs-auth',
            `El relay de Discord rechazó el intercambio (${label}): ${msg}. Reautoriza con discord.connect.`,
            { retryable: false, detail: data },
        )
    }
    return data
}

/**
 * Exchanges the OAuth `code` via the BunDeck relay (no secret in the
 * client). The secret lives only on the relay server.
 */
export async function exchangeDiscordCodeViaProxy(ex: DiscordProxyExchange, nowMs: number = Date.now()): Promise<DiscordStoredToken> {
    const code = String(ex.code ?? '').trim()
    const redirectUri = String(ex.redirectUri ?? '').trim()
    const proxyUrl = String(ex.proxyUrl ?? '').trim()
    if (!proxyUrl || isDiscordPlaceholder(proxyUrl)) {
        throw new DiscordRpcError('discord-not-configured', discordNotConfiguredMessage(), { retryable: false })
    }
    if (!code) throw new DiscordRpcError('needs-auth', 'Falta el código de autorización: abre la URL de autorización, acepta el permiso y reintenta.')
    if (!redirectUri) throw new DiscordRpcError('needs-auth', 'Falta el redirect URI: debe ser EXACTAMENTE el registrado en la app de Discord.')
    const data = await postProxyJson(proxyUrl, { code, redirect_uri: redirectUri }, ex.fetchFn ?? fetch, 'authorization_code')
    return normalizeDiscordTokenCapture(data, nowMs)
}

/** Renews the access token via the relay (the refresh uses the server-side secret). */
export async function refreshDiscordTokenViaProxy(
    opts: { refreshToken: string; proxyUrl: string; fetchFn?: typeof fetch },
    nowMs: number = Date.now(),
): Promise<DiscordStoredToken> {
    const refreshToken = String(opts.refreshToken ?? '').trim()
    const proxyUrl = String(opts.proxyUrl ?? '').trim()
    if (!proxyUrl || isDiscordPlaceholder(proxyUrl)) {
        throw new DiscordRpcError('discord-not-configured', discordNotConfiguredMessage(), { retryable: false })
    }
    if (!refreshToken) {
        throw new DiscordRpcError('token-expired', 'El token caducó y no hay refresh token guardado: autoriza de nuevo la app en Discord.', { retryable: false })
    }
    const data = await postProxyJson(
        proxyUrl,
        { grant_type: 'refresh_token', refresh_token: refreshToken },
        opts.fetchFn ?? fetch,
        'refresh_token',
    )
    const normalized = normalizeDiscordTokenCapture(data, nowMs)
    // Some exchanges return no new refresh token: keep the previous one.
    if (!normalized.refreshToken) normalized.refreshToken = refreshToken
    return normalized
}

/** Renews the access token with the refresh token + secret (power-user with own app only). */
export async function refreshDiscordToken(
    opts: { clientId: string; clientSecret: string; refreshToken: string; fetchFn?: typeof fetch },
    nowMs: number = Date.now(),
): Promise<DiscordStoredToken> {
    const clientId = String(opts.clientId ?? '').trim()
    const clientSecret = String(opts.clientSecret ?? '').trim()
    const refreshToken = String(opts.refreshToken ?? '').trim()
    if (!clientId || !clientSecret) {
        throw new DiscordRpcError('needs-auth', 'Falta el Client ID o el Client Secret: no se puede renovar el token.')
    }
    if (!refreshToken) {
        throw new DiscordRpcError('token-expired', 'El token caducó y no hay refresh token guardado: autoriza de nuevo la app en Discord.', { retryable: false })
    }
    const data = await postTokenForm(
        { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret },
        opts.fetchFn ?? fetch,
        'refresh_token',
    )
    const normalized = normalizeDiscordTokenCapture(data, nowMs)
    // Some exchanges return no new refresh token: keep the previous one.
    if (!normalized.refreshToken) normalized.refreshToken = refreshToken
    return normalized
}

// ---------------- RPC protocol (opcodes + commands) ----------------

export const RPC_OP_HANDSHAKE = 0
export const RPC_OP_FRAME = 1
export const RPC_OP_CLOSE = 2

let rpcNonceCounter = 0

export function nextRpcNonce(): string {
    rpcNonceCounter = (rpcNonceCounter + 1) % Number.MAX_SAFE_INTEGER
    return `bundeck-${Date.now().toString(36)}-${rpcNonceCounter}`
}

/** Initial HANDSHAKE: version + client_id (FLAT JSON, no `{op,d}` wrapper).
 * The `{op:0,d:{...}}` format belongs to the gateway, NOT the RPC: the pipe rejects it
 * (`4000 No Client ID Specified`) and the documented WS also uses flat JSON.
 * The opcode travels outside the JSON (frame header on the pipe, implicit on WS). */
export function buildRpcHandshake(clientId: string): { v: number; client_id: string } {
    const id = String(clientId ?? '').trim()
    if (!id) throw new Error('Falta el Client ID para el handshake RPC.')
    return { v: 1, client_id: id }
}

/** AUTHENTICATE: validates the access token against the client (flat payload). */
export function buildRpcAuthenticate(accessToken: string, nonce: string = nextRpcNonce()): Record<string, unknown> {
    const token = String(accessToken ?? '').trim()
    if (!token) throw new Error('Falta el access token para AUTHENTICATE.')
    return { cmd: 'AUTHENTICATE', args: { access_token: token }, nonce }
}

/** SET_VOICE_SETTINGS: real mute/deafen, no focus or keys (flat payload). */
export function buildRpcSetVoiceSettings(
    voice: { mute?: boolean | null; deaf?: boolean | null },
    nonce: string = nextRpcNonce(),
): Record<string, unknown> {
    const args: Record<string, unknown> = {}
    if (typeof voice.mute === 'boolean') args.mute = voice.mute
    if (typeof voice.deaf === 'boolean') args.deaf = voice.deaf
    if (Object.keys(args).length === 0) {
        throw new Error('SET_VOICE_SETTINGS requiere al menos mute o deaf (boolean).')
    }
    return { cmd: 'SET_VOICE_SETTINGS', args, nonce }
}

/** SUBSCRIBE to VOICE_SETTINGS_UPDATE: real voice state (for toggles). */
export function buildRpcSubscribeVoiceSettings(nonce: string = nextRpcNonce()): Record<string, unknown> {
    return { cmd: 'SUBSCRIBE', evt: 'VOICE_SETTINGS_UPDATE', args: {}, nonce }
}

/** SELECT_VOICE_CHANNEL: move the user to a voice channel (flat payload). */
export function buildRpcSelectVoiceChannel(
    sel: { guildId?: string | null; channelId: string | null; timeout?: number | null },
    nonce: string = nextRpcNonce(),
): Record<string, unknown> {
    const channelId = sel.channelId === null ? null : String(sel.channelId ?? '').trim()
    if (channelId !== null && !channelId) throw new Error('SELECT_VOICE_CHANNEL requiere channelId (o null para desconectar).')
    const args: Record<string, unknown> = { channel_id: channelId }
    if (sel.guildId) args.guild_id = String(sel.guildId)
    if (typeof sel.timeout === 'number' && Number.isFinite(sel.timeout)) args.timeout = sel.timeout
    return { cmd: 'SELECT_VOICE_CHANNEL', args, nonce }
}

// ---------------- Pipe IPC (primary transport) ----------------

/** IPC indices to try, in order (0..9, per Discord's Docs). */
export const DISCORD_IPC_IDS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const

function readIpcEnv(name: string): string | null {
    try {
        const v = (globalThis as any)?.process?.env?.[name]
        return typeof v === 'string' && v.trim() ? v.trim() : null
    } catch {
        return null
    }
}

/**
 * IPC pipe path for n per Discord's Docs:
 * - Windows: `\\?\pipe\discord-ipc-{n}`
 * - Linux/macOS: `${XDG_RUNTIME_DIR|TMPDIR|TMP|TEMP|/tmp}/discord-ipc-{n}`
 */
export function discordIpcPipePath(n: number): string {
    const idx = Math.max(0, Math.floor(Number(n) || 0))
    const proc = (globalThis as any)?.process
    if (proc?.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${idx}`
    const base = readIpcEnv('XDG_RUNTIME_DIR')
        ?? readIpcEnv('TMPDIR')
        ?? readIpcEnv('TMP')
        ?? readIpcEnv('TEMP')
        ?? '/tmp'
    return `${base.replace(/\/+$/, '')}/discord-ipc-${idx}`
}

/** Encodes a pipe frame: `[opcode u32LE][len u32LE][JSON utf8]`. */
export function encodeRpcPipeFrame(opcode: number, payload: unknown): Uint8Array {
    const json = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const body = typeof Buffer !== 'undefined' ? Buffer.from(json, 'utf8') : new TextEncoder().encode(json)
    const out = new Uint8Array(8 + body.length)
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
    view.setUint32(0, (Number(opcode) || 0) >>> 0, true)
    view.setUint32(4, body.length >>> 0, true)
    out.set(body, 8)
    return out
}

/**
 * Infers the opcode of a flat JSON payload for the pipe:
 * handshake (`{v,client_id}` without `cmd`) → 0, everything else (with `cmd`) → 1.
 */
export function inferRpcPipeOpcode(payloadJson: string): number {
    try {
        const o = JSON.parse(payloadJson)
        if (o && typeof o === 'object') {
            if (typeof (o as any).cmd === 'string') return RPC_OP_FRAME
            if ('client_id' in (o as any) && !('cmd' in (o as any))) return RPC_OP_HANDSHAKE
        }
    } catch { /* noop: default frame */ }
    return RPC_OP_FRAME
}

/**
 * Reassembles pipe frames from arbitrary chunks (a `data` may
 * carry half a frame or several). `push()` returns the complete JSON payloads in order.
 */
export class RpcPipeFrameDecoder {
    private buf: Uint8Array = new Uint8Array(0)

    public push(chunk: Uint8Array): Array<{ opcode: number; json: string }> {
        const next = new Uint8Array(this.buf.length + chunk.length)
        next.set(this.buf, 0)
        next.set(chunk, this.buf.length)
        this.buf = next
        const out: Array<{ opcode: number; json: string }> = []
        while (this.buf.length >= 8) {
            const view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength)
            const opcode = view.getUint32(0, true)
            const len = view.getUint32(4, true)
            if (!Number.isFinite(len) || len > 16 * 1024 * 1024) {
                // Absurd length: discard the buffer to avoid getting stuck.
                this.buf = new Uint8Array(0)
                break
            }
            if (this.buf.length < 8 + len) break // partial frame: wait for more data
            const body = this.buf.slice(8, 8 + len)
            this.buf = this.buf.slice(8 + len)
            let json = ''
            try {
                json = typeof Buffer !== 'undefined' ? Buffer.from(body).toString('utf8') : new TextDecoder().decode(body)
            } catch {
                continue
            }
            out.push({ opcode, json })
        }
        return out
    }
}

export type RpcParsedFrame =
    | { kind: 'ready'; data: any; nonce: string | null }
    | { kind: 'authenticated'; data: any; nonce: string | null }
    | { kind: 'voice-settings'; data: any; nonce: string | null }
    | { kind: 'result'; cmd: string; data: any; nonce: string | null }
    | { kind: 'error'; code: number | null; message: string; data: any; nonce: string | null }
    | { kind: 'unknown'; raw: any }

/**
 * Classifies a JSON frame from the RPC socket. Pure function: no network access.
 * - READY → ready for AUTHENTICATE.
 * - numeric data.code → error (401x auth, blocked voice, …).
 */
export function parseRpcFrame(raw: string | Record<string, unknown>): RpcParsedFrame {
    let msg: any = raw
    if (typeof raw === 'string') {
        try {
            msg = JSON.parse(raw)
        } catch {
            return { kind: 'unknown', raw }
        }
    }
    if (!msg || typeof msg !== 'object') return { kind: 'unknown', raw }
    const nonce = typeof msg.nonce === 'string' ? msg.nonce : null
    const data = (msg as any).data ?? null
    if (data && typeof data === 'object' && typeof (data as any).code === 'number') {
        return {
            kind: 'error',
            code: (data as any).code as number,
            message: typeof (data as any).message === 'string' && (data as any).message ? (data as any).message : `RPC error ${(data as any).code}`,
            data,
            nonce,
        }
    }
    if (msg.cmd === 'DISPATCH' && msg.evt === 'READY') return { kind: 'ready', data, nonce }
    if (msg.cmd === 'DISPATCH' && msg.evt === 'VOICE_SETTINGS_UPDATE') return { kind: 'voice-settings', data, nonce }
    if (msg.cmd === 'AUTHENTICATE') return { kind: 'authenticated', data, nonce }
    if (typeof msg.cmd === 'string') return { kind: 'result', cmd: msg.cmd as string, data, nonce }
    return { kind: 'unknown', raw: msg }
}

export interface RpcVoiceState {
    mute: boolean | null
    deaf: boolean | null
}

/** Extracts mute/deaf from the VOICE_SETTINGS_UPDATE payload (or from the SET result). */
export function normalizeRpcVoiceSettings(data: any): RpcVoiceState {
    if (!data || typeof data !== 'object') return { mute: null, deaf: null }
    const mute = typeof data.mute === 'boolean' ? data.mute : null
    const deaf = typeof data.deaf === 'boolean' ? data.deaf : null
    return { mute, deaf }
}

/** Classifies an RPC error message into an actionable code. */
export function classifyRpcError(code: number | null, message: string): DiscordRpcErrorCode {
    const msg = String(message ?? '').toLowerCase()
    if (code === 4006 || code === 4007 || /unauthor|invalid.*token|expired|401/.test(msg)) return 'token-expired'
    if (/lock|locked|otra aplic|another app|en uso/.test(msg)) return 'voice-locked'
    return 'rpc-error'
}

// ---------------- Transport (injectable socket) ----------------

export interface MinimalRpcSocket {
    send(data: string): void
    close(): void
    onopen: ((ev?: unknown) => void) | null
    onmessage: ((ev: { data: string }) => void) | null
    onerror: ((ev: unknown) => void) | null
    onclose: ((ev: unknown) => void) | null
}

export type RpcConnectFn = (port: number, clientId: string) => Promise<MinimalRpcSocket>

/** Connects to IPC pipe n (`discord-ipc-{n}`): framing + reassembly + handshake. */
export type RpcPipeConnectFn = (ipcIndex: number, clientId: string) => Promise<MinimalRpcSocket>

async function defaultWsConnectFn(port: number, clientId: string, timeoutMs = 3000): Promise<MinimalRpcSocket> {
    const url = `ws://127.0.0.1:${port}/?v=1&client_id=${encodeURIComponent(clientId)}`
    return new Promise<MinimalRpcSocket>((resolve, reject) => {
        let ws: any
        try {
            ws = new (globalThis as any).WebSocket(url)
        } catch (err) {
            reject(new DiscordRpcError('discord-closed', `No se pudo abrir el socket RPC (puerto ${port}): ${err instanceof Error ? err.message : String(err)}`, { detail: err }))
            return
        }
        const timer = setTimeout(() => {
            try { ws.close() } catch { /* noop */ }
            reject(new DiscordRpcError('discord-closed', `Discord no responde en el puerto ${port}: ¿está abierto Discord en este equipo?`, { retryable: true }))
        }, timeoutMs)
        const done = (fn: () => void) => { clearTimeout(timer); fn() }
        ws.onopen = () => done(() => resolve(ws as MinimalRpcSocket))
        ws.onerror = (ev: unknown) => done(() => reject(new DiscordRpcError(
            'discord-closed',
            `No se pudo conectar al RPC de Discord (puerto ${port}): ¿está abierto Discord en este equipo?`,
            { retryable: true, detail: ev },
        )))
    })
}

/**
 * Real connection to Discord's IPC pipe (primary transport).
 * Uses `Bun.connect({ unix })` when available (verified on Windows
 * against `\\?\pipe\discord-ipc-0`) and falls back to `node:net` on other runtimes.
 * Wraps the raw socket in `MinimalRpcSocket`: `send(jsonPlano)` infers
 * the opcode (handshake → 0, everything else → 1) and incoming chunks are reassembled
 * per frame before calling `onmessage({ data: json })`.
 */
export async function defaultPipeConnectFn(ipcIndex: number, _clientId: string, timeoutMs = 3000): Promise<MinimalRpcSocket> {
    const pipePath = discordIpcPipePath(ipcIndex)
    const BunGlobal = (globalThis as any)?.Bun
    if (BunGlobal?.connect) {
        return new Promise<MinimalRpcSocket>((resolve, reject) => {
            const decoder = new RpcPipeFrameDecoder()
            let raw: any = null
            let settled = false
            const timer = setTimeout(() => {
                if (settled) return
                settled = true
                try { raw?.end?.() } catch { /* noop */ }
                try { raw?.close?.() } catch { /* noop */ }
                reject(new DiscordRpcError('discord-closed', `Discord no responde en el pipe ${pipePath}: ¿está abierto Discord en este equipo?`, { retryable: true }))
            }, timeoutMs)
            const adapter: MinimalRpcSocket = {
                send(data: string) {
                    if (!raw) throw new Error('Pipe IPC aún no conectado')
                    raw.write(encodeRpcPipeFrame(inferRpcPipeOpcode(data), data))
                },
                close() {
                    try { raw?.end?.() } catch { /* noop */ }
                    try { raw?.close?.() } catch { /* noop */ }
                },
                onopen: null,
                onmessage: null,
                onerror: null,
                onclose: null,
            }
            const feed = (chunk: unknown) => {
                const bytes = chunk instanceof Uint8Array ? chunk
                    : typeof Buffer !== 'undefined' && typeof (chunk as any)?.length === 'number' ? Uint8Array.from(chunk as any)
                        : null
                if (!bytes) return
                for (const frame of decoder.push(bytes)) {
                    try { adapter.onmessage?.({ data: frame.json }) } catch { /* noop */ }
                }
            }
            Promise.resolve(BunGlobal.connect({
                unix: pipePath,
                socket: {
                    open(sock: unknown) {
                        raw = sock
                        if (settled) return
                        settled = true
                        clearTimeout(timer)
                        resolve(adapter)
                        try { adapter.onopen?.() } catch { /* noop */ }
                    },
                    data(_sock: unknown, data: unknown) { feed(data) },
                    close(sock: unknown, err: unknown) {
                        if (!settled) {
                            settled = true
                            clearTimeout(timer)
                            reject(new DiscordRpcError('discord-closed', `No se pudo abrir el pipe IPC ${pipePath}: ¿está abierto Discord en este equipo?`, { retryable: true, detail: err }))
                            return
                        }
                        try { adapter.onclose?.(err ?? {}) } catch { /* noop */ }
                    },
                    error(sock: unknown, err: unknown) {
                        if (!settled) {
                            settled = true
                            clearTimeout(timer)
                            reject(new DiscordRpcError('discord-closed', `No se pudo abrir el pipe IPC ${pipePath}: ¿está abierto Discord en este equipo?`, { retryable: true, detail: err }))
                            return
                        }
                        try { adapter.onerror?.(err) } catch { /* noop */ }
                    },
                },
            })).catch((err: unknown) => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                reject(new DiscordRpcError('discord-closed', `No se pudo abrir el pipe IPC ${pipePath}: ¿está abierto Discord en este equipo?`, { retryable: true, detail: err }))
            })
        })
    }
    // Fallback without Bun (Node): named pipe / unix socket via node:net.
    const { createConnection } = await import('node:net')
    return new Promise<MinimalRpcSocket>((resolve, reject) => {
        const decoder = new RpcPipeFrameDecoder()
        let raw: any = null
        const timer = setTimeout(() => {
            try { raw?.destroy?.() } catch { /* noop */ }
            reject(new DiscordRpcError('discord-closed', `Discord no responde en el pipe ${pipePath}: ¿está abierto Discord en este equipo?`, { retryable: true }))
        }, timeoutMs)
        const adapter: MinimalRpcSocket = {
            send(data: string) {
                if (!raw) throw new Error('Pipe IPC aún no conectado')
                raw.write(encodeRpcPipeFrame(inferRpcPipeOpcode(data), data))
            },
            close() { try { raw?.destroy?.() } catch { /* noop */ } },
            onopen: null,
            onmessage: null,
            onerror: null,
            onclose: null,
        }
        try {
            raw = createConnection(pipePath)
        } catch (err) {
            clearTimeout(timer)
            reject(new DiscordRpcError('discord-closed', `No se pudo abrir el pipe IPC ${pipePath}: ¿está abierto Discord en este equipo?`, { retryable: true, detail: err }))
            return
        }
        raw.once('connect', () => {
            clearTimeout(timer)
            resolve(adapter)
            try { adapter.onopen?.() } catch { /* noop */ }
        })
        raw.on('data', (chunk: Uint8Array) => {
            for (const frame of decoder.push(chunk instanceof Uint8Array ? chunk : Uint8Array.from(chunk as any))) {
                try { adapter.onmessage?.({ data: frame.json }) } catch { /* noop */ }
            }
        })
        raw.once('error', (err: unknown) => {
            clearTimeout(timer)
            try { raw?.destroy?.() } catch { /* noop */ }
            reject(new DiscordRpcError('discord-closed', `No se pudo abrir el pipe IPC ${pipePath}: ¿está abierto Discord en este equipo?`, { retryable: true, detail: err }))
        })
        raw.once('close', (hadError: unknown) => {
            try { adapter.onclose?.(hadError ?? {}) } catch { /* noop */ }
        })
    })
}

export type RpcTransport = 'pipe' | 'ws'

export interface RpcConnectResult {
    transport: RpcTransport
    /** WS port (only when transport === 'ws'). */
    port: number | null
    /** IPC pipe path (only when transport === 'pipe'). */
    pipe: string | null
}

export interface RpcConnectionOptions {
    clientId: string
    accessToken?: string | null
    ports?: readonly number[] | number[]
    /** WS (fallback). Historical alias: `connectFn` is still the WS one. */
    connectFn?: RpcConnectFn
    /** IPC pipe (primary). If omitted, the real pipe is used. */
    pipeConnectFn?: RpcPipeConnectFn
    ipcIds?: readonly number[] | number[]
    timeoutMs?: number
}

interface PendingRequest {
    resolve: (data: any) => void
    reject: (err: Error) => void
    cmd: string
}

/**
 * Minimal RPC connection to the local Discord client. It tries the IPC pipes
 * `discord-ipc-0..9` FIRST (primary transport: works on Bun via
 * `Bun.connect({ unix })`) and falls back to the WebSocket 127.0.0.1:6463-6472 as
 * fallback. It does a flat handshake, waits for READY and exposes commands with
 * promises by nonce. Both transports are abstracted under MinimalRpcSocket
 * (the pipe fits: send/close/onmessage/onerror/onclose). Sockets are
 * injected in tests (`pipeConnectFn` / `connectFn`).
 */
export class DiscordRpcConnection {
    private readonly clientId: string
    private accessToken: string | null
    private readonly ports: number[]
    private readonly ipcIds: number[]
    private readonly wsConnectFn: RpcConnectFn
    private readonly pipeConnectFn: RpcPipeConnectFn
    private readonly timeoutMs: number
    private socket: MinimalRpcSocket | null = null
    private port: number | null = null
    private pipePath: string | null = null
    private transport: RpcTransport | null = null
    private ready = false
    private pending = new Map<string, PendingRequest>()
    private voiceCache: RpcVoiceState = { mute: null, deaf: null }
    /**
     * Live-voice listener: invoked (best-effort) on every VOICE_SETTINGS_UPDATE
     * frame, solicited or not. Lets watchers follow mutes done in the Discord
     * app itself without polling. Never throws into the socket path.
     */
    public onVoiceSettings: ((state: RpcVoiceState) => void) | null = null
    /** Token this connection has already done AUTHENTICATE with (avoids Discord's
     *  "Already authenticated" error when reusing the connection). */
    private authedToken: string | null = null

    constructor(opts: RpcConnectionOptions) {
        this.clientId = String(opts.clientId ?? '').trim()
        if (!this.clientId) throw new Error('DiscordRpcConnection requiere clientId.')
        this.accessToken = typeof opts.accessToken === 'string' && opts.accessToken.trim() ? opts.accessToken.trim() : null
        this.ports = [...(opts.ports ?? DISCORD_RPC_PORTS)]
        this.ipcIds = [...(opts.ipcIds ?? DISCORD_IPC_IDS)]
        this.wsConnectFn = opts.connectFn ?? ((p, id) => defaultWsConnectFn(p, id, opts.timeoutMs ?? 3000))
        this.pipeConnectFn = opts.pipeConnectFn ?? ((i, id) => defaultPipeConnectFn(i, id, opts.timeoutMs ?? 3000))
        this.timeoutMs = opts.timeoutMs ?? 8000
    }

    public get connectedPort(): number | null { return this.port }
    public get connectedPipe(): string | null { return this.pipePath }
    public get connectedTransport(): RpcTransport | null { return this.transport }
    /** Human-readable label of the active transport (pipe path or `ws:port`). */
    public get connectedLabel(): string | null {
        if (this.transport === 'pipe' && this.pipePath) return this.pipePath
        if (this.transport === 'ws' && this.port !== null) return `ws:127.0.0.1:${this.port}`
        return null
    }
    public get isReady(): boolean { return this.ready && this.socket !== null }
    public get lastVoiceState(): RpcVoiceState { return { ...this.voiceCache } }

    /**
     * Connects to the first available transport (pipes 0..9 first, then WS
     * 6463..6472) and waits for READY. Same API as before: `ensureRpc()` and the
     * probes are unchanged, they only gain the pipe.
     */
    public async connect(): Promise<RpcConnectResult> {
        if (this.isReady && this.transport !== null) return { transport: this.transport, port: this.port, pipe: this.pipePath }
        let lastError: unknown = null
        // 1) IPC pipes (primary).
        for (const ipcIndex of this.ipcIds) {
            try {
                const socket = await this.pipeConnectFn(ipcIndex, this.clientId)
                this.socket = socket
                this.transport = 'pipe'
                this.pipePath = discordIpcPipePath(ipcIndex)
                this.port = null
                this.attach(socket)
                // Flat handshake (no `{op,d}`): the pipe requires it.
                socket.send(JSON.stringify(buildRpcHandshake(this.clientId)))
                await this.waitReady()
                this.authedToken = null // new connection: authentication is required
                return { transport: 'pipe', port: null, pipe: this.pipePath }
            } catch (err) {
                lastError = err
                try { this.socket?.close() } catch { /* noop */ }
                this.socket = null
                this.pipePath = null
                this.transport = null
                this.ready = false
                this.authedToken = null
                if (err instanceof DiscordRpcError && (err.code === 'needs-auth' || err.code === 'token-expired')) throw err
                continue // try the next pipe
            }
        }
        // 2) WebSocket (fallback where it works).
        for (const port of this.ports) {
            try {
                const socket = await this.wsConnectFn(port, this.clientId)
                this.socket = socket
                this.transport = 'ws'
                this.port = port
                this.pipePath = null
                this.attach(socket)
                // Flat handshake on WS too (JSON per message, no `{op,d}`).
                socket.send(JSON.stringify(buildRpcHandshake(this.clientId)))
                await this.waitReady()
                this.authedToken = null // new connection: authentication is required
                return { transport: 'ws', port, pipe: null }
            } catch (err) {
                lastError = err
                try { this.socket?.close() } catch { /* noop */ }
                this.socket = null
                this.port = null
                this.transport = null
                this.ready = false
                this.authedToken = null
                if (err instanceof DiscordRpcError && (err.code === 'needs-auth' || err.code === 'token-expired')) throw err
                continue // try the next port
            }
        }
        if (lastError instanceof DiscordRpcError) throw lastError
        throw new DiscordRpcError(
            'discord-closed',
            'No se encontró el cliente Discord (sin pipe IPC ni RPC 6463-6472 con respuesta). Abre Discord en este equipo y reintenta.',
            { retryable: true, detail: lastError },
        )
    }

    public async authenticate(accessToken?: string): Promise<any> {
        const token = String(accessToken ?? this.accessToken ?? '').trim()
        if (!token) {
            throw new DiscordRpcError('needs-auth', 'Falta el access token: autoriza la app en Discord primero.', { retryable: false })
        }
        // Idempotent: Discord rejects ("Already authenticated") re-authenticating
        // the same connection with the same token. Without this guard, reusing the
        // persistent connection broke the 2nd action in a row (it fell back to hotkey).
        if (this.authedToken === token && this.socket !== null) {
            return { alreadyAuthenticated: true }
        }
        this.accessToken = token
        const msg = buildRpcAuthenticate(token)
        const data = await this.request(msg, 'AUTHENTICATE')
        this.authedToken = token
        return data
    }

    public async subscribeVoiceSettings(): Promise<any> {
        return this.request(buildRpcSubscribeVoiceSettings(), 'SUBSCRIBE')
    }

    public async setVoiceSettings(voice: { mute?: boolean | null; deaf?: boolean | null }): Promise<RpcVoiceState> {
        const data = await this.request(buildRpcSetVoiceSettings(voice), 'SET_VOICE_SETTINGS')
        const state = normalizeRpcVoiceSettings(data)
        if (state.mute !== null || state.deaf !== null) this.voiceCache = { ...this.voiceCache, ...state }
        // If the server returns no state, keep what was requested as best-effort.
        if (state.mute === null && typeof voice.mute === 'boolean') this.voiceCache.mute = voice.mute
        if (state.deaf === null && typeof voice.deaf === 'boolean') this.voiceCache.deaf = voice.deaf
        return { ...this.voiceCache }
    }

    public async selectVoiceChannel(sel: { guildId?: string | null; channelId: string | null }): Promise<any> {
        return this.request(buildRpcSelectVoiceChannel(sel), 'SELECT_VOICE_CHANNEL')
    }

    public async disconnect(): Promise<void> {
        for (const [, p] of this.pending) {
            try { p.reject(new Error('Conexión RPC cerrada')) } catch { /* noop */ }
        }
        this.pending.clear()
        try { this.socket?.close() } catch { /* noop */ }
        this.socket = null
        this.port = null
        this.pipePath = null
        this.transport = null
        this.ready = false
        this.authedToken = null
    }

    private attach(socket: MinimalRpcSocket): void {
        socket.onmessage = (ev) => this.handleMessage(String((ev as any)?.data ?? ''))
        socket.onerror = () => { /* the request timeout already covers the failure */ }
        socket.onclose = () => {
            this.ready = false
            for (const [, p] of this.pending) {
                try { p.reject(new DiscordRpcError('discord-closed', 'La conexión RPC con Discord se cerró.', { retryable: true })) } catch { /* noop */ }
            }
            this.pending.clear()
        }
    }

    private waitReady(): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const sock = this.socket
            if (!sock) {
                reject(new DiscordRpcError('discord-closed', 'Sin conexión RPC: llama a connect() primero.', { retryable: true }))
                return
            }
            const timer = setTimeout(() => {
                // The socket may be null if disconnect() ran beforehand (e.g.
                // a best-effort probe abandoned the connection): it must not blow up.
                try { if (this.socket) this.socket.onmessage = null } catch { /* noop */ }
                reject(new DiscordRpcError('discord-closed', 'Discord no completó el handshake RPC a tiempo: ¿está abierto y actualizado?', { retryable: true }))
            }, this.timeoutMs)
            const prev = sock.onmessage
            sock.onmessage = (ev) => {
                const frame = parseRpcFrame(String((ev as any)?.data ?? ''))
                if (frame.kind === 'ready') {
                    clearTimeout(timer)
                    this.ready = true
                    try { if (this.socket) this.socket.onmessage = prev } catch { /* noop */ }
                    resolve()
                    return
                }
                if (frame.kind === 'error') {
                    clearTimeout(timer)
                    reject(new DiscordRpcError(classifyRpcError(frame.code, frame.message), `Discord RPC rechazó el handshake: ${frame.message}`, { detail: frame.data }))
                    return
                }
                // Other frames during the handshake: ignored.
            }
        })
    }

    private request(msg: Record<string, unknown>, cmd: string): Promise<any> {
        if (!this.socket) {
            return Promise.reject(new DiscordRpcError('discord-closed', 'Sin conexión RPC: llama a connect() primero.', { retryable: true }))
        }
        const nonce = String((msg as any)?.nonce ?? nextRpcNonce())
        ;(msg as any).nonce = nonce
        return new Promise<any>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(nonce)
                reject(new DiscordRpcError('discord-closed', `Discord no respondió al comando ${cmd} (¿se cerró la app?)`, { retryable: true }))
            }, this.timeoutMs)
            this.pending.set(nonce, {
                cmd,
                resolve: (data) => { clearTimeout(timer); resolve(data) },
                reject: (err) => { clearTimeout(timer); reject(err) },
            })
            try {
                this.socket!.send(JSON.stringify(msg))
            } catch (err) {
                this.pending.delete(nonce)
                clearTimeout(timer)
                reject(new DiscordRpcError('discord-closed', `No se pudo enviar ${cmd} a Discord: ${err instanceof Error ? err.message : String(err)}`, { retryable: true }))
            }
        })
    }

    private handleMessage(raw: string): void {
        const frame = parseRpcFrame(raw)
        if (frame.kind === 'voice-settings') {
            const st = normalizeRpcVoiceSettings(frame.data)
            if (st.mute !== null || st.deaf !== null) this.voiceCache = { ...this.voiceCache, ...st }
            if (frame.nonce && this.pending.has(frame.nonce)) {
                const p = this.pending.get(frame.nonce)!
                this.pending.delete(frame.nonce)
                p.resolve(frame.data)
            } else if (st.mute !== null || st.deaf !== null) {
                // Unsolicited push (mute/deafen changed in the Discord app):
                // notify the live listener so buttons follow without polling.
                try { this.onVoiceSettings?.({ ...st }) } catch { /* listener must never break the socket */ }
            }
            return
        }
        if ((frame.kind === 'result' || frame.kind === 'authenticated') && frame.nonce && this.pending.has(frame.nonce)) {
            const p = this.pending.get(frame.nonce)!
            this.pending.delete(frame.nonce)
            p.resolve(frame.data)
            return
        }
        if (frame.kind === 'ready') {
            this.ready = true
            return
        }
        if (frame.kind === 'error') {
            if (frame.nonce && this.pending.has(frame.nonce)) {
                const p = this.pending.get(frame.nonce)!
                this.pending.delete(frame.nonce)
                p.reject(new DiscordRpcError(
                    classifyRpcError(frame.code, frame.message),
                    `Discord RPC: ${frame.message} (comando ${p.cmd})`,
                    { retryable: frame.code !== 4006, detail: frame.data },
                ))
                return
            }
            // Error without a nonce (e.g. during handshake): propagated as a generic failure.
            return
        }
        // unknown / result without nonce: ignored (unsubscribed events).
    }
}

// ---------------- Mode + needs-auth (shared logic) ----------------

export type DiscordMode = 'auto' | 'rpc' | 'hotkey'

/** Normalizes the `mode` setting: defaults to `auto` (RPC and falls back to hotkey without auth). */
export function resolveDiscordMode(raw: unknown): DiscordMode {
    const v = String(raw ?? 'auto').trim().toLowerCase()
    if (v === 'rpc' || v === 'hotkey' || v === 'auto') return v
    return 'auto'
}

export interface NeedsAuthParams {
    clientId?: string | null
    redirectUri?: string | null
    reason: 'missing-config' | 'token-expired' | 'no-token' | 'not-configured'
    missing?: string[]
}

export interface NeedsAuthResult {
    status: 'needs-auth'
    reason: string
    authorizeUrl: string | null
    missing: string[]
    instructions: string
    permissionNote: string
}

/**
 * Builds the `needs-auth` payload: authorization URL (if there is a Client ID),
 * what is missing and the explicit-permission warning. It is never silent.
 */
export function buildDiscordNeedsAuth(params: NeedsAuthParams): NeedsAuthResult {
    const clientId = String(params.clientId ?? '').trim()
    const redirectUri = String(params.redirectUri ?? '').trim() || DISCORD_DEFAULT_REDIRECT_URI
    let missing: string[]
    if (Array.isArray(params.missing) && params.missing.length > 0) {
        missing = params.missing
    } else if (params.reason === 'not-configured') {
        missing = ['clientId', 'relay no configurado (discord-not-configured: maintainer, ver docs/discord-app-setup.md)']
    } else {
        missing = [
            ...(clientId ? [] : ['clientId']),
            ...(params.reason === 'missing-config' ? ['accessToken (autoriza la app)'] : []),
            ...(params.reason === 'no-token' || params.reason === 'token-expired' ? ['accessToken (autoriza la app de nuevo)'] : []),
        ]
    }
    let authorizeUrl: string | null = null
    try {
        authorizeUrl = clientId ? buildDiscordAuthorizeUrl({ clientId, redirectUri }) : null
    } catch {
        authorizeUrl = null
    }
    return {
        status: 'needs-auth',
        reason: params.reason,
        authorizeUrl,
        missing,
        instructions: getDiscordSetupInstructions(authorizeUrl),
        permissionNote: 'Discord pedirá tu permiso explícito UNA vez (popup "Authorize"): BunDeck solo controla voz (mute/deafen), nunca lee tus mensajes.',
    }
}

/** Step-by-step guide: 1 click on Authorize (zero-config) + fallback + advanced. */
export function getDiscordSetupInstructions(authorizeUrl: string | null): string {
    return [
        'Conectar Discord en background (sin teclas ni foco): UN SOLO CLIC.',
        '',
        '1. Pulsa "Autorizar con Discord" (o ejecuta la acción discord.connect): se abre el navegador.',
        '2. Discord te pedirá permiso EXPLÍCITO una vez (popup "Authorize ... ?"): acepta. Sin ese clic, nada funciona (así debe ser).',
        '3. El token queda guardado en local y se renueva solo vía BunDeck. Ya puedes mutear con el juego en primer plano.',
        authorizeUrl
            ? `   URL directa: ${authorizeUrl}`
            : '   (La URL de autorización aparecerá aquí cuando el relay esté configurado.)',
        '',
        'Sin este paso, el plugin usa el fallback de atajos GLOBALES (requiere configurarlos en Discord → Ajustes → Atajos de teclado).',
        '',
        'AVANZADO (solo power-users con app propia): crea una app en https://discord.com/developers/applications, '
        + 'pega su Client ID + Client Secret + Redirect en los ajustes y el intercambio será directo con discord.com sin pasar por el relay.',
    ].join('\n')
}
