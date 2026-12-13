import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import KeyInspector from '../components/bundeck/KeyInspector.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

vi.mock('../components/bundeck/ActionCard.vue', () => ({
  default: {
    name: 'ActionCard',
    props: ['action', 'index'],
    template: '<div class="stub-ac"><button data-cy="stub-remove" @click="$emit(\'remove\', index)" /></div>',
  },
}))

const baseProps = {
  mode: 'edit',
  row: 0,
  col: 0,
  plugins: [],
  availablePages: [],
  buttonConfig: {
    label: 'T',
    actions: [{ id: 'c1', type: 'shell', parameters: {} }],
    pressActions: {
      click: [{ id: 'c1', type: 'shell', parameters: {} }],
      double: [],
      triple: [],
      long: [],
      press: [],
      release: [],
    },
    rules: [],
  },
} as any

function mountInspector(overrides: any = {}) {
  return mount(KeyInspector, {
    props: { ...baseProps, selectedPosition: 3, hasButton: true, ...overrides },
  })
}

function mockViewport(el: Element, metrics: { scrollWidth: number; clientWidth: number; scrollLeft: number }) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => metrics.scrollWidth })
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => metrics.clientWidth })
  Object.defineProperty(el, 'scrollLeft', { configurable: true, get: () => metrics.scrollLeft })
}

describe('KeyInspector press-kinds overflow pager', () => {
  let scrollIntoViewSpy: any

  beforeEach(() => {
    scrollIntoViewSpy = vi.fn()
    ;(Element.prototype as any).scrollIntoView = scrollIntoViewSpy
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (Element.prototype as any).scrollIntoView
  })

  it('reserves arrow slots but hides them when nothing overflows', async () => {
    const wrapper = mountInspector()
    await nextTick()
    const prev = wrapper.find('[data-cy="bd-presskinds-prev"]')
    const next = wrapper.find('[data-cy="bd-presskinds-next"]')
    // Slots always rendered (no layout shift), hidden via disabled + is-off
    expect(prev.exists()).toBe(true)
    expect(next.exists()).toBe(true)
    const prevEl = prev.element as HTMLButtonElement
    const nextEl = next.element as HTMLButtonElement
    expect(prevEl.disabled).toBe(true)
    expect(nextEl.disabled).toBe(true)
    expect(prev.classes()).toContain('is-off')
    expect(next.classes()).toContain('is-off')
    wrapper.unmount()
  })

  it('shows the next arrow on overflow and pages forward on click', async () => {
    const wrapper = mountInspector()
    await nextTick()
    const view = wrapper.find('.bd-kinds-view').element as Element
    const metrics = { scrollWidth: 600, clientWidth: 200, scrollLeft: 0 }
    mockViewport(view, metrics)
    const scrollBy = vi.fn()
    ;(view as any).scrollBy = scrollBy
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    const next = wrapper.find('[data-cy="bd-presskinds-next"]')
    const prev = wrapper.find('[data-cy="bd-presskinds-prev"]')
    expect((next.element as HTMLButtonElement).disabled).toBe(false)
    expect(next.classes()).not.toContain('is-off')
    expect((prev.element as HTMLButtonElement).disabled).toBe(true)

    await next.trigger('click')
    expect(scrollBy).toHaveBeenCalledTimes(1)
    const arg = scrollBy.mock.calls[0][0] as { left: number }
    expect(arg.left).toBeGreaterThan(0)

    // Simulate arriving at the end: prev enables, next hides
    metrics.scrollLeft = 400
    view.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect((prev.element as HTMLButtonElement).disabled).toBe(false)
    expect(prev.classes()).not.toContain('is-off')
    expect((next.element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('keeps selection working and reveals the selected tab with distinct fire-moment hints', async () => {
    const wrapper = mountInspector()
    await nextTick()
    // Tooltips distinguish moment of fire per kind (no behavior change)
    const clickTitle = wrapper.find('[data-cy="bd-press-kind-click"]').attributes('title')
    const pressTitle = wrapper.find('[data-cy="bd-press-kind-press"]').attributes('title')
    const releaseTitle = wrapper.find('[data-cy="bd-press-kind-release"]').attributes('title')
    expect(clickTitle).toBe('bd.pressTipClick')
    expect(pressTitle).toBe('bd.pressTipPress')
    expect(releaseTitle).toBe('bd.pressTipRelease')
    expect(new Set([clickTitle, pressTitle, releaseTitle]).size).toBe(3)

    await wrapper.find('[data-cy="bd-press-kind-release"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-cy="bd-press-kind-release"]').attributes('aria-selected')).toBe('true')
    expect(scrollIntoViewSpy).toHaveBeenCalled()
    // All six kinds still selectable; palette opens with the active kind
    for (const k of ['click', 'double', 'triple', 'long', 'press', 'release']) {
      expect(wrapper.find(`[data-cy="bd-press-kind-${k}"]`).exists()).toBe(true)
    }
    await wrapper.find('[data-cy="bd-add-action"]').trigger('click')
    expect(wrapper.emitted('open-palette')).toEqual([['press:release']])
    wrapper.unmount()
  })
})
