import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'bun:test'
import { join } from 'path'
import { tmpdir } from 'os'
import { initDatabase } from '../db'
import { resetVariableStore, getVariableStore } from '../variables/store'
import {
    HttpPlugin,
    resolvePath,
    coerceType,
    isValidMappingVarName,
    normalizeMappings,
    normalizeStringMap,
    buildUrlWithQuery,
    sanitizeHeadersForLog,
    parseJsonSafe,
    extractMappedValues,
    suggestVarName,
    inferMappingType,
} from '../plugins/http.plugin'

function makePlugin() {
    const logs: Array<{ level: string; message: string; meta?: any }> = []
    const plugin = new HttpPlugin({
        log: (level: string, message: string, meta?: any) => {
            logs.push({ level, message, meta })
        }
    })
    return { plugin, logs }
}

const realFetch = globalThis.fetch

function stubFetch(handler: (seen: { url: string; method: string; headers: any; body: any }) => Response | Promise<Response>) {
    const seen: Array<{ url: string; method: string; headers: any; body: any }> = []
    globalThis.fetch = (async (url: any, init: any = {}) => {
        const s = { url: String(url), method: init?.method ?? 'GET', headers: init?.headers ?? {}, body: init?.body }
        seen.push(s)
        return handler(s)
    }) as typeof fetch
    return seen
}

afterEach(() => {
    globalThis.fetch = realFetch
})

beforeAll(async () => {
    try {
        process.env.BUNDECK_DATA_DIR = join(tmpdir(), `bundeck-test-http-poll-${process.pid}`)
        await initDatabase()
    } catch { /* full suite: shared mock governs */ }
})

beforeEach(() => {
    resetVariableStore()
})

/** LevelCast-style example payload from the feature description. */
const LEVELCAST_PAYLOAD = {
    data: [
        {
            sensor: 'living-room',
            readings: [
                { glucose: 123, trend: 'up', ok: true },
                { glucose: 118, trend: 'flat', ok: true },
            ],
        }
    ],
    updatedAt: '2026-12-01T10:00:00Z',
}

