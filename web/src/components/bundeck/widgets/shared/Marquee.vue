<template>
  <div
    ref="box"
    class="bd-marquee"
    :class="{ 'is-static': !scrolls }"
    :style="{ '--bd-marquee-duration': `${duration}s` }"
    role="marquee"
    :aria-label="text"
    data-cy="bd-marquee"
  >
    <div class="bd-marquee-group" data-cy="bd-marquee-text"><span ref="txt" :key="text" class="bd-mq-text">{{ text }}</span></div>
    <div class="bd-marquee-group" aria-hidden="true"><span :key="text" class="bd-mq-text">{{ text }}</span></div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { marqueeOverflows } from '../../../../composables/useKiosk'
import { DEFAULT_MARQUEE_SPEED, clampMarqueeSpeed } from '../../../../composables/useMarquee'

/**
 * Reusable marquee (same pattern as the kiosk-mode bottom bar:
 * `BunDeckApp.vue` + `marqueeOverflows` from `useKiosk.ts` + styles in
 * `bundeck.css` `.kmarquee`).
 *
 * - Animates only when the text truly overflows (measured with
 *   ResizeObserver: `span.scrollWidth` vs visible width; +1px tolerance
 *   against subpixel effects in `marqueeOverflows`). No overflow: fixed and centered.
 *   Both the box AND the text are observed: it reacts not only to text
 *   or available width changes, but also font changes (size, family)
 *   that before left the marquee "stuck" when the font shrank.
 * - Speed via CSS: `--bd-marquee-duration` (`speed` prop, seconds per
 *   full lap; default 8, faster than the kiosk's 22). Pauses on
 *   hover; no animation with `prefers-reduced-motion`.
 *
 * Usage: meant for long titles/texts on 1x1 and small keys where neither
 * ellipsis + data fit at once. Do not use for the main numeric datum.
 */

interface Props {
  /** Text to show (one line). */
  text: string
  /** Seconds per full loop lap. Default 8 (faster than kiosk). */
  speed?: number
}

const props = withDefaults(defineProps<Props>(), { speed: DEFAULT_MARQUEE_SPEED })

const box = ref<HTMLElement | null>(null)
const txt = ref<HTMLElement | null>(null)
const scrolls = ref(false)
const duration = ref(clampMarqueeSpeed(props.speed > 0 ? props.speed : DEFAULT_MARQUEE_SPEED))

watch(
  () => props.speed,
  (s) => {
    duration.value = clampMarqueeSpeed(s)
  },
)

let ro: ResizeObserver | null = null

const measure = () => {
  const el = box.value
  // The text, not the group: its padding-right separator would inflate scrollWidth
  // (same gotcha as the kiosk marquee).
  const t = txt.value
  if (!el || !t) return
  scrolls.value = marqueeOverflows(t.scrollWidth, el.clientWidth)
}

/** Rebinds the observer to the live nodes (the span remounts with `:key`). */
const observeAll = () => {
  const b = box.value
  if (!ro || !b) return
  try {
    ro.disconnect()
    ro.observe(b)
    // The content too: a font change shrinks/widens the text without
    // touching the box width (pinned at its cap) and without changing the text.
    if (txt.value) ro.observe(txt.value)
  } catch {
    /* no RO: one-off measure */
  }
}

watch(
  () => props.text,
  () => nextTick(() => {
    observeAll()
    measure()
  }),
)

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && box.value) {
    try {
      ro = new ResizeObserver(() => measure())
      observeAll()
    } catch {
      /* no RO: one-off measure */
    }
  }
  nextTick(measure)
  try {
    void document.fonts?.ready.then(() => measure())
  } catch {
    /* no Font Loading API */
  }
})

onUnmounted(() => {
  ro?.disconnect()
  ro = null
})
</script>

<style scoped>
.bd-marquee {
  display: flex;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
}
/* Side fades only with a real marquee (overflow + animation):
   with short fixed text the edges look clean. */
.bd-marquee:not(.is-static) {
  mask-image: linear-gradient(to right, transparent, #000 16px, #000 calc(100% - 16px), transparent);
  -webkit-mask-image: linear-gradient(to right, transparent, #000 16px, #000 calc(100% - 16px), transparent);
}
/* Two-identical-group infinite marquee: each measures at least 100%
   and shifts its own width (-100%); the loop is imperceptible. */
.bd-marquee-group {
  flex-shrink: 0;
  min-width: 100%;
  display: flex;
  align-items: center;
  padding-right: 40px;
  animation: bd-marquee-scroll var(--bd-marquee-duration, 8s) linear infinite;
  will-change: transform;
}
@keyframes bd-marquee-scroll {
  from {
    transform: translate3d(0, 0, 0);
  }
  to {
    transform: translate3d(-100%, 0, 0);
  }
}
.bd-marquee:hover .bd-marquee-group {
  animation-play-state: paused;
}
/* No overflow, no motion: a single fixed centered group. */
.bd-marquee.is-static {
  justify-content: center;
}
.bd-marquee.is-static .bd-marquee-group {
  min-width: 0;
  padding-right: 0;
  animation: none;
}
.bd-marquee.is-static .bd-marquee-group[aria-hidden='true'] {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .bd-marquee-group {
    animation: none;
  }
}
</style>
