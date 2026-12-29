import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import {
  computePendingPlugins,
  pluginNeedsConfiguration,
  pluginSettingsFields,
} from '../utils/pluginSettings'
import PluginsPane from '../components/bundeck/PluginsPane.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

const HA_SCHEMA = {
  properties: {
    baseUrl: { type: 'string', title: 'URL base', description: 'Ayuda de la URL' },
    token: { type: 'string', title: 'Token', format: 'password' },
    timeoutMs: { type: 'number', title: 'Timeout' },
  },
  required: ['baseUrl', 'token'],
}

describe('computePendingPlugins (fuente única)', () => {
  it('requerido vacío = pendiente con descriptor real; relleno = no pendiente', () => {
    const pending = computePendingPlugins([
      { id: 'homeassistant', name: 'Home Assistant', schema: HA_SCHEMA, values: { baseUrl: 'http://ha:8123' } },
    ])
    expect(pending).toHaveLength(1)
    expect(pending[0].missingKeys).toEqual(['token'])
    expect(pending[0].fields).toEqual([
      expect.objectContaining({ key: 'token', title: 'Token', secret: true, required: true }),
    ])

    expect(computePendingPlugins([
      { id: 'homeassistant', schema: HA_SCHEMA, values: { baseUrl: 'http://ha:8123', token: 'tok' } },
    ])).toEqual([])
  })

  it('sin requerido declarado nunca es pendiente, aunque todo esté vacío', () => {
    expect(computePendingPlugins([
      { id: 'obs', schema: { properties: { host: { type: 'string' } }, required: [] }, values: {} },
      { id: 'weather', schema: null, values: {} },
      { id: 'shell', values: {} },
    ])).toEqual([])
    expect(pluginNeedsConfiguration({ id: 'obs', schema: { properties: {}, required: [] }, values: {} })).toBe(false)
  })

  it('override requiresConfiguration=false y espacios en blanco cuentan vacío', () => {
    expect(computePendingPlugins([
      { id: 'homeassistant', schema: HA_SCHEMA, values: {}, requiresConfiguration: false },
    ])).toEqual([])
    expect(computePendingPlugins([
      { id: 'homeassistant', schema: HA_SCHEMA, values: { baseUrl: '  ', token: 'tok' } },
    ])[0].missingKeys).toEqual(['baseUrl'])
  })

  it('missing calculado por el daemon manda cuando el esquema no declara required (Discord)', () => {
    const schema = { properties: { clientId: { type: 'string', title: 'Client ID' }, accessToken: { type: 'string', title: 'Token' } }, required: [] }
    const pending = computePendingPlugins([
      { id: 'discord', schema, values: {}, missing: ['accessToken'], secretFields: ['accessToken'] },
    ])
    expect(pending).toHaveLength(1)
    expect(pending[0].missingKeys).toEqual(['accessToken'])
    expect(pending[0].fields[0]).toEqual(expect.objectContaining({ key: 'accessToken', secret: true }))
    // Al rellenar (valores efectivos fusionados) deja de ser pendiente.
    expect(computePendingPlugins([
      { id: 'discord', schema, values: { accessToken: 'tok' }, missing: ['accessToken'] },
    ])).toEqual([])
  })

  it('pluginSettingsFields: mismos descriptores que el diálogo (secreto por formato y por nombre)', () => {
    const fields = pluginSettingsFields(HA_SCHEMA, ['token'])
    expect(fields.map((f) => f.key)).toEqual(['baseUrl', 'token', 'timeoutMs'])
    expect(fields[0]).toEqual(expect.objectContaining({ title: 'URL base', description: 'Ayuda de la URL', required: true, secret: false }))
    expect(fields[1].secret).toBe(true)
    const hue = pluginSettingsFields({ properties: { apiKey: { type: 'string', title: 'API key' } }, required: ['apiKey'] })
    expect(hue[0].secret).toBe(true)
  })

  it('precedencia 3.0: missing del servidor manda (vacío = configurado aunque el esquema declare required)', () => {
    // El daemon ya calculó con valores reales: missing=[] ⇒ no pendiente,
    // aunque localmente (sin values) el esquema pediría el campo.
    expect(computePendingPlugins([
      { id: 'homeassistant', schema: HA_SCHEMA, values: {}, missing: [] },
    ])).toEqual([])
    // Y al revés: missing presente aunque el esquema no declare required.
    expect(computePendingPlugins([
      { id: 'discord', schema: { properties: {}, required: [] }, values: {}, missing: ['accessToken'] },
    ])).toHaveLength(1)
  })

  it('mezcla: solo los requeridos sin rellenar, por plugin', () => {
    const pending = computePendingPlugins([
      { id: 'homeassistant', schema: HA_SCHEMA, values: {} },
      { id: 'obs', schema: { properties: { host: {} }, required: [] }, values: {} },
      { id: 'spotify', schema: { properties: { token: { type: 'string' } }, required: ['token'] }, values: { token: 'x' } },
    ])
    expect(pending.map((p) => p.id)).toEqual(['homeassistant'])
    expect(pending[0].missingKeys).toEqual(['baseUrl', 'token'])
  })
})

describe('PluginsPane: badge con la misma función', () => {
  it('muestra Falta configurar solo en el plugin pendiente', () => {
    const detailed = [
      {
        id: 'homeassistant', name: 'Home Assistant', version: '1', author: 'BunDeck',
        enabled: true, loaded: true, status: 'active', lastError: null, sourceType: 'builtin',
        actionsCount: 3, requiresConfiguration: true, configured: false, missing: ['token'],
        manifest: { id: 'homeassistant', settingsSchema: HA_SCHEMA },
      },
      {
        id: 'shell', name: 'Shell', version: '1', author: 'BunDeck',
        enabled: true, loaded: true, status: 'active', lastError: null, sourceType: 'builtin',
        actionsCount: 1, requiresConfiguration: false, configured: true, missing: [],
        manifest: { id: 'shell', settingsSchema: { properties: {}, required: [] } },
      },
    ]
    const w = mount(PluginsPane, { props: { detailed, busyId: null } })
    const badges = w.findAll('[data-cy="bd-plugin-needs-config"]')
    expect(badges).toHaveLength(1)
    expect(badges[0].text()).toContain('bd.pluginNeedsConfig')
    w.unmount()
  })
})
