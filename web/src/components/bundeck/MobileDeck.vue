<template>
  <!-- USE-ONLY mobile client: no editor, no inspector, no library.
       Opens via QR (?layout=<id>) and only runs widgets. -->
  <div class="bundeck" data-cy="bd-mobile-use">
    <main class="bd-deck-use">
      <header class="bd-deck-use-head">
        <h1>{{ layout?.name ?? t('bd.deckLayouts') }}</h1>
        <!-- Panel switching: the phone/tablet next to the PC jumps between
             layouts with no new QR (touch page-switch mode). -->
        <nav
          v-if="layouts.length > 1"
          class="bd-mobile-bar"
          :aria-label="t('bd.mobileLayout')"
          data-cy="bd-mobile-bar"
        >
          <button
            class="bd-ibtn"
            data-cy="bd-mobile-prev"
            :aria-label="t('bd.mobilePrevLayout')"
            :title="t('bd.mobilePrevLayout')"
            :disabled="!canPrev"
            @click="step(-1)"
          >
            <ChevronLeft :size="18" stroke-width="1.75" aria-hidden="true" />
          </button>
          <label class="bd-sr" for="bd-mobile-layout">{{ t('bd.mobileLayout') }}</label>
          <select
            id="bd-mobile-layout"
            class="bd-inp"
            data-cy="bd-mobile-layout"
            :value="layoutId"
            @change="layoutId = ($event.target as HTMLSelectElement).value"
          >
            <option v-for="l in layouts" :key="l.id" :value="l.id">{{ l.name }}</option>
          </select>
          <button
            class="bd-ibtn"
            data-cy="bd-mobile-next"
            :aria-label="t('bd.mobileNextLayout')"
            :title="t('bd.mobileNextLayout')"
            :disabled="!canNext"
            @click="step(1)"
          >
            <ChevronRight :size="18" stroke-width="1.75" aria-hidden="true" />
          </button>
        </nav>
      </header>
      <DeckUseView v-if="layout" :layout="layout" :executing-ids="[...busyIds]" @widget-press="onPress" />
      <p v-else class="bd-hint" data-cy="bd-mobile-empty">{{ t('bd.deckEmpty') }}</p>
      <p v-if="error" class="bd-err" role="alert">{{ error }}</p>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import DeckUseView from './DeckUseView.vue'
import { useDeckLayouts, type DeckWidget } from '../../composables/useDeckLayouts'
import { pressFeedback } from '../../composables/useFeedback'
import { useI18nStore } from '../../composables/useI18n'
import { getOrCreateDeviceId } from '../../utils/sessionRouting'

const { t } = useI18nStore()
const { layouts } = useDeckLayouts()
const error = ref('')
const busyIds = ref<string[]>([])

const queryLayoutId = (): string | null => {
  try {
    const u = new URL(window.location.href)
    return u.searchParams.get('layout')
  } catch {
    return null
  }
}

/** Visible panel: the QR one, the chosen one in the selector, or the first. */
const layoutId = ref<string | null>(queryLayoutId())
const layout = computed(() => {
  if (layoutId.value) {
    const found = layouts.value.find((l) => l.id === layoutId.value)
    if (found) return found
  }
  return layouts.value[0] ?? null
})
watch(
  () => layouts.value.map((l) => l.id).join(','),
  () => {
    if (!layoutId.value || !layouts.value.some((l) => l.id === layoutId.value)) {
      layoutId.value = queryLayoutId() ?? layouts.value[0]?.id ?? null
    }
  },
)
const layoutIndex = computed(() => Math.max(0, layouts.value.findIndex((l) => l.id === layout.value?.id)))
const canPrev = computed(() => layouts.value.length > 1 && layoutIndex.value > 0)
const canNext = computed(() => layouts.value.length > 1 && layoutIndex.value < layouts.value.length - 1)
const step = (dir: 1 | -1) => {
  const i = layoutIndex.value + dir
  const target = layouts.value[i]
  if (target) layoutId.value = target.id
}

const onPress = async (widget: DeckWidget) => {
  // Use-only: action widgets run against the daemon via API/WS if there is
  // a linked position; the rest (slider/clock/timer) is local.
  if (widget.kind !== 'action') return
  const pos = widget.buttonPosition
  if (pos === null || pos === undefined) return
  // Per-widget lock: re-pressing is ignored until the POST completes
  // (the daemon runs the whole flow before replying).
  if (busyIds.value.includes(widget.id)) return
  busyIds.value.push(widget.id)
  pressFeedback('click')
  try {
    const base = `${window.location.protocol}//${window.location.hostname}:3001/api/v1`
    await fetch(`${base}/buttons/press`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        buttonId: null,
        pageId: layout.value?.pageId ?? null,
        position: pos,
        pressType: 'short',
        context: { deviceId: getOrCreateDeviceId(), source: 'mobile' }
      })
    })
  } catch (e) {
    error.value = String((e as Error)?.message ?? e)
  } finally {
    const i = busyIds.value.indexOf(widget.id)
    if (i > -1) busyIds.value.splice(i, 1)
  }
}

onMounted(() => {})
</script>
