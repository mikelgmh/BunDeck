import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { effectScope } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { usePressGuess, GUESS_MS } from '../composables/usePressGuess'
import MobileDeck from '../components/bundeck/MobileDeck.vue'
import StageBoard from '../components/bundeck/StageBoard.vue'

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

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('usePressGuess (2.6)', () => {
  it('guess visible, re-pulsar refresca el timer, timeout 5s lo retira', () => {
    const scope = effectScope()
    const g = scope.run(() => usePressGuess())!
    expect(GUESS_MS).toBe(5000)
    g.guess('a')
    expect(g.has('a')).toBe(true)
    vi.advanceTimersByTime(4000)
    g.guess('a')
    vi.advanceTimersByTime(4000)
    expect(g.has('a')).toBe(true)
    vi.advanceTimersByTime(1001)
    expect(g.has('a')).toBe(false)
    scope.stop()
  })

  it('clearByButtonId retira solo ese botón; dispose limpia timers', () => {
    const scope = effectScope()
    const g = scope.run(() => usePressGuess())!
    g.guess('0', 'btn-1')
    g.guess('1', 'btn-2')
    g.clearByButtonId('btn-1')
    expect(g.has('0')).toBe(false)
    expect(g.has('1')).toBe(true)
    scope.stop()
    expect(g.has('1')).toBe(false)
    expect(() => vi.advanceTimersByTime(10000)).not.toThrow()
  })
})

const LAYOUT = [{
  id: 'l1', name: 'Móvil', cols: 3, rows: 2,
  widgets: [{ id: 'a', kind: 'action', x: 0, y: 0, w: 1, h: 1, label: 'Go', buttonPosition: 0 }],
}]

describe('MobileDeck guess (2.6)', () => {
  it('press pinta guess al instante; al vencer 5s se retira en silencio', async () => {
    localStorage.setItem('bundeck:deck-layouts-v1', JSON.stringify(LAYOUT))
    let resolveFetch: (v: any) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise((res) => { resolveFetch = res })))

    const w = mount(MobileDeck)
    const btn = w.find('[data-cy="bd-widget-action-btn"]')
    expect(btn.exists()).toBe(true)
    expect(w.find('.bd-guess').exists()).toBe(false)

    await btn.trigger('click')
    expect(w.find('.bd-guess').exists()).toBe(true)

    resolveFetch({ ok: true })
    await flushPromises()
    // Sin canal WS en esta superficie, el guess sobrevive a la respuesta
    // HTTP hasta el timeout (o a un error, que sí lo retira al instante).
    expect(w.find('.bd-guess').exists()).toBe(true)
    vi.advanceTimersByTime(5000)
    await flushPromises()
    expect(w.find('.bd-guess').exists()).toBe(false)
    w.unmount()
  })

  it('error de red: revierte el guess y muestra el error como hasta ahora', async () => {
    localStorage.setItem('bundeck:deck-layouts-v1', JSON.stringify(LAYOUT))
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('sin conexión') }))

    const w = mount(MobileDeck)
    await w.find('[data-cy="bd-widget-action-btn"]').trigger('click')
    await flushPromises()
    expect(w.find('.bd-guess').exists()).toBe(false)
    expect(w.find('[role="alert"]').exists()).toBe(true)
    expect(w.find('[role="alert"]').text()).toContain('sin conexión')
    w.unmount()
  })
})

describe('StageBoard guessedButtons (2.6)', () => {
  it('pinta bd-guess solo en las posiciones adivinadas (editor no lo recibe)', () => {
    const buttons = [{
      id: 'a', page_id: 'p', position: 0,
      data: { label: 'A', actions: [{ id: 'c1', type: 'shell', parameters: {} }] },
    }] as any
    const w = mount(StageBoard, {
      props: {
        gridCols: 5, gridRows: 3, keySize: 76, layoutMode: 'classic',
        selectedButton: null, executingButtons: [], guessedButtons: [0],
        buttonConfig: {},
        getButton: (pos: number) => buttons.find((b: any) => b.position === pos),
        allButtons: buttons,
        getButtonData: (pos: number) => buttons.find((b: any) => b.position === pos)?.data ?? null,
        mode: 'use', labelMode: 'a', currentPages: [], currentPage: { id: 'p', name: 'P', data: {} },
        navTrail: [], profileName: '', busy: false, longPressMs: 200,
      } as any,
    })
    const key = w.find('[data-cy="bd-key"]')
    expect(key.classes()).toContain('bd-guess')
    // Sin aria-busy por el guess: nunca se afirma una acción no confirmada
    // (el binding preexistente de executing queda en false).
    expect(key.attributes('aria-busy')).toBe('false')
    w.unmount()
  })
})
