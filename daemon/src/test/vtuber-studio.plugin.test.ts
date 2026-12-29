/**
 * vtuber-studio.plugin.test.ts — tests for the native VTube Studio plugin.
 * No VTube Studio app is needed: failure paths target a closed localhost
 * port with a short timeoutMs, and happy paths use a fake WebSocket.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { createServer } from 'node:net'
import {
    VtuberStudioPlugin,
    vtuberUrl,
    buildVtuberRequest,
    normalizeTriState,
} from '../plugins/vtuber-studio.plugin'
import { validateManifest } from '../plugin-system/validator'

const noopCtx = { log: (_l: string, _m: string, _meta?: any) => {} }
const plugin = new VtuberStudioPlugin(noopCtx as any)

const realFetch = globalThis.fetch
const realWebSocket = (globalThis as any).WebSocket
afterEach(() => {
    globalThis.fetch = realFetch
    ;(globalThis as any).WebSocket = realWebSocket
    FakeWebSocket.instances.length = 0
    vtsResponders = {}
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

type VtsResponder = (msg: any) => any
let vtsResponders: Record<string, VtsResponder> = {}

class FakeWebSocket {
    static instances: FakeWebSocket[] = []
    url: string
    sent: any[] = []
    private listeners = new Map<string, Function[]>()
    constructor(url: string) {
        this.url = url
        FakeWebSocket.instances.push(this)
        queueMicrotask(() => this.emit('open', {}))
    }
    addEventListener(type: string, fn: Function) {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
    }
    removeEventListener(type: string, fn: Function) {
        const list = this.listeners.get(type) ?? []
        this.listeners.set(type, list.filter((f) => f !== fn))
    }
    send(raw: string) {
        const msg = JSON.parse(String(raw))
        this.sent.push(msg)
        const respond = vtsResponders[msg.messageType]
        queueMicrotask(() => {
            if (!respond) {
                this.emit('message', { data: JSON.stringify({ requestID: msg.requestID, messageType: `${msg.messageType}Response`, data: {} }) })
                return
            }
            try {
                const data = respond(msg)
                this.emit('message', { data: JSON.stringify({ requestID: msg.requestID, messageType: `${msg.messageType}Response`, data }) })
            } catch (error) {
                this.emit('message', {
                    data: JSON.stringify({
                        requestID: msg.requestID, messageType: 'APIError',
                        data: { errorID: 1, message: error instanceof Error ? error.message : String(error) },
                    }),
                })
            }
        })
    }
    close() {}
    private emit(type: string, event: any) {
        for (const fn of this.listeners.get(type) ?? []) {
            try { (fn as any)(event) } catch { /* listener errors are test noise */ }
        }
    }
}

function useFakeSocket(responders: Record<string, VtsResponder> = {}) {
    vtsResponders = responders
    ;(globalThis as any).WebSocket = FakeWebSocket
}

const AUTHENTICATED = {
    APIStateRequest: () => ({ active: true, vTubeStudioVersion: '1.29.0', currentSessionAuthenticated: true }),
}

describe('VtuberStudioPlugin manifest', () => {
    it('exposes a valid manifest with the 5 actions', () => {
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('vtuber-studio')
        expect(manifest.name).toBe('VTube Studio')
        expect(manifest.version).toBe('1.0.0')
        expect(manifest.author).toBe('BunDeck')
        expect(manifest.permissions).toContain('network')
        expect(manifest.widgets).toHaveLength(1)
        expect(manifest.widgets[0].sourceAction).toBe('status')
        const ids = manifest.actions.map((a: any) => a.id).sort()
        expect(ids).toEqual(['expression', 'hotkey', 'item', 'model', 'status'])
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
        expect(manifest.i18n.en.description).toMatch(/hotkeys/)
        expect(manifest.i18n.es.description).toMatch(/atajos/)
        for (const a of manifest.actions) {
            expect(typeof a.i18n.en.name).toBe('string')
            expect(typeof a.i18n.es.name).toBe('string')
        }
    })

    it('exposes one handler per action', () => {
        expect([...plugin.getActionHandlers().keys()].sort()).toEqual(['expression', 'hotkey', 'item', 'model', 'status'])
    })
})

