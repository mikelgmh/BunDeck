import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import IconPickerDialog from '../components/bundeck/IconPickerDialog.vue'
import { pushIconRecent } from '../composables/useIconSuggest'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

function stubDialog(el: HTMLDialogElement | null) {
  if (!el) return
  if (!('showModal' in el) || typeof (el as any).showModal !== 'function') {
    ;(el as any).showModal = vi.fn()
  } else {
    vi.spyOn(el, 'showModal' as any).mockImplementation(() => {})
  }
  if (!('close' in el) || typeof (el as any).close !== 'function') {
    ;(el as any).close = vi.fn()
  } else {
    vi.spyOn(el, 'close').mockImplementation(() => {})
  }
}

describe('IconPickerDialog: sugerencias, recientes y búsqueda ES', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  async function openDialog(actionType: string | null) {
    const wrapper = mount(IconPickerDialog, {
      props: { current: '', actionType },
      attachTo: document.body,
    })
    stubDialog(wrapper.find('dialog').element as HTMLDialogElement)
    ;(wrapper.vm as any).show('icons')
    await flushPromises()
    await flushPromises()
    return wrapper
  }

  it('sugiere iconos según la acción', async () => {
    const wrapper = await openDialog('discord.toggle-mute')
    const suggest = wrapper.find('[data-cy="bd-icon-suggest"]')
    expect(suggest.exists()).toBe(true)
    const labels = suggest.findAll('button').map((b) => b.attributes('aria-label'))
    expect(labels).toContain('mic')
    wrapper.unmount()
  })

  it('sin acción no hay sugerencias', async () => {
    const wrapper = await openDialog(null)
    expect(wrapper.find('[data-cy="bd-icon-suggest"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('muestra recientes y la búsqueda entiende español', async () => {
    pushIconRecent('Sun')
    const wrapper = await openDialog(null)
    expect(wrapper.find('[data-cy="bd-icon-recents"]').exists()).toBe(true)
    await wrapper.find('#bd-iq').setValue('microfono')
    await flushPromises()
    // Recientes se ocultan al buscar; mic-off aparece por alias.
    expect(wrapper.find('[data-cy="bd-icon-recents"]').exists()).toBe(false)
    const titles = wrapper.findAll('.bd-ig button').map((b) => b.attributes('title'))
    expect(titles).toContain('mic-off')
    wrapper.unmount()
  })

  it('elegir guarda en recientes', async () => {
    const wrapper = await openDialog('timer.start')
    const btn = wrapper.find('[data-cy="bd-icon-suggest"] button')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    expect(wrapper.emitted('pick')).toBeTruthy()
    const stored = JSON.parse(localStorage.getItem('bundeck:icon-recents-v1') ?? '[]')
    expect(stored.length).toBeGreaterThan(0)
    wrapper.unmount()
  })
})
