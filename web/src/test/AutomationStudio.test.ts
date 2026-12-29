import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import AutomationStudio from '../components/bundeck/AutomationStudio.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: any) =>
      params ? `${key}:${Object.values(params).join('|')}` : key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

// usePluginLocale real toca stores; se simplifica a identidad (como otros tests de pane).
vi.mock('../composables/usePluginLocale', () => ({
  usePluginLocale: () => ({
    currentLocale: { value: 'es' },
    localizeActionField: (_f: any, fallback: any) => fallback ?? '',
    localizeManifestField: (_f: any, fallback: any) => fallback ?? '',
    manifestField: (_type: string, _key: string) => undefined,
  }),
}))

const NOW_S = Math.floor(Date.now() / 1000)

const AUTOS = [
  {
    id: 'auto-1', name: 'Por la mañana', enabled: true,
    trigger: { kind: 'time', at: '09:00', days: [1, 2, 3, 4, 5] },
    nodes: [
      { kind: 'action', type: 'local.toast', parameters: { text: 'hola' } },
      { kind: 'script', scriptId: 'scr-1' },
    ],
    created_at: 1, updated_at: 1,
  },
  {
    id: 'auto-2', name: 'Pausada', enabled: false,
    trigger: { kind: 'event', event: 'media.play' },
    nodes: [{ kind: 'action', type: 'local.toast', parameters: { text: 'x' } }],
    created_at: 1, updated_at: 1,
  },
  {
    id: 'auto-3', name: 'Con control', enabled: true,
    trigger: { kind: 'start' },
    nodes: [
      { kind: 'if', cond: 'contador > 1', then: [{ kind: 'log', message: 'si' }], else: [] },
      { kind: 'action', type: 'local.toast', parameters: { text: 'fin' } },
    ],
    created_at: 1, updated_at: 1,
  },
]

const SCRIPTS = [
  {
    id: 'scr-1', name: 'Saludar', inputs: [],
    nodes: [
      { kind: 'action', type: 'local.toast', parameters: { text: 'uno' } },
      { kind: 'action', type: 'local.toast', parameters: { text: 'dos' } },
    ],
    created_at: 1, updated_at: 1,
  },
]

const ACTIVITY = {
  runs: [
    { id: 'auto-1', name: 'Por la mañana', label: 'automation:auto-1', at: NOW_S - 60, ms: 12, status: 'finished', source: 'trigger', times: null, errors: [] },
    { id: 'auto-2', name: 'Pausada', label: 'automation:auto-2', at: NOW_S - 120, ms: 3, status: 'error', source: 'manual', times: 3, errors: ['boom'] },
  ],
  running: [] as string[],
}

const calls: Array<{ url: string; method: string; body?: any }> = []
let failNextPut = false

function mockFetch() {
  calls.length = 0
  failNextPut = false
  return vi.fn(async (url: string, init: any = {}) => {
    const u = String(url)
    const method = String(init.method ?? 'GET').toUpperCase()
    let body: any
    try { body = init.body ? JSON.parse(init.body) : undefined } catch { body = undefined }
    calls.push({ url: u, method, body })
    const json = (data: any, status = 200) => ({ ok: status < 400, status, json: async () => data })
    if (u.endsWith('/flow-automations/activity')) return json(ACTIVITY)
    if (u.endsWith('/flow-automations') && method === 'GET') return json(AUTOS)
    if (u.endsWith('/flow-automations') && method === 'POST') return json({ ...body, id: body?.id ?? 'auto-new' }, 201)
    const autoMatch = u.match(/\/flow-automations\/([^/]+)(\/run|\/stop)?$/)
    if (autoMatch) {
      if (autoMatch[2] === '/run') return json({ success: true, runId: 'run-1', errors: [] })
      if (autoMatch[2] === '/stop') return json({ stopped: true })
      if (method === 'PUT') {
        if (failNextPut) { failNextPut = false; return json({ error: 'Trigger time: at debe ser HH:MM válido' }, 400) }
        return json({ ...body, id: autoMatch[1] })
      }
      if (method === 'DELETE') return json({ ok: true })
    }
    if (u.endsWith('/flow-scripts') && method === 'GET') return json(SCRIPTS)
    if (u.endsWith('/flow-scripts') && method === 'POST') return json({ ...body, id: body?.id ?? 'scr-new' }, 201)
    const scrMatch = u.match(/\/flow-scripts\/([^/]+)$/)
    if (scrMatch) {
      if (method === 'PUT') return json({ ...body, id: scrMatch[1] })
      if (method === 'DELETE') return json({ ok: true })
    }
    if (u.endsWith('/webhooks')) return json([{ id: 'wh-1', name: 'Cine', token: 'a'.repeat(64), method: 'POST', enabled: 1, actions: [], trigger_count: 0, last_triggered_at: null }])
    if (u.endsWith('/network/ips')) return json({ ips: [] })
    if (u.endsWith('/profiles')) return json([{ id: 'p1', name: 'Perfil 1' }])
    if (u.includes('/pages')) return json([{ id: 'pg1', name: 'Página 1' }])
    if (u.includes('/buttons')) {
      return json([{
        id: 'b1', position: 0,
        data: {
          label: 'Temperatura',
          actions: [{
            type: 'http.api-poll',
            parameters: {
              url: 'https://api.example.com/temp', method: 'GET',
              headers: JSON.stringify({ Authorization: 'Bearer sekret' }),
              mappings: [{ path: 'tempC', varName: 'temp', type: 'numeric' }],
            },
          }],
        },
      }])
    }
    if (u.endsWith('/actions/execute')) return json({ success: true, result: {} })
    return json({}, 404)
  })
}

