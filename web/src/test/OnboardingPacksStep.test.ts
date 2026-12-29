import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import OnboardingPacksStep from '../components/bundeck/OnboardingPacksStep.vue'
import OnboardingPagesStep from '../components/bundeck/OnboardingPagesStep.vue'
import {
  buildPackAutomationPayload, loadWizardState, saveWizardState,
  type OnboardingPack,
} from '../composables/useOnboarding'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

vi.mock('qrcode.vue', () => ({
  default: { name: 'QrcodeVue', template: '<svg />' },
}))

function btn(label: string, position: number) {
  return {
    position,
    data: {
      label,
      icon: 'Play',
      emoji: '',
      textTop: '',
      textBottom: '',
      backgroundColor: '#6d28d9',
      textColor: '#ffffff',
      actions: [{ type: 'multimedia.multimedia', pluginId: 'multimedia', parameters: { action: 'playpause' } }],
    },
  }
}

const PACKS: OnboardingPack[] = [
  {
    id: 'streaming', name: 'Streaming', description: 'Para transmitir', icon: 'Radio',
    pages: [
      {
        specId: 'streaming/directo', name: 'Directo', description: 'Escenas', cols: 5, rows: 3, layoutMode: 'classic',
        buttons: [btn('Directo', 0), btn('Grabar', 1)],
      },
      {
        specId: 'streaming/voz', name: 'Voz', description: 'Chat', cols: 5, rows: 3, layoutMode: 'classic',
        buttons: [btn('Saludar al chat', 0)],
      },
    ],
  },
  {
    id: 'office', name: 'Oficina', description: 'Para trabajar', icon: 'Briefcase',
    pages: [
      {
        specId: 'office/foco', name: 'Foco', description: 'Pomodoro', cols: 5, rows: 3, layoutMode: 'classic',
        buttons: [btn('Foco 25’', 0), btn('Descanso', 1)],
      },
    ],
  },
]

const previewText = (w: ReturnType<typeof mount>) =>
  w.find('[data-cy="bd-onboarding-pack-preview-grid"]').exists()
    ? w.find('[data-cy="bd-onboarding-pack-preview-grid"]').text()
    : ''

afterEach(() => {
  vi.useRealTimers()
})

describe('OnboardingPacksStep (2.2)', () => {
  it('sin preselección; preview inicial = primera página del primer pack (render real, inert)', async () => {
    const w = mount(OnboardingPacksStep, { props: { packs: PACKS, status: 'ready', modelValue: [] } })
    await flushPromises()
    for (const id of ['streaming', 'office']) {
      expect(w.find(`[data-cy="bd-onboarding-pack-${id}"]`).attributes('aria-pressed')).toBe('false')
    }
    const grid = w.find('[data-cy="bd-onboarding-pack-preview-grid"]')
    expect(grid.exists()).toBe(true)
    expect(grid.attributes('inert')).toBeDefined()
    // Etiquetas reales de la primera página en el DOM (DeckWidgetView).
    expect(grid.text()).toContain('Directo')
    expect(grid.text()).toContain('Grabar')
    w.unmount()
  })

  it('hover/foco con debounce 180ms cambia la preview; el selector de página también', async () => {
    vi.useFakeTimers()
    const w = mount(OnboardingPacksStep, { props: { packs: PACKS, status: 'ready', modelValue: [] } })
    expect(previewText(w)).toContain('Directo')

    const officeTile = w.find('[data-cy="bd-onboarding-pack-office"]')
    await officeTile.trigger('mouseenter')
    // Antes del debounce se retiene la preview anterior (sin parpadeo).
    expect(previewText(w)).toContain('Directo')
    vi.advanceTimersByTime(180)
    await flushPromises()
    expect(previewText(w)).toContain('Foco 25’')

    // Foco por teclado sobre streaming vuelve a su primera página…
    await w.find('[data-cy="bd-onboarding-pack-streaming"]').trigger('focus')
    vi.advanceTimersByTime(180)
    await flushPromises()
    expect(previewText(w)).toContain('Directo')
    // …y el selector de página muestra la segunda.
    await w.find('[data-cy="bd-onboarding-pack-page-streaming-voz"]').trigger('click')
    await flushPromises()
    expect(previewText(w)).toContain('Saludar al chat')
    w.unmount()
  })

  it('selección por teclado (botón real: foco + activación) emite update:modelValue', async () => {
    const w = mount(OnboardingPacksStep, { props: { packs: PACKS, status: 'ready', modelValue: [] } })
    const tile = w.find('[data-cy="bd-onboarding-pack-office"]')
    expect(tile.element.tagName).toBe('BUTTON')
    await tile.trigger('focus')
    await tile.trigger('click') // Enter/Espacio nativo genera click en un <button>
    expect(w.emitted('update:modelValue')).toEqual([[['office']]])
    w.unmount()
  })

  it('estados loading/error/vacío accesibles', async () => {
    const loading = mount(OnboardingPacksStep, { props: { packs: [], status: 'loading', modelValue: [] } })
    expect(loading.find('[data-cy="bd-onboarding-packs-loading"]').attributes('role')).toBe('status')
    loading.unmount()

    const onRetry = vi.fn()
    const error = mount(OnboardingPacksStep, { props: { packs: [], status: 'error', modelValue: [], onRetry } })
    expect(error.find('[role="alert"]').exists()).toBe(true)
    await error.find('[data-cy="bd-onboarding-packs-retry"]').trigger('click')
    expect(onRetry).toHaveBeenCalled()
    error.unmount()
  })
})

