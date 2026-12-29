import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionsPanel from '../components/bundeck/ActionsPanel.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

const plugins = [
  [
    'audio',
    {
      manifest: { name: 'Audio' },
      actions: [
        ['volume-app', { name: 'Volumen app', icon: 'Volume2' }],
        ['volume-control', { name: 'Control volumen', icon: 'SlidersHorizontal', surface: 'control', component: 'volume-range', size: { w: 2, h: 1 } }],
      ],
    },
  ],
  [
    'page',
    {
      manifest: { name: 'Páginas' },
      actions: [['go', { name: 'Volumen página', icon: 'FileText' }]],
    },
  ],
]

function mountPanel(props: Record<string, any> = {}) {
  return mount(ActionsPanel, {
    attachTo: document.body,
    props: { plugins, ...props },
  })
}

async function selectPlugin(wrapper: any, pid: string) {
  const nav = wrapper.find(`[data-cy="bd-plugin-nav-item"][data-pid="${pid}"]`)
  expect(nav.exists()).toBe(true)
  await nav.trigger('click')
}

const itemOf = (wrapper: any, type: string) =>
  wrapper.find(`[data-cy="bd-action-item"][data-action-type="${type}"]`)

describe('ActionsPanel: drawer a dos columnas (tarea 2)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('la nav por defecto muestra Lógica; elegir plugin cambia la columna 2', async () => {
    const wrapper = mountPanel()
    // Selección por defecto: primer grupo (lógica local, 3 acciones).
    expect(wrapper.findAll('[data-cy="bd-action-item"]')).toHaveLength(3)
    await selectPlugin(wrapper, 'audio')
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    expect(items.map((i: any) => i.attributes('data-action-type'))).toEqual([
      'audio.volume-app',
      'audio.volume-control',
    ])
    const nav = wrapper.find('[data-cy="bd-plugin-nav-item"][data-pid="audio"]')
    expect(nav.attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('buscador aplana con origen por item y al limpiar vuelve a la selección recordada', async () => {
    const wrapper = mountPanel()
    await selectPlugin(wrapper, 'page')
    await wrapper.find('#bd-q').setValue('volumen')
    vi.advanceTimersByTime(200)
    await wrapper.vm.$nextTick()
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    const types = items.map((i: any) => i.attributes('data-action-type'))
    expect(types).toContain('audio.volume-app')
    expect(types).toContain('page.go')
    // Origen visible por item en modo búsqueda.
    expect(itemOf(wrapper, 'audio.volume-app').text()).toContain('Audio')
    expect(itemOf(wrapper, 'page.go').text()).toContain('Páginas')
    // Limpiar: vuelve la navegación por plugin recordando `page`.
    await wrapper.find('#bd-q').setValue('')
    vi.advanceTimersByTime(200)
    await wrapper.vm.$nextTick()
    const after = wrapper.findAll('[data-cy="bd-action-item"]')
    expect(after.map((i: any) => i.attributes('data-action-type'))).toEqual(['page.go'])
    wrapper.unmount()
  })

  it('agrupa por section solo cuando el metadato real existe', async () => {
    const withSections = [
      [
        'media',
        {
          manifest: { name: 'Media' },
          actions: [
            ['play', { name: 'Reproducir', icon: 'Play', section: 'Reproducción' }],
            ['stop', { name: 'Parar', icon: 'Square', section: 'Reproducción' }],
            ['vol', { name: 'Volumen', icon: 'Volume2', section: 'Audio' }],
          ],
        },
      ],
    ]
    const wrapper = mount(ActionsPanel, { attachTo: document.body, props: { plugins: withSections } })
    await selectPlugin(wrapper, 'media')
    const text = wrapper.text()
    expect(text).toContain('Reproducción')
    expect(text).toContain('Audio')
    expect(wrapper.findAll('[data-cy="bd-action-item"]')).toHaveLength(3)
    wrapper.unmount()
  })

  it('arrastre y clic siguen llegando al padre igual que antes', async () => {
    const wrapper = mountPanel()
    await selectPlugin(wrapper, 'audio')
    const item = itemOf(wrapper, 'audio.volume-app')
    const setData = vi.fn()
    await item.trigger('dragstart', { dataTransfer: { setData, effectAllowed: '' } })
    expect(setData).toHaveBeenCalledWith('application/json', JSON.stringify({ type: 'audio.volume-app', name: 'Volumen app' }))
    await item.trigger('click')
    expect(wrapper.emitted('action-pick')![0]).toEqual(['audio.volume-app'])
    wrapper.unmount()
  })
})