function dialogPolyfill() {
  if (typeof (HTMLDialogElement.prototype as any).showModal !== 'function') {
    ;(HTMLDialogElement.prototype as any).showModal = function (this: any) { this.setAttribute('open', '') }
  }
  if (typeof (HTMLDialogElement.prototype as any).close !== 'function') {
    ;(HTMLDialogElement.prototype as any).close = function (this: any) {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }
  }
}

const PLUGINS: any = [[
  'local',
  { actions: new Map([['toast', { name: 'Aviso' }], ['set-var', { name: 'Variable' }]]) },
]]

function mountStudio() {
  return mount(AutomationStudio, {
    attachTo: document.body,
    props: {
      apiBase: 'http://localhost:3001/api/v1',
      plugins: PLUGINS,
      detailed: [],
      availablePages: [{ id: 'pg1', name: 'Página 1' }],
    },
  })
}

const byCy = (w: any, cy: string) => w.find(`[data-cy="${cy}"]`)

beforeEach(() => {
  dialogPolyfill()
  vi.stubGlobal('fetch', mockFetch())
  window.history.replaceState(null, '', '/')
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('AutomationStudio: shell', () => {
  it('show() abre el diálogo, fija #automations, lista con descripciones y contadores', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    const dlg = byCy(w, 'bd-studio-dialog')
    expect(dlg.exists()).toBe(true)
    expect((dlg.element as HTMLDialogElement).open).toBe(true)
    expect(window.location.hash).toBe('#automations')
    const list = byCy(w, 'bd-studio-autolist')
    expect(list.exists()).toBe(true)
    expect(list.text()).toContain('Por la mañana')
    expect(list.text()).toContain('bd.studioAtDays')
    expect(byCy(w, 'bd-studio-tab-automations').text()).toContain('3')
    expect(byCy(w, 'bd-studio-tab-sequences').text()).toContain('1')
    // Dot de fallos hoy en Historial (hay un error en la actividad)
    expect(byCy(w, 'bd-studio-tab-history').find('.bd-studio-dot.bad').exists()).toBe(true)
    // Cerrar: restaura hash y limpia el open
    ;(w.vm as any).close()
    await flushPromises()
    expect(window.location.hash).toBe('')
    expect((dlg.element as HTMLDialogElement).open).toBe(false)
    w.unmount()
  })

  it('polling de actividad solo abierto y cleanup total al cerrar', async () => {
    vi.useFakeTimers()
    const w = mountStudio()
    const actCalls = () => calls.filter((c) => c.url.endsWith('/flow-automations/activity')).length
    ;(w.vm as any).show()
    await vi.waitFor(() => expect(actCalls()).toBeGreaterThanOrEqual(1))
    const before = actCalls()
    await vi.advanceTimersByTimeAsync(3000)
    expect(actCalls()).toBeGreaterThan(before)
    ;(w.vm as any).close()
    await flushPromises()
    const afterClose = actCalls()
    await vi.advanceTimersByTimeAsync(9000)
    expect(actCalls()).toBe(afterClose)
    w.unmount()
  })
})

describe('AutomationStudio: editor Flow', () => {
  it('cambiar trigger a intervalo y guardar persiste por PUT', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    expect((byCy(w, 'bd-studio-name').element as HTMLInputElement).value).toBe('Por la mañana')
    await byCy(w, 'bd-studio-trigger-change').trigger('click')
    await byCy(w, 'bd-studio-card-interval').trigger('click')
    await byCy(w, 'bd-studio-save').trigger('click')
    await flushPromises()
    const put = calls.find((c) => c.method === 'PUT' && c.url.includes('/flow-automations/auto-1'))
    expect(put).toBeTruthy()
    expect(put!.body.trigger).toEqual({ kind: 'interval', everyMin: 30 })
    w.unmount()
  })

  it('error 400 al guardar: inline, paso marcado y edición conservada', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    const name = byCy(w, 'bd-studio-name')
    await name.setValue('Nombre editado')
    failNextPut = true
    await byCy(w, 'bd-studio-save').trigger('click')
    await flushPromises()
    const err = byCy(w, 'bd-studio-save-error')
    expect(err.exists()).toBe(true)
    expect(err.text()).toContain('HH:MM')
    expect(w.find('.bd-studio-step.has-error').exists()).toBe(true)
    expect((byCy(w, 'bd-studio-name').element as HTMLInputElement).value).toBe('Nombre editado')
    w.unmount()
  })

  it('roundtrip neutro: guardar sin tocar Haz conserva nodos de control verbatim', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-auto-auto-3').trigger('click')
    await flushPromises()
    await byCy(w, 'bd-studio-save').trigger('click')
    await flushPromises()
    const put = calls.find((c) => c.method === 'PUT' && c.url.includes('/flow-automations/auto-3'))
    expect(put).toBeTruthy()
    expect(put!.body.nodes).toEqual(AUTOS[2].nodes)
    w.unmount()
  })

  it('borrar en dos clics: el primero no borra, el segundo sí', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-delete').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await byCy(w, 'bd-studio-delete').trigger('click')
    await flushPromises()
    expect(calls.some((c) => c.method === 'DELETE' && c.url.includes('/flow-automations/auto-1'))).toBe(true)
    w.unmount()
  })
})

