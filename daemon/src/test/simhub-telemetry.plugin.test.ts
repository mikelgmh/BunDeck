/**
 * simhub-telemetry.plugin.test.ts — tests for the native SimHub Telemetry plugin.
 * No SimHub feed is needed: failure paths target a closed localhost port
 * with a short timeoutMs, and happy paths use a stubbed fetch.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { createServer } from 'node:net'
import {
    SimhubTelemetryPlugin,
    simhubBaseUrl,
    simconnectSupport,
    normalizeFlag,
    fuelState,
    telemetryState,
    parseTelemetry,
} from '../plugins/simhub-telemetry.plugin'
import { validateManifest } from '../plugin-system/validator'

const noopCtx = { log: (_l: string, _m: string, _meta?: any) => {} }
const plugin = new SimhubTelemetryPlugin(noopCtx as any)

const realFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = realFetch
})

/** A localhost port that is guaranteed closed (bound then released). */
async function closedPort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = createServer()
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address()
            const port = typeof addr === 'object' && addr !== null ? addr.port : 0
            server.close((err?: Error) => {
                if (err) reject(err)
                else resolve(port)
            })
        })
    })
}

const SIMHUB_JSON = {
    SpeedKmh: 214.6,
    Gear: 5,
    FuelRemaining: 12.5,
    FuelCapacity: 50,
    PitLimiter: 0,
    Flag: 'Green',
    Lap: 12,
    Position: 3,
}

function stubFeed(payload: any = SIMHUB_JSON, status = 200) {
    const seen: Array<{ url: string; init: any }> = []
    globalThis.fetch = (async (url: string, init: any) => {
        seen.push({ url, init })
        return new Response(JSON.stringify(payload), { status })
    }) as typeof fetch
    return seen
}

describe('SimhubTelemetryPlugin manifest', () => {
    it('exposes a valid manifest with the 5 actions', () => {
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('simhub-telemetry')
        expect(manifest.name).toBe('SimHub Telemetry')
        expect(manifest.version).toBe('1.0.0')
        expect(manifest.author).toBe('BunDeck')
        expect(manifest.permissions).toContain('network')
        expect(manifest.widgets).toHaveLength(1)
        expect(manifest.widgets[0].sourceAction).toBe('telemetry')
        const ids = manifest.actions.map((a: any) => a.id).sort()
        expect(ids).toEqual(['device-info', 'flag-lights', 'pit-limiter', 'simconnect-status', 'telemetry'])
        for (const action of manifest.actions) {
            expect(action.schema?.type).toBe('object')
            expect(action.schema?.properties).toBeDefined()
            for (const [key, prop] of Object.entries<any>(action.schema.properties)) {
                expect(prop.title, `${action.id}.${key} needs a title`).toBeDefined()
                expect(prop.ui, `${action.id}.${key} needs a ui hint`).toBeDefined()
            }
        }
    })

    it('passes the plugin validator without errors', () => {
        expect(validateManifest(plugin.getManifest()).errors).toEqual([])
    })

    it('declares full en+es names (regression hook, full coverage lives in plugin-i18n-coverage)', () => {
        const manifest = plugin.getManifest() as any
        expect(manifest.i18n.en.name).toBe('SimHub Telemetry')
        expect(manifest.i18n.es.name).toBe('Telemetría SimHub')
        for (const a of manifest.actions) {
            expect(typeof a.i18n.en.name).toBe('string')
            expect(typeof a.i18n.es.name).toBe('string')
        }
    })

    it('exposes one handler per action', () => {
        expect([...plugin.getActionHandlers().keys()].sort()).toEqual(['device-info', 'flag-lights', 'pit-limiter', 'simconnect-status', 'telemetry'])
    })
})

describe('SimhubTelemetryPlugin pure helpers', () => {
    it('simhubBaseUrl falls back to localhost:8888/api/telemetry', () => {
        expect(simhubBaseUrl('rig.lan', 9999, '/feed')).toBe('http://rig.lan:9999/feed')
        expect(simhubBaseUrl('', 0 as any, '')).toBe('http://localhost:8888/api/telemetry')
        expect(simhubBaseUrl('localhost', 8888, 'custom')).toBe('http://localhost:8888/custom')
    })

    it('simconnectSupport is Windows-only with an explicit reason', () => {
        expect(simconnectSupport('win32').supported).toBe(true)
        for (const platform of ['linux', 'darwin']) {
            const res = simconnectSupport(platform)
            expect(res.supported).toBe(false)
            expect(res.reason).toMatch(/only available on Windows/)
        }
    })

    it('normalizeFlag handles strings and iRacing bitmasks', () => {
        expect(normalizeFlag('Green')).toBe('green')
        expect(normalizeFlag('FULL COURSE YELLOW')).toBe('yellow')
        expect(normalizeFlag('checkered')).toBe('checkered')
        expect(normalizeFlag('')).toBe('none')
        expect(normalizeFlag(0)).toBe('none')
        expect(normalizeFlag(0x0008)).toBe('yellow')
        expect(normalizeFlag(0x0010)).toBe('red')
        expect(normalizeFlag(0x0001)).toBe('checkered')
        expect(normalizeFlag(null)).toBe('unknown')
    })

    it('fuelState buckets the fuel percent', () => {
        expect(fuelState(null)).toBe('unknown')
        expect(fuelState(50)).toBe('ok')
        expect(fuelState(15)).toBe('low')
        expect(fuelState(5)).toBe('critical')
    })

    it('telemetryState prioritizes pit limiter, then flags, then fuel', () => {
        expect(telemetryState({ pitLimiter: true, flag: 'green', fuelPercent: 60 })).toBe('pit')
        expect(telemetryState({ pitLimiter: false, flag: 'red', fuelPercent: 60 })).toBe('danger')
        expect(telemetryState({ pitLimiter: false, flag: 'yellow', fuelPercent: 60 })).toBe('caution')
        expect(telemetryState({ pitLimiter: false, flag: 'checkered', fuelPercent: 60 })).toBe('finished')
        expect(telemetryState({ pitLimiter: false, flag: 'green', fuelPercent: 5 })).toBe('low-fuel')
        expect(telemetryState({ pitLimiter: false, flag: 'green', fuelPercent: 60 })).toBe('green')
    })

    it('parseTelemetry normalizes SimHub, iRacing and nested shapes', () => {
        const t = parseTelemetry(SIMHUB_JSON)
        expect(t).toMatchObject({ speedKmh: 214.6, gear: '5', fuelPercent: 25, pitLimiter: false, flag: 'green', lap: 12, position: 3 })
        const iracing = parseTelemetry({ Speed: 80, Gear: -1, FuelLevel: 4, FuelCapacity: 40, SessionFlags: 0x0008 })
        expect(iracing.speedKmh).toBeCloseTo(288, 0)
        expect(iracing.gear).toBe('R')
        expect(iracing.fuelPercent).toBe(10)
        expect(iracing.flag).toBe('yellow')
        const nested = parseTelemetry({ data: { SpeedMph: 100, gear: 'N', PitLimiter: 'on' } })
        expect(nested.speedKmh).toBeCloseTo(160.934, 1)
        expect(nested.gear).toBe('N')
        expect(nested.pitLimiter).toBe(true)
        expect(parseTelemetry(null)).toMatchObject({ speedKmh: null, gear: null, pitLimiter: false, flag: 'none' })
    })
})

