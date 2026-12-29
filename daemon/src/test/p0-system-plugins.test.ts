/**
 * p0-system-plugins.test.ts — P0 system batch: system-power, display, net, push-to-talk.
 * Manifiestos, validación, lógica pura y cableado con ActionRunner.
 * Sin sistema real: `run`/`sendPacket`/executor/hotkeys se inyectan como stubs.
 */
import { describe, test, expect, beforeAll } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-p0sys-test-'))
process.env.BUNDECK_DATA_DIR = TMP
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true })

import { initDatabase } from '../db'
import { ActionRunner } from '../action-runner'
import { getNativeManifests } from '../plugins/index'
import { SystemPowerPlugin } from '../plugins/system-power.plugin'
import { DisplayPlugin } from '../plugins/display.plugin'
import { NetPlugin } from '../plugins/net.plugin'
import { PushToTalkPlugin, PTT_PRESETS } from '../plugins/push-to-talk.plugin'

function memContext() {
    const store = new Map<string, string>()
    const logs: Array<{ level: string; message: string }> = []
    return {
        store,
        logs,
        log: (level: string, message: string) => { logs.push({ level, message }) },
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v) },
        deleteSetting: (k: string) => { store.delete(k) },
    }
}

/** run stub: responde ok con stdout configurable. */
function stubRun(plugin: any, stdout = '', exitCode = 0) {
    const calls: string[][] = []
    plugin.run = async (cmd: string[]) => { calls.push(cmd); return { stdout, stderr: '', exitCode } }
    return calls
}

beforeAll(async () => {
    process.env.BUNDECK_DATA_DIR = TMP
    await initDatabase()
})

// ---------- manifiestos ----------

describe('manifiestos P0', () => {
    test('los 4 plugins exponen id + acciones + handlers coherentes', () => {
        const instances = [
            new SystemPowerPlugin(memContext()),
            new DisplayPlugin(memContext()),
            new NetPlugin(memContext()),
            new PushToTalkPlugin(memContext()),
        ]
        const expected: Record<string, string[]> = {
            'system-power': ['power'],
            'display': ['brightness', 'get-brightness', 'night-light', 'screens-off', 'display-switch', 'input-source'],
            'net': ['wifi', 'bluetooth', 'vpn', 'vpn-list', 'wake', 'ping', 'speedtest'],
            'push-to-talk': ['mute', 'talk'],
        }
        for (const plugin of instances) {
            const manifest = plugin.getManifest()
            expect(expected[manifest.id]).toBeDefined()
            const ids = manifest.actions.map((a: any) => a.id)
            expect(ids.sort()).toEqual(expected[manifest.id].sort())
            const handlers = plugin.getActionHandlers()
            for (const id of ids) expect(handlers.has(id)).toBe(true)
            expect(manifest.permissions.length).toBeGreaterThan(0)
        }
    })

    test('getNativeManifests incluye los 4 nuevos', () => {
        const ids = getNativeManifests().map((m: any) => m.id)
        for (const id of ['system-power', 'display', 'net', 'push-to-talk']) {
            expect(ids).toContain(id)
        }
    })

    test('presets PTT por defecto', () => {
        expect(PTT_PRESETS.zoom).toBe('Alt+A')
        expect(PTT_PRESETS.teams).toBe('Ctrl+Shift+M')
        expect(PTT_PRESETS.meet).toBe('Ctrl+D')
        expect(PTT_PRESETS.discord).toBe('Ctrl+Shift+M')
    })
})

// ---------- ActionRunner ----------

describe('cableado con ActionRunner', () => {
    test('registra las 14 acciones nuevas', () => {
        const runner = new ActionRunner({} as any)
        try {
            for (const type of [
                'system-power.power',
                'display.brightness', 'display.get-brightness', 'display.night-light', 'display.screens-off', 'display.display-switch', 'display.input-source',
                'net.wifi', 'net.bluetooth', 'net.vpn', 'net.vpn-list', 'net.wake', 'net.ping', 'net.speedtest',
                'push-to-talk.mute', 'push-to-talk.talk',
            ]) {
                expect((runner as any).actionHandlers.has(type)).toBe(true)
            }
        } finally {
            runner.dispose()
        }
    })
})

// ---------- system-power ----------

describe('system-power', () => {
    test('valida acción, retardo y forzado', async () => {
        const plugin = new SystemPowerPlugin(memContext())
        stubRun(plugin as any)
        const h = plugin.getActionHandlers()
        await expect(h.get('power')!({ action: 'volar' }, {})).rejects.toThrow(/no válida/i)
        await expect(h.get('power')!({}, {})).rejects.toThrow(/no válida/i)
        await expect(h.get('power')!({ action: 'shutdown', delaySeconds: 999 }, {})).rejects.toThrow(/0 y 600/)
        await expect(h.get('power')!({ action: 'lock', delaySeconds: 10 }, {})).rejects.toThrow(/retardo/i)
        await expect(h.get('power')!({ action: 'logout', force: 'si' }, {})).rejects.toThrow(/booleano/)
    })

    test('ejecuta sin tocar el sistema (stub)', async () => {
        const plugin = new SystemPowerPlugin(memContext())
        const calls = stubRun(plugin as any)
        const h = plugin.getActionHandlers()
        const out = await h.get('power')!({ action: 'lock' }, {})
        expect(out).toMatchObject({ action: 'lock', applied: true })
        expect(calls.length).toBe(1)
    })
})

