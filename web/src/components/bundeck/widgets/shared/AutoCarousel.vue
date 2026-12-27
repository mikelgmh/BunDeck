<template>
  <div
    class="bd-carousel"
    data-cy="bd-carousel"
    @mouseenter="pause"
    @mouseleave="resume"
    @focusin="pause"
    @focusout="resume"
  >
    <div class="bd-carousel-body">
      <!-- `:key="index"`: each rotation remounts the view and plays the
        smooth entry (`.bd-carousel-view` in `widget-data-anim.css`); with
        `prefers-reduced-motion` there is no motion. Pause on hover/focus: steals
        neither focus nor interaction. -->
      <div class="bd-carousel-view" :key="index">
        <slot :index="index" :count="total" :go-to="goTo" />
      </div>
    </div>
    <div v-if="showDots && total > 1" class="bd-carousel-dots" role="tablist" :aria-label="dotsLabel">
      <button
        v-for="i in total"
        :key="i"
        type="button"
        role="tab"
        class="bd-carousel-dot"
        :class="{ 'is-active': index === i - 1 }"
        :aria-selected="index === i - 1"
        :aria-label="`${dotsLabel} ${i}/${total}`"
        data-cy="bd-carousel-dot"
        @click.stop="goTo(i - 1)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAutoCarousel } from '../../../../composables/useAutoCarousel'

/**
 * Presentational auto-carousel for multiple data on small keys.
 * Delegates timing to `useAutoCarousel` (see its settings contract:
 * `carouselMs` field in `action.parameters`).
 *
 * - The widget passes `:count` and `:interval-ms` (already normalized with
 *   `resolveCarouselMs`) and paints `items[index]` in the default slot.
 * - Pauses on hover/focus (steals no attention while interacting).
 * - Optional dots (`showDots`): ONLY at sizes with room (the widget
 *   conditions them by container query or hides them in XS). No dots at 1x1.
 * - `prefers-reduced-motion` / hidden tab: no rotation (see composable).
 */

interface Props {
  /** Number of items to rotate. */
  count: number
  /** Ms between changes (0 = disabled). Default 4000. */
  intervalMs?: number
  /** Show manual-navigation dots. Default false. */
  showDots?: boolean
  /** Accessible label of the dots group. */
  dotsLabel?: string
}

const props = withDefaults(defineProps<Props>(), {
  intervalMs: 4000,
  showDots: false,
  dotsLabel: 'Elementos',
})

const { index, total, goTo, pause, resume } = useAutoCarousel(
  computed(() => props.count),
  {
    intervalMs: computed(() => props.intervalMs),
  },
)
</script>

<style scoped>
.bd-carousel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
}
.bd-carousel-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
}
.bd-carousel-dots {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: none;
  padding-top: 4px;
}
.bd-carousel-dot {
  width: 7px;
  height: 7px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: currentcolor;
  opacity: 0.3;
  cursor: pointer;
}
.bd-carousel-dot.is-active {
  opacity: 0.9;
  /* Pill on the active one so it stands out without color. */
  width: 16px;
}
.bd-carousel-dot:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
</style>