describe('OnboardingPagesStep (2.3)', () => {
  it('excluye las páginas de packs seleccionados; búsqueda filtra; selección registrada', async () => {
    const w = mount(OnboardingPagesStep, {
      props: { packs: PACKS, status: 'ready', modelValue: [], selectedPackIds: ['streaming'] },
    })
    await flushPromises()
    // Las de streaming no aparecen como seleccionables; office/foco sí.
    expect(w.find('[data-cy="bd-onboarding-page-streaming-directo"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-onboarding-page-streaming-voz"]').exists()).toBe(false)
    expect(w.find('[data-cy="bd-onboarding-page-office-foco"]').exists()).toBe(true)

    await w.find('[data-cy="bd-onboarding-pages-search"]').setValue('foco')
    expect(w.find('[data-cy="bd-onboarding-page-office-foco"]').exists()).toBe(true)
    await w.find('[data-cy="bd-onboarding-pages-search"]').setValue('zzz')
    expect(w.find('[data-cy="bd-onboarding-pages-noresult"]').exists()).toBe(true)
    await w.find('[data-cy="bd-onboarding-pages-clearsearch"]').trigger('click')
    expect(w.find('[data-cy="bd-onboarding-page-office-foco"]').exists()).toBe(true)

    await w.find('[data-cy="bd-onboarding-pages-search"]').setValue('')
    await w.find('[data-cy="bd-onboarding-page-office-foco"]').setValue(true)
    expect(w.emitted('update:modelValue')).toEqual([[['office/foco']]])
    w.unmount()
  })

  it('sin packs seleccionados aparecen todas; hojear previsualiza la página', async () => {
    vi.useFakeTimers()
    const w = mount(OnboardingPagesStep, {
      props: { packs: PACKS, status: 'ready', modelValue: [], selectedPackIds: [] },
    })
    expect(w.find('[data-cy="bd-onboarding-page-streaming-directo"]').exists()).toBe(true)
    const rowLabel = w.findAll('.bd-obpages-row').find((l) => l.text().includes('Foco'))!
    await rowLabel.trigger('mouseenter')
    vi.advanceTimersByTime(180)
    await flushPromises()
    expect(previewText(w)).toContain('Foco 25’')
    w.unmount()
  })
})

