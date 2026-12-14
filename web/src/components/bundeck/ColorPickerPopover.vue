<template>
  <div
    ref="root"
    class="bd-pop"
    role="dialog"
    :aria-label="t('bd.colorPicker')"
    :data-cy="`${cy}-popover`"
    :style="{ left: `${pos.x}px`, top: `${pos.y}px` }"
    @keydown.esc.stop.prevent="onEsc"
  >
    <div
      ref="sv"
      class="bd-sv"
      tabindex="0"
      role="slider"
      :aria-label="t('bd.colorSaturation')"
      :aria-valuetext="hex"
      :data-cy="`${cy}-sv`"
      :style="{ backgroundColor: pureHue }"
      @pointerdown="onSvDown"
      @keydown="onSvKey"
    >
      <i :style="{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }" aria-hidden="true"></i>
    </div>
    <div class="bd-hue">
      <i :style="{ left: `${(hsv.h / 360) * 100}%` }" aria-hidden="true"></i>
      <input
        type="range"
        min="0"
        max="360"
        step="1"
        :value="Math.round(hsv.h)"
        :aria-label="t('bd.colorHue')"
        :data-cy="`${cy}-hue`"
        @input="onHue(($event.target as HTMLInputElement).value)"
      />
    </div>
    <div class="bd-pr">
      <span class="bd-cur" :data-cy="`${cy}-preview`" :style="{ background: hex }" aria-hidden="true"></span>
      <input
        ref="hexInput"
        v-model="hexText"
        class="bd-inp bd-mono"
        maxlength="7"
        spellcheck="false"
        autocomplete="off"
        :aria-label="t('bd.colorHex')"
        :data-cy="`${cy}-hex`"
        @input="onHexInput"
      />
      <button
        type="button"
        class="bd-star"
        :aria-pressed="isFav"
        :aria-label="isFav ? t('bd.colorFavRemove') : t('bd.colorFavAdd')"
        :title="isFav ? t('bd.colorFavRemove') : t('bd.colorFavAdd')"
        :data-cy="`${cy}-star`"
        @click="toggleFavorite(hex)"
      >
        <Star :size="18" stroke-width="1.75" :fill="isFav ? 'currentColor' : 'none'" aria-hidden="true" />
      </button>
    </div>
    <div>
      <span class="bd-lb">{{ t('bd.colorFavorites') }}</span>
      <div class="bd-cols bd-favs" :data-cy="`${cy}-favorites`">
        <button
          v-for="fav in favorites"
          :key="fav"
          type="button"
          class="bd-cs"
          :style="{ '--bd-s': fav }"
          :aria-pressed="fav === hex"
          :aria-label="fav"
          :data-cy="`${cy}-fav-${fav}`"
          @click="applyHex(fav)"
        ></button>
        <span v-if="!favorites.length" class="bd-hint">{{ t('bd.colorNoFavorites') }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue'
import { Star } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import { useColorFavorites } from '../../composables/useColorFavorites'
import { hexToHsv, hsvToHex, normalizeHex, type Hsv } from '../../utils/color'

interface Props {
  /** Current color (any case `#rrggbb`; falls back to a slate when invalid). */
  color: string
  apiBase?: string
  /** Trigger the popover is anchored to (placement + outside-click). */
  anchor?: HTMLElement | null
  /** Prefix for every `data-cy` inside the popover. */
  cy: string
}

interface Emits {
  (e: 'pick', hex: string): void
  (e: 'close', restoreFocus: boolean): void
}

const props = withDefaults(defineProps<Props>(), { apiBase: '', anchor: null })
const emit = defineEmits<Emits>()

const { t } = useI18nStore()
const { favorites, toggleFavorite } = useColorFavorites(props.apiBase)

const FALLBACK = '#374151'
const start = normalizeHex(props.color) ?? FALLBACK
const hsv = reactive<Hsv>(hexToHsv(start))
const hex = computed(() => hsvToHex(hsv))
const pureHue = computed(() => hsvToHex({ h: hsv.h, s: 1, v: 1 }))
const isFav = computed(() => favorites.value.includes(hex.value))

const root = ref<HTMLElement | null>(null)
const sv = ref<HTMLElement | null>(null)
const hexInput = ref<HTMLInputElement | null>(null)
const hexText = ref(start)
const pos = reactive({ x: 8, y: 8 })
/** Mount is async (nextTick + focus settle can scroll): ignore scrolls from
 *  the opening tick so a real click doesn't instantly close the popover. */
let openedAt = 0

/** Keep the typed text while editing; mirror programmatic picks otherwise. */
function syncHexText(): void {
  if (document.activeElement !== hexInput.value) hexText.value = hex.value
}

function emitPick(): void {
  emit('pick', hex.value)
  syncHexText()
}

function applyHex(next: string): void {
  const n = normalizeHex(next)
  if (!n) return
  Object.assign(hsv, hexToHsv(n))
  emitPick()
}

function onHue(raw: string): void {
  hsv.h = Math.min(360, Math.max(0, Number(raw) || 0))
  emitPick()
}

function onHexInput(): void {
  const n = normalizeHex(hexText.value)
  if (!n) return
  Object.assign(hsv, hexToHsv(n))
  emit('pick', hex.value)
}

function svFromEvent(e: PointerEvent): void {
  const el = sv.value
  if (!el) return
  const r = el.getBoundingClientRect()
  hsv.s = Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)))
  hsv.v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / Math.max(1, r.height)))
  emitPick()
}

function onSvDown(e: PointerEvent): void {
  svFromEvent(e)
  try {
    ;(e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId)
  } catch {
    /* jsdom / no pointer capture support */
  }
  const move = (m: PointerEvent) => svFromEvent(m)
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

function onSvKey(e: KeyboardEvent): void {
  const step = 0.02
  if (e.key === 'ArrowLeft') hsv.s = Math.max(0, hsv.s - step)
  else if (e.key === 'ArrowRight') hsv.s = Math.min(1, hsv.s + step)
  else if (e.key === 'ArrowUp') hsv.v = Math.min(1, hsv.v + step)
  else if (e.key === 'ArrowDown') hsv.v = Math.max(0, hsv.v - step)
  else return
  e.preventDefault()
  emitPick()
}

function place(): void {
  const POP_W = 292
  const a = props.anchor?.getBoundingClientRect()
  const h = root.value?.offsetHeight || 320
  const vw = window.innerWidth || 1600
  const vh = window.innerHeight || 900
  let x = 8
  let y = 8
  if (a) {
    x = Math.max(8, Math.min(a.left + a.width / 2 - POP_W / 2, vw - POP_W - 8))
    y = a.bottom + 8
    if (y + h > vh - 8) y = Math.max(8, a.top - h - 8)
  }
  pos.x = Math.round(x)
  pos.y = Math.round(y)
}

function onEsc(): void {
  emit('close', true)
}

function onDocPointer(e: PointerEvent): void {
  const el = root.value
  if (!el || el.contains(e.target as Node)) return
  if (props.anchor?.contains(e.target as Node)) return
  emit('close', false)
}

function onViewportChange(): void {
  try {
    if (performance.now() - openedAt < 500) return
  } catch {
    /* clock unavailable: close */
  }
  emit('close', false)
}

onMounted(async () => {
  openedAt = performance.now()
  place()
  await nextTick()
  place()
  sv.value?.focus({ preventScroll: true })
  document.addEventListener('pointerdown', onDocPointer, true)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', onDocPointer, true)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
})
</script>