describe('VtuberStudioPlugin pure helpers', () => {
    it('vtuberUrl falls back to ws://localhost:8001', () => {
        expect(vtuberUrl('rig.lan', 9999)).toBe('ws://rig.lan:9999')
        expect(vtuberUrl('', 0 as any)).toBe('ws://localhost:8001')
        expect(vtuberUrl('localhost', 8001, true)).toBe('wss://localhost:8001')
    })

    it('buildVtuberRequest wraps the VTube Studio envelope', () => {
        const req = buildVtuberRequest('APIStateRequest')
        expect(req).toMatchObject({ apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', messageType: 'APIStateRequest', data: {} })
        expect(typeof req.requestID).toBe('string')
        expect(buildVtuberRequest('X', { a: 1 }, 'fixed').requestID).toBe('fixed')
        expect(() => buildVtuberRequest('')).toThrow(/messageType/)
    })

    it('normalizeTriState accepts booleans and toggle-like omissions', () => {
        expect(normalizeTriState(true, 'visible')).toBe(true)
        expect(normalizeTriState(undefined, 'visible')).toBeUndefined()
        expect(normalizeTriState('', 'visible')).toBeUndefined()
        expect(normalizeTriState('toggle', 'visible')).toBeUndefined()
        expect(normalizeTriState('off', 'visible')).toBe(false)
        expect(() => normalizeTriState('maybe', 'visible')).toThrow(/visible/)
    })
})

describe('VtuberStudioPlugin without VTube Studio', () => {
    it('unreachable VTube Studio fails fast with a graceful hint', async () => {
        const port = await closedPort()
        const handler = plugin.getActionHandlers().get('status')!
        await expect(handler({ host: '127.0.0.1', port, timeoutMs: 800 }, {})).rejects.toThrow(/not connected|Start API/i)
    })

    it('parameter validation happens before any connection attempt', async () => {
        const handlers = plugin.getActionHandlers()
        await expect(handlers.get('hotkey')!({}, {})).rejects.toThrow(/hotkey/)
        await expect(handlers.get('model')!({}, {})).rejects.toThrow(/model/)
        await expect(handlers.get('expression')!({}, {})).rejects.toThrow(/expression/)
        await expect(handlers.get('item')!({}, {})).rejects.toThrow(/item/)
        await expect(handlers.get('expression')!({ expression: 'happy.exp3.json', active: 'maybe' }, {})).rejects.toThrow(/active/)
    })
})

describe('VtuberStudioPlugin with a fake API', () => {
    it('status returns the current model', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            CurrentModelRequest: () => ({ modelName: 'Ada', modelID: 'model-1' }),
        })
        const res = await plugin.getActionHandlers().get('status')!({ authToken: 'tok' }, {})
        expect(res).toMatchObject({ action: 'status', connected: true, authenticated: true, model: 'Ada', modelId: 'model-1', state: 'online' })
        expect(FakeWebSocket.instances[0].url).toBe('ws://localhost:8001')
    })

    it('issues an auth token on first run when VTube Studio has not approved yet', async () => {
        useFakeSocket({
            APIStateRequest: () => ({ active: true, currentSessionAuthenticated: false }),
            AuthenticationTokenRequest: () => ({ authenticationToken: 'fresh-token' }),
        })
        const res = await plugin.getActionHandlers().get('status')!({}, {})
        expect(res).toMatchObject({ action: 'auth-token', token: 'fresh-token', needsApproval: true })
        expect(res.note).toMatch(/Approve/)
    })

    it('hotkey resolves names and triggers by ID', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            HotkeysInCurrentModelRequest: () => ({ availableHotkeys: [{ name: 'Wave', hotkeyID: 'hk-1' }] }),
            HotkeyTriggerRequest: (msg) => {
                expect(msg.data.hotkeyID).toBe('hk-1')
                return { hotkeyID: 'hk-1' }
            },
        })
        const byName = await plugin.getActionHandlers().get('hotkey')!({ authToken: 'tok', hotkey: 'wave' }, {})
        expect(byName).toMatchObject({ action: 'hotkey', triggered: true, hotkeyID: 'hk-1' })
        const byId = await plugin.getActionHandlers().get('hotkey')!({ authToken: 'tok', hotkey: 'hk-1' }, {})
        expect(byId.triggered).toBe(true)
    })

    it('hotkey lists the available names when missing', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            HotkeysInCurrentModelRequest: () => ({ availableHotkeys: [{ name: 'Wave', hotkeyID: 'hk-1' }] }),
        })
        await expect(plugin.getActionHandlers().get('hotkey')!({ authToken: 'tok', hotkey: 'nope' }, {})).rejects.toThrow(/not found.*Wave/)
    })

    it('VTube Studio API errors surface gracefully', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            HotkeysInCurrentModelRequest: () => ({ availableHotkeys: [{ name: 'Wave', hotkeyID: 'hk-1' }] }),
            HotkeyTriggerRequest: () => { throw new Error('Hotkey execution failed: cooldown') },
        })
        await expect(plugin.getActionHandlers().get('hotkey')!({ authToken: 'tok', hotkey: 'Wave' }, {})).rejects.toThrow(/rejected.*cooldown/)
    })

    it('model loads the resolved model ID', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            AvailableModelsRequest: () => ({ availableModels: [{ modelName: 'Ada', modelID: 'model-1' }] }),
            ModelLoadRequest: (msg) => {
                expect(msg.data.modelID).toBe('model-1')
                return { modelID: 'model-1' }
            },
        })
        const res = await plugin.getActionHandlers().get('model')!({ authToken: 'tok', model: 'ada' }, {})
        expect(res).toMatchObject({ action: 'model', loaded: true, modelID: 'model-1' })
    })

    it('expression toggles from the current state when active is omitted', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            ExpressionStateRequest: () => ({ active: true }),
            ExpressionActivationRequest: (msg) => {
                expect(msg.data).toMatchObject({ expressionFile: 'happy.exp3.json', active: false })
                return { expressionFile: 'happy.exp3.json' }
            },
        })
        const res = await plugin.getActionHandlers().get('expression')!({ authToken: 'tok', expression: 'happy.exp3.json' }, {})
        expect(res).toMatchObject({ action: 'expression', applied: true, active: false })
    })

    it('expression honors an explicit active flag', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            ExpressionActivationRequest: (msg) => {
                expect(msg.data.active).toBe(true)
                return {}
            },
        })
        const res = await plugin.getActionHandlers().get('expression')!({ authToken: 'tok', expression: 'happy.exp3.json', active: true }, {})
        expect(res.active).toBe(true)
    })

    it('item loads when missing and unloads when present', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            ItemListRequest: () => ({ sceneItemInstances: [] }),
            ItemLoadRequest: (msg) => {
                expect(msg.data.fileName).toBe('hat.png')
                return { instanceID: 'inst-9' }
            },
        })
        const loaded = await plugin.getActionHandlers().get('item')!({ authToken: 'tok', item: 'hat.png' }, {})
        expect(loaded).toMatchObject({ action: 'item', applied: true, visible: true, instanceID: 'inst-9' })

        useFakeSocket({
            ...AUTHENTICATED,
            ItemListRequest: () => ({ sceneItemInstances: [{ fileName: 'hat.png', itemInstanceID: 'inst-9' }] }),
            ItemUnloadRequest: (msg) => {
                expect(msg.data.itemInstanceID).toBe('inst-9')
                return {}
            },
        })
        const hidden = await plugin.getActionHandlers().get('item')!({ authToken: 'tok', item: 'hat.png', visible: false }, {})
        expect(hidden).toMatchObject({ visible: false, instanceID: 'inst-9' })
    })

    it('item refuses to hide what is not in the scene', async () => {
        useFakeSocket({
            ...AUTHENTICATED,
            ItemListRequest: () => ({ sceneItemInstances: [] }),
        })
        await expect(plugin.getActionHandlers().get('item')!({ authToken: 'tok', item: 'ghost.png', visible: false }, {})).rejects.toThrow(/not loaded/)
    })
})