describe('http.api-poll pure helpers', () => {
    it('resolvePath reads dot+bracket paths null-safe', () => {
        expect(resolvePath(LEVELCAST_PAYLOAD, 'data[0].readings[0].glucose')).toBe(123)
        expect(resolvePath(LEVELCAST_PAYLOAD, 'data[0].readings[1].trend')).toBe('flat')
        expect(resolvePath(LEVELCAST_PAYLOAD, 'data[0].sensor')).toBe('living-room')
        expect(resolvePath(LEVELCAST_PAYLOAD, 'updatedAt')).toBe('2026-12-01T10:00:00Z')
        expect(resolvePath(LEVELCAST_PAYLOAD, 'data[5].readings[0].glucose')).toBeUndefined()
        expect(resolvePath(LEVELCAST_PAYLOAD, 'data[0].readings[0].missing')).toBeUndefined()
        expect(resolvePath(null, 'data[0]')).toBeUndefined()
        expect(resolvePath(LEVELCAST_PAYLOAD, '')).toBeUndefined()
    })

    it('resolvePath decodes single-quoted escapes', () => {
        expect(resolvePath({ "a'b": 1 }, `['a\\'b']`)).toBe(1)
        expect(resolvePath({ a: { 'b"c': 2 } }, `a["b\\"c"]`)).toBe(2)
    })

    it('isValidMappingVarName uses the shared store rules', () => {
        expect(isValidMappingVarName('glucose')).toBe(true)
        expect(isValidMappingVarName('glucose_2')).toBe(true)
        expect(isValidMappingVarName('and')).toBe(false)
        expect(isValidMappingVarName('true')).toBe(false)
        expect(isValidMappingVarName('__proto__')).toBe(false)
        expect(isValidMappingVarName('constructor')).toBe(false)
        expect(isValidMappingVarName('has-dash')).toBe(false)
        expect(isValidMappingVarName('')).toBe(false)
        expect(isValidMappingVarName('9lives')).toBe(false)
    })

    it('coerceType converts to bool/numeric/txt', () => {
        expect(coerceType(123, 'numeric')).toBe(123)
        expect(coerceType('123', 'numeric')).toBe(123)
        expect(coerceType('nope', 'numeric')).toBe(0)
        expect(coerceType(true, 'bool')).toBe(true)
        expect(coerceType('ON', 'bool')).toBe(true)
        expect(coerceType('off', 'bool')).toBe(false)
        expect(coerceType(0, 'bool')).toBe(false)
        expect(coerceType(2, 'bool')).toBe(true)
        expect(coerceType(123, 'txt')).toBe('123')
        expect(coerceType(null, 'txt')).toBe('')
        expect(coerceType({ a: 1 }, 'txt')).toBe('{"a":1}')
    })

    it('extractMappedValues maps the LevelCast example payload', () => {
        const mappings = normalizeMappings([
            { path: 'data[0].readings[0].glucose', varName: 'glucose', type: 'numeric' },
            { path: 'data[0].readings[0].trend', varName: 'glucoseTrend', type: 'txt' },
            { path: 'data[0].readings[0].ok', varName: 'sensorOk', type: 'bool' },
        ])
        expect(extractMappedValues(LEVELCAST_PAYLOAD, mappings)).toEqual({
            glucose: 123,
            glucoseTrend: 'up',
            sensorOk: true,
        })
    })

    it('extractMappedValues skips absent paths (last value kept)', () => {
        const mappings = normalizeMappings([
            { path: 'v', varName: 'v', type: 'numeric' },
            { path: 'missing.deep', varName: 'gone', type: 'txt' },
        ])
        // No 'missing' key: only the present mapping is returned, so the
        // handler never resets 'gone' to the type default.
        expect(extractMappedValues({ v: 7 }, mappings)).toEqual({ v: 7 })
        // An explicit JSON null IS published (coerced to the declared type).
        expect(extractMappedValues({ v: null }, [{ path: 'v', varName: 'v', type: 'txt' }])).toEqual({ v: '' })
    })

    it('normalizeMappings skips invalid entries and accepts JSON strings', () => {
        expect(normalizeMappings([
            { path: 'a', varName: 'good', type: 'numeric' },
            { path: '', varName: 'bad', type: 'txt' },
            { path: 'a', varName: 'has-dash', type: 'txt' },
            { path: 'a', varName: 'and', type: 'txt' },
            { path: 'a', varName: '__proto__', type: 'txt' },
            null,
        ])).toEqual([{ path: 'a', varName: 'good', type: 'numeric' }])
        expect(normalizeMappings('[{"path":"a","varName":"x","type":"bool"}]')).toEqual([
            { path: 'a', varName: 'x', type: 'bool' },
        ])
        expect(normalizeMappings('not json')).toEqual([])
    })

    it('normalizeStringMap keeps __proto__ as an own key', () => {
        const map = normalizeStringMap(JSON.parse('{"__proto__":"x","a":"b"}'))
        expect(Object.prototype.hasOwnProperty.call(map, '__proto__')).toBe(true)
        // Note: a plain '{"__proto__":"x"}' literal would set the prototype
        // instead, so compare through JSON (own data properties on both sides).
        expect(JSON.parse(JSON.stringify(map))).toEqual(JSON.parse('{"__proto__":"x","a":"b"}'))
    })

    it('normalizeStringMap / buildUrlWithQuery handle objects and JSON strings', () => {
        expect(normalizeStringMap({ a: 1, b: 'x' })).toEqual({ a: '1', b: 'x' })
        expect(normalizeStringMap('{"q":"bun"}')).toEqual({ q: 'bun' })
        expect(buildUrlWithQuery('https://api.example.com/s', { q: 'bun', n: 2 })).toBe(
            'https://api.example.com/s?q=bun&n=2',
        )
    })

    it('sanitizeHeadersForLog never exposes Authorization values', () => {
        expect(sanitizeHeadersForLog({ Authorization: 'Bearer secret', 'X-A': 'b' })).toEqual({
            Authorization: '[redacted]',
            'X-A': 'b',
        })
        expect(sanitizeHeadersForLog({ authorization: 'x' })).toEqual({ authorization: '[redacted]' })
    })

    it('sanitizeHeadersForLog redacts x-api-key headers (Levelcast-style keys)', () => {
        expect(sanitizeHeadersForLog({ 'X-API-KEY': 'fake-test-key', 'X-A': 'b' })).toEqual({
            'X-API-KEY': '[redacted]',
            'X-A': 'b',
        })
        expect(sanitizeHeadersForLog({ 'x-api-key': 'fake', apikey: 'fake2' })).toEqual({
            'x-api-key': '[redacted]',
            apikey: '[redacted]',
        })
    })

    it('parseJsonSafe / suggestVarName / inferMappingType', () => {
        expect(parseJsonSafe('{"a":1}').data).toEqual({ a: 1 })
        expect(parseJsonSafe('nope').ok).toBe(false)
        expect(suggestVarName('data[0].readings[0].glucose')).toBe('glucose')
        expect(suggestVarName('[0]')).toBe('apiValue')
        expect(suggestVarName('and')).toBe('v_and')
        expect(inferMappingType(true)).toBe('bool')
        expect(inferMappingType(1.5)).toBe('numeric')
        expect(inferMappingType('x')).toBe('txt')
    })
})

