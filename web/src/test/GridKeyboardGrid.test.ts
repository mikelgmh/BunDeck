import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import DeckLayoutGrid from '../components/bundeck/DeckLayoutGrid.vue'
import { duplicateWidget } from '../composables/useDeckLayouts'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

const mk = (over: any = {}) => ({
  id: 'l1',
  name: 'L',
  cols: 4,
  rows: 3,
  widgets: [
    { id: 'a', kind: 'action', x: 0, y: 0, w: 1, h: 1, label: 'Go' },
  ],
  ...over,
}) as any

describe('DeckLayoutGrid: teclado de edición', () => {
  it('Supr elimina la selección', async () => {
    const wrapper = mount(DeckLayoutGrid, { props: { layout: mk(), selectedWidgetId: 'a' } })
    await wrapper.find('[data-cy="bd-deck-plate"]').trigger('keydown', { key: 'Delete' })
    expect(wrapper.emitted('remove-widget')).toEqual([['a']])
    wrapper.unmount()
  })

  it('Ctrl+D duplica (con preventDefault: es el marcador del navegador)', async () => {
    const wrapper = mount(DeckLayoutGrid, { props: { layout: mk(), selectedWidgetId: 'a' } })
    await wrapper.find('[data-cy="bd-deck-plate"]').trigger('keydown', { key: 'd', ctrlKey: true })
    expect(wrapper.emitted('widget-duplicate')).toEqual([['a']])
    wrapper.unmount()
  })

  it('Esc deselecciona', async () => {
    const wrapper = mount(DeckLayoutGrid, { props: { layout: mk(), selectedWidgetId: 'a' } })
    await wrapper.find('[data-cy="bd-deck-plate"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('widget-select')).toEqual([[null]])
    wrapper.unmount()
  })

  it('sin selección o en solo-uso no edita', async () => {
    const noSel = mount(DeckLayoutGrid, { props: { layout: mk() } })
    await noSel.find('[data-cy="bd-deck-plate"]').trigger('keydown', { key: 'Delete' })
    expect(noSel.emitted('remove-widget')).toBeFalsy()
    noSel.unmount()
    const ro = mount(DeckLayoutGrid, { props: { layout: mk(), selectedWidgetId: 'a', readonly: true } })
    await ro.find('[data-cy="bd-deck-plate"]').trigger('keydown', { key: 'Delete' })
    await ro.find('[data-cy="bd-deck-plate"]').trigger('keydown', { key: 'd', ctrlKey: true })
    expect(ro.emitted('remove-widget')).toBeFalsy()
    expect(ro.emitted('widget-duplicate')).toBeFalsy()
    ro.unmount()
  })
})

describe('duplicateWidget', () => {
  it('clona con id nuevo y desplaza', () => {
    const out = duplicateWidget(mk(), 'a')
    expect(out.widgets).toHaveLength(2)
    const copy = out.widgets[1]
    expect(copy.id).not.toBe('a')
    expect(copy.kind).toBe('action')
    expect(copy.label).toBe('Go')
  })

  it('id desconocido no toca nada', () => {
    expect(duplicateWidget(mk(), 'zzz').widgets).toHaveLength(1)
  })
})
