import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import OnboardingSettingsStep from '../components/bundeck/OnboardingSettingsStep.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${params.n}` : key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const HA_BUNDLE = {
  schema: {
    properties: {
      baseUrl: { type: 'string', title: 'URL base', description: 'Ayuda HA' },
      token: { type: 'string', title: 'Token', format: 'password' },
      timeoutMs: { type: 'number', title: 'Timeout' },
    },
    required: ['baseUrl', 'token'],
  },
  values: {},
  secretFields: ['token'],
  missing: ['baseUrl', 'token'],
  requiresConfiguration: true,
}

const OBS_BUNDLE = {
  schema: { properties: { host: { type: 'string', title: 'Host' }, port: { type: 'number', title: 'Puerto' } }, required: [] },
  values: {}, secretFields: [], missing: [], requiresConfiguration: false,
}

const SPOTIFY_BUNDLE = {
  schema: { properties: { token: { type: 'string', title: 'Token', format: 'password' } }, required: ['token'] },
  values: { token: 'ya-hay' }, secretFields: ['token'], missing: [], requiresConfiguration: true,
}

let putValues: Array<{ id: string; values: any }> = []
let savedValues: Record<string, Record<string, any>> = {}
let falloFails = true

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const method = String(init?.method ?? 'GET').toUpperCase()
    const json = (data: unknown, ok = true, status = 200) => ({
      ok, status, json: async () => data, text: async () => '',
    } as any)
    if (method === 'PUT' && u.includes('/plugins/') && u.includes('/settings')) {
      const id = decodeURIComponent(u.split('/plugins/')[1].split('/')[0])
      const body = JSON.parse(String(init?.body ?? '{}'))
      putValues.push({ id, values: body.values })
      savedValues[id] = { ...(savedValues[id] ?? {}), ...body.values }
      const required = id === 'homeassistant' ? ['baseUrl', 'token'] : []
      const merged = { ...(id === 'homeassistant' ? HA_BUNDLE.values : {}), ...savedValues[id] }
      const missing = required.filter((k) => !String(merged[k] ?? '').trim())
      if (missing.length) return json({ error: `Ajuste requerido: ${missing[0]}` }, false, 400)
      return json({ success: true, values: merged })
    }
    if (u.includes('/plugins/fallo/settings')) {
      if (falloFails) throw new Error('bundle caído')
      return json(OBS_BUNDLE)
    }
    if (u.includes('/plugins/laterplug/settings')) return json({
      schema: { properties: { token: { type: 'string', title: 'Token' } }, required: ['token'] },
      values: {}, secretFields: [], missing: ['token'], requiresConfiguration: true,
    })
    if (u.includes('/plugins/homeassistant/settings')) return json(HA_BUNDLE)
    if (u.includes('/plugins/spotify/settings')) return json(SPOTIFY_BUNDLE)
    if (u.includes('/plugins/obs/settings')) return json(OBS_BUNDLE)
    return json({})
  }))
}

beforeEach(() => {
  putValues = []
  savedValues = {}
  falloFails = true
  stubFetch()
})

const mountStep = (chosen = ['homeassistant', 'obs', 'spotify']) =>
  mount(OnboardingSettingsStep, {
    props: { apiBase: 'http://daemon/api/v1', chosenPluginIds: chosen, active: true, pluginNames: { homeassistant: 'Home Assistant' } },
  })