describe('http.api-poll manifest', () => {
    it('declares a dynamic control action with interval and mappings', () => {
        const { plugin } = makePlugin()
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('http')
        const poll = manifest.actions.find((a: any) => a.id === 'api-poll')
        expect(poll).toBeDefined()
        expect(poll.dynamic).toBe(true)
        expect(poll.surface).toBe('control')
        expect(poll.pollMs).toBe(60000)
        expect(poll.schema.required).toEqual(['url'])
        for (const key of ['url', 'method', 'headers', 'queryParams', 'body', 'timeoutMs', 'intervalMs', 'mappings']) {
            expect(poll.schema.properties[key]).toBeDefined()
        }
        // The per-request timeout stays within the runner default deadline.
        expect(poll.schema.properties.timeoutMs.minimum).toBe(500)
        expect(poll.schema.properties.timeoutMs.maximum).toBe(30000)
        expect(poll.schema.properties.intervalMs.minimum).toBe(5000)
        expect(poll.schema.properties.intervalMs.maximum).toBe(600000)
        expect(plugin.getActionHandlers().has('api-poll')).toBe(true)
        expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest)
    })

    it('http.http unhides headers/body and gains a query builder', () => {
        const { plugin } = makePlugin()
        const oneShot = plugin.getManifest().actions.find((a: any) => a.id === 'http')
        expect(oneShot.schema.properties.headers.ui.component).not.toBe('hidden')
        expect(oneShot.schema.properties.body.ui.component).not.toBe('hidden')
        expect(oneShot.schema.properties.queryParams).toBeDefined()
    })

    it('http.http declares the same mappings field as api-poll (press-time fetch to variables)', () => {
        const { plugin } = makePlugin()
        const oneShot = plugin.getManifest().actions.find((a: any) => a.id === 'http')
        expect(oneShot.schema.properties.mappings).toBeDefined()
        expect(oneShot.schema.properties.mappings.type).toBe('array')
        expect(oneShot.schema.properties.mappings.ui.component).toBe('textarea')
        expect(oneShot.schema.required).toEqual(['url'])
    })
})

