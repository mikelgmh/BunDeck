<template>
  <section v-if="state?.enabled" class="bd-vdeck" data-cy="bd-virtual-deck-pane">
    <div class="bd-sec-head">
      <div class="bd-sec-head__txt">
        <h3>{{ t('bd.virtualDeckTitle') }}</h3>
        <p class="bd-sub">{{ t('bd.virtualDeckSub') }}</p>
      </div>
      <span v-if="state.deviceId" class="bd-mono bd-vdeck-id" data-cy="bd-virtual-deck-id">{{ state.deviceId }}</span>
    </div>

    <p v-if="error" class="bd-err" role="alert">{{ error }}</p>

    <div class="bd-vdeck-controls">
      <label class="bd-fld">
        <span class="bd-lb">{{ t('bd.virtualDeckModel') }}</span>
        <select
          class="bd-inp"
          :value="selectedModel"
          data-cy="bd-virtual-deck-model"
          @change="onModelChange(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="m in modelOptions" :key="m" :value="m">{{ m === 'plus-xl' ? 'Stream Deck + XL' : 'Stream Deck +' }}</option>
        </select>
      </label>
      <button
        v-if="!state.connected"
        type="button"
        class="bd-btn"
        data-cy="bd-virtual-deck-connect"
        @click="connectDeck"
      >
        {{ t('bd.virtualDeckConnect') }}
      </button>
      <button
        v-else
        type="button"
        class="bd-btn bd-dng"
        data-cy="bd-virtual-deck-disconnect"
        @click="disconnectDeck"
      >
        {{ t('bd.virtualDeckDisconnect') }}
      </button>
    </div>

    <template v-if="state.connected && state.grid">
      <!-- Teclas LCD: imagen capturada del último pintado en cada celda -->
      <div
        class="bd-vdeck-keys"
        :style="{ gridTemplateColumns: `repeat(${state.grid.cols}, 1fr)` }"
        data-cy="bd-virtual-deck-keys"
      >
        <button
          v-for="i in state.grid.cols * state.grid.rows"
          :key="i - 1"
          type="button"
          class="bd-vdeck-key"
          :data-cy="`bd-virtual-deck-key-${i - 1}`"
          @pointerdown="onKeyDown(i - 1, $event)"
          @pointerup="onKeyUp(i - 1, $event)"
          @pointerleave="onKeyUp(i - 1, $event)"
          @contextmenu.prevent
        >
          <canvas
            :ref="(el: any) => setKeyCanvas(el, i - 1)"
            class="bd-vdeck-keyimg"
            width="120"
            height="120"
          ></canvas>
          <span class="bd-vdeck-keyidx bd-mono">{{ i - 1 }}</span>
        </button>
      </div>

      <!-- Tira táctil por segmentos (uno por encoder) -->
      <div class="bd-vdeck-strip" data-cy="bd-virtual-deck-strip">
        <div
          v-for="seg in state.segments"
          :key="seg.index"
          class="bd-vdeck-seg"
          :data-cy="`bd-virtual-deck-strip-seg-${seg.index}`"
          @pointerdown="onStripDown(seg.index, $event)"
          @pointermove="onStripMove(seg.index, $event)"
          @pointerup="onStripUp(seg.index, $event)"
          @pointerleave="onStripLeave(seg.index, $event)"
          @contextmenu.prevent
        >
          <canvas
            :ref="(el: any) => setSegCanvas(el, seg.index)"
            class="bd-vdeck-segimg"
            width="200"
            height="100"
          ></canvas>
        </div>
      </div>
      <p class="bd-hint">{{ t('bd.virtualDeckStripHint') }}</p>

      <!-- Diales: rueda (arriba = horario +1 por muesca de 100 uds.),
           botones de precisión y clic en el centro (push del dial) -->
      <div class="bd-vdeck-dials" data-cy="bd-virtual-deck-dials">
        <div
          v-for="d in state.numEncoders"
          :key="d - 1"
          class="bd-vdeck-dial"
          :data-cy="`bd-virtual-deck-dial-${d - 1}`"
          @wheel.prevent="onDialWheel(d - 1, $event)"
        >
          <button
            type="button"
            class="bd-vdeck-dialpush"
            :data-cy="`bd-virtual-deck-dial-${d - 1}-push`"
            @pointerdown="inject({ type: 'encoderDown', encoderIndex: d - 1 })"
            @pointerup="inject({ type: 'encoderUp', encoderIndex: d - 1 })"
            @pointerleave="inject({ type: 'encoderUp', encoderIndex: d - 1 })"
            @contextmenu.prevent
          >
            <span class="bd-mono">D{{ d }}</span>
          </button>
          <div class="bd-vdeck-dialbtns">
            <button type="button" class="bd-btn bd-vdeck-step" :data-cy="`bd-virtual-deck-dial-${d - 1}-m5`" @click="inject({ type: 'rotate', encoderIndex: d - 1, amount: -5 })">-5</button>
            <button type="button" class="bd-btn bd-vdeck-step" :data-cy="`bd-virtual-deck-dial-${d - 1}-m1`" @click="inject({ type: 'rotate', encoderIndex: d - 1, amount: -1 })">-1</button>
            <button type="button" class="bd-btn bd-vdeck-step" :data-cy="`bd-virtual-deck-dial-${d - 1}-p1`" @click="inject({ type: 'rotate', encoderIndex: d - 1, amount: 1 })">+1</button>
            <button type="button" class="bd-btn bd-vdeck-step" :data-cy="`bd-virtual-deck-dial-${d - 1}-p5`" @click="inject({ type: 'rotate', encoderIndex: d - 1, amount: 5 })">+5</button>
          </div>
        </div>
      </div>
      <p class="bd-hint">{{ t('bd.virtualDeckWheelHint') }}</p>
    </template>

    <!-- Log en vivo: eventos emitidos + gesto/pressType resuelto por el driver -->
    <div class="bd-vdeck-log" data-cy="bd-virtual-deck-log">
      <h4>{{ t('bd.virtualDeckEvents') }}</h4>
      <p v-if="!mergedEvents.length" class="bd-hint">{{ t('bd.virtualDeckNoEvents') }}</p>
      <ul v-else class="bd-vdeck-events">
        <li v-for="e in mergedEvents" :key="e.key" class="bd-mono" data-cy="bd-virtual-deck-event">
          {{ e.label }}
        </li>
      </ul>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { useI18nStore } from '../../composables/useI18n'

