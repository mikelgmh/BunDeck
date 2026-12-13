import { describe, it, expect } from 'bun:test'
import { validateManifest } from '../plugin-system/validator'
import { WindowManagerPlugin, presetGeometry } from '../plugins/window-manager.plugin'
import { FlowControlPlugin } from '../plugins/flow-control.plugin'
import { UtilityPlugin } from '../plugins/utility.plugin'
import { VoicePlugin } from '../plugins/voice.plugin'

const noopCtx: any = { log: () => {}, getSetting: () => null, setSetting: () => {}, deleteSetting: () => {} }

class FakeWM extends WindowManagerPlugin {
    public calls: string[][] = []
    protected override async run(cmd: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
        this.calls.push(cmd)
        if (cmd[0] === 'which' || cmd[0] === 'where') return { stdout: '/usr/bin/x', stderr: '', exitCode: 0 }
        if (cmd[0] === 'xdotool' && cmd[1] === 'getdisplaygeometry') return { stdout: '1920 1080\n', stderr: '', exitCode: 0 }
        return { stdout: '', stderr: '', exitCode: 0 }
    }
}

class FakeVoice extends VoicePlugin {
    public cmds: string[][] = []
    public clipboardText = 'hola portapapeles'
    protected override async run(cmd: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
        this.cmds.push(cmd)
        if (cmd[0] === 'whisper-cli' || cmd[0] === 'whisper' || cmd[0] === 'faster-whisper') {
            return { stdout: 'hola mundo transcrito', stderr: '', exitCode: 0 }
        }
        return { stdout: '', stderr: '', exitCode: 0 }
    }
    protected override async readClipboard(): Promise<string> {
        return this.clipboardText
    }
}

class NoWhisperVoice extends VoicePlugin {
    protected override async run(): Promise<{ stdout: string; stderr: string; exitCode: number }> {
        const e: any = new Error('not found')
        e.code = 'COMMAND_NOT_FOUND'
        throw e
    }
    protected override async readClipboard(): Promise<string> {
        return 'x'
    }
}

function hooksMap(seed: Record<string, any> = {}) {
    const m = new Map<string, any>(Object.entries(seed))
    return {
        m,
        getVar: (name: string) => (m.has(name) ? { name, type: typeof m.get(name) === 'number' ? 'num' : 'txt', value: m.get(name) } : undefined),
        setVar: (name: string, value: any) => { m.set(name, value); return true },
    }
}

