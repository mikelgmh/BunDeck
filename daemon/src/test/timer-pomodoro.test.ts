/**
 * timer-pomodoro.test.ts — Real Pomodoro: pause/resume/toggle/restart,
 * discrete states + progress in the snapshot and automatic page switch on
 * finish (finishPageId via the executor).
 */
import { describe, it, expect } from 'bun:test'
import { TimerPlugin } from '../plugins/timer.plugin'

function makePlugin() {
    const settings = new Map<string, string>()
    const plugin = new TimerPlugin({
        log: () => {},
        getSetting: (k: string) => settings.get(k) ?? null,
        setSetting: (k: string, v: string) => {
            settings.set(k, v)
        },
        deleteSetting: (k: string) => {
            settings.delete(k)
        },
    })
    const ran: Array<{ type: string; params: any }> = []
    plugin.setActionExecutor(async (a: any) => {
        ran.push({ type: a.type as string, params: (a.parameters ?? {}) as any })
        return { ok: true }
    })
    const handlers = plugin.getActionHandlers()
    return { plugin, handlers, ran }
}

describe('TimerPlugin pomodoro', () => {
    it('manifiesto v1.1.0 con pause/resume/toggle/reset y estados', () => {
        const { plugin } = makePlugin()
        const m = plugin.getManifest()
        expect(m.version).toBe('1.1.0')
        const ids = m.actions.map((a: any) => a.id)
        for (const id of ['start', 'pause', 'resume', 'toggle', 'reset', 'stop', 'status']) {
            expect(ids).toContain(id)
        }
        const byId = Object.fromEntries(m.actions.map((a: any) => [a.id, a]))
        expect(byId.start.states.map((s: any) => s.value)).toContain('running-work')
        expect(byId.status.schema).toBeDefined()
        expect(m.widgets?.[0]?.kind).toBe('progress')
    })

    it('start custom + pause conserva lo restante; resume reanuda', async () => {
        const { handlers } = makePlugin()
        const started: any = await handlers.get('start')!({ mode: 'custom', minutes: 25, label: 'foco' }, {})
        expect(started.started).toBe(true)
        expect(started.state).toBe('running-work')
        expect(started.progress).toBeGreaterThanOrEqual(0)
        const paused: any = await handlers.get('pause')!({}, {})
        expect(paused.paused).toBe(true)
        expect(paused.state).toBe('paused')
        const resumed: any = await handlers.get('resume')!({}, {})
        expect(resumed.resumed).toBe(true)
        expect(resumed.state).toBe('running-work')
    })

    it('toggle alterna pausa/marcha; reset deja en reposo', async () => {
        const { handlers } = makePlugin()
        await handlers.get('start')!({ mode: 'custom', minutes: 10 }, {})
        const t1: any = await handlers.get('toggle')!({}, {})
        expect(t1.state).toBe('paused')
        const t2: any = await handlers.get('toggle')!({}, {})
        expect(t2.state).toBe('running-work')
        const reset: any = await handlers.get('reset')!({}, {})
        expect(reset.reset).toBe(true)
        expect(reset.state).toBe('idle')
    })

    it('pause sin marcha responde hint sin romper', async () => {
        const { handlers } = makePlugin()
        const res: any = await handlers.get('pause')!({}, {})
        expect(res.paused).toBe(false)
        expect(res.hint).toBeString()
    })

    it('break informa running-break; status expone progreso 0-1', async () => {
        const { handlers } = makePlugin()
        await handlers.get('start')!({ mode: 'break', breakMinutes: 5 }, {})
        const status: any = await handlers.get('status')!({}, {})
        expect(status.state).toBe('running-break')
        expect(status.progress).toBeGreaterThanOrEqual(0)
        expect(status.progress).toBeLessThanOrEqual(1)
    })

    it('al terminar navega a finishPageId (auto page-switch)', async () => {
        const { plugin, handlers, ran } = makePlugin()
        await handlers.get('start')!({ mode: 'custom', minutes: 1, finishPageId: 'descanso', finishNotify: false }, {})
        // Forces the finish without waiting 60 s.
        plugin.tick(Date.now() + 61_000)
        const status: any = await handlers.get('status')!({}, {})
        expect(status.state).toBe('finished')
        expect(ran.map((r) => r.type)).toContain('page.page')
        expect(ran.find((r) => r.type === 'page.page')?.params).toMatchObject({ pageId: 'descanso' })
    })
})