describe('ActionsPanel: Peek hover/foco (tarea 3)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('hover con ratón en classic anuncia 1×1 con el plugin, sin escribir nada', async () => {
    const wrapper = mountPanel({ layoutMode: 'classic' })
    await selectPlugin(wrapper, 'audio')
    const item = itemOf(wrapper, 'audio.volume-control')
    await item.trigger('pointerenter', { pointerType: 'mouse', clientX: 10, clientY: 10 })
    // Debounce: aún no hay tarjeta.
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(false)
    vi.advanceTimersByTime(220)
    await wrapper.vm.$nextTick()
    const peek = wrapper.find('[data-cy="bd-action-peek"]')
    expect(peek.exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-peek-size"]').text()).toBe('1×1')
    expect(peek.text()).toContain('Audio')
    // El Peek es de solo lectura: hojear no emite picks ni guardados.
    expect(wrapper.emitted('action-pick')).toBeFalsy()
    wrapper.unmount()
  })

  it('hover en página libre anuncia el tamaño resuelto del metadato (2×1)', async () => {
    const wrapper = mountPanel({ layoutMode: 'gridstack' })
    await selectPlugin(wrapper, 'audio')
    const item = itemOf(wrapper, 'audio.volume-control')
    await item.trigger('pointerenter', { pointerType: 'mouse', clientX: 10, clientY: 10 })
    vi.advanceTimersByTime(220)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-action-peek-size"]').text()).toBe('2×1')
    wrapper.unmount()
  })

  it('foco por teclado también muestra el Peek', async () => {
    const wrapper = mountPanel({ layoutMode: 'gridstack' })
    await selectPlugin(wrapper, 'audio')
    const item = itemOf(wrapper, 'audio.volume-app')
    await item.trigger('focus')
    vi.advanceTimersByTime(220)
    await wrapper.vm.$nextTick()
    const peek = wrapper.find('[data-cy="bd-action-peek"]')
    expect(peek.exists()).toBe(true)
    expect(peek.text()).toContain('Audio')
    expect(wrapper.find('[data-cy="bd-action-peek-size"]').text()).toBe('1×1')
    wrapper.unmount()
  })

  it('puntero táctil no muestra Peek (ni por hover ni por foco tras tap)', async () => {
    const wrapper = mountPanel()
    await selectPlugin(wrapper, 'audio')
    const item = itemOf(wrapper, 'audio.volume-app')
    await item.trigger('pointerenter', { pointerType: 'touch', clientX: 10, clientY: 10 })
    vi.advanceTimersByTime(300)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(false)
    await item.trigger('pointerdown', { pointerType: 'touch' })
    await item.trigger('focus')
    vi.advanceTimersByTime(300)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('mover entre items retiene el Peek anterior hasta tener el nuevo; salir lo oculta', async () => {
    const wrapper = mountPanel({ layoutMode: 'gridstack' })
    await selectPlugin(wrapper, 'audio')
    const a = itemOf(wrapper, 'audio.volume-app')
    const b = itemOf(wrapper, 'audio.volume-control')
    await a.trigger('pointerenter', { pointerType: 'mouse', clientX: 10, clientY: 10 })
    vi.advanceTimersByTime(220)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek-size"]').text()).toBe('1×1')
    await b.trigger('pointerenter', { pointerType: 'mouse', clientX: 10, clientY: 40 })
    vi.advanceTimersByTime(100)
    await wrapper.vm.$nextTick()
    // Durante el debounce sigue el anterior (sin parpadeo).
    expect(wrapper.find('[data-cy="bd-action-peek-size"]').text()).toBe('1×1')
    vi.advanceTimersByTime(150)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek-size"]').text()).toBe('2×1')
    await b.trigger('pointerleave')
    vi.advanceTimersByTime(100)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(true)
    vi.advanceTimersByTime(50)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('al empezar a arrastrar el Peek se oculta', async () => {
    const wrapper = mountPanel()
    await selectPlugin(wrapper, 'audio')
    const item = itemOf(wrapper, 'audio.volume-app')
    await item.trigger('pointerenter', { pointerType: 'mouse', clientX: 10, clientY: 10 })
    vi.advanceTimersByTime(220)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(true)
    await item.trigger('dragstart', { dataTransfer: { setData: vi.fn(), effectAllowed: '' } })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-cy="bd-action-peek"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
