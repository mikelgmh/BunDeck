import { describe, it, expect } from 'vitest'
import { cleanKey, parseSharedDoc } from '../composables/useKeyShare'

describe('useKeyShare', () => {
  it('cleanKey recorta longitudes y fija valores', () => {
    const cleaned = cleanKey({
      label: 'x'.repeat(100),
      icon: 'y'.repeat(100),
      textColor: '#e8b04e',
      backgroundColor: '#123456',
      mode: 'nonsense',
      actions: Array.from({ length: 50 }, (_, i) => ({
        id: `${i}`,
        type: 'shell',
        parameters: { command: 'z'.repeat(600) },
        waitMs: 999999 // legado: se ignora y no se exporta
      }))
    })
    expect(cleaned.label.length).toBeLessThanOrEqual(40)
    expect(cleaned.icon.length).toBeLessThanOrEqual(48)
    expect(cleaned.mode).toBe('seq')
    // Campos legacy por tecla (longPress/confirm): se ignoran, no se exportan.
    expect(cleaned).not.toHaveProperty('longPress')
    expect(cleaned).not.toHaveProperty('confirm')
    expect(cleaned.actions).toHaveLength(32)
    expect(cleaned.actions[0]).not.toHaveProperty('waitMs')
    expect(String(cleaned.actions[0].parameters?.command).length).toBeLessThanOrEqual(500)
  })

  it('ignora longPress/confirm legacy sin romper (tolerancia a datos viejos)', () => {
    const cleaned = cleanKey({ label: 'Vieja', longPress: 'folder', confirm: true, actions: [] })
    expect(cleaned.label).toBe('Vieja')
    expect(cleaned).not.toHaveProperty('longPress')
    expect(cleaned).not.toHaveProperty('confirm')
    const r = parseSharedDoc(JSON.stringify({
      bundeck: 1, type: 'key', key: { label: 'Vieja', longPress: 'mute', confirm: true, actions: [] },
      pages: [], plugins: [], vars: []
    }))
    expect(r.error).toBeUndefined()
    expect(r.doc?.key).not.toHaveProperty('longPress')
    expect(r.doc?.key).not.toHaveProperty('confirm')
  })

  it('parseSharedDoc rechaza lo que no es una tecla', () => {
    expect(parseSharedDoc('no json').error).toBe('notValidJson')
    expect(parseSharedDoc(JSON.stringify({ foo: 1 })).error).toBe('invalidKeyCode')
    const ok = parseSharedDoc(JSON.stringify({ bundeck: 1, type: 'key', key: { actions: [] } }))
    expect(ok.doc?.key.actions).toEqual([])
  })

  it('conserva reglas, looks y variables', () => {
    const doc = {
      bundeck: 1,
      type: 'key',
      key: {
        label: 'Micro',
        actions: [{ id: 'a', type: 'local.toggle-var', parameters: { name: 'micSilenciado' } }],
        rules: [{ id: 'r', on: true, when: 'long', every: 5, vn: '', cond: 'contador > 3', then: [], else: [] }],
        looks: [{ cond: 'micSilenciado', t: 'Off', i: 'mic-off', c: 4, bg: 1 }]
      },
      pages: [],
      plugins: [],
      vars: [{ n: 'contador', t: 'num', v: 2 }, { n: 'mala variable', t: 'num', v: 1 }]
    }
    const r = parseSharedDoc(JSON.stringify(doc))
    expect(r.doc?.key.rules).toHaveLength(1)
    expect(r.doc?.key.rules?.[0].when).toBe('long')
    expect(r.doc?.key.looks).toHaveLength(1)
    expect(r.doc?.vars).toEqual([{ n: 'contador', t: 'num', v: 2 }])
  })

  it('recorta reglas y condiciones largas', () => {
    const long = 'x'.repeat(500)
    const doc = {
      bundeck: 1,
      type: 'key',
      key: { actions: [], rules: [{ when: 'press', cond: long, then: [], else: [] }], looks: [] },
      pages: [],
      plugins: [],
      vars: []
    }
    const r = parseSharedDoc(JSON.stringify(doc))
    expect(String(r.doc?.key.rules?.[0].cond).length).toBeLessThanOrEqual(300)
  })

  it('rechaza docs sin marca bundeck:1', () => {
    const r = parseSharedDoc(JSON.stringify({ libredeck: 1, type: 'key', key: { actions: [] } }))
    expect(r.error).toBe('invalidKeyCode')
  })
})