describe('OnboardingPacksStep match W3', () => {
  const obsBtn = {
    position: 0,
    data: {
      label: 'Directo', icon: 'Radio', emoji: '', textTop: '', textBottom: '',
      backgroundColor: '#6d28d9', textColor: '#ffffff',
      actions: [{ type: 'obs.stream', pluginId: 'obs', parameters: {} }],
    },
  }
  const mmBtn = {
    position: 0,
    data: {
      label: 'Play', icon: 'Play', emoji: '', textTop: '', textBottom: '',
      backgroundColor: '#15803d', textColor: '#ffffff',
      actions: [{ type: 'multimedia.multimedia', pluginId: 'multimedia', parameters: { action: 'playpause' } }],
    },
  }
  const MATCH_PACKS: OnboardingPack[] = [
    {
      id: 'media', name: 'Media', description: 'Música', icon: 'Music',
      pages: [{ specId: 'media/home', name: 'Home', description: '', cols: 5, rows: 3, layoutMode: 'classic', buttons: [mmBtn as any] }],
    },
    {
      id: 'streaming', name: 'Streaming', description: 'OBS', icon: 'Radio',
      pages: [{ specId: 'streaming/directo', name: 'Directo', description: '', cols: 5, rows: 3, layoutMode: 'classic', buttons: [obsBtn as any] }],
    },
  ]

  it('con señales: el pack con plugin detectado/en uso sube primero y lleva «Para ti»', async () => {
    const w = mount(OnboardingPacksStep, {
      props: {
        packs: MATCH_PACKS, status: 'ready', modelValue: [],
        pluginSignals: {
          obs: { detected: true, inUse: true, enabled: true },
          multimedia: { detected: false, inUse: false, enabled: false },
        },
      },
    })
    await flushPromises()
    const tiles = w.findAll('[data-cy^="bd-onboarding-pack-"]')
      .filter((el) => !el.attributes('data-cy')!.includes('foryou') && !el.attributes('data-cy')!.includes('page'))
    expect(tiles[0].attributes('data-cy')).toBe('bd-onboarding-pack-streaming')
    expect(w.find('[data-cy="bd-onboarding-pack-foryou-streaming"]').exists()).toBe(true)
    expect(w.find('[data-cy="bd-onboarding-pack-foryou-media"]').exists()).toBe(false)
    w.unmount()
  })

  it('sin señales: orden del catálogo intacto y sin etiqueta', async () => {
    const w = mount(OnboardingPacksStep, { props: { packs: MATCH_PACKS, status: 'ready', modelValue: [] } })
    await flushPromises()
    const tiles = w.findAll('[data-cy^="bd-onboarding-pack-"]')
      .filter((el) => !el.attributes('data-cy')!.includes('foryou') && !el.attributes('data-cy')!.includes('page'))
    expect(tiles[0].attributes('data-cy')).toBe('bd-onboarding-pack-media')
    expect(w.find('[data-cy="bd-onboarding-pack-foryou-streaming"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('C4: switch de automatizaciones del pack', () => {
  const PACKS_AUTOS: OnboardingPack[] = [
    { ...PACKS[0], autos: ['mic-ready'] },
    PACKS[1],
  ]

  it('visible solo si algún pack trae autos; emite update al alternar', async () => {
    const w = mount(OnboardingPacksStep, {
      props: { packs: PACKS_AUTOS, status: 'ready', modelValue: [], autosEnabled: true },
    })
    await flushPromises()
    const sw = w.find('[data-cy="bd-onboarding-packs-autos"]')
    expect(sw.exists()).toBe(true)
    expect((sw.element as HTMLInputElement).checked).toBe(true)
    await sw.setValue(false)
    const emitted = (w.emitted('update:autosEnabled') ?? []) as any[]
    expect(emitted.length).toBeGreaterThanOrEqual(1)
    expect(emitted[emitted.length - 1][0]).toBe(false)
    w.unmount()

    const w2 = mount(OnboardingPacksStep, { props: { packs: PACKS, status: 'ready', modelValue: [] } })
    await flushPromises()
    expect(w2.find('[data-cy="bd-onboarding-packs-autos"]').exists()).toBe(false)
    w2.unmount()
  })

  it('buildPackAutomationPayload materializa solo packs elegidos y respeta el switch', () => {
    const on = buildPackAutomationPayload(PACKS_AUTOS, ['streaming'], true, (id) => `Nombre:${id}`)
    expect(on.length).toBe(1)
    expect(on[0]).toMatchObject({ templateId: 'mic-ready', packId: 'streaming', kind: 'sequence', name: 'Nombre:mic-ready' })
    expect(Array.isArray(on[0].data.nodes)).toBe(true)
    expect(buildPackAutomationPayload(PACKS_AUTOS, ['streaming'], false, (id) => id)).toEqual([])
    expect(buildPackAutomationPayload(PACKS_AUTOS, ['office'], true, (id) => id)).toEqual([])
  })

  it('sesión: autosEnabled se persiste y un estado viejo sin el campo restaura como ON (undefined)', () => {
    const storage = {
      data: new Map<string, string>(),
      getItem(k: string) { return this.data.get(k) ?? null },
      setItem(k: string, v: string) { this.data.set(k, v) },
      removeItem(k: string) { this.data.delete(k) },
    }
    saveWizardState({
      v: 1, currentStepId: 'packs', reachedStepId: 'packs', style: 'complete',
      appToggles: {}, packIds: ['streaming'], pageSpecIds: [], settingsVisited: false,
      autosEnabled: false,
    }, storage as any)
    expect(loadWizardState(storage as any)?.autosEnabled).toBe(false)

    // Estado v1 anterior a C4 (sin autosEnabled): no rompe y queda undefined (= ON en el wizard).
    storage.data.set('bd-onboarding-wizard-state-v1', JSON.stringify({
      v: 1, currentStepId: 'packs', reachedStepId: 'packs', style: 'complete',
      appToggles: {}, packIds: [], pageSpecIds: [], settingsVisited: false,
    }))
    const restored = loadWizardState(storage as any)
    expect(restored).toBeTruthy()
    expect(restored?.autosEnabled).toBeUndefined()
  })
})