describe('OnboardingSettingsStep (2.4)', () => {
  it('solo lista plugins elegidos pendientes y solo sus campos requeridos', async () => {
    const w = mountStep()
    await flushPromises()
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-settings-plugin-homeassistant"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-settings-plugin-obs"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-onboarding-settings-plugin-spotify"]').exists()).toBe(false)
    // Solo requeridos: timeoutMs (no requerido) no se muestra.
    expect(w.find('[data-cy="bd-onboarding-settings-field-homeassistant-baseUrl"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-settings-field-homeassistant-token"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-settings-field-homeassistant-timeoutMs"]').exists()).toBe(false)
    expect(w.text()).toContain('Ayuda HA')
    expect(w.find('[data-cy="bd-onboarding-settings-count"]').text()).toBe('bd.onboardingSettingsPendingCount:2')
    w.unmount()
  })

  it('rellenar: el guardado inmediato completa al segundo campo, el plugin sale y el contador baja a cero', async () => {
    const w = mountStep()
    await flushPromises()
    await flushPromises()

    const baseUrl = w.find('[data-cy="bd-onboarding-settings-field-homeassistant-baseUrl"]')
    await baseUrl.setValue('http://ha:8123')
    await flushPromises()
    // El daemon rechaza el merge incompleto (contrato vigente): sigue pendiente.
    expect(putValues).toContainEqual({ id: 'homeassistant', values: { baseUrl: 'http://ha:8123' } })
    expect(w.find('[data-cy="bd-onboarding-settings-plugin-homeassistant"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-settings-count"]').text()).toBe('bd.onboardingSettingsPendingCount:1')

    const token = w.find('[data-cy="bd-onboarding-settings-field-homeassistant-token"]')
    await token.setValue('tok-secreto')
    await flushPromises()
    await flushPromises()
    expect(putValues[putValues.length - 1]).toEqual({
      id: 'homeassistant',
      values: { baseUrl: 'http://ha:8123', token: 'tok-secreto' },
    })
    expect(w.find('[data-cy="bd-onboarding-settings-plugin-homeassistant"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-onboarding-settings-alldone"]').exists()).toBe(true)
    const counts = (w.emitted('pending-change') ?? []).map((c) => c[0])
    expect(counts[counts.length - 1]).toBe(0)
    w.unmount()
  })

  it('fallo parcial de un bundle: aviso con Reintentar que de verdad reintenta', async () => {
    const w = mountStep(['homeassistant', 'fallo'])
    await flushPromises()
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-settings-partial-error"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-settings-plugin-homeassistant"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-settings-retry-failed"]').exists()).toBe(true)

    falloFails = false
    await w.find('[data-cy="bd-onboarding-settings-retry-failed"]').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-settings-retry-failed"]').exists()).toBe(false)
    w.unmount()
  })

  it('W4: el pendiente no elegido va colapsado en «Después» y el contador solo cuenta elegidos', async () => {
    const w = mount(OnboardingSettingsStep, {
      props: {
        apiBase: 'http://daemon/api/v1',
        chosenPluginIds: ['homeassistant'],
        laterPluginIds: ['laterplug'],
        active: true,
        pluginNames: { homeassistant: 'Home Assistant', laterplug: 'Later Plug' },
      },
    })
    await flushPromises()
    await flushPromises()
    // Elegido visible fuera del colapsado…
    expect(w.find('[data-cy="bd-onboarding-settings-plugin-homeassistant"]').exists()).toBe(true)
    const later = w.find('[data-cy="bd-onboarding-settings-later"]')
    expect(later.exists()).toBe(true)
    expect(later.text()).toContain('bd.onboardingSettingsLater')
    expect(later.find('[data-cy="bd-onboarding-settings-later-plugin-laterplug"]').exists()).toBe(true)
    expect(later.find('[data-cy="bd-onboarding-settings-plugin-homeassistant"]').exists()).toBe(false)
    // …y el contador (paso/rail) cuenta SOLO los 2 requeridos del elegido.
    expect(w.find('[data-cy="bd-onboarding-settings-count"]').text()).toBe('bd.onboardingSettingsPendingCount:2')
    const counts = (w.emitted('pending-change') ?? []).map((c) => c[0])
    expect(counts[counts.length - 1]).toBe(2)
    w.unmount()
  })

  it('vacío claro cuando ningún elegido está pendiente', async () => {
    const w = mountStep(['obs', 'spotify'])
    await flushPromises()
    await flushPromises()
    expect(w.find('[data-cy="bd-onboarding-settings-alldone"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-settings-count"]').exists()).toBe(false)
    w.unmount()
  })
})
