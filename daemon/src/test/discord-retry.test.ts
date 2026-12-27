/**
 * discord-retry.test.ts — robust RPC connection with no silent fallback.
 *
 * Covers the empirical finding: the persistent `this.rpc` connection gets reused
 * dead (half-open with no onclose) and the first use after idle fails with
 * `discord-closed`. The plugin must retry ONCE on a fresh connection
 * before giving up, and if it still falls back to hotkey the result includes
 * `rpcError` + a server-side warn. Clear RPC errors flatten to
 * `success:false` (they fire `action.error`, a toast and error-level logs).
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { claimDataDir, setDataDir } from './helpers/test-data-dir'

const CLAIM = claimDataDir('ld-discord-retry-test-')
setDataDir(CLAIM.dir)
const { initDatabase, DatabaseService } = await import('../db')
const { ActionRunner } = await import('../action-runner')
import { DiscordRpcError } from '../plugins/discord-rpc'
import { DiscordPlugin } from '../plugins/discord.plugin'

function makeCtx(initial: Record<string, string> = {}) {
    const store: Record<string, string> = { ...initial }
    const logs: Array<[string, string]> = []
    const ctx: any = {
        log: (l: string, m: string, _meta?: any) => { logs.push([l, String(m)]) },
        getSetting: (k: string) => (k in store ? store[k] : null),
        setSetting: (k: string, v: string) => { store[k] = String(v) },
        deleteSetting: (k: string) => { delete store[k] },
    }
    return { ctx, store, logs }
}

/** Fake that can "die" afterwards (half-open): connect/auth OK, but
 *  the first SET after death fails with discord-closed. */
class HalfOpenRpc {
    static created = 0
    public dead = false
    public state = { mute: false, deaf: false }
    public setCalls: any[] = []
    constructor() { HalfOpenRpc.created++ }
    get connectedPort() { return 6463 }
    get connectedPipe() { return null }
    get connectedTransport() { return 'pipe' as const }
    get lastVoiceState() { return { ...this.state } }
    async connect() { return { transport: 'pipe' as const, port: null, pipe: 'discord-ipc-0' } }
    async authenticate() { return { application: { id: 'x' } } }
    async subscribeVoiceSettings() { return { ...this.state } }
    async setVoiceSettings(v: any) {
        if (this.dead) throw new DiscordRpcError('discord-closed', 'La conexión RPC con Discord se cerró.', { retryable: true })
        if (typeof v?.mute === 'boolean') this.state.mute = v.mute
        if (typeof v?.deaf === 'boolean') this.state.deaf = v.deaf
        this.setCalls.push(v)
        return { ...this.state }
    }
    async disconnect() {}
}

describe('discord: retry con conexión fresca tras reuse muerta', () => {
    it('1er intento tras idle va por RPC (no cae a hotkey silencioso)', async () => {
        HalfOpenRpc.created = 0
        const conns: HalfOpenRpc[] = []
        const tapped: any[] = []
        const { ctx, logs } = makeCtx({ mode: 'auto', clientId: 'cid', accessToken: 'tok-abcdefghij' })
        const plugin = new DiscordPlugin(ctx, {
            createRpcConnection: () => { const c = new HalfOpenRpc(); conns.push(c); return c as any },
            hotkeyTap: async (h: string, hold?: number) => { tapped.push([h, hold]); return { hotkey: h, heldMs: hold ?? 0, platform: 'test' } },
        } as any)
        const toggle = plugin.getActionHandlers().get('toggle-mute')!

        // Warms the cache with a healthy connection.
        const first = await toggle({}, {})
        expect(first.transport).toBe('rpc')
        expect(conns).toHaveLength(1)

        // The persistent connection dies silently (no onclose).
        conns[0].dead = true

        // Next press: retries on a fresh connection and works.
        const second = await toggle({}, {})
        expect(second.transport).toBe('rpc')
        expect(second.mute).toBe(true)
        expect(conns).toHaveLength(2)
        expect(tapped).toEqual([])
        // Server-side warn with the real error, not silence.
        expect(logs.some(([l, m]) => l === 'warn' && /fresca/.test(m))).toBe(true)
    })

    it('si la fresca también falla en auto, cae a hotkey CON rpcError + warn', async () => {
        const tapped: any[] = []
        const { ctx, logs } = makeCtx({ mode: 'auto', clientId: 'cid', accessToken: 'tok-abcdefghij' })
        const plugin = new DiscordPlugin(ctx, {
            createRpcConnection: () => { throw new DiscordRpcError('discord-closed', 'Discord cerrado', { retryable: true }) },
            hotkeyTap: async (h: string, hold?: number) => { tapped.push([h, hold]); return { hotkey: h, heldMs: hold ?? 0, platform: 'test' } },
        } as any)
        const res = await plugin.getActionHandlers().get('toggle-mute')!({}, {})
        expect(res.transport).toBe('hotkey')
        expect(res.rpcError?.code).toBe('discord-closed')
        expect(tapped).toHaveLength(1)
        expect(logs.some(([l]) => l === 'warn')).toBe(true)
    })
})

describe('discord: error RPC aplana a success:false vía executeAction', () => {
    let db: InstanceType<typeof DatabaseService>
    let runner: InstanceType<typeof ActionRunner>

    beforeAll(async () => {
        setDataDir(CLAIM.dir);
        await initDatabase()
        db = new DatabaseService()
        runner = new ActionRunner({ setActionCallbacks: () => {} } as any)
    })

    afterAll(() => {
        try { runner?.dispose() } catch { /* noop */ }
        CLAIM.restore()
        CLAIM.cleanup()
    })

    it('toggle-mute en rpc con token caducado → success:false + log error', async () => {
        db.setSetting('plugin.discord.mode', 'rpc')
        db.setSetting('plugin.discord.clientId', 'cid')
        db.setSetting('plugin.discord.accessToken', 'tok-caducado-abcdefghij')
        db.setSetting('plugin.discord.tokenExpiresAt', String(Date.now() - 5000))
        db.deleteSetting('plugin.discord.refreshToken')

        const res = await runner.executeAction(
            { type: 'discord.toggle-mute', parameters: {} },
            { timestamp: Date.now() } as any,
        )
        expect(res.success).toBe(false)
        expect(String(res.error)).toMatch(/token-expired|Discord/)
        // The error lands in Logs at error level (not swallowed).
        const rows = db.getLogs(50, 'error')
        expect(rows.some((r) => r.message.includes('discord.toggle-mute'))).toBe(true)
    })
})