const { t } = useI18nStore()

interface Props {
  apiBase: string
}
const props = withDefaults(defineProps<Props>(), {})

interface DeckState {
  enabled: boolean
  connected: boolean
  deviceId: string | null
  modelId: string | null
  models: string[]
  grid: { cols: number; rows: number } | null
  numEncoders: number
  strip: { windowWidth: number; windowHeight: number; segmentWidth: number; segmentHeight: number; numEncoders: number } | null
  segments: Array<{ index: number; sig: string }>
  events: any[]
  resolved: any[]
}

const state = ref<DeckState | null>(null)
const error = ref('')
const selectedModel = ref('plus')
const modelOptions = computed(() => state.value?.models?.length ? state.value.models : ['plus', 'plus-xl'])

const base = () => `${props.apiBase}/devices/virtual-deck`

const mergedEvents = computed(() => {
  const s = state.value
  if (!s) return []
  const rows: Array<{ seq: number; label: string; key: string }> = []
  for (const e of s.events ?? []) {
    const idx = e.encoderIndex ?? e.index
    let label = `#${e.seq} ${e.type}`
    if (idx !== undefined && idx !== null) label += ` ${e.controlType ?? ''} ${idx}`.trim()
    if (e.type === 'rotate') label += ` amount=${e.amount}`
    if (e.position) label += ` @${e.position.x},${e.position.y}`
    if (e.from && e.to) label += ` ${e.from.x},${e.from.y}→${e.to.x},${e.to.y}`
    rows.push({ seq: e.seq, label, key: `e${e.seq}` })
  }
  for (const r of s.resolved ?? []) {
    const what = r.pressType ? `${r.trigger ?? r.control}:${r.pressType}` : String(r.trigger ?? '')
    let label = `#${r.seq} → ${what} ${r.control} ${r.index}`
    if (r.ticks !== undefined) label += ` ticks=${r.ticks}`
    rows.push({ seq: r.seq, label, key: `r${r.seq}` })
  }
  rows.sort((a, b) => b.seq - a.seq)
  return rows.slice(0, 40)
})

