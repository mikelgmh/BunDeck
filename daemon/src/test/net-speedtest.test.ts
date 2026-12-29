/**
 * net-speedtest.test.ts — Acción speedtest de net (item 259, mejora 10):
 * servidor HTTP local efímero (Bun.serve puerto 0), sin mirrors externos.
 * Solo descarga; sin URL configurada debe fallar indicando dónde ponerla.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { NetPlugin, computeSpeedMbps } from '../plugins/net.plugin'
import { extractExposedValues } from '../variables/exposed'

const servers: any[] = []
afterEach(() => { for (const s of servers.splice(0)) { try { s.stop(true) } catch { /* noop */ } } })

function memCtx(settings: Record<string, string> = {}) {
    const store = new Map(Object.entries(settings))
    return {
        store,
        log: () => {},
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v); },
        deleteSetting: (k: string) => { store.delete(k); },
    } as any
}

function startPayloadServer(bytes: number) {
    const payload = new Uint8Array(bytes).fill(7)
    const server = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        fetch: () => new Response(payload, { headers: { 'Content-Type': 'application/octet-stream' } }),
    })
    servers.push(server)
    return { server, url: `http://127.0.0.1:${server.port}/file.bin`, bytes }
}

describe('net speedtest', () => {
    it('computeSpeedMbps es exacto en casos puros', () => {
        expect(computeSpeedMbps(1_250_000, 1000)).toBe(10) // 1.25MB en 1s = 10 Mbps
        expect(computeSpeedMbps(125_000, 100)).toBe(10)
        expect(computeSpeedMbps(0, 1000)).toBe(0)
        expect(computeSpeedMbps(1000, 0)).toBe(0)
    })

    it('sin URL en params ni en settings: error accionable que dice dónde configurarla', async () => {
        const plugin = new NetPlugin(memCtx())
        await expect(plugin.getActionHandlers().get('speedtest')!({}, {})).rejects.toThrow(/ajustes del plugin Red|parámetro url/)
    })

    it('descarga el payload completo del servidor local y calcula Mbps coherente', async () => {
        const { url, bytes } = startPayloadServer(256 * 1024)
        const plugin = new NetPlugin(memCtx())
        const res = await plugin.getActionHandlers().get('speedtest')!({ url, durationMs: 30000 }, {})
        expect(res.bytes).toBe(bytes)
        expect(res.partial).toBe(false)
        expect(res.uploadMbps).toBeNull()
        expect(res.note).toMatch(/subida no se mide/i)
        expect(res.downloadMbps).toBe(computeSpeedMbps(bytes, res.elapsedMs))
        expect(res.downloadMbps).toBeGreaterThan(0)
    })

    it('endpoint caído: error legible y la acción termina (sin colgarse)', async () => {
        const plugin = new NetPlugin(memCtx())
        const t0 = Date.now()
        await expect(plugin.getActionHandlers().get('speedtest')!({ url: 'http://127.0.0.1:9/f.bin', durationMs: 1000 }, {}))
            .rejects.toThrow(/Speedtest falló|URL|sin descargar/)
        expect(Date.now() - t0).toBeLessThan(10000)
    })

    it('usa la URL de settings cuando no viene en params', async () => {
        const { url, bytes } = startPayloadServer(64 * 1024)
        const plugin = new NetPlugin(memCtx({ speedtestUrl: url }))
        const res = await plugin.getActionHandlers().get('speedtest')!({ durationMs: 30000 }, {})
        expect(res.bytes).toBe(bytes)
        expect(res.url).toBe(url)
    })

    it('expone netSpeedMbps desde el resultado (extractExposedValues)', () => {
        expect(extractExposedValues('net.speedtest', { downloadMbps: 42.5 }, {}, null)).toEqual({ netSpeedMbps: 42.5 })
        expect(extractExposedValues('net.speedtest', {}, {}, null)).toBeNull()
    })

    it('el manifiesto declara la acción con la variable y settings de URL', () => {
        const m = new NetPlugin(memCtx()).getManifest()
        const a = m.actions.find((x: any) => x.id === 'speedtest')
        expect(a).toBeTruthy()
        expect(a.variables).toEqual([expect.objectContaining({ name: 'netSpeedMbps', type: 'numeric' })])
        expect(a.description).toMatch(/subida NO se mide/i)
        expect(m.settingsSchema.properties.speedtestUrl).toBeDefined()
    })
})
