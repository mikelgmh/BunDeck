/**
 * flow-structural.test.ts — new structural engine nodes:
 * `try` (try/catch) and `wait` with `until` (wait-until), plus the visible
 * rules (migrate: if/wait-until/loop/try-catch ops) and the physical
 * press/release (touch-start/touch-end) from REQUIREMENTS §14.2.
 */
import { describe, it, expect } from 'bun:test'
import { FlowEngine } from '../flow/engine'
import { buttonDataToNodes, buttonDataToAutomations } from '../flow/migrate'

function makeEngine(actions?: Record<string, (params: any) => any>) {
    const calls: Array<{ type: string; params: any }> = []
    const vars = new Map<string, any>()
    const engine = new FlowEngine({
        executeAction: async (a: any) => {
            calls.push({ type: a.type, params: a.parameters ?? {} })
            const fn = actions?.[a.type]
            if (fn) {
                try {
                    return { success: true, result: await fn(a.parameters ?? {}) }
                } catch (e) {
                    return { success: false, error: e instanceof Error ? e.message : String(e) }
                }
            }
            return { success: true, result: { ok: true } }
        },
        getVar: (name) => (vars.has(name) ? { name, type: 'num', value: vars.get(name) } : undefined),
        setVar: (name, value) => {
            const changed = vars.get(name) !== value
            vars.set(name, value)
            return changed
        },
        listVars: () => [...vars.entries()].map(([name, value]) => ({ name, type: 'num' as const, value })),
        getScript: () => null,
        log: () => {},
        emit: () => {},
    })
    return { engine, calls, vars }
}

const ctx: any = { buttonId: 'b1', pageId: 'p1', timestamp: Date.now() }

describe('FlowEngine: nodo try/catch', () => {
    it('rama try ok: no ejecuta catch', async () => {
        const { engine, calls } = makeEngine()
        const res = await engine.execute(
            [{ kind: 'try', try: [{ kind: 'action', type: 'a.ok' }], catch: [{ kind: 'action', type: 'a.catch' }] }],
            ctx,
        )
        expect(res.success).toBe(true)
        expect(calls.map((c) => c.type)).toEqual(['a.ok'])
    })

    it('fallo en try: ejecuta catch y el run es ok si el catch pasa', async () => {
        const { engine, calls } = makeEngine({
            'a.boom': () => {
                throw new Error('pum')
            },
        })
        const res = await engine.execute(
            [
                {
                    kind: 'try',
                    try: [{ kind: 'action', type: 'a.boom' }],
                    catch: [{ kind: 'action', type: 'a.rescue' }],
                },
            ],
            ctx,
        )
        expect(res.success).toBe(true)
        expect(calls.map((c) => c.type)).toEqual(['a.boom', 'a.rescue'])
        expect((res.results[0] as any)?.result?.taken).toBe('catch')
    })

    it('fallo en try sin catch: el run falla', async () => {
        const { engine } = makeEngine({
            'a.boom': () => {
                throw new Error('pum')
            },
        })
        const res = await engine.execute([{ kind: 'try', try: [{ kind: 'action', type: 'a.boom' }] }], ctx)
        expect(res.success).toBe(false)
    })
})

describe('FlowEngine: wait con until (wait-until)', () => {
    it('condición ya cierta: no espera', async () => {
        const { engine } = makeEngine()
        const t0 = Date.now()
        const res = await engine.execute([{ kind: 'wait', ms: 0, until: '1 == 1', timeoutMs: 2000, pollMs: 10 }], ctx)
        expect(res.success).toBe(true)
        expect(Date.now() - t0).toBeLessThan(1000)
    })

    it('condición imposible: falla con timeout legible', async () => {
        const { engine } = makeEngine()
        const res = await engine.execute([{ kind: 'wait', ms: 0, until: '1 == 2', timeoutMs: 120, pollMs: 20 }], ctx)
        expect(res.success).toBe(false)
        expect(res.error ?? JSON.stringify(res.results)).toMatch(/wait-until|condición/i)
    })

    it('condición inválida: error claro', async () => {
        const { engine } = makeEngine()
        const res = await engine.execute([{ kind: 'wait', ms: 0, until: '((((', timeoutMs: 120, pollMs: 20 }], ctx)
        expect(res.success).toBe(false)
    })
})