describe('http.api-poll handler', () => {
    it('polls JSON, coerces mappings and publishes global variables', async () => {
        const { plugin, logs } = makePlugin()
        const seen = stubFetch(() => new Response(JSON.stringify(LEVELCAST_PAYLOAD), { status: 200 }))
        const res = await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/levelcast',
            mappings: [
                { path: 'data[0].readings[0].glucose', varName: 'glucose', type: 'numeric' },
                { path: 'data[0].readings[0].trend', varName: 'glucoseTrend', type: 'txt' },
            ],
        }, {})
        expect(seen[0].method).toBe('GET')
        expect(res.status).toBe(200)
        expect(res.ok).toBe(true)
        expect(res.httpOk).toBe(true)
        expect(res.values).toEqual({ glucose: 123, glucoseTrend: 'up' })
        expect(typeof res.preview).toBe('string')
        expect(res.preview).toContain('glucose')
        expect(getVariableStore().get('glucose')?.value).toBe(123)
        expect(getVariableStore().get('glucoseTrend')?.value).toBe('up')
        // Authorization values are never logged.
        expect(JSON.stringify(logs)).not.toContain('Bearer')
    })

    it('sends headers/query/body with variable interpolation and redacts auth in logs', async () => {
        const { plugin, logs } = makePlugin()
        const store = getVariableStore()
        await store.set('token', 'secret-1', { type: 'text' })
        const seen = stubFetch(() => new Response(JSON.stringify({ v: 1 }), { status: 200 }))
        await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/s',
            method: 'POST',
            headers: { Authorization: 'Bearer {{token}}' },
            queryParams: { q: 'a' },
            body: { v: 1 },
            mappings: [{ path: 'v', varName: 'v1', type: 'numeric' }],
        }, {})
        expect(seen[0].url).toContain('q=a')
        expect(seen[0].headers.Authorization).toBe('Bearer secret-1')
        expect(JSON.parse(seen[0].body)).toEqual({ v: 1 })
        expect(JSON.stringify(logs)).not.toContain('secret-1')
        expect(store.get('v1')?.value).toBe(1)
    })

    it('interpolates variables nested inside JSON bodies', async () => {
        const { plugin } = makePlugin()
        const store = getVariableStore()
        await store.set('token', 'abc', { type: 'text' })
        const seen = stubFetch(() => new Response(JSON.stringify({ ok: true }), { status: 200 }))
        await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/s',
            method: 'POST',
            body: { nested: { token: '{{token}}', n: 2 }, list: ['{{token}}'] },
            mappings: [],
        }, {})
        expect(JSON.parse(seen[0].body)).toEqual({ nested: { token: 'abc', n: 2 }, list: ['abc'] })
    })

    it('reports the stored value when the mapping type conflicts', async () => {
        const { plugin } = makePlugin()
        const store = getVariableStore()
        await store.set('v', 0, { type: 'numeric' })
        stubFetch(() => new Response(JSON.stringify({ v: 'up' }), { status: 200 }))
        const res = await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/s',
            mappings: [{ path: 'v', varName: 'v', type: 'txt' }],
        }, {})
        // The store keeps its numeric type: values reflects what was published.
        expect(store.get('v')?.value).toBe(0)
        expect(res.values).toEqual({ v: 0 })
    })

    it('warns about dropped mappings', async () => {
        const { plugin, logs } = makePlugin()
        stubFetch(() => new Response(JSON.stringify({ v: 1 }), { status: 200 }))
        await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/s',
            mappings: [
                { path: 'v', varName: 'v', type: 'numeric' },
                { path: '', varName: 'bad', type: 'txt' },
                { path: 'v', varName: 'and', type: 'txt' },
            ],
        }, {})
        expect(logs.some((l) => l.level === 'warn' && /mapping.*ignored/i.test(l.message))).toBe(true)
        expect(getVariableStore().get('v')?.value).toBe(1)
    })

    it('rejects non-http(s) URLs', async () => {
        const { plugin } = makePlugin()
        stubFetch(() => new Response('{}'))
        await expect(plugin.getActionHandlers().get('api-poll')!({ url: 'ftp://x/y' }, {})).rejects.toThrow(/http\/https/i)
    })

    it('keeps last values on transport errors (httpOk:false, no throw)', async () => {
        const { plugin } = makePlugin()
        stubFetch(() => { throw new Error('dns fail') })
        const store = getVariableStore()
        await store.set('keepMe', 7, { type: 'numeric' })
        const res = await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/s',
            mappings: [{ path: 'v', varName: 'keepMe', type: 'numeric' }],
        }, {})
        expect(res.httpOk).toBe(false)
        expect(res.ok).toBe(false)
        expect(store.get('keepMe')?.value).toBe(7)
    })

    it('keeps last values on HTTP errors and non-JSON bodies', async () => {
        const { plugin } = makePlugin()
        const store = getVariableStore()
        await store.set('keep2', 9, { type: 'numeric' })
        stubFetch(() => new Response('nope', { status: 500 }))
        const r1 = await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/s',
            mappings: [{ path: 'v', varName: 'keep2', type: 'numeric' }],
        }, {})
        expect(r1.httpOk).toBe(false)
        expect(store.get('keep2')?.value).toBe(9)
        stubFetch(() => new Response('<html>hi</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
        const r2 = await plugin.getActionHandlers().get('api-poll')!({
            url: 'https://api.example.com/s',
            mappings: [{ path: 'v', varName: 'keep2', type: 'numeric' }],
        }, {})
        expect(r2.httpOk).toBe(false)
        expect(store.get('keep2')?.value).toBe(9)
    })
})