describe('P0 flow/system batch', () => {
    it('window-manager expone virtual-desktop + layout-preset y valida', () => {
        const m = new WindowManagerPlugin(noopCtx).getManifest()
        expect(m.version).toBe('1.1.0')
        expect(m.actions.map((a: any) => a.id)).toEqual(expect.arrayContaining(['window-action', 'virtual-desktop', 'layout-preset', 'layout-save', 'layout-restore', 'layout-list']))
        expect(validateManifest(m).errors).toEqual([])
    })

    it('presetGeometry es pura y estable', () => {
        expect(presetGeometry('streaming', 1920, 1080)).toEqual({ x: 0, y: 0, w: 1280, h: 1080 })
        const ed = presetGeometry('editing', 1920, 1080)
        expect(ed.w).toBe(Math.floor(1920 * 0.85))
        expect(ed.x).toBe(Math.floor((1920 - ed.w) / 2))
    })

    it('virtual-desktop valida dirección/índice', async () => {
        const p = new FakeWM(noopCtx)
        const h = p.getActionHandlers().get('virtual-desktop')!
        await expect(h({}, {})).rejects.toThrow(/direction.*index/i)
        await expect(h({ index: -1 }, {})).rejects.toThrow(/entero/)
    })

    it('layout-preset valida preset', async () => {
        const p = new FakeWM(noopCtx)
        const h = p.getActionHandlers().get('layout-preset')!
        await expect(h({ preset: 'cine' }, {})).rejects.toThrow(/Preset no válido/)
    })

    it('flow expone counter/random/cycle con widget visible y valida', () => {
        const m = new FlowControlPlugin(noopCtx).getManifest()
        expect(m.version).toBe('1.2.0')
        const ids = m.actions.map((a: any) => a.id)
        for (const id of ['counter', 'random', 'cycle', 'if-else', 'wait-until', 'loop', 'try-catch']) expect(ids).toContain(id)
        expect(validateManifest(m).errors).toEqual([])
        for (const id of ['counter', 'random', 'cycle']) {
            const a = m.actions.find((x: any) => x.id === id)
            expect(a.surface).toBe('control')
            expect(a.component).toBe('workflow-control')
            expect(a.dynamic).toBe(true)
        }
    })

    it('flow.counter suma/resta/fija con clamp y persiste', async () => {
        const plugin = new FlowControlPlugin(noopCtx)
        const hooks = hooksMap({ puntos: 5 })
        plugin.setVarHooks(hooks)
        const h = plugin.getActionHandlers().get('counter')!
        const r1: any = await h({ name: 'puntos', op: 'inc', step: 2 }, {})
        expect(r1.value).toBe(7)
        expect(r1.widget).toMatchObject({ kind: 'text', value: '7' })
        const r2: any = await h({ name: 'puntos', op: 'dec', step: 10, min: 0 }, {})
        expect(r2.value).toBe(0)
        const r3: any = await h({ name: 'puntos', op: 'set', value: 42, max: 10 }, {})
        expect(r3.value).toBe(10)
        const r4: any = await h({ name: 'nuevo', op: 'reset', value: 3 }, {})
        expect(r4.value).toBe(3)
        await expect(h({ name: '', op: 'inc' }, {})).rejects.toThrow(/name/)
        await expect(h({ name: 'puntos', op: 'volar' }, {})).rejects.toThrow(/inc \| dec/)
    })

    it('flow.random respeta rango y guarda en variable', async () => {
        const plugin = new FlowControlPlugin(noopCtx)
        const hooks = hooksMap()
        plugin.setVarHooks(hooks)
        const h = plugin.getActionHandlers().get('random')!
        const r: any = await h({ name: 'dado', min: 1, max: 6 }, {})
        expect(r.value).toBeGreaterThanOrEqual(1)
        expect(r.value).toBeLessThanOrEqual(6)
        expect(hooks.m.get('dado')).toBe(r.value)
        expect(r.widget.value).toBe(String(r.value))
        const pure: any = await h({ min: 5, max: 5 }, {})
        expect(pure.value).toBe(5)
        expect(pure.name).toBeUndefined()
    })

    it('flow.cycle avanza y long retrocede (§14.2 press kinds)', async () => {
        const plugin = new FlowControlPlugin(noopCtx)
        const hooks = hooksMap({ escena: 'a' })
        plugin.setVarHooks(hooks)
        const h = plugin.getActionHandlers().get('cycle')!
        const r1: any = await h({ name: 'escena', values: ['a', 'b', 'c'] }, { pressType: 'short' })
        expect(r1.value).toBe('b')
        expect(r1.widget.value).toBe('b')
        const r2: any = await h({ name: 'escena', values: ['a', 'b', 'c'] }, { pressType: 'long' })
        expect(r2.value).toBe('a')
        expect(r2.direction).toBe('back')
        await expect(h({ name: 'escena', values: ['solo'] }, {})).rejects.toThrow(/2 y 12/)
    })

    it('utility expone random-value puro y valida', async () => {
        const m = new UtilityPlugin(noopCtx).getManifest()
        expect(m.version).toBe('1.1.0')
        expect(m.actions.map((a: any) => a.id)).toContain('random-value')
        expect(validateManifest(m).errors).toEqual([])
        const p = new UtilityPlugin(noopCtx)
        const h = p.getActionHandlers().get('random-value')!
        const r: any = await h({ min: 2, max: 2 }, {})
        expect(r.value).toBe(2)
    })

    it('voice expone speak/speak-clipboard/transcribe y valida', () => {
        const m = new VoicePlugin(noopCtx).getManifest()
        expect(m.id).toBe('voice')
        expect(m.actions.map((a: any) => a.id).sort()).toEqual(['speak', 'speak-clipboard', 'transcribe'])
        expect(validateManifest(m).errors).toEqual([])
    })

    it('voice.speak valida texto y voice', async () => {
        const p = new FakeVoice(noopCtx)
        const h = p.getActionHandlers().get('speak')!
        await expect(h({ text: '' }, {})).rejects.toThrow(/texto no vacío/i)
        await expect(h({ text: 'hola', voice: 'mal$voz!' }, {})).rejects.toThrow(/voice/)
        const r: any = await h({ text: 'hola mundo' }, {})
        expect(r.spoken).toBe(true)
    })

    it('voice.speak-clipboard lee el portapapeles y recorta', async () => {
        const p = new FakeVoice(noopCtx)
        const h = p.getActionHandlers().get('speak-clipboard')!
        const r: any = await h({ maxChars: 4 }, {})
        expect(r.from).toBe('clipboard')
        expect(r.preview.length).toBeLessThanOrEqual(4)
    })

    it('voice.transcribe usa whisper local y falla amable sin binario', async () => {
        const p = new FakeVoice(noopCtx)
        const h = p.getActionHandlers().get('transcribe')!
        const r: any = await h({ file: '/tmp/nota.wav' }, {})
        expect(r.text).toContain('transcrito')
        await expect(h({}, {})).rejects.toThrow(/file/)
        const q = new NoWhisperVoice(noopCtx)
        const hq = q.getActionHandlers().get('transcribe')!
        await expect(hq({ file: '/tmp/nota.wav' }, {})).rejects.toThrow(/Whisper|whisper/i)
    })
})