// ---- Capturas pintadas en la propia placa ---------------------------------

const keyCanvases = new Map<number, HTMLCanvasElement>()
const segCanvases = new Map<number, HTMLCanvasElement>()
const drawnKeySigs = new Map<number, string>()
const drawnSegSigs = new Map<number, string>()

function setKeyCanvas(el: any, idx: number) {
  if (el instanceof HTMLCanvasElement) keyCanvases.set(idx, el)
  else keyCanvases.delete(idx)
}
function setSegCanvas(el: any, idx: number) {
  if (el instanceof HTMLCanvasElement) segCanvases.set(idx, el)
  else segCanvases.delete(idx)
}

function decodeRgbBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function drawRgb(canvas: HTMLCanvasElement, w: number, h: number, rgb: Uint8Array) {
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const rgba = new Uint8ClampedArray(w * h * 4)
    for (let i = 0, j = 0; i < rgb.length && j < rgba.length; i += 3, j += 4) {
      rgba[j] = rgb[i]; rgba[j + 1] = rgb[i + 1]; rgba[j + 2] = rgb[i + 2]; rgba[j + 3] = 255
    }
    canvas.width = w
    canvas.height = h
    ctx.putImageData(new ImageData(rgba, w, h), 0, 0)
  } catch { /* jsdom sin canvas 2d: la placa sigue usable sin imagen */ }
}

async function refreshCaptures() {
  const s = state.value
  if (!s?.connected) return
  await nextTick()
  for (const k of (s as any).keys ?? []) {
    if (!k.sig || drawnKeySigs.get(k.index) === k.sig) continue
    drawnKeySigs.set(k.index, k.sig)
    try {
      const res = await fetch(`${base()}/keys/${k.index}/data`)
      if (!res.ok) continue
      const data = await res.json()
      const canvas = keyCanvases.get(k.index)
      if (!canvas) continue
      if (data.color && !data.data) {
        try {
          const ctx = canvas.getContext('2d')
          if (ctx) {
            canvas.width = data.width ?? 120
            canvas.height = data.height ?? 120
            ctx.fillStyle = `rgb(${data.color[0]},${data.color[1]},${data.color[2]})`
            ctx.fillRect(0, 0, canvas.width, canvas.height)
          }
        } catch { /* noop */ }
      } else if (data.data && data.width && data.height) {
        drawRgb(canvas, data.width, data.height, decodeRgbBase64(data.data))
      }
    } catch { /* noop */ }
  }
  for (const seg of s.segments ?? []) {
    if (!seg.sig || drawnSegSigs.get(seg.index) === seg.sig) continue
    drawnSegSigs.set(seg.index, seg.sig)
    try {
      const res = await fetch(`${base()}/segments/${seg.index}/data`)
      if (!res.ok) continue
      const data = await res.json()
      const canvas = segCanvases.get(seg.index)
      if (!canvas || !data.data) continue
      const rgb = decodeRgbBase64(data.data)
      if (data.fullWindow && data.windowWidth && data.windowHeight) {
        // Ventana completa: decodificar y recortar el segmento.
        try {
          const tmp = document.createElement('canvas')
          tmp.width = data.windowWidth
          tmp.height = data.windowHeight
          drawRgb(tmp, data.windowWidth, data.windowHeight, rgb)
          const ctx = canvas.getContext('2d')
          if (ctx) {
            canvas.width = data.width
            canvas.height = data.height
            ctx.drawImage(tmp, -(data.x ?? 0), -(data.y ?? 0))
          }
        } catch { /* noop */ }
      } else if (data.width && data.height) {
        drawRgb(canvas, data.width, data.height, rgb)
      }
    } catch { /* noop */ }
  }
}

