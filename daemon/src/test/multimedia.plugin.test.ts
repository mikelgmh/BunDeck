import { describe, it, expect, afterEach } from 'bun:test'
import { MultimediaPlugin, buildSeekCommand } from '../plugins/multimedia.plugin'

function makePlugin() {
    const logs: Array<{ level: string; message: string; meta?: any }> = []
    const plugin = new MultimediaPlugin({
        log: (level: string, message: string, meta?: any) => {
            logs.push({ level, message, meta })
        }
    })
    return { plugin, logs }
}

const realSpawn = (Bun as any).spawn

function stubSpawnOk(seen: Array<{ cmd: string[] }>) {
    ;(Bun as any).spawn = (a: any, b?: any) => {
        seen.push({ cmd: Array.isArray(a) ? a : (b?.cmd ?? a?.cmd) })
        return {
            stdout: new Response('').body,
            stderr: new Response('').body,
            exited: Promise.resolve(0),
            get exitCode() { return 0 },
        }
    }
}

afterEach(() => {
    ;(Bun as any).spawn = realSpawn
})

describe('MultimediaPlugin', () => {
    it('expone un manifest válido con la acción multimedia', () => {
        const { plugin } = makePlugin()
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('multimedia')
        expect(manifest.version).toBe('1.2.0')
        expect(manifest.actions[0].schema.properties.action.enum).toContain('seek')
        expect(manifest.actions[0].schema.properties.positionSeconds).toBeDefined()
        expect(manifest.actions).toHaveLength(1)
        expect(manifest.actions[0].id).toBe('multimedia')
        expect(manifest.actions[0].schema.required).toEqual(['action'])
        expect(manifest.actions[0].schema.properties.action.enum).toContain('playpause')
        expect(manifest.actions[0].schema.properties.action.enum).toContain('mute')
        expect(JSON.parse(JSON.stringify(manifest.actions[0].schema))).toEqual(manifest.actions[0].schema)
    })

    it('registra el handler multimedia', () => {
        const { plugin } = makePlugin()
        expect(plugin.getActionHandlers().has('multimedia')).toBe(true)
    })

    it('ejecuta playpause en la plataforma actual (spawn mockeado)', async () => {
        const { plugin } = makePlugin()
        const seen: Array<{ cmd: string[] }> = []
        stubSpawnOk(seen)
        const res = await plugin.getActionHandlers().get('multimedia')!({ action: 'playpause' }, {})
        expect(res.executed).toBe(true)
        expect(res.platform).toBeString()
        expect(seen.length).toBe(1)
    })

    it('acepta mayúsculas (normaliza a lowercase)', async () => {
        const { plugin } = makePlugin()
        const seen: Array<{ cmd: string[] }> = []
        stubSpawnOk(seen)
        const res = await plugin.getActionHandlers().get('multimedia')!({ action: 'NEXT' }, {})
        expect(res.executed).toBe(true)
    })

    it('acción desconocida lanza error', async () => {
        const { plugin } = makePlugin()
        const seen: Array<{ cmd: string[] }> = []
        stubSpawnOk(seen)
        await expect(
            plugin.getActionHandlers().get('multimedia')!({ action: 'hacer-cafe' }, {})
        ).rejects.toThrow(/Unknown multimedia action/)
    })

    it('buildSeekCommand: linux usa playerctl position, windows ticks SMTC, macOS error accionable', () => {
        expect(buildSeekCommand('linux', 90)).toEqual({ command: 'playerctl', args: ['position', '90'] })
        const win = buildSeekCommand('win32', 90)
        expect(win.command).toBe('powershell.exe')
        expect(win.args.join(' ')).toContain('TryChangePlaybackPositionAsync')
        expect(win.args.join(' ')).toContain('[int64]900000000')
        expect(() => buildSeekCommand('darwin', 10)).toThrow(/spotify/)
        expect(() => buildSeekCommand('linux', -1)).toThrow(/>= 0/)
    })

    it('seek ejecuta en la plataforma actual y devuelve playing del provider', async () => {
        const { plugin } = makePlugin()
        const seen: Array<{ cmd: string[] }> = []
        stubSpawnOk(seen)
        const res = await plugin.getActionHandlers().get('multimedia')!({ action: 'seek', positionSeconds: 90 }, {})
        expect(res.executed).toBe(true)
        expect(res.action).toBe('seek')
        expect(res.positionSeconds).toBe(90)
        expect('playing' in res).toBe(true)
        const joined = seen.map((s) => String(s.cmd ?? '')).join('\n')
        if (process.platform === 'win32') {
            expect(joined).toContain('TryChangePlaybackPositionAsync')
            expect(joined).toContain('900000000')
        } else if (process.platform === 'linux') {
            expect(joined).toContain('playerctl position 90')
        }
    })

    it('seek sin positionSeconds válida falla antes de ejecutar nada', async () => {
        const { plugin } = makePlugin()
        const seen: Array<{ cmd: string[] }> = []
        stubSpawnOk(seen)
        await expect(plugin.getActionHandlers().get('multimedia')!({ action: 'seek' }, {})).rejects.toThrow(/positionSeconds/)
        expect(seen.length).toBe(0)
    })

    it('dispose no falla', () => {
        const { plugin } = makePlugin()
        expect(() => plugin.dispose()).not.toThrow()
    })
})