// ---------- display ----------

describe('display', () => {
    test('valida level, mode y source', async () => {
        const h = new DisplayPlugin(memContext()).getActionHandlers()
        await expect(h.get('brightness')!({}, {})).rejects.toThrow(/0 y 100/)
        await expect(h.get('brightness')!({ level: 150 }, {})).rejects.toThrow(/0 y 100/)
        await expect(h.get('night-light')!({ mode: 'raro' }, {})).rejects.toThrow(/on, off o toggle/)
        await expect(h.get('display-switch')!({ mode: 'raro' }, {})).rejects.toThrow(/no válido/i)
        await expect(h.get('display-switch')!({}, {})).rejects.toThrow(/no válido/i)
        await expect(h.get('input-source')!({ source: 'vga' }, {})).rejects.toThrow(/no válida/i)
        await expect(h.get('input-source')!({}, {})).rejects.toThrow(/no válida/i)
    })

    test('screens-off ejecuta (stub)', async () => {
        const plugin = new DisplayPlugin(memContext())
        const calls = stubRun(plugin as any)
        const out = await plugin.getActionHandlers().get('screens-off')!({}, {})
        expect(out.applied).toBe(true)
        expect(calls.length).toBe(1)
    })

    test('display-switch fuera de Windows avisa', async () => {
        if (process.platform === 'win32') return
        const h = new DisplayPlugin(memContext()).getActionHandlers()
        await expect(h.get('display-switch')!({ mode: 'extend' }, {})).rejects.toThrow(/Windows/)
    })

    test('input-source usa códigos DDC (stub)', async () => {
        const plugin = new DisplayPlugin(memContext())
        const calls = stubRun(plugin as any)
        if (process.platform !== 'win32' && process.platform !== 'linux') return
        const out = await plugin.getActionHandlers().get('input-source')!({ source: 'hdmi1' }, {})
        expect(out).toMatchObject({ source: 'hdmi1', code: 17, applied: true })
        expect(calls[0].join(' ')).toContain('60')
    })
})

// ---------- net ----------

describe('net', () => {
    test('wifi valida estado; vpn exige nombre', async () => {
        const h = new NetPlugin(memContext()).getActionHandlers()
        await expect(h.get('wifi')!({ state: 'raro' }, {})).rejects.toThrow(/no válido/i)
        await expect(h.get('vpn')!({ state: 'connect' }, {})).rejects.toThrow(/name/)
        await expect(h.get('vpn')!({}, {})).rejects.toThrow(/name/)
    })

    test('parseMac acepta formatos y rechaza basura', () => {
        const p = new NetPlugin(memContext())
        expect(p.parseMac('AA:BB:CC:DD:EE:FF')).toHaveLength(6)
        expect(p.parseMac('aa-bb-cc-dd-ee-ff')[0]).toBe(0xaa)
        expect(p.parseMac('AABBCCDDEEFF')[5]).toBe(0xff)
        expect(() => p.parseMac('no-es-mac')).toThrow(/MAC no válida/)
        expect(() => p.parseMac('AA:BB:CC')).toThrow(/MAC no válida/)
        expect(() => p.parseMac(undefined)).toThrow(/MAC no válida/)
    })

    test('wake valida puerto y envía 102 bytes (stub)', async () => {
        const plugin = new NetPlugin(memContext())
        let sent: { data: Uint8Array; port: number; host: string } | null = null
        ;(plugin as any).sendPacket = async (data: Uint8Array, port: number, host: string) => { sent = { data, port, host } }
        const h = plugin.getActionHandlers()
        await expect(h.get('wake')!({ mac: 'AA:BB:CC:DD:EE:FF', port: 99999 }, {})).rejects.toThrow(/port/)
        await expect(h.get('wake')!({}, {})).rejects.toThrow(/MAC no válida/)
        const out = await h.get('wake')!({ mac: 'AA:BB:CC:DD:EE:FF' }, {})
        expect(out).toMatchObject({ mac: 'AA:BB:CC:DD:EE:FF', port: 9, bytes: 102, sent: true })
        expect(sent!.data.length).toBe(102)
        expect([...sent!.data.slice(0, 6)]).toEqual([255, 255, 255, 255, 255, 255])
        expect(sent!.host).toBe('255.255.255.255')
    })

    test('ping valida, parsea latencia y degrada a no alcanzable', async () => {
        const plugin = new NetPlugin(memContext())
        const h = plugin.getActionHandlers()
        await expect(h.get('ping')!({}, {})).rejects.toThrow(/host/)
        await expect(h.get('ping')!({ host: 'a; rm -rf' }, {})).rejects.toThrow(/no válido/i)
        await expect(h.get('ping')!({ host: 'h', timeoutMs: 50 }, {})).rejects.toThrow(/500/)
        ;(plugin as any).run = async () => ({ stdout: 'Reply from 1.2.3.4: bytes=32 time=12ms TTL=64', stderr: '', exitCode: 0 })
        const ok = await h.get('ping')!({ host: '1.2.3.4' }, {})
        expect(ok).toMatchObject({ host: '1.2.3.4', reachable: true, latencyMs: 12 })
        ;(plugin as any).run = async () => ({ stdout: 'Request timed out.', stderr: '', exitCode: 1 })
        const down = await h.get('ping')!({ host: '10.255.255.1' }, {})
        expect(down).toMatchObject({ reachable: false, latencyMs: null })
    })
})