describe('migrate: reglas visibles if/wait-until/loop/try-catch', () => {
    it('op wait-until sin acciones genera solo el wait', () => {
        const { nodes, hasContent } = buttonDataToNodes(
            { actions: [], rules: [{ on: true, when: 'press', op: 'wait-until', cond: 'contador > 3', timeoutMs: 500 }] },
            'short',
        )
        expect(hasContent).toBe(true)
        expect(nodes[0]).toMatchObject({ kind: 'wait', until: 'contador > 3', timeoutMs: 500 })
    })

    it('op loop con count genera repeat', () => {
        const { nodes } = buttonDataToNodes(
            {
                actions: [],
                rules: [{ on: true, when: 'press', op: 'loop', count: 3, then: [{ type: 'flow.toggle-var', parameters: { name: 'x' } }] }],
            },
            'short',
        )
        expect(nodes[0]).toMatchObject({ kind: 'repeat', count: 3 })
    })

    it('op loop con while genera repeat condicional', () => {
        const { nodes } = buttonDataToNodes(
            {
                actions: [],
                rules: [{ on: true, when: 'press', op: 'loop', while: 'contador < 5', then: [{ type: 'a.x' }] }],
            },
            'short',
        )
        expect(nodes[0]).toMatchObject({ kind: 'repeat', while: 'contador < 5' })
    })

    it('op try-catch genera nodo try con catch', () => {
        const { nodes } = buttonDataToNodes(
            {
                actions: [],
                rules: [{ on: true, when: 'press', op: 'try-catch', then: [{ type: 'a.x' }], else: [{ type: 'a.y' }] }],
            },
            'short',
        )
        expect(nodes[0]).toMatchObject({ kind: 'try' })
        expect((nodes[0] as any).try).toHaveLength(1)
        expect((nodes[0] as any).catch).toHaveLength(1)
    })

    it('op por defecto sigue siendo if', () => {
        const { nodes } = buttonDataToNodes(
            { actions: [], rules: [{ on: true, when: 'press', cond: 'a > 1', then: [{ type: 'a.x' }] }] },
            'short',
        )
        expect(nodes[0]).toMatchObject({ kind: 'if', cond: 'a > 1' })
    })
})

describe('migrate: press/release físico (hold-to-mute)', () => {
    const key = {
        actions: [{ type: 'obs.mute', parameters: { source: 'Mic' } }],
        pressActions: {
            press: [{ type: 'obs.mute', parameters: { source: 'Mic', muted: true } }],
            release: [{ type: 'obs.mute', parameters: { source: 'Mic', muted: false } }],
        },
        rules: [],
    }

    it('touch-start ejecuta press; click no lo mezcla', () => {
        const down = buttonDataToNodes(key, 'touch-start')
        expect(down.hasContent).toBe(true)
        expect(down.nodes).toHaveLength(1)
        expect((down.nodes[0] as any).parameters).toMatchObject({ muted: true })
        const click = buttonDataToNodes(key, 'short')
        expect((click.nodes[0] as any).parameters).not.toMatchObject({ muted: true })
    })

    it('touch-end ejecuta release', () => {
        const up = buttonDataToNodes(key, 'touch-end')
        expect(up.hasContent).toBe(true)
        expect((up.nodes[0] as any).parameters).toMatchObject({ muted: false })
    })

    it('acepta alias touchStart/touchEnd y reglas touch-start/touch-end', () => {
        const alt = {
            actions: [],
            pressActions: { touchStart: [{ type: 'a.down' }], touchEnd: [{ type: 'a.up' }] } as any,
            rules: [{ on: true, when: 'touch-end', then: [{ type: 'a.extra' }] }],
        }
        expect(buttonDataToNodes(alt, 'touch-start').hasContent).toBe(true)
        const up = buttonDataToNodes(alt, 'touch-end')
        expect(up.hasContent).toBe(true)
        expect(up.nodes.length).toBeGreaterThanOrEqual(2)
    })

    it('when:press legacy sigue significando click (sin regresión)', () => {
        const legacy = { actions: [{ type: 'a.c' }], rules: [{ on: true, when: 'press', cond: '', then: [{ type: 'a.r' }] }] }
        const { nodes } = buttonDataToNodes(legacy, 'short')
        expect(nodes.length).toBeGreaterThanOrEqual(2)
        expect(buttonDataToNodes(legacy, 'touch-start').hasContent).toBe(false)
    })

    it('sin press/release no hay contenido touch (sin regresión)', () => {
        const plain = { actions: [{ type: 'a.c' }], rules: [] }
        expect(buttonDataToNodes(plain, 'touch-start').hasContent).toBe(false)
        expect(buttonDataToNodes(plain, 'touch-end').hasContent).toBe(false)
        expect(buttonDataToAutomations(plain, { buttonId: 'b' })).toEqual([])
    })
})
