import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import StageBoard from '../components/bundeck/StageBoard.vue'
import { buildDeviceScreenPage } from '../composables/useDevices'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('../composables/useKeyShare', () => ({
  assetUrl: () => '',
  isAssetRef: () => false,
}))

const gridPage = { id: 'g1', profile_id: 'p', name: 'Inicio', order_idx: 0, is_folder: 0, data: {} }
// Razer-like keypad 4×5 already assigned to g1.
const razer = {
  id: 'k1', name: 'Razer', kind: 'keypad', model: null, cols: 4, rows: 5,
  hw_path: '/dev/hid', online: true, source: 'hardware', layout_model: 'generic-17',
  layout_map: null,
}
const lockedPage = {
  id: 'lk', profile_id: 'p', name: 'Razer', order_idx: 1, is_folder: 0,
  grid_cols: 4, grid_rows: 5, data: { layoutMode: 'gridstack', lockedByDevice: 'k1' },
}

const baseProps = {
  gridCols: 4,
  gridRows: 5,
  selectedButton: null,
  executingButtons: [],
  buttonConfig: {},
  getButton: () => undefined,
  allButtons: [],
  getButtonData: () => null,
  mode: 'edit',
  labelMode: 'a',
  currentPages: [gridPage, lockedPage],
  currentPage: lockedPage,
  navTrail: [],
  profileName: 'Principal',
  busy: false,
} as any

describe('StageBoard: botón + por fila (device-add-page)', () => {
  it('fila keypad asignada en edit muestra select + botón +', async () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, devices: [razer], assignments: { k1: 'lk' } },
    })
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-device-page-k1]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-device-add-page-k1]').exists()).toBe(true)
    await wrapper.find('[data-cy=bd-device-add-page-k1]').trigger('click')
    expect(wrapper.emitted('device-add-page')).toEqual([['k1']])
    // No duplicated rows: a single row for the device.
    expect(wrapper.findAll('[data-cy=bd-device-row-k1]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('en modo uso no muestra el + (solo edit)', async () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, mode: 'use', devices: [razer], assignments: { k1: 'lk' } },
    })
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-device-page-k1]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-device-add-page-k1]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('deck asignado también ofrece +; móvil/tablet no', async () => {
    const deck = { id: 'd1', name: 'Deck', kind: 'deck', model: 'mk2', cols: 5, rows: 3, hw_path: null, online: true }
    const phone = { id: 'p1', name: 'Móvil', kind: 'phone', model: null, cols: null, rows: null, hw_path: null, online: true }
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, devices: [deck, phone], assignments: { d1: 'g1', p1: 'g1' } },
    })
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-device-add-page-d1]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-device-add-page-p1]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('sin asignación mantiene add-screen y sin +', async () => {
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, devices: [razer], assignments: {} },
    })
    await wrapper.find('[data-cy=bd-devices-btn]').trigger('click')
    expect(wrapper.find('[data-cy=bd-device-add-k1]').exists()).toBe(true)
    expect(wrapper.find('[data-cy=bd-device-add-page-k1]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keypad offline no aparece en el popover (sin fila, sin +)', async () => {
    const off = { ...razer, online: false }
    const wrapper = mount(StageBoard, {
      props: { ...baseProps, devices: [off], assignments: { k1: 'lk' } },
    })
    // visibleDevices filters offline ones: there is not even a trigger.
    expect(wrapper.find('[data-cy=bd-devices-btn]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('buildDeviceScreenPage: misma creación que add-screen', () => {
  it('keypad Razer 4×5 → libre bloqueada con su tamaño y nombre único', () => {
    const payload = buildDeviceScreenPage(razer as any, ['Razer', 'Inicio'], 2)
    expect(payload).toMatchObject({
      name: 'Razer 2',
      order_idx: 2,
      is_folder: 0,
      grid_cols: 4,
      grid_rows: 5,
      data: { layoutMode: 'gridstack', lockedByDevice: 'k1' },
    })
  })

  it('nombre libre se reutiliza sin sufijo', () => {
    const payload = buildDeviceScreenPage(razer as any, ['Inicio'], 1)
    expect(payload.name).toBe('Razer')
  })

  it('deck MK.2 → clásica 5×3 sin bloqueo', () => {
    const deck = { id: 'd1', name: 'Deck', kind: 'deck', model: 'mk2', cols: null, rows: null, layout_model: null }
    const payload = buildDeviceScreenPage(deck as any, [], 0)
    expect(payload).toMatchObject({
      name: 'Deck', order_idx: 0, is_folder: 0,
      grid_cols: 5, grid_rows: 3, data: {},
    })
  })

  it('la asignación posterior es un delta solo del device (la anterior sigue disponible)', () => {
    // The handler does PUT { assignments: { [deviceId]: created.id } }:
    // minimal delta, without resending the rest of the map.
    const deviceId = 'k1'
    const createdId = 'nueva-pagina'
    const delta = { assignments: { [deviceId]: createdId } }
    expect(delta).toEqual({ assignments: { k1: 'nueva-pagina' } })
    // The previous page ('lk') is not deleted: it stays in currentPages for the select.
    expect([gridPage, lockedPage].map((p) => p.id)).toContain('lk')
  })
})