// ---------- push-to-talk ----------

describe('push-to-talk', () => {
    function rigged() {
        const plugin = new PushToTalkPlugin(memContext())
        const hotkeys: Array<{ target: string; key: string; modifiers: string[] }> = []
        ;(plugin as any).sendAppHotkey = async (target: string, key: string, modifiers: string[]) => {
            hotkeys.push({ target, key, modifiers })
            return { platform: 'test', method: 'stub' }
        }
        const calls: any[] = []
        plugin.setActionExecutor(async (action: any) => {
            calls.push(action)
            return { success: true, result: { muted: action.parameters.muted, stub: true } }
        })
        return { plugin, hotkeys, calls }
    }

    test('valida muted, targets, hotkey y phase', async () => {
        const { plugin } = rigged()
        const h = plugin.getActionHandlers()
        await expect(h.get('mute')!({ muted: 'si' }, {})).rejects.toThrow(/booleano/)
        await expect(h.get('mute')!({ targets: [] }, {})).rejects.toThrow(/lista/)
        await expect(h.get('mute')!({ targets: ['zoom', 'zoom'] }, {})).rejects.toThrow(/duplicado/)
        await expect(h.get('mute')!({ targets: ['radio'] }, {})).rejects.toThrow(/no válido/)
        await expect(h.get('mute')!({ hotkey: '' }, {})).rejects.toThrow(/no vacío/)
        await expect(h.get('talk')!({}, {})).rejects.toThrow(/Fase/)
        await expect(h.get('talk')!({ phase: 'medio' }, {})).rejects.toThrow(/Fase/)
    })

    test('sin executor el sistema falla claro', async () => {
        const h = new PushToTalkPlugin(memContext()).getActionHandlers()
        await expect(h.get('mute')!({ muted: true }, {})).rejects.toThrow(/ejecutor/)
    })

    test('mute delega sistema + envía hotkeys por app', async () => {
        const { plugin, hotkeys, calls } = rigged()
        const out = await plugin.getActionHandlers().get('mute')!({ muted: true, targets: ['system', 'zoom', 'discord'] }, {})
        expect(out).toMatchObject({ muted: true, applied: 3, total: 3, failed: [] })
        expect(calls).toHaveLength(1)
        expect(calls[0]).toMatchObject({ type: 'audio-mixer.mic-mute', parameters: { muted: true } })
        expect(hotkeys.map(hh => hh.target).sort()).toEqual(['discord', 'zoom'])
        expect(hotkeys.find(hh => hh.target === 'zoom')).toMatchObject({ key: 'A', modifiers: ['alt'] })
    })

    test('toggle usa el estado guardado y talk persiste fase', async () => {
        const { plugin } = rigged()
        const h = plugin.getActionHandlers()
        const first = await h.get('mute')!({ targets: ['system'] }, {})
        expect(first.muted).toBe(true)
        const second = await h.get('mute')!({ targets: ['system'] }, {})
        expect(second.muted).toBe(false)
        const start = await h.get('talk')!({ phase: 'start' }, {})
        expect(start).toMatchObject({ phase: 'start', muted: false })
        const stop = await h.get('talk')!({ phase: 'stop' }, {})
        expect(stop).toMatchObject({ phase: 'stop', muted: true })
    })

    test('si todo falla, error agregado', async () => {
        const plugin = new PushToTalkPlugin(memContext())
        ;(plugin as any).sendAppHotkey = async () => { throw new Error('app cerrada') }
        plugin.setActionExecutor(async () => ({ success: false, error: 'boom' }))
        await expect(
            plugin.getActionHandlers().get('mute')!({ muted: true, targets: ['system', 'zoom'] }, {})
        ).rejects.toThrow(/ningún destino/)
    })
})
