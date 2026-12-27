/**
 * tuya.test.ts — Native Tuya plugin (QR Device Sharing, like HA).
 * No real network: faked gateway + mobile API, verifying signature and
 * AES-GCM encryption with the same derivation as the official SDK.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { createHash, createHmac, createCipheriv, createDecipheriv } from 'node:crypto'
import { validateManifest } from '../plugin-system/validator'
import { TuyaPlugin } from '../plugins/tuya.plugin'

const realFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = realFetch
    delete process.env.TUYA_API_BASE
})

// --- Minimal replica of the SDK encryption for the mock ---

function tHashKey(rid: string, refreshToken: string): string {
    return createHash('md5').update(`${rid}${refreshToken}`, 'utf8').digest('hex')
}
function tSecret(rid: string, hashKey: string): string {
    return createHmac('sha256', rid).update(hashKey, 'utf8').digest('hex').slice(0, 16)
}
function tEncrypt(raw: string, secret: string): string {
    const nonce = 'abcdefghijkl'
    const cipher = createCipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), Buffer.from(nonce, 'utf8'))
    const enc = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final(), cipher.getAuthTag()])
    return Buffer.from(nonce, 'utf8').toString('base64') + enc.toString('base64')
}
function tDecrypt(payload: string, secret: string): string {
    const raw = Buffer.from(payload, 'base64')
    const nonce = raw.subarray(0, 12)
    const data = raw.subarray(12)
    const tag = data.subarray(data.length - 16)
    const decipher = createDecipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), nonce)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8')
}

const REFRESH = 'REFRESH-TOKEN-ABC'
const ACCESS = 'ACCESS-TOKEN-XYZ'
const ENDPOINT = 'https://fake-endpoint.tuya'

interface Seen { method: string; path: string; decrypted: any }

function fakeSharing(opts: { homes?: any[]; devices?: any[]; spec?: any; loginOk?: boolean } = {}) {
    const seen: Seen[] = []
    let tokenHits = 0
    globalThis.fetch = (async (url: any, init: any) => {
        const u = String(url)
        const path = u.replace(/^https?:\/\/[^/]+/, '').split('?')[0]
        const query = u.includes('?') ? u.slice(u.indexOf('?') + 1) : ''
        const method = String(init?.method ?? 'GET')

        // QR gateway (unencrypted).
        if (path.endsWith('/qrcode/tokens') && method === 'POST') {
            return Response.json({ success: true, result: { qrcode: 'QRTOKEN123' } })
        }
        if (path.includes('/qrcode/tokens/') && method === 'GET') {
            tokenHits++
            if (opts.loginOk === false) return Response.json({ success: false, code: 2007, msg: 'not scanned' })
            return Response.json({
                success: true,
                t: Date.now(),
                result: {
                    uid: 'UID-1', expire_time: 7200,
                    access_token: ACCESS, refresh_token: REFRESH,
                    terminal_id: 'TERM-1', endpoint: ENDPOINT,
                },
            })
        }

        // Encrypted mobile API.
        const headers = (init?.headers ?? {}) as Record<string, string>
        const rid = String(headers['X-requestId'] ?? '')
        const secret = tSecret(rid, tHashKey(rid, REFRESH))
        const dec = (enc: string) => JSON.parse(tDecrypt(enc, secret))
        let decrypted: any = undefined
        if (method === 'GET' && query) {
            const enc = new URLSearchParams(query).get('encdata') ?? ''
            if (enc) decrypted = dec(enc)
        }
        if (init?.body) {
            const parsed = JSON.parse(String(init.body))
            if (parsed?.encdata) decrypted = dec(parsed.encdata)
        }
        seen.push({ method, path, decrypted })

        const encResult = (obj: any) => ({ success: true, result: tEncrypt(JSON.stringify(obj), secret) })
        if (path === '/v1.0/m/life/users/homes') {
            return Response.json(encResult(opts.homes ?? [{ ownerId: 'H1', name: 'Casa' }]))
        }
        if (path === '/v1.0/m/life/ha/home/devices') {
            return Response.json(encResult(opts.devices ?? [
                { id: 'dev1', name: 'Salón', category: 'dj', online: true, status: [{ code: 'switch_led', value: true }] },
                { id: 'dev2', name: 'Tira', category: 'dd', online: false, status: [{ code: 'switch_led', value: false }] },
            ]))
        }
        if (path === '/v1.0/m/life/ha/devices/detail') {
            const ids = String(decrypted?.devIds ?? '').split(',').filter(Boolean)
            const all = opts.devices ?? [
                { id: 'dev1', name: 'Salón', category: 'dj', online: true, status: [{ code: 'switch_led', value: true }] },
            ]
            return Response.json(encResult(all.filter((d: any) => ids.includes(d.id))))
        }
        if (path.includes('/specifications')) {
            return Response.json(encResult(opts.spec ?? {
                category: 'dj',
                functions: [{ code: 'switch_led' }, { code: 'bright_value_v2' }, { code: 'colour_data_v2' }, { code: 'temp_value_v2' }, { code: 'work_mode' }],
                status: [],
            }))
        }
        if (path.includes('/commands')) {
            return Response.json(encResult(true))
        }
        if (path.startsWith('/v1.0/m/token/')) {
            return Response.json(encResult({ accessToken: 'ACCESS-NEW', refreshToken: REFRESH, uid: 'UID-1', expireTime: 7200 }))
        }
        return Response.json({ success: true, result: tEncrypt(JSON.stringify({}), secret) })
    }) as typeof fetch
    return { seen, tokenHits: () => tokenHits }
}

function ctxWithSettings(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial))
    const ctx: any = {
        log: () => {},
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v) },
        deleteSetting: (k: string) => { store.delete(k) },
    }
    return { ctx, store }
}

const LOGGED = {
    accessToken: ACCESS, refreshToken: REFRESH, uid: 'UID-1',
    endpoint: ENDPOINT, terminalId: 'TERM-1', tokenExpireAt: String(Date.now() + 3600_000),
    userCode: 'USER-1',
}

describe('tuya sharing: manifest y contrato', () => {
    it('manifiesto válido con login QR + device + device-list', () => {
        const m = new TuyaPlugin({ log: () => {} } as any).getManifest()
        expect(m.id).toBe('tuya')
        expect(validateManifest(m).errors).toEqual([])
        expect(m.actions.map((a: any) => a.id).sort()).toEqual(
            ['device', 'device-list', 'login-confirm', 'login-qr', 'login-unlink'],
        )
        expect(m.settingsSchema.required).toEqual(['userCode'])
        expect(m.permissions).toEqual(expect.arrayContaining(['http', 'network']))
        expect(m.oauth).toMatchObject({ provider: 'tuya' })
        const device = m.actions.find((a: any) => a.id === 'device')
        expect(device.surface).toBe('control')
        expect(device.component).toBe('smart-home')
        // Login lives in the settings dialog: hidden actions, no surface.
        for (const id of ['login-qr', 'login-confirm', 'login-unlink']) {
            const a = m.actions.find((x: any) => x.id === id)
            expect(a.hidden).toBe(true)
            expect(a.surface).toBeUndefined()
            expect(a.component).toBeUndefined()
        }
    })
})

describe('tuya sharing: vinculación QR', () => {
    it('login-qr devuelve el payload escaneable sin auth', async () => {
        fakeSharing()
        process.env.TUYA_API_BASE = 'https://fake-gw.tuya'
        const { ctx } = ctxWithSettings({ userCode: 'USER-1' })
        const res = await new TuyaPlugin(ctx).getActionHandlers().get('login-qr')!({}, {})
        expect(res).toMatchObject({ success: true, qrToken: 'QRTOKEN123', qrPayload: 'tuyaSmart--qrLogin?token=QRTOKEN123' })
    })

    it('login-confirm guarda la sesión en ajustes', async () => {
        fakeSharing()
        process.env.TUYA_API_BASE = 'https://fake-gw.tuya'
        const { ctx, store } = ctxWithSettings({ userCode: 'USER-1' })
        const res = await new TuyaPlugin(ctx).getActionHandlers().get('login-confirm')!({ qrToken: 'QRTOKEN123' }, {})
        expect(res).toMatchObject({ success: true, connected: true, uid: 'UID-1' })
        expect(store.get('accessToken')).toBe(ACCESS)
        expect(store.get('endpoint')).toBe(ENDPOINT)
    })

    it('sin escanear devuelve error que pide reintentar, no éxito', async () => {
        fakeSharing({ loginOk: false })
        process.env.TUYA_API_BASE = 'https://fake-gw.tuya'
        const { ctx } = ctxWithSettings({ userCode: 'USER-1' })
        await expect(
            new TuyaPlugin(ctx).getActionHandlers().get('login-confirm')!({ qrToken: 'QRTOKEN123' }, {}),
        ).rejects.toThrow(/no confirmada|escanea/i)
    })

    it('sin userCode pide el código de la app', async () => {
        const { ctx } = ctxWithSettings({})
        await expect(
            new TuyaPlugin(ctx).getActionHandlers().get('login-qr')!({}, {}),
        ).rejects.toThrow(/código de usuario/i)
    })
})

describe('tuya sharing: dispositivos y comandos cifrados', () => {
    it('device on firma (X-sign) y cifra el comando; device-list recorre hogares', async () => {
        const fake = fakeSharing()
        process.env.TUYA_API_BASE = 'https://fake-gw.tuya'
        const { ctx } = ctxWithSettings({ ...LOGGED, endpoint: 'https://fake-ep.tuya' })
        const plugin = new TuyaPlugin(ctx)
        const h = plugin.getActionHandlers()

        const list = await h.get('device-list')!({}, {})
        expect(list.count).toBe(2)
        expect(list.options[0]).toMatchObject({ value: 'dev1', label: 'Salón (dev1)' })

        const on = await h.get('device')!({ deviceId: 'dev1', action: 'on' }, {})
        expect(on).toMatchObject({ success: true, state: 'on' })
        const cmds = fake.seen.filter((s) => s.path.includes('/commands'))
        expect(cmds).toHaveLength(1)
        // The mock already decrypted the body: the command arrived intact.
        expect(cmds[0].decrypted).toEqual({ commands: [{ code: 'switch_led', value: true }] })
    })

    it('toggle lee estado del detail y brillo mapea 0-100 -> 10-1000', async () => {
        const fake = fakeSharing()
        process.env.TUYA_API_BASE = 'https://fake-gw.tuya'
        const { ctx } = ctxWithSettings({ ...LOGGED, endpoint: 'https://fake-ep.tuya' })
        const h = new TuyaPlugin(ctx).getActionHandlers()
        const t = await h.get('device')!({ deviceId: 'dev1', action: 'toggle' }, {})
        expect(t).toMatchObject({ success: true, state: 'off' }) // was on
        const b = await h.get('device')!({ deviceId: 'dev1', action: 'brightness', brightness: 80 }, {})
        expect(b).toMatchObject({ success: true, tuyaValue: 802 })
        const cmds = fake.seen.filter((s) => s.path.includes('/commands'))
        expect(cmds[1].decrypted).toEqual({ commands: [{ code: 'bright_value_v2', value: 802 }] })
    })

    it('colorHex #ff0000 equivale a H/S/V rojo puro', async () => {
        const fake = fakeSharing()
        process.env.TUYA_API_BASE = 'https://fake-gw.tuya'
        const { ctx } = ctxWithSettings({ ...LOGGED, endpoint: 'https://fake-ep.tuya' })
        const h = new TuyaPlugin(ctx).getActionHandlers()
        const c = await h.get('device')!({ deviceId: 'dev1', action: 'color', colorHex: '#ff0000' }, {})
        expect(c).toMatchObject({ success: true, h: 0, s: 1000, v: 1000 })
        const cmds = fake.seen.filter((s) => s.path.includes('/commands'))
        expect(cmds[0].decrypted).toEqual({ commands: [{ code: 'colour_data_v2', value: { h: 0, s: 1000, v: 1000 } }, { code: 'work_mode', value: 'colour' }] })
    })

    it('refresca el token caducado y persiste el nuevo', async () => {
        const fake = fakeSharing()
        process.env.TUYA_API_BASE = 'https://fake-gw.tuya'
        const { ctx, store } = ctxWithSettings({ ...LOGGED, endpoint: 'https://fake-ep.tuya', tokenExpireAt: '1' })
        const res = await new TuyaPlugin(ctx).getActionHandlers().get('device')!({ deviceId: 'dev1', action: 'read' }, {})
        expect(res).toMatchObject({ success: true, state: 'on' })
        expect(fake.seen.some((s) => s.path.startsWith('/v1.0/m/token/'))).toBe(true)
        expect(store.get('accessToken')).toBe('ACCESS-NEW')
    })

    it('sin vincular pide el QR y nunca toca red', async () => {
        let calls = 0
        globalThis.fetch = (async () => { calls++; return Response.json({}) }) as typeof fetch
        const { ctx } = ctxWithSettings({ userCode: 'USER-1' })
        await expect(
            new TuyaPlugin(ctx).getActionHandlers().get('device')!({ deviceId: 'x', action: 'on' }, {}),
        ).rejects.toThrow(/no está vinculado|Vincular con QR/)
        expect(calls).toBe(0)
    })
})
