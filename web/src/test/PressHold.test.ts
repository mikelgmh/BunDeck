import { describe, it, expect } from 'vitest'
import {
  normalizePressActions,
  getActionsForKind,
  setActionsForKind,
  ensurePressMirror,
  pressExtraCount,
  hasKindContent,
} from '../composables/usePressActions'
import { cleanKey } from '../composables/useKeyShare'
import { controlComponentOf, isControlAction } from '../composables/useActionPresentation'

const a = (type: string) => ({ id: `x-${type}`, type, parameters: {} })

describe('press/release físico (hold-to-mute, REQUIREMENTS §14.2)', () => {
  it('normaliza press/release vacíos sin romper click legacy', () => {
    const n = normalizePressActions({ actions: [a('shell')] })
    expect(n.click.map((x: any) => x.type)).toEqual(['shell'])
    expect(n.press).toEqual([])
    expect(n.release).toEqual([])
  })

  it('lee y escribe listas press/release sin tocar click', () => {
    const d = { actions: [a('shell')], pressActions: { press: [a('down')], release: [a('up')] } }
    expect(getActionsForKind(d, 'press').map((x: any) => x.type)).toEqual(['down'])
    expect(getActionsForKind(d, 'release').map((x: any) => x.type)).toEqual(['up'])
    const next = setActionsForKind(d, 'press', [a('down2')])
    expect(next.pressActions.press.map((x: any) => x.type)).toEqual(['down2'])
    // espejo click intacto
    expect(next.actions.map((x: any) => x.type)).toEqual(['shell'])
    expect(next.pressActions.release.map((x: any) => x.type)).toEqual(['up'])
  })

  it('hasKindContent distingue press/release (reglas touch-*)', () => {
    expect(hasKindContent({ actions: [], rules: [] }, 'press')).toBe(false)
    expect(hasKindContent({ actions: [], rules: [{ on: true, when: 'touch-start', then: [a('x')], else: [] }] }, 'press')).toBe(true)
    expect(hasKindContent({ actions: [], rules: [{ on: true, when: 'touch-end', then: [a('x')], else: [] }] }, 'release')).toBe(true)
    // when:press legacy sigue siendo click
    expect(hasKindContent({ actions: [], rules: [{ on: true, when: 'press', then: [a('x')], else: [] }] }, 'click')).toBe(true)
    expect(hasKindContent({ actions: [], rules: [{ on: true, when: 'press', then: [a('x')], else: [] }] }, 'press')).toBe(false)
  })

  it('pressExtraCount y ensurePressMirror conservan press/release', () => {
    const d = { actions: [a('shell')], pressActions: { click: [a('shell')], double: [a('d')], press: [a('p')], release: [a('r')] } }
    expect(pressExtraCount(d)).toBe(3)
    const m = ensurePressMirror(d)
    expect(m.pressActions.press.map((x: any) => x.type)).toEqual(['p'])
    expect(m.pressActions.release.map((x: any) => x.type)).toEqual(['r'])
  })

  it('cleanKey conserva press/release, reglas touch + op y filas apagadas (enabled)', () => {
    const key = cleanKey({
      label: 'T',
      actions: [a('shell')],
      pressActions: { click: [{ ...a('shell'), enabled: false }], press: [a('down')], release: [a('up')] },
      rules: [{ on: true, when: 'touch-start', op: 'wait-until', cond: 'x > 1', timeoutMs: 500, then: [{ ...a('w'), enabled: false }], else: [] }],
    })
    expect(key.pressActions?.click?.[0]).toMatchObject({ type: 'shell', enabled: false })
    expect(key.pressActions?.press?.map((x) => x.type)).toEqual(['down'])
    expect(key.pressActions?.release?.map((x) => x.type)).toEqual(['up'])
    expect(key.rules?.[0]?.when).toBe('touch-start')
    expect((key.rules?.[0] as any)?.op).toBe('wait-until')
    expect(key.rules?.[0]?.then?.[0]).toMatchObject({ enabled: false })
  })

  it('presentation: nuevas acciones de control resuelven componente', () => {
    expect(controlComponentOf('timer.pause')).toBe('pomodoro')
    expect(controlComponentOf('timer.resume')).toBe('pomodoro')
    expect(controlComponentOf('timer.toggle')).toBe('pomodoro')
    expect(controlComponentOf('timer.reset')).toBe('pomodoro')
    expect(controlComponentOf('clipboard.search')).toBe('workflow-control')
    expect(controlComponentOf('flow.if-else')).toBe('workflow-control')
    expect(controlComponentOf('flow.wait-until')).toBe('workflow-control')
    expect(controlComponentOf('flow.loop')).toBe('workflow-control')
    expect(controlComponentOf('flow.try-catch')).toBe('workflow-control')
    expect(controlComponentOf('obs.scene-preview')).toBe('stream-studio')
    expect(controlComponentOf('flow.counter')).toBe('workflow-control')
    expect(controlComponentOf('flow.random')).toBe('workflow-control')
    expect(controlComponentOf('flow.cycle')).toBe('workflow-control')
    expect(controlComponentOf('voice.speak-clipboard')).toBe('workflow-control')
    expect(isControlAction({ type: 'clipboard.search' })).toBe(true)
  })
})
