import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import SettingsDialog from '../components/bundeck/SettingsDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({ t: (key: string) => String(key) }),
}))

// jsdom does not implement the <dialog>'s showModal/close nor scrollTo.
beforeEach(() => {
  ;(HTMLDialogElement.prototype as any).showModal = vi.fn()
  ;(HTMLDialogElement.prototype as any).close = vi.fn()
  ;(Element.prototype as any).scrollTo = vi.fn()
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const mountAbout = () =>
  mount(SettingsDialog, {
    props: { currentLocale: 'es', showUpdates: false, profiles: [] },
  })

const showAboutWith = async (version: string, status: any) => {
  const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.includes('/update/status')) return { ok: true, json: async () => status } as any
    if (u.includes('/api/v1/version')) return { ok: true, json: async () => ({ version }) } as any
    if (u.includes('/settings')) return { ok: true, json: async () => ({ value: 'false' }) } as any
    return { ok: false, status: 404, json: async () => ({}) } as any
  })
  const wrapper = mountAbout()
  ;(wrapper.vm as any).show('about')
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('SettingsDialog: diagnóstico de versión (en uso / instalada / pendiente)', () => {
  it('muestra en uso, instalada y pendiente con data-cy', async () => {
    const wrapper = await showAboutWith('1.33.0', {
      managed: true,
      current: '1.33.0',
      active: '1.33.0',
      pending: null,
    })
    expect(wrapper.find('[data-cy="bd-version-running"]').text()).toContain('v1.33.0')
    expect(wrapper.find('[data-cy="bd-version-active"]').text()).toContain('v1.33.0')
    expect(wrapper.find('[data-cy="bd-version-pending"]').exists()).toBe(true)
    // With no divergence there is no notice.
    expect(wrapper.find('[data-cy="bd-version-mismatch"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('current≠active se ve a simple vista (zombie / exe sin reemplazar)', async () => {
    const wrapper = await showAboutWith('1.30.0', {
      managed: true,
      current: '1.30.0',
      active: '1.33.0',
      pending: '1.33.0',
    })
    expect(wrapper.find('[data-cy="bd-version-running"]').text()).toContain('v1.30.0')
    expect(wrapper.find('[data-cy="bd-version-active"]').text()).toContain('v1.33.0')
    expect(wrapper.find('[data-cy="bd-version-pending"]').text()).toContain('v1.33.0')
    const warn = wrapper.find('[data-cy="bd-version-mismatch"]')
    expect(warn.exists()).toBe(true)
    wrapper.unmount()
  })

  it('instalación no gestionada lo indica en vez de avisar de mismatch', async () => {
    const wrapper = await showAboutWith('1.33.0', {
      managed: false,
      current: '1.33.0',
      active: null,
      pending: null,
    })
    expect(wrapper.find('[data-cy="bd-version-mismatch"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-version-unmanaged"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('error fail-loud del launcher se muestra sin ocultar el mismatch', async () => {
    const wrapper = await showAboutWith('1.30.0', {
      managed: true,
      current: '1.30.0',
      active: '1.33.0',
      pending: null,
      download: { error: 'versión fantasma: el binario en disco no corresponde a active.json — reinstalar' },
    })
    expect(wrapper.find('[data-cy="bd-version-mismatch"]').exists()).toBe(true)
    const stale = wrapper.find('[data-cy="bd-version-stale-error"]')
    expect(stale.exists()).toBe(true)
    expect(stale.text()).toContain('versión fantasma')
    wrapper.unmount()
  })

  it('sin error del launcher no hay aviso stale', async () => {
    const wrapper = await showAboutWith('1.33.0', {
      managed: true,
      current: '1.33.0',
      active: '1.33.0',
      pending: null,
      download: null,
    })
    expect(wrapper.find('[data-cy="bd-version-stale-error"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
