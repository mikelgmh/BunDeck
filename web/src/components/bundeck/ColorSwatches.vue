<!-- ColorSwatches — the ONE swatch row shared by every same-style color
  selector (key icon color, key background, conditional-appearance icon and
  background overrides).

  A row of palette chips plus the multicolor circle that opens the shared
  custom picker popover (SV + hue + preview + star favorite). The parent
  keeps its own `.bd-cols[role=group]` wrapper; this component renders the
  chips, the trigger and the popover as a fragment so the row look,
  `data-cy` hooks and Esc/focus behavior stay identical everywhere. -->
<template>
  <button
    v-if="defaultChip"
    type="button"
    class="bd-cs bd-bg-default"
    :aria-pressed="defaultChip.active"
    :aria-label="defaultChip.label"
    :title="defaultChip.label"
    :data-cy="defaultChip.cy"
    @click="emit('default')"
  ></button>
  <button
    v-for="(hex, i) in swatches"
    :key="hex || `empty-${i}`"
    type="button"
    class="bd-cs"
    :style="hex ? { '--bd-s': hex } : { '--bd-s': '#2d3036' }"
    :aria-pressed="activeIndex === i"
    :aria-label="swatchLabel(i)"
    @click="emit('swatch', i)"
  ></button>
  <button
    ref="trigger"
    type="button"
    class="bd-cus"
    :class="{ has: !!customHex }"
    :style="customHex ? { '--cc': customHex } : undefined"
    :aria-pressed="!!customHex"
    :aria-label="customLabel"
    :title="customLabel"
    :aria-haspopup="'dialog'"
    :data-cy="customCy"
    @click="toggle"
  ></button>
  <ColorPickerPopover
    v-if="open"
    :color="popoverColor"
    :api-base="apiBase"
    :anchor="trigger"
    :cy="popoverCy"
    @pick="(hex) => emit('custom', hex)"
    @close="close"
  />
</template>

<script lang="ts">
/** Module-level: every swatch row on the page gets a unique id so opening
 *  one picker closes the others (single-popover behavior). */
let nextColorPickerId = 0
const OPEN_EVENT = 'bundeck:color-picker-open'
</script>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import ColorPickerPopover from './ColorPickerPopover.vue'

export interface DefaultChip {
  active: boolean
  label: string
  cy: string
}

interface Props {
  /** Palette (`''` renders as the inherit slot). */
  swatches: string[]
  /** Selected palette index, or -1 when the value is custom/empty. */
  activeIndex: number
  /** Current custom `#rrggbb` (paints the circle), or null. */
  customHex: string | null
  /** `data-cy` of the multicolor trigger (kept per selector). */
  customCy: string
  customLabel: string
  swatchLabel: (index: number) => string
  defaultChip?: DefaultChip | null
  /** `data-cy` prefix for the popover (unique per selector). */
  popoverCy: string
  /** Hex the popover opens with. */
  popoverColor: string
  apiBase?: string
}

interface Emits {
  (e: 'swatch', index: number): void
  (e: 'custom', hex: string): void
  (e: 'default'): void
}

const props = withDefaults(defineProps<Props>(), { defaultChip: null, apiBase: '' })
const emit = defineEmits<Emits>()

const open = ref(false)
const trigger = ref<HTMLElement | null>(null)
const myId = ++nextColorPickerId

function toggle(): void {
  if (open.value) {
    close(false)
    return
  }
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: myId }))
  open.value = true
}

function close(restoreFocus: boolean): void {
  if (!open.value) return
  open.value = false
  if (restoreFocus) trigger.value?.focus()
}

function onOtherOpen(e: Event): void {
  if ((e as CustomEvent).detail !== myId) close(false)
}

onMounted(() => window.addEventListener(OPEN_EVENT, onOtherOpen))
onUnmounted(() => window.removeEventListener(OPEN_EVENT, onOtherOpen))
</script>
