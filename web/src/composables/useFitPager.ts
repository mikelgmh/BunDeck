import { computed, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { useAutoCarousel, type MaybeRefOrGetter } from './useAutoCarousel'

/**
 * useFitPager - scroll-less carousel pagination for lists on keys.
 *
 * Scroll is FORBIDDEN in free mode: when items do not fit in the
 * container, they show in pages rotating with `carouselMs` (same
 * contract as `useAutoCarousel`: absent=4000, <=0=off) instead of opening a
 * scrollbar. When everything fits, the list paints whole (no pager).
 *
 * - The container must have bounded height (`flex: 1; min-height: 0` inside
 *   a fixed-height column) and `overflow: hidden`.
 * - Each pageable item carries `data-page-item` as a direct child. The
 *   pager (dots) lives OUTSIDE the measured container.
 * - Flicker-free measurement: show everything, measure with a forced reflow and
 *   trim in the same tick (no intermediate paint).
 * - Pauses rotation on hover/focus (like `AutoCarousel`).
 */
export function useFitPager(
  container: Ref<HTMLElement | null>,
  options: {
    /** Ms between pages (number, Ref or getter; 0 = no rotation). */
    intervalMs?: MaybeRefOrGetter<number>
    /** Gap between items for the fitting calculation. */
    gap?: number
  } = {},
) {
  const total = ref(0)
  const pageSize = ref(1)
  /** Height reserved for the pager (measured when present; 20 by default). */
  const pagerReserve = ref(20)
  const numPages = computed(() => Math.max(0, Math.ceil(total.value / Math.max(1, pageSize.value))))
  const paged = computed(() => numPages.value > 1)
  const car = useAutoCarousel(numPages, { intervalMs: options.intervalMs })

  function items(): HTMLElement[] {
    const root = container.value
    if (!root) return []
    return (Array.from(root.querySelectorAll(':scope > [data-page-item]')) as HTMLElement[]).filter(
      // Includes those hidden by the pager itself (dataset mark; its
      // offsetParent becomes null); excludes those hidden by container queries
      // (e.g. only-l groups outside L).
      (el) => el.dataset.pagedHidden === '1' || el.offsetParent !== null,
    )
  }

  function show(el: HTMLElement) {
    el.style.removeProperty('display')
    delete el.dataset.pagedHidden
  }
  function hide(el: HTMLElement) {
    el.style.setProperty('display', 'none', 'important')
    el.dataset.pagedHidden = '1'
  }

  function apply() {
    const list = items()
    total.value = list.length
    let idx = car.index.value
    if (numPages.value <= 1) idx = 0
    else if (idx >= numPages.value) {
      car.goTo(0)
      idx = 0
    }
    const size = Math.max(1, pageSize.value)
    list.forEach((el, i) => {
      if (numPages.value <= 1 || Math.floor(i / size) === idx) show(el)
      else hide(el)
    })
  }

  /** Sibling pager (class `fit-pager`): its height is deducted when measuring. */
  function pagerEl(): HTMLElement | null {
    const root = container.value
    const parent = root?.parentElement
    if (!root || !parent) return null
    return parent.querySelector(':scope > .fit-pager') as HTMLElement | null
  }

  function fitSize(list: HTMLElement[], avail: number): number {
    const gap = options.gap ?? 6
    let used = 0
    let fit = 0
    for (const el of list) {
      const h = el.offsetHeight ?? 0
      if (h <= 0) continue
      const need = fit === 0 ? h : h + gap
      if (fit === 0 || used + need <= avail + 1) {
        used += need
        fit++
      } else break
    }
    return Math.max(1, fit)
  }

  function measure() {
    const root = container.value
    if (!root) return
    const list = items()
    list.forEach(show)
    total.value = list.length
    if (!list.length) {
      pageSize.value = 1
      apply()
      return
    }
    // Fixed point: the pager removes space only when there is >1 page.
    // It iterates (max 4) until pages and reserve stabilize.
    let size = 1
    let pages = 1
    for (let k = 0; k < 4; k++) {
      const reserve = pages > 1 ? pagerReserve.value : 0
      size = fitSize(list, Math.max(0, root.clientHeight - 4 - reserve))
      const p = Math.max(1, Math.ceil(list.length / Math.max(1, size)))
      const el = pagerEl()
      if (el && el.offsetHeight > 0) pagerReserve.value = el.offsetHeight
      if (p === pages) break
      pages = p
    }
    pageSize.value = Math.max(1, size)
    apply()
    const el = pagerEl()
    if (el && numPages.value > 1 && el.offsetHeight > 0) pagerReserve.value = el.offsetHeight
  }

  const onEnter = () => car.pause()
  const onLeave = () => car.resume()

  let ro: ResizeObserver | null = null
  onMounted(() => {
    measure()
    if (typeof ResizeObserver !== 'undefined' && container.value) {
      ro = new ResizeObserver(() => measure())
      ro.observe(container.value)
    }
    // Web fonts change heights after the first paint.
    try {
      void document.fonts?.ready.then(() => measure())
    } catch {
      /* no Font Loading API */
    }
    container.value?.addEventListener('mouseenter', onEnter)
    container.value?.addEventListener('mouseleave', onLeave)
    container.value?.addEventListener('focusin', onEnter)
    container.value?.addEventListener('focusout', onLeave)
  })
  onUnmounted(() => {
    ro?.disconnect()
    ro = null
    container.value?.removeEventListener('mouseenter', onEnter)
    container.value?.removeEventListener('mouseleave', onLeave)
    container.value?.removeEventListener('focusin', onEnter)
    container.value?.removeEventListener('focusout', onLeave)
  })
  watch(
    () => car.index.value,
    () => apply(),
  )

  return {
    total,
    pageSize,
    numPages,
    paged,
    index: car.index,
    goTo: car.goTo,
    measure,
    apply,
  }
}
