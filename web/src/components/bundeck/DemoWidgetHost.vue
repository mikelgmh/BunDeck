<template>
  <div class="bd-demo-stage" data-cy="bd-demo-stage" inert>
    <ControlSurface
      v-if="controlAction"
      :action="controlAction"
      :label="controlLabel"
      :api-base="''"
      readonly
    />
    <div
      v-else-if="widget"
      class="bd-demo-grid"
      :style="{
        gridTemplateColumns: `repeat(${widget.w}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${widget.h}, minmax(0, 1fr))`,
      }"
    >
      <DeckWidgetView :widget="widget" readonly />
    </div>
    <div v-else class="bd-demo-empty" data-cy="bd-demo-empty" aria-hidden="true"></div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onErrorCaptured, onMounted, ref } from 'vue'
import DeckWidgetView from './DeckWidgetView.vue'
import ControlSurface from './ControlSurface.vue'
import type { DeckWidget, DeckWidgetKind } from '../../composables/useDeckLayouts'

/**
 * Host de la preview viva del marketplace (T3.1). Se sirve en /demo/ desde el
 * build estatico de web/ dentro de un iframe opaco (sandbox sin
 * allow-same-origin) del servidor marketplace. Contrato postMessage:
 *   padre → demo: {type:'bundeck-demo:init', widget?: DeckWidget,
 *                  action?: {type, parameters?}, label?}
 *   demo → padre: {type:'bundeck-demo:ready'} tras pintar, o
 *                 {type:'bundeck-demo:error', message} si el payload no pinta.
 * El origen esperado llega por ?parent=<origin> (lo fija el servidor al servir
 * la ficha); cualquier mensaje de otro origen se ignora. Todo el stage es
 * inert + pointer-events:none: mirar nunca ejecuta acciones.
 */

const expectedParent = (() => {
  try {
    return new URLSearchParams(window.location.search).get('parent') ?? ''
  } catch { return '' }
})()

const widget = ref<DeckWidget | null>(null)
const controlAction = ref<{ type: string; parameters?: Record<string, any> } | null>(null)
const controlLabel = ref('')

function postToParent(payload: Record<string, unknown>) {
  if (!expectedParent) return
  try { window.parent.postMessage(payload, expectedParent) } catch { /* padre ausente */ }
}

function fail(message: string) {
  widget.value = null
  controlAction.value = null
  postToParent({ type: 'bundeck-demo:error', message })
}

onErrorCaptured((err) => {
  fail(err instanceof Error ? err.message : 'preview render error')
  return false
})

const KINDS: DeckWidgetKind[] = ['action', 'slider', 'clock', 'timer']

function normalizeWidget(raw: any): DeckWidget | null {
  if (!raw || typeof raw !== 'object') return null
  const kind = KINDS.includes(raw.kind) ? raw.kind : null
  if (!kind) return null
  const dim = (v: unknown) => {
    const n = Math.round(Number(v))
    return Number.isFinite(n) && n >= 1 ? Math.min(24, n) : 1
  }
  return {
    ...(raw as DeckWidget),
    id: typeof raw.id === 'string' && raw.id ? raw.id : 'demo-widget',
    kind,
    x: 0, y: 0,
    w: dim(raw.w), h: dim(raw.h),
  }
}

async function onMessage(e: MessageEvent) {
  if (!expectedParent || e.origin !== expectedParent) return
  const data: any = e.data
  if (!data || data.type !== 'bundeck-demo:init') return
  try {
    if (data.action && typeof data.action.type === 'string' && data.action.type) {
      controlAction.value = {
        type: data.action.type,
        parameters: data.action.parameters && typeof data.action.parameters === 'object' ? data.action.parameters : {},
      }
      controlLabel.value = typeof data.label === 'string' ? data.label : ''
      widget.value = null
    } else {
      const normalized = normalizeWidget(data.widget)
      if (!normalized) {
        fail('invalid widget payload: se esperaba widget DeckWidget o action de control')
        return
      }
      widget.value = normalized
      controlAction.value = null
    }
    await nextTick()
    postToParent({ type: 'bundeck-demo:ready' })
  } catch (err) {
    fail(err instanceof Error ? err.message : 'preview render error')
  }
}

onMounted(() => {
  window.addEventListener('message', onMessage)
  // El iframe puede disparar `load` antes de que Vue hidrate y escuche:
  // el demo se anuncia y el padre reenvía el init al recibir el hello.
  postToParent({ type: 'bundeck-demo:hello' })
})
onBeforeUnmount(() => { window.removeEventListener('message', onMessage) })
</script>

<style scoped>
.bd-demo-stage {
  pointer-events: none;
  user-select: none;
  width: 100%;
  height: 100%;
  min-height: 64px;
  display: grid;
}
.bd-demo-grid {
  display: grid;
  gap: 4px;
  width: 100%;
  height: 100%;
}
.bd-demo-empty {
  width: 100%;
  height: 100%;
  min-height: 64px;
}
</style>
