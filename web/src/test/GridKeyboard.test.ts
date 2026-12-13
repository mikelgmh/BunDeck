import { describe, it, expect } from 'vitest'
import { interpretGridKey, gridShortcutList } from '../composables/useGridKeyboard'

describe('useGridKeyboard: atajos del grid', () => {
  it('Supr/Retroceso eliminan solo con selección', () => {
    expect(interpretGridKey('Delete', {}, { hasSelection: true })).toBe('delete')
    expect(interpretGridKey('Backspace', {}, { hasSelection: true })).toBe('delete')
    expect(interpretGridKey('Delete', {}, { hasSelection: false })).toBeNull()
  })

  it('Ctrl+D / Cmd+D duplican (con preventDefault en el grid)', () => {
    expect(interpretGridKey('d', { ctrlKey: true }, { hasSelection: true })).toBe('duplicate')
    expect(interpretGridKey('D', { metaKey: true }, { hasSelection: true })).toBe('duplicate')
    expect(interpretGridKey('d', {}, { hasSelection: true })).toBeNull()
    expect(interpretGridKey('d', { ctrlKey: true }, { hasSelection: false })).toBeNull()
  })

  it('Esc deselecciona sin editar', () => {
    expect(interpretGridKey('Escape', {}, { hasSelection: true })).toBe('deselect')
    expect(interpretGridKey('Escape', {}, { hasSelection: false })).toBe('deselect')
  })

  it('en solo-uso el teclado no edita (salvo Esc)', () => {
    expect(interpretGridKey('Delete', {}, { hasSelection: true, readonly: true })).toBeNull()
    expect(interpretGridKey('d', { ctrlKey: true }, { hasSelection: true, readonly: true })).toBeNull()
  })

  it('la lista de atajos documenta los 4 gestos', () => {
    expect(gridShortcutList().map((s) => s.action)).toEqual(['move', 'delete', 'duplicate', 'deselect'])
  })
})