// ---- Estado / acciones ------------------------------------------------------

let pollTimer: ReturnType<typeof setInterval> | null = null

async function loadState(): Promise<void> {
  try {
    const res = await fetch(`${base()}/state`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json() as DeckState
    state.value = data
    if (data.modelId) selectedModel.value = data.modelId
    error.value = ''
    await refreshCaptures()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

async function postAction(path: string, body?: unknown): Promise<void> {
  try {
    const res = await fetch(`${base()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try { msg = String((await res.json())?.error ?? msg) } catch { /* noop */ }
      throw new Error(msg)
    }
    error.value = ''
    // Recargar capturas desde cero tras (re)conectar: firmas nuevas.
    drawnKeySigs.clear()
    drawnSegSigs.clear()
    await loadState()
  } catch (e) {
    error.value = `${t('bd.virtualDeckError')}: ${e instanceof Error ? e.message : String(e)}`
  }
}

const connectDeck = () => postAction('/connect', { modelId: selectedModel.value })
const disconnectDeck = () => postAction('/disconnect')

function onModelChange(model: string) {
  selectedModel.value = model
  if (state.value?.connected) void postAction('/connect', { modelId: model })
}

async function inject(event: Record<string, unknown>): Promise<void> {
  try {
    const res = await fetch(`${base()}/inject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event }),
    })
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try { msg = String((await res.json())?.error ?? msg) } catch { /* noop */ }
      throw new Error(msg)
    }
    error.value = ''
    await loadState()
  } catch (e) {
    error.value = `${t('bd.virtualDeckError')}: ${e instanceof Error ? e.message : String(e)}`
  }
}

// ---- Teclas -----------------------------------------------------------------

const keysDown = new Set<number>()
function onKeyDown(idx: number, _e: PointerEvent) {
  keysDown.add(idx)
  void inject({ type: 'buttonDown', index: idx })
}
function onKeyUp(idx: number, _e: PointerEvent) {
  if (!keysDown.has(idx)) return
  keysDown.delete(idx)
  void inject({ type: 'buttonUp', index: idx })
}

// ---- Diales (rueda → ticks) --------------------------------------------------
// Convención: rueda ARRIBA (deltaY<0) = horario (+1); ABAJO = antihorario
// (-1). Se acumulan 100 unidades de deltaY por tick (una muesca típica),
// para que trackpads de alta resolución no disparen cientos de ticks.

const wheelAcc = new Map<number, number>()
function onDialWheel(idx: number, e: WheelEvent) {
  let acc = (wheelAcc.get(idx) ?? 0) + e.deltaY
  while (acc <= -100) {
    void inject({ type: 'rotate', encoderIndex: idx, amount: 1 })
    acc += 100
  }
  while (acc >= 100) {
    void inject({ type: 'rotate', encoderIndex: idx, amount: -1 })
    acc -= 100
  }
  wheelAcc.set(idx, acc)
}

// ---- Tira táctil -------------------------------------------------------------
// pointerdown fija inicio; a los 500 ms se emite lcdLongPress si sigue
// pulsado; al soltar: arrastre >40px de ventana = lcdSwipe, si no hubo
// long = lcdShortPress en la posición de soltado. Posiciones siempre en
// píxeles de la ventana (800×100 / 1200×100 según modelo).

interface StripGesture { seg: number; startX: number; startY: number; longFired: boolean; timer: ReturnType<typeof setTimeout> | null }
const stripGestures = new Map<number, StripGesture>()
const LONG_PRESS_MS = 500

function windowPos(seg: number, e: PointerEvent): { x: number; y: number } {
  const strip = state.value?.strip
  const segW = strip?.segmentWidth ?? 200
  const winH = strip?.windowHeight ?? 100
  const el = e.currentTarget as HTMLElement | null
  let lx = seg * segW
  let ly = winH / 2
  try {
    const rect = el?.getBoundingClientRect?.()
    if (rect && rect.width > 0 && rect.height > 0) {
      lx = seg * segW + ((e.clientX - rect.left) / rect.width) * segW
      ly = ((e.clientY - rect.top) / rect.height) * winH
    }
  } catch { /* jsdom: rect a cero, se usa el inicio del segmento */ }
  return { x: Math.round(Math.max(0, lx)), y: Math.round(Math.max(0, Math.min(winH, ly))) }
}

