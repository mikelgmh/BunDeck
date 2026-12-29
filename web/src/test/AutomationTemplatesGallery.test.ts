import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import AutomationStudio from '../components/bundeck/AutomationStudio.vue'

vi.mock('../composables/useI18n', async () => {
  const es = (await import('../i18n/locales/es.json')).default as any
  const bd: Record<string, string> = es.bd ?? {}
  return {
    useI18nStore: () => ({
      t: (key: string, params?: any) => {
        let out = bd[key?.replace(/^bd\./, '')] ?? key
        if (params) {
          for (const [k, v] of Object.entries(params)) out = out.replace(`{${k}}`, String(v))
        }
        return out
      },
      currentLocale: { value: 'es' },
      setLocale: () => {},
      loadSavedLocale: () => {},
    }),
  }
})

vi.mock('../composables/usePluginLocale', () => ({
  usePluginLocale: () => ({
    currentLocale: { value: 'es' },
    localizeActionField: (_f: any, fallback: any) => fallback ?? '',
    localizeManifestField: (_f: any, fallback: any) => fallback ?? '',
    manifestField: (_type: string, _key: string) => undefined,
  }),
}))

const calls: Array<{ url: string; method: string; body?: any }> = []
let createdSeq = 0

function mockFetch() {
  calls.length = 0
  createdSeq = 0
  return vi.fn(async (url: string, init: any = {}) => {
    const u = String(url)
    const method = String(init.method ?? 'GET').toUpperCase()
    let body: any
    try { body = init.body ? JSON.parse(init.body) : undefined } catch { body = undefined }
    calls.push({ url: u, method, body })
    const json = (data: any, status = 200) => ({ ok: status < 400, status, json: async () => data })
    if (u.endsWith('/flow-automations/activity')) return json({ runs: [], running: [] })
    if (u.endsWith('/flow-automations') && method === 'GET') {
      return json([{
        id: 'auto-1', name: 'Mi auto', enabled: true,
        trigger: { kind: 'time', at: '09:00', days: [] },
        nodes: [{ kind: 'action', type: 'local.toast', parameters: { text: 'hola' } }],
      }])
    }
    if (u.endsWith('/flow-automations') && method === 'POST') return json({ ...body, id: `auto-new-${++createdSeq}` }, 201)
    if (u.endsWith('/flow-scripts') && method === 'GET') {
      return json([{
        id: 'scr-1', name: 'Mi secuencia', inputs: [],
        nodes: [{ kind: 'action', type: 'local.toast', parameters: { text: 'uno' } }],
      }])
    }
    if (u.endsWith('/flow-scripts') && method === 'POST') return json({ ...body, id: `scr-new-${++createdSeq}` }, 201)
    if (u.includes('/settings')) return json({ key: 'studio.userTemplates', value: '[]' })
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

const DETAILED = [
  { id: 'multimedia', name: 'Multimedia', enabled: true, missing: [], manifest: {} },
  { id: 'audio-mixer', name: 'Mezclador de audio', enabled: false, missing: [], manifest: {} },
  { id: 'timer', name: 'Temporizador', enabled: true, missing: ['clientId'], manifest: {} },
]

function mountStudio() {
  return mount(AutomationStudio, {
    attachTo: document.body,
    props: {
      apiBase: 'http://localhost:3001/api/v1',
      plugins: [['local', { actions: new Map([['toast', { name: 'Aviso' }]]) }]] as any,
      detailed: DETAILED as any,
      availablePages: [],
    },
  })
}

const byCy = (w: any, cy: string) => w.find(`[data-cy="${cy}"]`)

async function openTemplates(w: any) {
  ;(w.vm as any).show()
  await flushPromises()
  await byCy(w, 'bd-studio-tab-templates').trigger('click')
  await flushPromises()
  await flushPromises()
}

beforeEach(() => {
  dialogPolyfill()
  vi.stubGlobal('fetch', mockFetch())
  window.history.replaceState(null, '', '/')
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('C2: galería de plantillas', () => {
  it('busca sin acentos (reunion encuentra Modo reunión)', async () => {
    const w = mountStudio()
    await openTemplates(w)
    await byCy(w, 'bd-studio-tpl-search').setValue('reunion')
    await flushPromises()
    expect(byCy(w, 'bd-studio-tpl-meeting-mode').exists()).toBe(true)
    expect(byCy(w, 'bd-studio-tpl-night-close').exists()).toBe(false)
    w.unmount()
  })

  it('filtro por tipo y categoría; categoría sin resultados desactivada', async () => {
    const w = mountStudio()
    await openTemplates(w)
    await byCy(w, 'bd-studio-tpl-kind-sequence').trigger('click')
    await flushPromises()
    expect(byCy(w, 'bd-studio-tpl-night-close').exists()).toBe(false)
    expect(byCy(w, 'bd-studio-tpl-pomodoro-start').exists()).toBe(true)
    await byCy(w, 'bd-studio-tpl-kind-all').trigger('click')
    await byCy(w, 'bd-studio-tpl-search').setValue('agua')
    await flushPromises()
    const gaming = byCy(w, 'bd-studio-tpl-cat-gaming')
    expect((gaming.element as HTMLButtonElement).disabled).toBe(true)
    expect(byCy(w, 'bd-studio-tpl-water-reminder').exists()).toBe(true)
    w.unmount()
  })

  it('bloqueo por plugin apagado: botón Activar emite enable-plugin', async () => {
    const w = mountStudio()
    await openTemplates(w)
    const btn = byCy(w, 'bd-studio-tpl-enable-meeting-mode')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('Mezclador de audio')
    await btn.trigger('click')
    const emitted = (w.emitted('enable-plugin') ?? []) as any[]
    expect(emitted.length).toBe(1)
    expect(emitted[0][0]).toBe('audio-mixer')
    w.unmount()
  })

  it('bloqueo por settings pendientes: botón Configurar abre el diálogo del plugin', async () => {
    const w = mountStudio()
    await openTemplates(w)
    const btn = byCy(w, 'bd-studio-tpl-configure-pomodoro-start')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    const emitted = (w.emitted('open-plugin-settings') ?? []) as any[]
    expect(emitted[0][0]).toBe('timer')
    w.unmount()
  })

  it('needs ausente del todo: sin botón de acción, solo texto Necesita', async () => {
    const w = mountStudio()
    await openTemplates(w)
    expect(byCy(w, 'bd-studio-tpl-use-site-health').exists()).toBe(false)
    expect(byCy(w, 'bd-studio-tpl-enable-site-health').exists()).toBe(false)
    expect(byCy(w, 'bd-studio-tpl-configure-site-health').exists()).toBe(false)
    expect(byCy(w, 'bd-studio-tpl-needs-site-health').exists()).toBe(true)
    w.unmount()
  })
})

describe('C3: instalación copia nueva', () => {
  it('automatización: nace desactivada con review, seleccionada, y segunda copia con sufijo', async () => {
    const w = mountStudio()
    await openTemplates(w)
    await byCy(w, 'bd-studio-tpl-use-night-close').trigger('click')
    await flushPromises()
    const posts1 = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/flow-automations'))
    expect(posts1.length).toBe(1)
    expect(posts1[0].body.enabled).toBe(false)
    expect(posts1[0].body.review).toBe(true)
    expect(posts1[0].body.trigger.kind).toBe('time')
    // Queda seleccionada en el editor (nombre = clave i18n por el mock de t)
    expect((byCy(w, 'bd-studio-name').element as HTMLInputElement).value).toBe(posts1[0].body.name)
    expect(byCy(w, 'bd-studio-review-banner').exists()).toBe(true)

    await byCy(w, 'bd-studio-tab-templates').trigger('click')
    await flushPromises()
    await byCy(w, 'bd-studio-tpl-use-night-close').trigger('click')
    await flushPromises()
    const posts2 = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/flow-automations'))
    expect(posts2.length).toBe(2)
    expect(posts2[1].body.name).not.toBe(posts2[0].body.name)
    expect(posts2[1].body.name).toContain(' 2')
    w.unmount()
  })

  it('C5: guardar automatización como plantilla propia persiste en settings y aparece en Mías; borrar la elimina', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-save-template').trigger('click')
    await flushPromises()
    const post = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/settings'))
    expect(post.length).toBeGreaterThanOrEqual(1)
    const last = post[post.length - 1]
    expect(last.body.key).toBe('studio.userTemplates')
    const list = JSON.parse(last.body.value)
    expect(list.length).toBe(1)
    expect(list[0].kind).toBe('automation')
    expect(list[0].name).toBe('Mi auto')
    expect(list[0].data.trigger.kind).toBe('time')

    await byCy(w, 'bd-studio-tab-templates').trigger('click')
    await flushPromises()
    const mineId = list[0].id
    expect(byCy(w, `bd-studio-tpl-user-${mineId}`).exists()).toBe(true)
    await byCy(w, `bd-studio-tpl-delete-user-${mineId}`).trigger('click')
    await flushPromises()
    const posts2 = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/settings'))
    expect(JSON.parse(posts2[posts2.length - 1].body.value)).toEqual([])
    w.unmount()
  })

  it('C5: guardar secuencia como plantilla propia', async () => {
    const w = mountStudio()
    ;(w.vm as any).show()
    await flushPromises()
    await byCy(w, 'bd-studio-tab-sequences').trigger('click')
    await flushPromises()
    await byCy(w, 'bd-studio-script-save-template').trigger('click')
    await flushPromises()
    const post = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/settings')).pop()!
    const list = JSON.parse(post.body.value)
    expect(list[0].kind).toBe('sequence')
    expect(list[0].name).toBe('Mi secuencia')
    w.unmount()
  })

  it('secuencia: crea el flow_script y abre la tab Secuencias seleccionada', async () => {
    const w = mountStudio()
    await openTemplates(w)
    await byCy(w, 'bd-studio-tpl-use-presentation').trigger('click')
    await flushPromises()
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/flow-scripts'))
    expect(post).toBeTruthy()
    expect(post!.body.nodes.length).toBeGreaterThanOrEqual(1)
    expect(byCy(w, 'bd-studio-tab-sequences').classes()).toContain('on')
    w.unmount()
  })
})