describe('http.http response mappings (press)', () => {
    // Owner-shaped payload: data[0].readings[0].glucose (numeric). The
    // units field is an invented stand-in to prove a second mapping
    // (e.g. glucose_units) publishes and renders the same way.
    const LEVELCAST_WITH_UNITS = {
        data: [{ readings: [{ glucose: 65, units: 'mg/dL' }] }],
    }
    const GLUCOSE_MAPPINGS = [
        { path: 'data[0].readings[0].glucose', varName: 'glucose', type: 'numeric' },
        { path: 'data[0].readings[0].units', varName: 'glucose_units', type: 'txt' },
    ]

    it('publishes mapped variables on press so {{var}} titles/looks follow', async () => {
        const { plugin, logs } = makePlugin()
        const seen = stubFetch(() => new Response(JSON.stringify(LEVELCAST_WITH_UNITS), { status: 200 }))
        const res = await plugin.getActionHandlers().get('http')!({
            url: 'https://api.example.com/levelcast',
            method: 'GET',
            headers: { 'X-API-KEY': 'fake-test-key' },
            mappings: GLUCOSE_MAPPINGS,
        }, {})
        expect(seen[0].headers['X-API-KEY']).toBe('fake-test-key')
        expect(res.status).toBe(200)
        expect(res.body).toContain('glucose')
        expect(res.values).toEqual({ glucose: 65, glucose_units: 'mg/dL' })
        expect(getVariableStore().get('glucose')?.value).toBe(65)
        expect(getVariableStore().get('glucose_units')?.value).toBe('mg/dL')
        // The api key header value is never logged.
        expect(JSON.stringify(logs)).not.toContain('fake-test-key')
    })

    it('without mappings keeps the legacy result shape (no values key)', async () => {
        const { plugin } = makePlugin()
        stubFetch(() => new Response(' mercury ', { status: 200 }))
        const res = await plugin.getActionHandlers().get('http')!({ url: 'https://api.example.com/x' }, {})
        expect(res.status).toBe(200)
        expect(res.body).toBe(' mercury ')
        expect(res.values).toBeUndefined()
    })

    it('keeps last values on HTTP errors, non-JSON bodies and network failures', async () => {
        const { plugin } = makePlugin()
        const store = getVariableStore()
        await store.set('glucose', 123, { type: 'numeric' })

        stubFetch(() => new Response('boom', { status: 500 }))
        const r1 = await plugin.getActionHandlers().get('http')!({
            url: 'https://api.example.com/levelcast', mappings: GLUCOSE_MAPPINGS,
        }, {})
        expect(r1.status).toBe(500)
        expect(r1.values).toEqual({})
        expect(store.get('glucose')?.value).toBe(123)

        stubFetch(() => new Response('<html>hi</html>', { status: 200 }))
        const r2 = await plugin.getActionHandlers().get('http')!({
            url: 'https://api.example.com/levelcast', mappings: GLUCOSE_MAPPINGS,
        }, {})
        expect(r2.values).toEqual({})
        expect(store.get('glucose')?.value).toBe(123)

        stubFetch(() => { throw new Error('dns fail') })
        await expect(plugin.getActionHandlers().get('http')!({
            url: 'https://api.example.com/levelcast', mappings: GLUCOSE_MAPPINGS,
        }, {})).rejects.toThrow(/dns fail/)
        expect(store.get('glucose')?.value).toBe(123)
    })

    it('skips absent paths (last value kept) and warns about dropped mappings', async () => {
        const { plugin, logs } = makePlugin()
        const store = getVariableStore()
        await store.set('glucose_units', 'mg/dL', { type: 'text' })
        stubFetch(() => new Response(JSON.stringify({ data: [{ readings: [{ glucose: 71 }] }] }), { status: 200 }))
        const res = await plugin.getActionHandlers().get('http')!({
            url: 'https://api.example.com/levelcast',
            mappings: [
                ...GLUCOSE_MAPPINGS,
                { path: 'data[0].readings[0].glucose', varName: 'and', type: 'numeric' },
            ],
        }, {})
        expect(res.values).toEqual({ glucose: 71 })
        expect(store.get('glucose_units')?.value).toBe('mg/dL')
        expect(logs.some((l) => l.level === 'warn' && /mapping.*ignored/i.test(l.message))).toBe(true)
    })
})