describe('AutomationStudio: guía', () => {
  it('cancelar la guía no hace ningún POST', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-new').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-guide').exists()).toBe(true)
    // Cancelar desde la pantalla de elección: la guía desaparece y no hay POST.
    await byCy(w, 'bd-guide-cancel').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-guide').exists()).toBe(false)
    const posts = calls.filter((c) => c.method === 'POST' && c.url.includes('/flow-automations'))
    expect(posts.length).toBe(0)
    w.unmount()
  })

  it('guía completa: tarjeta → intervalo → activar crea con enabled true y auto-nombre', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-new').trigger('click')
    await flushPromises()
    await byCy(w, 'bd-guide-card-interval').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-guide-recap').text()).toContain('bd.studioEveryMinutes')
    await byCy(w, 'bd-guide-next').trigger('click')
    await flushPromises()
    // Añadir acción vía paleta real (mockeada por plugins)
    await byCy(w, 'bd-studio-add-action').trigger('click')
    await flushPromises()
    const item = w.find('[data-cy="bd-palette-item"]')
    expect(item.exists()).toBe(true)
    await item.trigger('click')
    await flushPromises()
    await byCy(w, 'bd-guide-next').trigger('click')
    await flushPromises()
    await byCy(w, 'bd-guide-activate').trigger('click')
    await flushPromises()
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/flow-automations'))
    expect(post).toBeTruthy()
    expect(post!.body.enabled).toBe(true)
    expect(post!.body.trigger.kind).toBe('interval')
    expect(post!.body.name.length).toBeGreaterThan(0)
    expect(post!.body.nodes.length).toBeGreaterThanOrEqual(1)
    w.unmount()
  })
})

describe('AutomationStudio: secuencias, APIs, webhooks, historial, plantillas', () => {
  it('secuencias: lista, usada-en clicable que salta a la automatización', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-tab-sequences').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-script-scr-1').exists()).toBe(true)
    await byCy(w, 'bd-studio-script-usedby-auto-1').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-tab-automations').classes()).toContain('on')
    expect((byCy(w, 'bd-studio-name').element as HTMLInputElement).value).toBe('Por la mañana')
    w.unmount()
  })

  it('APIs: escaneo con secreto enmascarado y apertura emite open-button', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-tab-apis').trigger('click')
    await flushPromises()
    await flushPromises()
    const tab = byCy(w, 'bd-studio-apis')
    expect(tab.exists()).toBe(true)
    expect(tab.text()).toContain('Temperatura')
    expect(tab.text()).not.toContain('sekret')
    expect(tab.text()).toContain('••••••')
    await byCy(w, 'bd-studio-api-open').trigger('click')
    await flushPromises()
    const emitted = (w.emitted('open-button') ?? []) as any[]
    expect(emitted.length).toBe(1)
    expect(emitted[0][0].buttonId).toBe('b1')
    w.unmount()
  })

  it('webhooks: monta el pane existente con su lista', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-tab-webhooks').trigger('click')
    await vi.waitFor(() => expect(byCy(w, 'bd-webhooks').exists()).toBe(true), { timeout: 3000 })
    await flushPromises()
    expect(byCy(w, 'bd-webhook-item-wh-1').exists()).toBe(true)
    w.unmount()
  })

  it('historial: lista runs y el clic en el nombre abre la automatización', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-tab-history').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-history').text()).toContain('Por la mañana')
    expect(byCy(w, 'bd-studio-history').text()).toContain('boom')
    await byCy(w, 'bd-studio-run-auto-2').trigger('click')
    await flushPromises()
    expect((byCy(w, 'bd-studio-name').element as HTMLInputElement).value).toBe('Pausada')
    w.unmount()
  })

  it('plantillas: vacío honesto de Fase C', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-tab-templates').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-templates').text()).toContain('bd.studioTemplatesEmptyTitle')
    await byCy(w, 'bd-studio-templates-cta').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-tab-automations').classes()).toContain('on')
    w.unmount()
  })
})
