import { computed, onMounted, onUnmounted, ref, toValue, watch, type Ref } from 'vue'

/**
 * useAutoCarousel - automatic rotation of N items for multiple data
 * on small keys (several events, sensors, scenes, snapshots...).
 *
 * SETTING CONTRACT (right drawer, action settings):
 * - Field: `carouselMs` inside `action.parameters` (number, milliseconds
 *   between changes).
 * - Semantics: `> 0` = interval; `0`/absent-invalid = see default section.
 *   No upper bound; the effective minimum saturates at `MIN_CAROUSEL_MS`.
 * - For the field to appear editable in the drawer, the plugin manifest
 *   (daemon) must expose `carouselMs` in its `settingsSchema`;
 *   the web part reads it the same way even if the schema does not declare it yet.
 * - Widget wiring:
 *   ```ts
 *   const items = computed(() => [...]) // multiple widget data
 *   const intervalMs = computed(() => resolveCarouselMs(props.action.parameters))
 *   const { index, goTo, pause, resume } = useAutoCarousel(itemsLength, { intervalMs })
 *   ```
 *   and paint `items[index]` (or use `AutoCarousel.vue`, which already does it).
 */

export const DEFAULT_CAROUSEL_MS = 4000
export const MIN_CAROUSEL_MS = 1000

/**
 * Normalizes `parameters.carouselMs` to effective milliseconds.
 * - `undefined`/`NaN`/non-numeric -> `fallback` (default 4000).
 * - `<= 0` -> `0` (carousel disabled: the first item shows).
 * - `0 < n < MIN` -> `MIN_CAROUSEL_MS` (1000 ms, anti-flicker).
 */
export function resolveCarouselMs(
  parameters: Record<string, any> | undefined | null,
  fallback: number = DEFAULT_CAROUSEL_MS,
): number {
  const raw = parameters?.carouselMs
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  if (n <= 0) return 0
  return Math.max(MIN_CAROUSEL_MS, Math.round(n))
}

export interface AutoCarouselOptions {
  /**
   * Interval in ms (number, Ref or reactive getter, e.g. `() =>
   * resolveCarouselMs(params)`). `0` = no automatic rotation.
   */
  intervalMs?: MaybeRefOrGetter<number>
  /** Master off (e.g. `readonly` does not turn it off: read-only also rotates). */
  enabled?: MaybeRefOrGetter<boolean>
}

/** Accepts value, Ref or getter (e.g. `computed`). */
export type MaybeRefOrGetter<T> = T | Ref<T> | (() => T)

/** Does the user request no-animation? (SSR-safe). */
export function prefersReducedMotion(): boolean {
  try {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function useAutoCarousel(
  count: MaybeRefOrGetter<number>,
  options: AutoCarouselOptions = {},
) {
  const total = computed(() => Math.max(0, Math.floor(Number(toValue(count as any)) || 0)))
  const index = ref(0)
  const userPaused = ref(false)
  const reducedMotion = ref(false)

  const interval = computed(() => {
    const n = Number(toValue(options.intervalMs as any ?? DEFAULT_CAROUSEL_MS))
    return Number.isFinite(n) && n > 0 ? Math.max(MIN_CAROUSEL_MS, Math.round(n)) : 0
  })
  const enabled = computed(() => toValue(options.enabled as any ?? true))

  /** Effective rotation: >=2 items, enabled, with interval and no pause. */
  const running = computed(
    () =>
      enabled.value &&
      !userPaused.value &&
      !reducedMotion.value &&
      interval.value > 0 &&
      total.value > 1,
  )

  let timer: ReturnType<typeof setInterval> | null = null
  const stop = () => {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
  const start = () => {
    stop()
    if (!running.value) return
    if (typeof document !== 'undefined' && document.hidden) return
    timer = setInterval(() => {
      index.value = (index.value + 1) % Math.max(1, total.value)
    }, interval.value)
  }
  const restart = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      stop()
      return
    }
    start()
  }

  watch([running, total], () => {
    if (index.value >= total.value) index.value = 0
    restart()
  })

  const onVisibility = () => restart()

  onMounted(() => {
    reducedMotion.value = prefersReducedMotion()
    restart()
    try {
      document.addEventListener('visibilitychange', onVisibility)
    } catch {
      /* no document */
    }
  })
  onUnmounted(() => {
    stop()
    try {
      document.removeEventListener('visibilitychange', onVisibility)
    } catch {
      /* no document */
    }
  })

  const goTo = (i: number) => {
    if (total.value < 1) return
    const n = Math.floor(Number(i))
    if (!Number.isFinite(n)) return
    index.value = ((n % total.value) + total.value) % total.value
  }
  const next = () => goTo(index.value + 1)
  const prev = () => goTo(index.value - 1)
  const pause = () => {
    userPaused.value = true
    stop()
  }
  const resume = () => {
    userPaused.value = false
    restart()
  }

  return { index, total, running, paused: computed(() => userPaused.value), next, prev, goTo, pause, resume }
}
