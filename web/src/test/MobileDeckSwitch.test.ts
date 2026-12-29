import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import MobileDeck from '../components/bundeck/MobileDeck.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const seed = () => {
  localStorage.setItem('bundeck:deck-layouts-v1', JSON.stringify([
    { id: 'l1', name: 'Uno', cols: 3, rows: 2, widgets: [] },
    { id: 'l2', name: 'Dos', cols: 3, rows: 2, widgets: [] },
  ]))
}

const at = (href: string) => {
  Object.defineProperty(window, 'location', {
    value: { href, protocol: 'http:', hostname: 'x', host: 'x' },
    writable: true,
  })
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true }) as any))
})

describe('MobileDeck: cambio de panel táctil', () => {
  it('respeta el layout del QR y ofrece selector entre paneles', () => {
    seed()
    at('http://x/use?layout=l2')
    const wrapper = mount(MobileDeck)
    expect(wrapper.find('h1').text()).toBe('Dos')
    expect(wrapper.find('[data-cy="bd-mobile-bar"]').exists()).toBe(true)
    const select = wrapper.find('[data-cy="bd-mobile-layout"]')
    expect((select.element as HTMLSelectElement).value).toBe('l2')
    wrapper.unmount()
  })

  it('el selector y las flechas cambian de panel', async () => {
    seed()
    at('http://x/use?layout=l1')
    const wrapper = mount(MobileDeck)
    await wrapper.find('[data-cy="bd-mobile-next"]').trigger('click')
    expect(wrapper.find('h1').text()).toBe('Dos')
    await wrapper.find('[data-cy="bd-mobile-prev"]').trigger('click')
    expect(wrapper.find('h1').text()).toBe('Uno')
    // En el primero no se puede retroceder; en el último, avanzar.
    expect((wrapper.find('[data-cy="bd-mobile-prev"]').element as HTMLButtonElement).disabled).toBe(true)
    await wrapper.find('[data-cy="bd-mobile-layout"]').setValue('l2')
    expect(wrapper.find('h1').text()).toBe('Dos')
    expect((wrapper.find('[data-cy="bd-mobile-next"]').element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('con un solo panel no hay barra de cambio', () => {
    localStorage.setItem('bundeck:deck-layouts-v1', JSON.stringify([
      { id: 'solo', name: 'Solo', cols: 2, rows: 2, widgets: [] },
    ]))
    at('http://x/use')
    const wrapper = mount(MobileDeck)
    expect(wrapper.find('h1').text()).toBe('Solo')
    expect(wrapper.find('[data-cy="bd-mobile-bar"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
