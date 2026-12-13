/**
 * flow-control-branch.test.ts — acciones estructurales visibles del plugin
 * flow: if-else, wait-until, loop y try-catch (misma semántica que los
 * nodos del motor, ejecutables como acciones sueltas).
 */
import { describe, it, expect } from 'bun:test'
import { FlowControlPlugin } from '../plugins/flow-control.plugin'

function makePlugin(initial: Record<string, any> = {}) {
    const vars = new Map<string, { type: string; value: any }>()
    for (const [name, value] of Object.entries(initial)) {
        vars.set(name, {
            type: typeof value === 'number' ? 'num' : typeof value === 'boolean' ? 'bool' : 'txt',
            value,
        })
    }
    const plugin = new FlowControlPlugin({ log: () => {} })
    plugin.setVarHooks({
        getVar: (name) => vars.get(name) as any,
        setVar: (name, value) => {
            vars.set(name, { type: typeof value === 'number' ? 'num' : 'bool', value })
            return true
        },
        listVars: () => [...vars.entries()].map(([name, v]) => ({ name, type: v.type, value: v.value })),
    })
    const ran: Array<{ type: string; params: any }> = []
    plugin.setActionExecutor(async (a: any) => {
        ran.push({ type: a.type, params: a.parameters ?? {} })
        if (a.type === 'boom') throw new Error('pum')
        return { ok: true, type: a.type }
    })
    return { plugin, vars, ran }
}

describe('FlowControlPlugin ramas visibles', () => {
    it('manifiesto v1.2.0 con las 4 acciones nuevas (más counter/random/cycle de develop)', () => {
        const { plugin } = makePlugin()
        const m = plugin.getManifest()
        expect(m.version).toBe('1.2.0')
        const ids = m.actions.map((a: any) => a.id)
        for (const id of ['if-else', 'wait-until', 'loop', 'try-catch']) expect(ids).toContain(id)
        const byId = Object.fromEntries(m.actions.map((a: any) => [a.id, a]))
        expect(byId['if-else'].schema.required).toContain('cond')
        expect(byId['wait-until'].schema.required).toContain('cond')
    })

    it('if-else: rama then con contador > 3', async () => {
        const { plugin, ran } = makePlugin({ contador: 5 })
        const h = plugin.getActionHandlers().get('if-else')!
        const res: any = await h(
            { cond: 'contador > 3', then: [{ type: 'a.yes' }], else: [{ type: 'a.no' }] },
            {},
        )
        expect(res.taken).toBe('then')
        expect(ran.map((r) => r.type)).toEqual(['a.yes'])
    })

    it('if-else: rama else con contador bajo', async () => {
        const { plugin, ran } = makePlugin({ contador: 1 })
        const h = plugin.getActionHandlers().get('if-else')!
        const res: any = await h({ cond: 'contador > 3', then: [{ type: 'a.yes' }], else: [{ type: 'a.no' }] }, {})
        expect(res.taken).toBe('else')
        expect(ran.map((r) => r.type)).toEqual(['a.no'])
    })

    it('if-else exige cond y valida la expresión', async () => {
        const { plugin } = makePlugin()
        const h = plugin.getActionHandlers().get('if-else')!
        await expect(h({}, {})).rejects.toThrow(/cond/)
        await expect(h({ cond: '((((' }, {})).rejects.toThrow(/inválida/)
    })

    it('wait-until: condición ya cierta resuelve al instante', async () => {
        const { plugin } = makePlugin({ listo: true })
        const h = plugin.getActionHandlers().get('wait-until')!
        const res: any = await h({ cond: 'listo == true', timeoutMs: 1000 }, {})
        expect(res.met).toBe(true)
    })

    it('wait-until: timeout con error legible', async () => {
        const { plugin } = makePlugin({ listo: false })
        const h = plugin.getActionHandlers().get('wait-until')!
        await expect(h({ cond: 'listo == true', timeoutMs: 80, pollMs: 10 }, {})).rejects.toThrow(/no cumplida/)
    })

    it('loop count: repite N veces', async () => {
        const { plugin, ran } = makePlugin()
        const h = plugin.getActionHandlers().get('loop')!
        const res: any = await h({ count: 3, actions: [{ type: 'a.tick' }] }, {})
        expect(res.mode).toBe('count')
        expect(res.count).toBe(3)
        expect(ran).toHaveLength(3)
    })

    it('loop while: itera hasta que la condición cae', async () => {
        const { plugin, ran } = makePlugin({ n: 0 })
        let n = 0
        plugin.setActionExecutor(async (a: any) => {
            ran.push({ type: a.type, params: a.parameters ?? {} })
            n += 1
            plugin.setVarHooks({
                getVar: () => ({ name: 'n', type: 'num', value: n }) as any,
                setVar: () => true,
                listVars: () => [{ name: 'n', type: 'num', value: n }],
            })
            return { ok: true }
        })
        const h = plugin.getActionHandlers().get('loop')!
        const res: any = await h({ while: 'n < 3', actions: [{ type: 'a.tick' }] }, {})
        expect(res.mode).toBe('while')
        expect(res.iterations).toBe(3)
        expect(ran).toHaveLength(3)
    })

    it('loop exige count o while', async () => {
        const { plugin } = makePlugin()
        const h = plugin.getActionHandlers().get('loop')!
        await expect(h({ actions: [{ type: 'a.x' }] }, {})).rejects.toThrow(/count.*while/i)
        await expect(h({ count: 2 }, {})).rejects.toThrow(/actions/)
    })

    it('try-catch: try ok no toca el catch', async () => {
        const { plugin, ran } = makePlugin()
        const h = plugin.getActionHandlers().get('try-catch')!
        const res: any = await h({ tryActions: [{ type: 'a.ok' }], catchActions: [{ type: 'a.fix' }] }, {})
        expect(res.taken).toBe('try')
        expect(ran.map((r) => r.type)).toEqual(['a.ok'])
    })

    it('try-catch: fallo ejecuta el catch con el error', async () => {
        const { plugin, ran } = makePlugin()
        const h = plugin.getActionHandlers().get('try-catch')!
        const res: any = await h({ tryActions: [{ type: 'boom' }], catchActions: [{ type: 'a.fix' }] }, {})
        expect(res.taken).toBe('catch')
        expect(res.error).toMatch(/pum/)
        expect(ran.map((r) => r.type)).toEqual(['boom', 'a.fix'])
    })
})
