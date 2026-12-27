import { describe, it, expect } from 'bun:test'
import { NotifyPlugin } from '../plugins/notify.plugin'
import { validateManifest } from '../plugin-system/validator'

function makePlugin() {
    const logs: Array<{ level: string; message: string; meta?: any }> = []
    const plugin = new NotifyPlugin({
        log: (level: string, message: string, meta?: any) => {
            logs.push({ level, message, meta })
        }
    })
    return { plugin, logs }
}

/** Plugin with a platform and simulated OS exits (no real spawns). */
class FakeNotify extends NotifyPlugin {
    calls: Array<{ method: string; title: string; message: string; urgency?: string }> = []
    constructor(private fakePlatform: NodeJS.Platform) {
        super({ log: () => {} })
    }
    protected override platform(): NodeJS.Platform {
        return this.fakePlatform
    }
    protected override async showWindows(title: string, message: string): Promise<void> {
        this.calls.push({ method: 'windows', title, message })
    }
    protected override async showMacos(title: string, message: string): Promise<void> {
        this.calls.push({ method: 'macos', title, message })
    }
    protected override async showLinux(title: string, message: string, urgency: string): Promise<void> {
        this.calls.push({ method: 'linux', title, message, urgency })
    }
}

describe('NotifyPlugin', () => {
    it('expone la acción show en el manifest con schema válido', () => {
        const { plugin } = makePlugin()
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('notify')
        const byId = Object.fromEntries(manifest.actions.map((a: any) => [a.id, a]))
        expect(byId.show).toBeDefined()
        expect(byId.show.schema.required).toContain('message')
        expect(byId.show.schema.properties.message).toBeDefined()
        expect(byId.show.schema.properties.title).toBeDefined()
        const result = validateManifest(manifest)
        expect(result.valid).toBe(true)
        expect(result.errors).toEqual([])
    })

    it('registra el handler show', () => {
        const { plugin } = makePlugin()
        expect(plugin.getActionHandlers().has('show')).toBe(true)
    })

    it('requiere message no vacío', async () => {
        const { plugin } = makePlugin()
        await expect(plugin.getActionHandlers().get('show')!({}, {})).rejects.toThrow()
        await expect(plugin.getActionHandlers().get('show')!({ message: '   ' }, {})).rejects.toThrow()
    })

    it('rechaza urgency inválida', async () => {
        const { plugin } = makePlugin()
        await expect(
            plugin.getActionHandlers().get('show')!({ message: 'hola', urgency: 'urgente' }, {})
        ).rejects.toThrow(/urgency/)
    })

    it('usa BunDeck como título por defecto y normal como urgencia', async () => {
        const fake = new FakeNotify('linux')
        const res = await fake.getActionHandlers().get('show')!({ message: 'hola' }, {})
        expect(res).toEqual({ title: 'BunDeck', message: 'hola', urgency: 'normal' })
        expect(fake.calls).toHaveLength(1)
        expect(fake.calls[0]).toMatchObject({ method: 'linux', title: 'BunDeck', message: 'hola', urgency: 'normal' })
    })

    it('despacha a Windows/macOS/Linux sin spawnear nada real', async () => {
        for (const [platform, method] of [['win32', 'windows'], ['darwin', 'macos'], ['linux', 'linux']] as const) {
            const fake = new FakeNotify(platform)
            await fake.getActionHandlers().get('show')!({ title: 'T', message: 'M', urgency: 'critical' }, {})
            expect(fake.calls).toHaveLength(1)
            expect(fake.calls[0].method).toBe(method)
            expect(fake.calls[0].title).toBe('T')
            expect(fake.calls[0].message).toBe('M')
        }
    })

    it('falla en plataforma desconocida', async () => {
        const fake = new FakeNotify('freebsd' as NodeJS.Platform)
        await expect(fake.getActionHandlers().get('show')!({ message: 'hola' }, {})).rejects.toThrow(/no soportadas/)
    })

    it('registra en el log y devuelve el resultado', async () => {
        const { plugin, logs } = makePlugin()
        // Forces the linux platform with a stub of the protected method.
        ;(plugin as any).platform = () => 'linux'
        ;(plugin as any).showLinux = async () => {}
        const res = await plugin.getActionHandlers().get('show')!({ title: 'T', message: 'M' }, {})
        expect(res.message).toBe('M')
        expect(logs.some((l) => l.message.includes('Notificación del sistema'))).toBe(true)
    })
})
