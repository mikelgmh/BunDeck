import { describe, it, expect, beforeEach } from 'vitest'
import {
  ButtonHistory,
  cloneButtonData,
  copyButtonToClipboard,
  hasClipboard,
  peekClipboard,
  takeClipboardCopy,
  clearClipboard,
} from '../composables/useButtonHistory'

describe('ButtonHistory (deshacer/rehacer)', () => {
  it('deshace y rehace en orden', () => {
    const h = new ButtonHistory()
    h.reset({ label: 'a' })
    expect(h.canUndo()).toBe(false)
    h.push({ label: 'b' })
    h.push({ label: 'c' })
    expect(h.canUndo()).toBe(true)
    expect(h.undo({ label: 'c' })).toEqual({ label: 'b' })
    expect(h.canRedo()).toBe(true)
    expect(h.redo({ label: 'b' })).toEqual({ label: 'c' })
    expect(h.canRedo()).toBe(false)
  })

  it('editar tras deshacer limpia el redo', () => {
    const h = new ButtonHistory()
    h.reset({ label: 'a' })
    h.push({ label: 'b' })
    h.undo({ label: 'b' })
    h.push({ label: 'x' })
    expect(h.canRedo()).toBe(false)
    expect(h.undo({ label: 'x' })).toEqual({ label: 'a' })
  })

  it('tope de 50 y reset', () => {
    const h = new ButtonHistory()
    h.reset({ n: 0 })
    for (let i = 1; i <= 60; i++) h.push({ n: i })
    let cur = { n: 60 }
    let steps = 0
    while (h.canUndo()) {
      cur = h.undo(cur)
      steps++
    }
    expect(steps).toBe(49)
    expect(cur).toEqual({ n: 11 })
    h.reset({ n: 0 })
    expect(h.canUndo()).toBe(false)
  })
})

describe('portapapeles de teclas', () => {
  beforeEach(() => clearClipboard())

  it('copiar/pegar clona y regenera ids', () => {
    copyButtonToClipboard({ label: 'A', actions: [{ id: 'x1', type: 'a.b' }] }, 'A')
    expect(hasClipboard()).toBe(true)
    const peek = peekClipboard()
    expect(peek?.label).toBe('A')
    const pasted = takeClipboardCopy()
    expect(pasted).toEqual({ label: 'A', actions: [{ id: expect.any(String), type: 'a.b' }] })
    expect(pasted.actions[0].id).not.toBe('x1')
    // Mutating the paste does not contaminate the clipboard.
    pasted.actions[0].type = 'c.d'
    expect(takeClipboardCopy()?.actions[0].type).toBe('a.b')
  })

  it('cloneButtonData regenera pressActions/rules/looks', () => {
    const out = cloneButtonData({
      actions: [{ id: 'a1' }],
      pressActions: { click: [{ id: 'c1' }], double: [{ id: 'd1' }] },
      rules: [{ id: 'r1' }],
      looks: [{ id: 'l1' }],
    })
    expect(out.actions[0].id).not.toBe('a1')
    expect(out.pressActions.click[0].id).not.toBe('c1')
    expect(out.rules[0].id).not.toBe('r1')
    expect(out.looks[0].id).not.toBe('l1')
  })
})
