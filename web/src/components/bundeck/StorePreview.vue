<template>
  <div
    ref="stageEl"
    class="bd-store-preview"
    :style="{ aspectRatio: `${size.w} / ${size.h}` }"
    data-cy="bd-store-preview"
    :data-preview-mode="previewMode"
  >
    <template v-if="!failed">
      <!-- Control real (caro): solo cerca del viewport y con semáforo global. -->
      <ControlSurface
        v-if="isControl && controlMounted"
        :action="{ type, parameters: {} }"
        :api-base="apiBase"
        :label="label"
        readonly
        inert
      />
      <!-- Plain/barato: DeckWidgetView con el adaptador del Peek, directo. -->
      <div
        v-else-if="!isControl"
        class="bd-store-preview-grid"
        inert
        :style="{
          gridTemplateColumns: `repeat(${size.w}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${size.h}, minmax(0, 1fr))`,
        }"
      >
        <DeckWidgetView :widget="deckWidget" readonly />
      </div>
      <!-- Control aún en cola/lejos: stub hasta entrar. -->
      <span v-else class="bd-store-preview-stub" aria-hidden="true">
        <component :is="stubIcon" :size="22" stroke-width="1.75" />
        <span class="bd-store-preview-label">{{ label }}</span>
      </span>
    </template>
    <span v-else class="bd-store-preview-stub" aria-hidden="true">
      <component :is="stubIcon" :size="22" stroke-width="1.75" />
      <span class="bd-store-preview-label">{{ label }}</span>
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onErrorCaptured, onMounted, ref, watch } from 'vue'
import { Package } from 'lucide-vue-next'
import * as LucideIcons from 'lucide-vue-next'
import ControlSurface from './ControlSurface.vue'
import DeckWidgetView from './DeckWidgetView.vue'
import { controlComponentOf } from '../../composables/useActionPresentation'
import { simpleIcon } from '../../composables/useSimpleIcons'
import { mdiIcon } from '../../composables/useMdiIcons'
import { actionToDeckWidget } from '../../utils/packPreview'
import type { ActionSize } from '../../utils/actionSize'
import type { DeckWidgetKind } from '../../composables/useDeckLayouts'

/**
 * Preview real e inerte de la acción principal de una ficha de la Tienda (T1.5).
 * - Superficie `control` conocida: el componente real vía ControlSurface en
 *   readonly (mismo render que la tecla), montado perezoso al entrar en el
 *   viewport del panel y con semáforo global (máx. 3 controles a la vez).
 * - Resto: DeckWidgetView con el widget sintético del Peek (`actionToDeckWidget`).
 * - Cualquier fallo (datos vivos/secretos) degrada a tile icono+etiqueta.
 * Todo el stage es inert + pointer-events:none: mirar no ejecuta nada.
 */
const props = withDefaults(defineProps<{
  /** Tipo completo `pid.aid` (para resolver el componente de control). */
  type: string
  label: string
  iconName?: string
  kind?: DeckWidgetKind
  /** Superficie de presentación de la acción ('control' | 'data' | 'plain'). */
  surface?: string
  size: ActionSize
  apiBase?: string
}>(), { iconName: '', kind: 'action', surface: 'plain', apiBase: '' })

const stageEl = ref<HTMLElement | null>(null)
const near = ref(false)
const controlMounted = ref(false)
const failed = ref(false)
let observer: IntersectionObserver | null = null
let disposed = false

const isControl = computed(() => props.surface === 'control' && !!controlComponentOf(props.type))
const previewMode = computed(() => (failed.value ? 'stub' : isControl.value ? (controlMounted.value ? 'control' : 'stub') : 'plain'))
const deckWidget = computed(() => actionToDeckWidget(
  { type: props.type, name: props.label, icon: props.iconName || undefined, kind: props.kind },
  props.size,
))
const stubIcon = computed(() => {
  const icons = LucideIcons as Record<string, any>
  return (props.iconName ? icons[props.iconName] : undefined) ?? simpleIcon(props.iconName) ?? mdiIcon(props.iconName) ?? Package
})

onErrorCaptured(() => {
  failed.value = true
  return false
})

// Semáforo global de previews de control (módulo compartido entre tarjetas).
const MAX_CONTROL_PREVIEWS = 3
let activeControls = 0
const controlWaiters: Array<() => void> = []
function acquireControlSlot(): Promise<void> {
  if (activeControls < MAX_CONTROL_PREVIEWS) {
    activeControls++
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => { controlWaiters.push(resolve) })
}
function releaseControlSlot() {
  activeControls = Math.max(0, activeControls - 1)
  const next = controlWaiters.shift()
  if (next) { activeControls++; next() }
}

watch(near, async (isNear) => {
  if (!isNear || !isControl.value || controlMounted.value || failed.value || disposed) return
  await acquireControlSlot()
  if (disposed || !near.value) { releaseControlSlot(); return }
  controlMounted.value = true
})

onMounted(() => {
  const el = stageEl.value
  if (!el || typeof IntersectionObserver === 'undefined') {
    near.value = true
    return
  }
  observer = new IntersectionObserver((entries) => {
    const hit = entries.some((e) => e.isIntersecting)
    near.value = hit
    if (hit) { observer?.disconnect(); observer = null }
  }, { rootMargin: '240px 0px', threshold: 0.01 })
  observer.observe(el)
})

onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  if (controlMounted.value) releaseControlSlot()
})
</script>

<style scoped>
.bd-store-preview {
  position: relative;
  width: 100%;
  max-height: 150px;
  border-radius: 10px;
  overflow: hidden;
  background: var(--bd-sf);
  box-shadow: inset 0 0 0 1px var(--bd-ln);
  pointer-events: none;
  user-select: none;
}
.bd-store-preview-grid {
  display: grid;
  gap: 4px;
  width: 100%;
  height: 100%;
  min-height: 52px;
}
.bd-store-preview-stub {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  height: 100%;
  min-height: 52px;
  color: var(--bd-mu);
}
.bd-store-preview-label {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1.2;
}
</style>