function onStripDown(seg: number, e: PointerEvent) {
  const pos = windowPos(seg, e)
  const g: StripGesture = { seg, startX: pos.x, startY: pos.y, longFired: false, timer: null }
  stripGestures.set(seg, g)
  g.timer = setTimeout(() => {
    const cur = stripGestures.get(seg)
    if (!cur || cur !== g) return
    cur.longFired = true
    void inject({ type: 'lcdLongPress', x: cur.startX, y: cur.startY })
  }, LONG_PRESS_MS)
}

function onStripMove(_seg: number, _e: PointerEvent) {
  // El gesto se resuelve al soltar (inicio→fin): sin emisión intermedia.
}

function endStripGesture(seg: number, e: PointerEvent, cancelled: boolean) {
  const g = stripGestures.get(seg)
  if (!g) return
  stripGestures.delete(seg)
  if (g.timer) clearTimeout(g.timer)
  if (cancelled || g.longFired) return
  const pos = windowPos(seg, e)
  if (Math.abs(pos.x - g.startX) > 40) {
    void inject({ type: 'lcdSwipe', from: { x: g.startX, y: g.startY }, to: pos })
  } else {
    void inject({ type: 'lcdShortPress', x: pos.x, y: pos.y })
  }
}
function onStripUp(seg: number, e: PointerEvent) { endStripGesture(seg, e, false) }
function onStripLeave(seg: number, e: PointerEvent) { endStripGesture(seg, e, true) }

onMounted(() => {
  void loadState()
  pollTimer = setInterval(() => { void loadState() }, 1500)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
  for (const g of stripGestures.values()) if (g.timer) clearTimeout(g.timer)
  stripGestures.clear()
  keyCanvases.clear()
  segCanvases.clear()
})
</script>

<style scoped>
.bd-vdeck { margin-top: 16px; border-top: 1px solid color-mix(in srgb, currentColor 15%, transparent); padding-top: 12px; }
.bd-vdeck-id { font-size: 12px; opacity: 0.8; }
.bd-vdeck-controls { display: flex; gap: 8px; align-items: end; margin: 8px 0 12px; flex-wrap: wrap; }
.bd-vdeck-keys { display: grid; gap: 6px; max-width: 560px; }
.bd-vdeck-key { position: relative; padding: 0; border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 8px; overflow: hidden; background: #10131a; cursor: pointer; aspect-ratio: 1; }
.bd-vdeck-keyimg { width: 100%; height: 100%; display: block; }
.bd-vdeck-keyidx { position: absolute; left: 4px; bottom: 2px; font-size: 10px; color: #fff; opacity: 0.75; text-shadow: 0 1px 2px #000; }
.bd-vdeck-strip { display: flex; gap: 2px; margin-top: 10px; max-width: 800px; }
.bd-vdeck-seg { flex: 1; border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 6px; overflow: hidden; background: #10131a; cursor: pointer; }
.bd-vdeck-segimg { width: 100%; height: auto; display: block; }
.bd-vdeck-dials { display: flex; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
.bd-vdeck-dial { display: flex; flex-direction: column; gap: 6px; align-items: stretch; }
.bd-vdeck-dialpush { width: 64px; height: 64px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 35%, transparent); background: color-mix(in srgb, currentColor 10%, transparent); cursor: pointer; }
.bd-vdeck-dialbtns { display: flex; gap: 4px; }
.bd-vdeck-step { padding: 2px 6px; font-size: 12px; }
.bd-vdeck-log { margin-top: 14px; }
.bd-vdeck-events { margin: 4px 0 0; padding-left: 18px; font-size: 12px; max-height: 180px; overflow: auto; }
</style>
