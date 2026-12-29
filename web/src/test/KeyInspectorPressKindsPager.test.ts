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

// Swiper needs real layout to page; in jsdom the wrapper has no sizes, so
// stub the Vue components and drive the arrow state through the component's
// syncKindsNav() with fake swiper instances instead.
vi.mock('swiper/vue', () => ({
  Swiper: {
    name: 'Swiper',
    template: '<div class="swiper-stub"><slot /></div>',
  },
  SwiperSlide: {
    name: 'SwiperSlide',
    template: '<div class="swiper-slide-stub"><slot /></div>',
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

function fakeSwiper(over: Record<string, unknown> = {}) {
  const el = document.createElement('div')
  return {
    isBeginning: true,
    isEnd: false,
    slidesSizesGrid: [60, 60, 60, 60, 60, 60],
    params: { spaceBetween: 4 },
    size: 200,
    el,
    slidePrev: vi.fn(),
    slideNext: vi.fn(),
    slideTo: vi.fn(),
    update: vi.fn(),
    ...over,
  }
}

describe('KeyInspector press-kinds Swiper pager', () => {
  let scrollIntoViewSpy: any

  beforeEach(() => {
    scrollIntoViewSpy = vi.fn()
    ;(Element.prototype as any).scrollIntoView = scrollIntoViewSpy
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (Element.prototype as any).scrollIntoView
  })

  it('keeps the same data-cy selectors and hides both arrows when locked (no overflow)', async () => {
    const wrapper = mountInspector()
    await nextTick()
    expect(wrapper.find('[data-cy="bd-presskinds-swiper"]').exists()).toBe(true)
    const prev = wrapper.find('[data-cy="bd-presskinds-prev"]')
    const next = wrapper.find('[data-cy="bd-presskinds-next"]')
    // Slots always rendered (no layout shift), hidden via disabled + is-off
    expect(prev.exists()).toBe(true)
    expect(next.exists()).toBe(true)
    expect((prev.element as HTMLButtonElement).disabled).toBe(true)
    expect((next.element as HTMLButtonElement).disabled).toBe(true)
    expect(prev.classes()).toContain('is-off')
    expect(next.classes()).toContain('is-off')

    // Measured lock (content fits): both arrows stay off and the strip fills.
    const fitting = fakeSwiper({ slidesSizesGrid: [60, 60, 60, 60, 60, 60], size: 800 })
    ;(wrapper.vm as any).syncKindsNav(fitting)
    await nextTick()
    expect((wrapper.find('[data-cy="bd-presskinds-prev"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-cy="bd-presskinds-next"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(fitting.el.classList.contains('is-fit')).toBe(true)
    wrapper.unmount()
  })

  it('drives arrow visibility from the measured overflow (only the reachable dir enables)', async () => {
    const wrapper = mountInspector()
    await nextTick()
    const vm = wrapper.vm as any

    // Overflow, at the start: only next is reachable.
    vm.syncKindsNav(fakeSwiper({ size: 200, isBeginning: true, isEnd: false }))
    await nextTick()
    expect((wrapper.find('[data-cy="bd-presskinds-next"]').element as HTMLButtonElement).disabled).toBe(false)
    expect(wrapper.find('[data-cy="bd-presskinds-next"]').classes()).not.toContain('is-off')
    expect((wrapper.find('[data-cy="bd-presskinds-prev"]').element as HTMLButtonElement).disabled).toBe(true)

    // Overflow, at the end: only prev is reachable.
    vm.syncKindsNav(fakeSwiper({ size: 200, isBeginning: false, isEnd: true }))
    await nextTick()
    expect((wrapper.find('[data-cy="bd-presskinds-prev"]').element as HTMLButtonElement).disabled).toBe(false)
    expect(wrapper.find('[data-cy="bd-presskinds-prev"]').classes()).not.toContain('is-off')
    expect((wrapper.find('[data-cy="bd-presskinds-next"]').element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('pages through the swiper instance (chunk moves, no scrollBy)', async () => {
    const wrapper = mountInspector()
    await nextTick()
    const vm = wrapper.vm as any
    const sw = fakeSwiper({ size: 200, isBeginning: false, isEnd: false })
    vm.onKindsSwiper(sw)
    await nextTick()
    // Mid-strip: both arrows reachable
    expect((wrapper.find('[data-cy="bd-presskinds-prev"]').element as HTMLButtonElement).disabled).toBe(false)
    expect((wrapper.find('[data-cy="bd-presskinds-next"]').element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.find('[data-cy="bd-presskinds-next"]').trigger('click')
    expect(sw.slideNext).toHaveBeenCalledTimes(1)
    await wrapper.find('[data-cy="bd-presskinds-prev"]').trigger('click')
    expect(sw.slidePrev).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('keeps selection working, reveals the tab and keeps distinct fire-moment hints', async () => {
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

    // With a real swiper, selection pages the strip to the tab
    const vm = wrapper.vm as any
    const sw = fakeSwiper({ size: 200, isBeginning: false, isEnd: false })
    vm.onKindsSwiper(sw)
    await wrapper.find('[data-cy="bd-press-kind-release"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-cy="bd-press-kind-release"]').attributes('aria-selected')).toBe('true')
    expect(sw.slideTo).toHaveBeenCalledWith(5, expect.any(Number))

    // Without a swiper (fallback path), selection still reveals via scrollIntoView
    const fallback = mountInspector()
    await nextTick()
    await fallback.find('[data-cy="bd-press-kind-release"]').trigger('click')
    await vi.waitFor(() => {
      expect(fallback.find('[data-cy="bd-press-kind-release"]').attributes('aria-selected')).toBe('true')
    })
    await vi.waitFor(() => {
      expect(scrollIntoViewSpy).toHaveBeenCalled()
    })

    // All six kinds still selectable; palette opens with the active kind
    for (const k of ['click', 'double', 'triple', 'long', 'press', 'release']) {
      expect(wrapper.find(`[data-cy="bd-press-kind-${k}"]`).exists()).toBe(true)
    }
    await wrapper.find('[data-cy="bd-add-action"]').trigger('click')
    expect(wrapper.emitted('open-palette')).toEqual([['press:release']])
    wrapper.unmount()
    fallback.unmount()
  })

  it('supports arrow-key travel across tabs (Right/Left/Home/End)', async () => {
    const wrapper = mountInspector()
    await nextTick()
    const click = wrapper.find('[data-cy="bd-press-kind-click"]')
    expect(click.attributes('aria-selected')).toBe('true')

    await click.trigger('keydown', { key: 'ArrowRight' })
    await nextTick()
    expect(wrapper.find('[data-cy="bd-press-kind-double"]').attributes('aria-selected')).toBe('true')

    await wrapper.find('[data-cy="bd-press-kind-double"]').trigger('keydown', { key: 'End' })
    await nextTick()
    expect(wrapper.find('[data-cy="bd-press-kind-release"]').attributes('aria-selected')).toBe('true')

    await wrapper.find('[data-cy="bd-press-kind-release"]').trigger('keydown', { key: 'ArrowLeft' })
    await nextTick()
    expect(wrapper.find('[data-cy="bd-press-kind-press"]').attributes('aria-selected')).toBe('true')

    await wrapper.find('[data-cy="bd-press-kind-press"]').trigger('keydown', { key: 'Home' })
    await nextTick()
    expect(wrapper.find('[data-cy="bd-press-kind-click"]').attributes('aria-selected')).toBe('true')
    wrapper.unmount()
  })
})