describe('SimhubTelemetryPlugin without a feed', () => {
    it('unreachable feed fails fast with a graceful hint', async () => {
        const port = await closedPort()
        const handler = plugin.getActionHandlers().get('telemetry')!
        await expect(handler({ host: '127.0.0.1', port, timeoutMs: 500 }, {})).rejects.toThrow(/not reachable|Is SimHub running/i)
    })

    it('HTTP errors and non-JSON payloads map to clear errors', async () => {
        stubFeed({}, 500)
        await expect(plugin.getActionHandlers().get('flag-lights')!({ url: 'http://feed.test/t' }, {})).rejects.toThrow(/HTTP 500/)
        globalThis.fetch = (async () => new Response('not-json', { status: 200 })) as typeof fetch
        await expect(plugin.getActionHandlers().get('telemetry')!({ url: 'http://feed.test/t' }, {})).rejects.toThrow(/JSON/)
    })

    it('device-info never throws on an unreachable feed (reports capabilities)', async () => {
        const port = await closedPort()
        const res = await plugin.getActionHandlers().get('device-info')!({ host: '127.0.0.1', port, timeoutMs: 500 }, {})
        expect(res.simhub.reachable).toBe(false)
        expect(typeof res.simhub.hint).toBe('string')
        expect(typeof res.simconnect.supported).toBe('boolean')
        expect(res.platform).toBe(process.platform)
        expect(res.sample).toBeNull()
    })

    it('simconnect-status is gated per OS and never crashes', async () => {
        const handler = plugin.getActionHandlers().get('simconnect-status')!
        if (process.platform === 'win32') {
            const res = await handler({}, {})
            expect(res.supported).toBe(true)
            expect(res.available).toBe(false)
            expect(typeof res.note).toBe('string')
        } else {
            await expect(handler({}, {})).rejects.toThrow(/only available on Windows/)
        }
    })
})

describe('SimhubTelemetryPlugin with a stubbed feed', () => {
    it('telemetry returns the widget snapshot', async () => {
        const seen = stubFeed()
        const res = await plugin.getActionHandlers().get('telemetry')!({ url: 'http://feed.test/api/telemetry' }, {})
        expect(seen[0].url).toBe('http://feed.test/api/telemetry')
        expect(res).toMatchObject({ action: 'telemetry', connected: true, speedKmh: 214.6, gear: '5', fuelPercent: 25, flag: 'green', state: 'green' })
    })

    it('flag-lights reports flag plus fuel bucket', async () => {
        stubFeed({ ...SIMHUB_JSON, Flag: 'Yellow', FuelRemaining: 2 })
        const res = await plugin.getActionHandlers().get('flag-lights')!({ url: 'http://feed.test/t' }, {})
        expect(res).toMatchObject({ flag: 'yellow', fuelState: 'critical', state: 'caution' })
    })

    it('pit-limiter reports on/off with a read-only note', async () => {
        stubFeed({ ...SIMHUB_JSON, PitLimiter: 1 })
        const on = await plugin.getActionHandlers().get('pit-limiter')!({ url: 'http://feed.test/t' }, {})
        expect(on).toMatchObject({ pitLimiter: true, state: 'on' })
        expect(on.note).toMatch(/read-only|ENGAGED/)
        stubFeed({ ...SIMHUB_JSON, PitLimiter: 0 })
        const off = await plugin.getActionHandlers().get('pit-limiter')!({ url: 'http://feed.test/t' }, {})
        expect(off).toMatchObject({ pitLimiter: false, state: 'off' })
    })

    it('device-info reports reachable feeds with a sample', async () => {
        stubFeed()
        const res = await plugin.getActionHandlers().get('device-info')!({ url: 'http://feed.test/t' }, {})
        expect(res.simhub.reachable).toBe(true)
        expect(res.sample).toMatchObject({ speedKmh: 214.6, gear: '5' })
    })
})
