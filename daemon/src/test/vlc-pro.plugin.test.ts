/**
 * vlc-pro.plugin.test.ts — tests for the native VLC Pro plugin.
 * No real VLC is needed: failure paths target a closed localhost port
 * with a short timeoutMs, and happy paths use a stubbed fetch.
 * Snapshot-to-assets uses a temp snapshot dir plus a temp data dir.
 */
import { describe, it, expect, afterEach, beforeAll } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createServer } from 'node:net'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-vlc-pro-test-'))
process.env.BUNDECK_DATA_DIR = TMP

import {
    VlcProPlugin,
    vlcBaseUrl,
    vlcAuthHeader,
    normalizeVlcVolume,
    parseVlcStatus,
} from '../plugins/vlc-pro.plugin'

const noopCtx = { log: (_l: string, _m: string, _meta?: any) => {} }
const plugin = new VlcProPlugin(noopCtx as any)

const realFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = realFetch
})

beforeAll(() => {
    process.env.BUNDECK_DATA_DIR = TMP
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

const STATUS_JSON = {
    state: 'playing',
    volume: 256,
    fullscreen: false,
    information: { category: { meta: { filename: 'movie.mkv' } } },
}

function stubStatus(status = STATUS_JSON, httpStatus = 200) {
    const seen: Array<{ url: string; init: any }> = []
    globalThis.fetch = (async (url: string, init: any) => {
        seen.push({ url, init })
        return new Response(JSON.stringify(status), { status: httpStatus })
    }) as typeof fetch
    return seen
}

describe('VlcProPlugin manifest', () => {
    it('exposes a valid manifest with the 6 actions', () => {
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('vlc-pro')
        expect(manifest.name).toBe('VLC Pro')
        expect(manifest.version).toBe('1.0.0')
        expect(manifest.author).toBe('BunDeck')
        expect(manifest.permissions).toContain('network')
        const ids = manifest.actions.map((a: any) => a.id).sort()
        expect(ids).toEqual(['fullscreen-toggle', 'next', 'play-pause', 'prev', 'snapshot', 'volume'])
        expect(manifest.actions).toHaveLength(6)
        for (const action of manifest.actions) {
            expect(action.schema?.type).toBe('object')
            expect(action.schema?.properties).toBeDefined()
            for (const [key, prop] of Object.entries<any>(action.schema.properties)) {
                expect(prop.title, `${action.id}.${key} needs a title`).toBeDefined()
                expect(prop.ui, `${action.id}.${key} needs a ui hint`).toBeDefined()
            }
        }
    })

    it('volume requires level, snapshot exposes snapshotDir', () => {
        const byId = Object.fromEntries(plugin.getManifest().actions.map((a: any) => [a.id, a]))
        expect(byId.volume.schema.required).toEqual(['level'])
        expect(byId.volume.schema.properties.level).toBeDefined()
        expect(byId.snapshot.schema.properties.snapshotDir).toBeDefined()
    })

    it('exposes one handler per action', () => {
        const handlers = plugin.getActionHandlers()
        expect([...handlers.keys()].sort()).toEqual(['fullscreen-toggle', 'next', 'play-pause', 'prev', 'snapshot', 'volume'])
    })
})

describe('VlcProPlugin pure helpers', () => {
    it('vlcBaseUrl falls back to localhost:8080', () => {
        expect(vlcBaseUrl('vlc.lan', 9999)).toBe('http://vlc.lan:9999')
        expect(vlcBaseUrl('', 0 as any)).toBe('http://localhost:8080')
    })

    it('vlcAuthHeader uses an empty user', () => {
        expect(vlcAuthHeader(undefined)).toEqual({})
        const header = vlcAuthHeader('secret')
        expect(header.Authorization).toBe(`Basic ${Buffer.from(':secret').toString('base64')}`)
    })

    it('normalizeVlcVolume accepts absolute, percent and relative values', () => {
        expect(normalizeVlcVolume('256')).toBe('256')
        expect(normalizeVlcVolume(0)).toBe('0')
        expect(normalizeVlcVolume('512')).toBe('512')
        expect(normalizeVlcVolume('50%')).toBe('50%')
        expect(normalizeVlcVolume('+10')).toBe('+10')
        expect(normalizeVlcVolume('-16')).toBe('-16')
        expect(() => normalizeVlcVolume('513')).toThrow(/0-512/)
        expect(() => normalizeVlcVolume('abc')).toThrow(/volume/i)
        expect(() => normalizeVlcVolume('500%')).toThrow(/percent/i)
        expect(() => normalizeVlcVolume(undefined)).toThrow(/volume/i)
    })

    it('parseVlcStatus summarizes status.json null-safely', () => {
        expect(parseVlcStatus(STATUS_JSON)).toMatchObject({ state: 'playing', volume: 256, fullscreen: false, title: 'movie.mkv' })
        expect(parseVlcStatus(null)).toMatchObject({ state: 'unknown', volume: null, fullscreen: false, title: null })
        expect(parseVlcStatus({ state: 'paused', fullscreen: 1 })).toMatchObject({ state: 'paused', fullscreen: true })
    })
})

describe('VlcProPlugin without VLC', () => {
    it('unreachable VLC fails fast with a graceful hint', async () => {
        const port = await closedPort()
        const handler = plugin.getActionHandlers().get('play-pause')!
        await expect(handler({ host: '127.0.0.1', port, timeoutMs: 500 }, {})).rejects.toThrow(/not reachable|web interface/i)
    })

    it('volume validates the level before touching the network', async () => {
        const handler = plugin.getActionHandlers().get('volume')!
        await expect(handler({ level: 'way-too-loud' }, {})).rejects.toThrow(/volume/i)
    })

    it('401 maps to a wrong-password hint without leaking it', async () => {
        stubStatus({}, 401)
        const logs: string[] = []
        const p = new VlcProPlugin({ log: (_l, m) => { logs.push(String(m)) } } as any)
        await expect(p.getActionHandlers().get('next')!({ password: 'wrong-pass' }, {})).rejects.toThrow(/password/i)
        expect(logs.join('\n')).not.toContain('wrong-pass')
    })
})

describe('VlcProPlugin with stubbed fetch', () => {
    it('play-pause toggles and returns the parsed status', async () => {
        const seen = stubStatus()
        const res = await plugin.getActionHandlers().get('play-pause')!({ host: 'vlc.lan', port: 8080 }, {})
        expect(seen[0].url).toContain('http://vlc.lan:8080/requests/status.json?command=pl_pause')
        expect(res).toMatchObject({ action: 'play-pause', command: 'pl_pause', state: 'playing', volume: 256, title: 'movie.mkv' })
    })

    it('next/prev/fullscreen-toggle hit their commands', async () => {
        const seen = stubStatus()
        const h = plugin.getActionHandlers()
        await h.get('next')!({}, {})
        await h.get('prev')!({}, {})
        await h.get('fullscreen-toggle')!({}, {})
        const urls = seen.map((s) => s.url)
        expect(urls.some((u) => u.includes('command=pl_next'))).toBe(true)
        expect(urls.some((u) => u.includes('command=pl_previous'))).toBe(true)
        expect(urls.some((u) => u.includes('command=fullscreen'))).toBe(true)
    })

    it('sends the auth header only when a password is set', async () => {
        const seen = stubStatus()
        await plugin.getActionHandlers().get('next')!({ password: 's3cret' }, {})
        expect(seen[0].init.headers.Authorization).toBe(`Basic ${Buffer.from(':s3cret').toString('base64')}`)
        seen.length = 0
        await plugin.getActionHandlers().get('next')!({}, {})
        expect(seen[0].init.headers.Authorization).toBeUndefined()
    })

    it('volume forwards the normalized level', async () => {
        const seen = stubStatus()
        const res = await plugin.getActionHandlers().get('volume')!({ level: '50%' }, {})
        expect(seen[0].url).toContain('command=volume&val=50%25')
        expect(res).toMatchObject({ action: 'volume', level: '50%', volume: 256 })
    })

    it('snapshot without a local dir returns sent + note', async () => {
        stubStatus()
        const res = await plugin.getActionHandlers().get('snapshot')!({ snapshotDir: '/definitely/not/here-vlc', timeoutMs: 2000 }, {})
        expect(res.sent).toBe(true)
        expect(typeof res.note).toBe('string')
    })

    it('snapshot copies the newest local capture into data/assets', async () => {
        stubStatus()
        const snapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-vlc-snaps-'))
        const fake = path.join(snapDir, 'vlcsnap-2026-12-13-12h00m00s-000.png')
        fs.writeFileSync(fake, 'fake-png-bytes')
        const res = await plugin.getActionHandlers().get('snapshot')!({ snapshotDir: snapDir }, {})
        expect(res.sent).toBe(true)
        expect(res.asset).toMatch(/^\/assets\/vlc-.*\.png$/)
        expect(fs.existsSync(res.file)).toBe(true)
        expect(fs.readFileSync(res.file, 'utf8')).toBe('fake-png-bytes')
    })

    it('snapshot ignores stale captures (remote VLC case)', async () => {
        stubStatus()
        const snapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-vlc-stale-'))
        const stale = path.join(snapDir, 'vlcsnap-2020-01-01-00h00m00s-000.png')
        fs.writeFileSync(stale, 'old-bytes')
        const hourAgo = Date.now() - 3600_000
        fs.utimesSync(stale, new Date(hourAgo), new Date(hourAgo))
        const res = await plugin.getActionHandlers().get('snapshot')!({ snapshotDir: snapDir }, {})
        expect(res.sent).toBe(true)
        expect(res.asset).toBeUndefined()
        expect(typeof res.note).toBe('string')
    })
})
