<template>
  <dialog ref="dialog" class="bd-dlg bd-device-dlg" :aria-label="t('bd.deviceSettings')" data-cy="bd-device-dialog" @close="onClosed">
    <div class="bd-device-head">
      <div class="bd-device-id">
        <span class="bd-device-ico" :class="`is-${dev?.kind ?? 'deck'}`" aria-hidden="true">
          <svg v-if="dev?.kind === 'keypad'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8"/></svg>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M10 14h.01M14 14h.01M18 14h.01"/></svg>
        </span>
        <div class="bd-device-id__txt">
          <b data-cy="bd-device-dialog-title">{{ dev?.name ?? t('bd.deviceSettings') }}</b>
          <p>{{ t('bd.deviceSettingsSub') }}</p>
        </div>
      </div>
      <button class="bd-ibtn" :aria-label="t('keypad.cancel')" data-cy="bd-device-close" @click="close()">✕</button>
    </div>

    <!-- ===== Stream Deck: todo lo funcional de la antigua tarjeta ===== -->
    <template v-if="dev?.kind === 'deck'">
      <div class="bd-device-meta">
        <span class="bd-kp-tag" data-cy="bd-device-deck-tag">{{ deckSub }}</span>
        <span class="bd-kp-tag" :class="deckConnected ? 'bd-kp-tag--ok' : ''">
          {{ deckConnected ? t('bd.deviceConnected') : t('bd.deviceDisconnected') }}
        </span>
      </div>

      <div class="bd-srow" data-setting="device-test">
        <div><b>{{ t('bd.streamdeckDevice') }}</b><p>{{ deckSub }}</p></div>
        <div class="bd-ctl">
          <button class="bd-btn" :disabled="!deckConnected" data-cy="bd-device-test" @click="testDevice">
            {{ t('bd.testStreamdeck') }}
          </button>
        </div>
      </div>

      <div class="bd-srow" data-setting="hwbrightness">
        <div><b>{{ t('bd.hwBrightness') }}</b><p>{{ t('bd.hwBrightnessHint') }}</p></div>
        <div class="bd-ctl">
          <div class="bd-rg">
            <input type="range" class="bd-inp" min="0" max="100" step="1" :value="hwBrightness" :disabled="!deckConnected || hwDisplayLoading" :aria-label="t('bd.hwBrightness')" data-cy="bd-device-brightness" @input="onHwBrightnessInput(+($event.target as HTMLInputElement).value)" />
            <output>{{ hwBrightness }}%</output>
          </div>
          <p v-if="!deckConnected" class="bd-hint">{{ t('bd.noHwSelected') }}</p>
        </div>
      </div>

      <div class="bd-hw-grid">
        <div class="bd-srow" data-setting="dim">
          <div><b>{{ t('bd.dimAfterMin') }}</b><p>{{ t('bd.dimAfterMinHint') }}</p></div>
          <div class="bd-ctl">
            <div class="bd-rg">
              <input type="number" class="bd-inp" min="0" max="1440" step="1" :value="hwDimMin" :disabled="!deckConnected || hwDisplayLoading" :aria-label="t('bd.dimAfterMin')" data-cy="bd-device-dim-min" @change="onHwDimMinChange(+($event.target as HTMLInputElement).value)" />
              <output>{{ t('bd.minutesUnit') }}</output>
            </div>
          </div>
        </div>

        <div class="bd-srow" data-setting="idle">
          <div><b>{{ t('bd.idleAction') }}</b><p>{{ t('bd.idleActionHint') }}</p></div>
          <div class="bd-ctl">
            <select class="bd-inp" :value="hwIdleAction" :disabled="!deckConnected || hwDisplayLoading" :aria-label="t('bd.idleAction')" data-cy="bd-device-idle-action" @change="onHwIdleActionChange(($event.target as HTMLSelectElement).value)">
              <option value="off">{{ t('bd.idleOff') }}</option>
              <option value="dim">{{ t('bd.idleDim') }}</option>
              <option value="clock">{{ t('bd.idleClock') }}</option>
            </select>
          </div>
        </div>

        <div class="bd-srow" data-setting="idlemin">
          <div><b>{{ t('bd.idleMinutes') }}</b><p>{{ t('bd.idleMinutesHint') }}</p></div>
          <div class="bd-ctl">
            <div class="bd-rg">
              <input type="number" class="bd-inp" min="0" max="1440" step="1" :value="hwIdleMin" :disabled="!deckConnected || hwDisplayLoading" :aria-label="t('bd.idleMinutes')" data-cy="bd-device-idle-min" @change="onHwIdleMinChange(+($event.target as HTMLInputElement).value)" />
              <output>{{ t('bd.minutesUnit') }}</output>
            </div>
          </div>
        </div>
      </div>

      <div class="bd-srow" data-setting="longpress">
        <div><b>{{ t('bd.longPressTime') }}</b><p>{{ t('bd.longPressTimeHint') }}</p></div>
        <div class="bd-ctl">
          <div class="bd-rg">
            <input type="range" class="bd-inp" min="200" max="1200" step="50" :value="bdLongPressMs" :aria-label="t('bd.longPressTime')" data-cy="bd-device-longpress" @input="bdSetLongPressMs(+($event.target as HTMLInputElement).value)" />
            <output>{{ bdLongPressMs }} ms</output>
          </div>
        </div>
      </div>

      <div class="bd-srow" data-setting="haptic">
        <div><b>{{ t('bd.haptic') }}</b><p>{{ t('bd.hapticHint') }}</p></div>
        <div class="bd-ctl"><label class="bd-sw"><input type="checkbox" :checked="bdHaptic" :aria-label="t('bd.haptic')" data-cy="bd-device-haptic" @change="bdSetHaptic(($event.target as HTMLInputElement).checked)" /><span></span></label></div>
      </div>

      <div class="bd-srow" data-setting="sound">
        <div><b>{{ t('bd.clickSound') }}</b><p>{{ t('bd.clickSoundHint') }}</p></div>
        <div class="bd-ctl"><label class="bd-sw"><input type="checkbox" :checked="bdClickSound" :aria-label="t('bd.clickSound')" data-cy="bd-device-click" @change="bdSetClickSound(($event.target as HTMLInputElement).checked)" /><span></span></label></div>
      </div>
    </template>

    <!-- ===== Keypad vinculado: captura + swallow + monitor + acceso al wizard (única vía de edición del layout) ===== -->
    <template v-else-if="dev?.kind === 'keypad'">
      <div class="bd-device-meta">
        <span class="bd-kp-tag bd-kp-tag--ok" data-cy="bd-device-keypad-tag">{{ kpSize }} · {{ t('keypad.mappedCount', { n: mappedN, total: kpTotal }) }}</span>
        <span class="bd-kp-tag">{{ t('bd.deviceLinked') }}</span>
        <span
          class="bd-kp-tag"
          :class="kpConnected ? 'bd-kp-tag--ok' : ''"
          data-cy="bd-device-keypad-presence"
        >
          {{ kpConnected ? t('bd.deviceConnected') : t('bd.deviceDisconnected') }}
        </span>
      </div>

      <p v-if="liveText" class="bd-kp-live" data-cy="keypad-live" aria-live="polite">{{ liveText }}</p>

      <div class="bd-srow" :data-setting="`keypad-capture-${dev.id}`">
        <div>
          <b>{{ t('keypad.captureMode') }}</b>
          <p>{{ t('keypad.captureHint') }}</p>
        </div>
        <div class="bd-ctl">
          <select
            class="bd-inp"
            :value="kp?.capture_mode ?? 'exclusive'"
            :aria-label="t('keypad.captureMode')"
            data-cy="bd-device-capture"
            @change="setCapture(($event.target as HTMLSelectElement).value as CaptureMode)"
          >
            <option value="exclusive">{{ t('keypad.capExclusive') }}</option>
            <option value="shared">{{ t('keypad.capShared') }}</option>
            <option value="hotkey">{{ t('keypad.capHotkey') }}</option>
          </select>
        </div>
      </div>
      <p class="bd-hint">{{ captureExplain(kp?.capture_mode) }}</p>

      <div class="bd-srow">
        <div>
          <b>{{ t('keypad.swallow') }}</b>
          <p>{{ t('keypad.swallowHint') }}</p>
        </div>
        <div class="bd-ctl">
          <label class="bd-sw">
            <input
              type="checkbox"
              :checked="(kp?.swallow ?? true) !== false"
              data-cy="bd-device-swallow"
              :aria-label="t('keypad.swallow')"
              @change="setSwallow(($event.target as HTMLInputElement).checked)"
            /><span></span>
          </label>
        </div>
      </div>

      <div class="bd-srow" data-setting="keypad-map">
        <div><b>{{ t('keypad.openWizard') }}</b><p>{{ t('keypad.liveHint') }}</p></div>
        <div class="bd-ctl">
          <button class="bd-btn bd-pri" data-cy="bd-device-edit-keys" @click="emit('edit-keys', dev.id)">
            {{ t('keypad.editRelearn') }}
          </button>
        </div>
      </div>

      <div class="bd-device-danger">
        <button class="bd-btn" data-cy="bd-device-unlink" @click="unlink()">
          {{ t('keypad.unlink') }}
        </button>
        <button class="bd-btn bd-dng" :data-cy="`bd-device-delete`" :aria-label="t('keypad.delete')" :title="t('keypad.delete')" @click="remove()">
          {{ t('keypad.delete') }}
        </button>
      </div>
    </template>

    <div class="bd-dfoot">
      <span>{{ t('bd.instantSave') }}</span>
      <button class="bd-btn bd-pri" data-cy="bd-device-done" @click="close">{{ t('bd.done') }}</button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  bdLongPressMs, bdClickSound, bdHaptic,
  bdSetLongPressMs, bdSetClickSound, bdSetHaptic,
} from '../../composables/useBunDeckUi'
import {
  DEVICE_DISPLAY_DEFAULTS,
  clampHwBrightness,
  clampIdleMinutes,
  fetchDeviceDisplay,
  saveDeviceDisplay,
  webIdleMinutes,
  type DeviceIdleAction,
} from '../../composables/useDeviceDisplay'
import {
  describeUsage,
  normalizeLayoutMap,
  unlinkKeypad,
  updateKeypad,
  DEFAULT_KEYPAD_COLS,
  DEFAULT_KEYPAD_ROWS,
  type CaptureMode,
  type ReqFn,
} from '../../composables/useKeypads'
import type { LogicalDevice } from '../../composables/useDevices'

const { t } = useI18nStore()

export interface DeckDialogDevice {
  kind: 'deck'
  /** path HID del Stream Deck (clave de los ajustes de pantalla). */
  path: string
  name: string
  model: string | null
  cols: number | null
  rows: number | null
  connected: boolean
}

export interface KeypadDialogDevice {
  kind: 'keypad'
  id: string
  name: string
  cols: number | null
  rows: number | null
  capture_mode?: CaptureMode | null
  swallow?: boolean | null
  layout_map?: Record<string, number> | null
  /** Presence for the Connected badge (helper enumeration + key liveness). */
  connected?: boolean | null
  online?: boolean | null
}

export type DialogDevice = DeckDialogDevice | KeypadDialogDevice

const props = defineProps<{ apiBase: string }>()
const emit = defineEmits<{
  (e: 'notify', message: string, undo?: () => void): void
  (e: 'edit-keys', deviceId: string): void
  (e: 'changed'): void
  (e: 'closed'): void
}>()

const dialog = ref<HTMLDialogElement | null>(null)
const dev = ref<DialogDevice | null>(null)

/* ---------- Stream Deck (pantalla HW por dispositivo) ---------- */
const hwBrightness = ref<number>(DEVICE_DISPLAY_DEFAULTS.brightness)
const hwDimMin = ref<number>(Math.round(DEVICE_DISPLAY_DEFAULTS.dimAfterSec / 60))
const hwIdleMin = ref<number>(DEVICE_DISPLAY_DEFAULTS.idleMinutes)
const hwIdleAction = ref<DeviceIdleAction>(DEVICE_DISPLAY_DEFAULTS.idleAction)
const hwDisplayLoading = ref(false)
let hwSaveTimer: ReturnType<typeof setTimeout> | null = null

const deckConnected = computed(() => (dev.value?.kind === 'deck' ? dev.value.connected : false))
const deckSub = computed(() => {
  if (dev.value?.kind !== 'deck') return ''
  const model = (dev.value.model ?? '').trim() || 'Stream Deck'
  const c = dev.value.cols
  const r = dev.value.rows
  return c && r ? t('bd.deviceDeckSize', { model, cols: c, rows: r }) : model
})

const req: ReqFn = async (path, init) => {
  const res = await fetch(`${props.apiBase}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json().catch(() => ({}))
}

const loadHwDisplay = async () => {
  if (dev.value?.kind !== 'deck' || !dev.value.path) return
  hwDisplayLoading.value = true
  try {
    const s = await fetchDeviceDisplay(props.apiBase, dev.value.path)
    hwBrightness.value = s.brightness
    hwDimMin.value = Math.round(s.dimAfterSec / 60)
    hwIdleMin.value = s.idleMinutes
    hwIdleAction.value = s.idleAction
    webIdleMinutes.value = s.idleMinutes
  } catch {
    /* sin daemon o sin ajustes: se mantienen los defaults */
  } finally {
    hwDisplayLoading.value = false
  }
}
const pushHwDisplay = async (patch: Record<string, unknown>) => {
  if (dev.value?.kind !== 'deck' || !dev.value.path || hwDisplayLoading.value) return
  try {
    const s = await saveDeviceDisplay(props.apiBase, dev.value.path, patch as any)
    hwBrightness.value = s.brightness
    hwDimMin.value = Math.round(s.dimAfterSec / 60)
    hwIdleMin.value = s.idleMinutes
    hwIdleAction.value = s.idleAction
    webIdleMinutes.value = s.idleMinutes
  } catch (e) {
    emit('notify', String((e as Error)?.message ?? e))
    void loadHwDisplay()
  }
}
const scheduleHwSave = (patch: Record<string, unknown>) => {
  if (hwSaveTimer) clearTimeout(hwSaveTimer)
  hwSaveTimer = setTimeout(() => {
    hwSaveTimer = null
    void pushHwDisplay(patch)
  }, 400)
}
const onHwBrightnessInput = (v: number) => {
  hwBrightness.value = clampHwBrightness(v)
  scheduleHwSave({ brightness: hwBrightness.value })
}
const onHwDimMinChange = (v: number) => {
  hwDimMin.value = clampIdleMinutes(v)
  void pushHwDisplay({ dimAfterSec: hwDimMin.value * 60 })
}
const onHwIdleMinChange = (v: number) => {
  hwIdleMin.value = clampIdleMinutes(v)
  void pushHwDisplay({ idleMinutes: hwIdleMin.value })
}
const onHwIdleActionChange = (v: string) => {
  const a = (['off', 'dim', 'clock'] as DeviceIdleAction[]).includes(v as DeviceIdleAction)
    ? (v as DeviceIdleAction)
    : DEVICE_DISPLAY_DEFAULTS.idleAction
  hwIdleAction.value = a
  void pushHwDisplay({ idleAction: a })
}
const testDevice = async () => {
  try {
    await fetch(`${props.apiBase}/devices/streamdeck/test`, { method: 'POST' })
  } catch { /* noop */ }
}

/* ---------- Keypad vinculado ---------- */
const kp = computed(() => (dev.value?.kind === 'keypad' ? dev.value : null))
/** Presence drives the Connected badge (defaults to connected when unknown). */
const kpConnected = computed(() => {
  const v = kp.value as (KeypadDialogDevice & { online?: unknown }) | null
  if (!v) return false
  if (typeof v.connected === 'boolean') return v.connected
  if (typeof v.online === 'boolean') return v.online
  return true
})
const layoutOf = (d: KeypadDialogDevice | null): Record<string, number> => {
  if (!d) return {}
  try {
    return normalizeLayoutMap(d.layout_map)
  } catch {
    return {}
  }
}
const mappedN = computed(() => Object.keys(layoutOf(kp.value)).length)
const kpTotal = computed(() =>
  Math.max(1, (kp.value?.cols ?? DEFAULT_KEYPAD_COLS) * (kp.value?.rows ?? DEFAULT_KEYPAD_ROWS)),
)
const kpSize = computed(() => `${kp.value?.cols ?? DEFAULT_KEYPAD_COLS}×${kp.value?.rows ?? DEFAULT_KEYPAD_ROWS}`)

const captureExplain = (mode: unknown): string => {
  if (mode === 'shared') return t('keypad.capSharedInfo')
  if (mode === 'hotkey') return t('keypad.capHotkeyInfo')
  return t('keypad.capExclusiveInfo')
}

const setCapture = async (mode: CaptureMode): Promise<void> => {
  if (dev.value?.kind !== 'keypad') return
  const id = dev.value.id
  try {
    await updateKeypad(req, id, { capture_mode: mode })
    dev.value = { ...dev.value, capture_mode: mode }
    emit('changed')
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

const setSwallow = async (on: boolean): Promise<void> => {
  if (dev.value?.kind !== 'keypad') return
  const id = dev.value.id
  try {
    await updateKeypad(req, id, { swallow: on })
    dev.value = { ...dev.value, swallow: on }
    emit('changed')
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

const unlink = async (): Promise<void> => {
  if (dev.value?.kind !== 'keypad') return
  try {
    await unlinkKeypad(req, dev.value.id)
    emit('notify', t('keypad.unlinked', { name: dev.value.name }))
    emit('changed')
    close()
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

const remove = async (): Promise<void> => {
  if (dev.value?.kind !== 'keypad') return
  try {
    const res = await fetch(`${props.apiBase}/devices/${encodeURIComponent(dev.value.id)}`, {
      method: 'DELETE',
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    emit('notify', t('keypad.deleted', { name: (dev.value as KeypadDialogDevice).name }))
    emit('changed')
    close()
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

/* ---------- Monitor en vivo (WS input.key) ---------- */
const lastKey = ref<{ dev: string; usage: number } | null>(null)
const liveText = computed(() => {
  if (dev.value?.kind !== 'keypad' || !lastKey.value) return ''
  if (lastKey.value.dev !== dev.value.id) return ''
  return t('keypad.liveKey', { code: describeUsage(lastKey.value.usage).code })
})
const onInputKey = (ev: Event) => {
  const p = (ev as CustomEvent).detail ?? {}
  const u = Number(p.usage ?? p.code)
  if (!Number.isFinite(u)) return
  lastKey.value = { dev: String(p.dev ?? ''), usage: u }
}

/* ---------- Apertura ---------- */
const show = (d: DialogDevice | LogicalDevice): void => {
  // Acepta la fila lógica tal cual (kind deck/keypad, con `hw_path`) o el
  // descriptor ya normalizado de la lista unificada (deck con `path`,
  // keypad con `layout_map` directo): el diálogo solo necesita
  // identificadores + geometría.
  const a = d as any
  if (a && (a.kind === 'deck' || a.kind === 'keypad') && !('hw_path' in a)) {
    dev.value = d as DialogDevice
  } else if ((d as LogicalDevice).kind === 'deck' || (d as LogicalDevice).kind === 'keypad') {
    const l = d as LogicalDevice
    if (l.kind === 'deck') {
      dev.value = {
        kind: 'deck',
        path: String((l as any).hw_path ?? l.id ?? ''),
        name: l.name,
        model: l.model,
        cols: l.cols,
        rows: l.rows,
        connected: l.online ?? true,
      }
    } else {
      const hw = l as LogicalDevice & { layout_map?: unknown; data?: unknown }
      let lm: Record<string, number> | null = null
      try {
        const raw = (hw as any).layout_map
          ?? (typeof (hw as any).data === 'string' ? JSON.parse((hw as any).data)?.layout_map : (hw as any).data?.layout_map)
        lm = normalizeLayoutMap(raw)
      } catch {
        lm = {}
      }
      dev.value = {
        kind: 'keypad',
        id: l.id,
        name: l.name,
        cols: l.cols,
        rows: l.rows,
        capture_mode: (l.capture_mode as CaptureMode | null) ?? 'exclusive',
        swallow: l.swallow,
        layout_map: lm,
        connected: (l as LogicalDevice).online ?? (a as any)?.online ?? (a as any)?.connected ?? null,
        online: (l as LogicalDevice).online ?? (a as any)?.online ?? null,
      }
    }
  } else {
    dev.value = d as DialogDevice
  }
  lastKey.value = null
  if (typeof dialog.value?.showModal === 'function' && !dialog.value.open) {
    try {
      dialog.value.showModal()
    } catch { /* ya abierto */ }
  }
  if (dev.value?.kind === 'deck') void loadHwDisplay()
}

const close = () => {
  try {
    dialog.value?.close()
  } catch { /* ya cerrado */ }
}

const onClosed = () => {
  emit('closed')
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('bundeck:input-key', onInputKey as EventListener)
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('bundeck:input-key', onInputKey as EventListener)
  }
  if (hwSaveTimer) clearTimeout(hwSaveTimer)
})

defineExpose({ show, close })
</script>

<style scoped>
/* DeviceSettingsDialog: mismo sistema que KeypadsPane/KeyLearnWizard
   (card rounded-2xl, hints 11px, títulos 12-14px; primarios blancos). */
.bd-device-dlg {
  min-width: min(520px, 94vw);
  width: min(600px, 94vw);
  height: fit-content;
  max-height: 92vh;
  border-radius: 16px;
}
.bd-device-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 24px;
  border-bottom: 1px solid var(--bd-ln);
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.bd-device-id {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.bd-device-ico {
  width: 32px;
  height: 32px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  flex: none;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.14));
  border: 1px solid color-mix(in srgb, var(--bd-kb-ac, #6366f1) 35%, transparent);
  color: var(--bd-kb-ac, #6366f1);
}
.bd-device-ico svg { width: 16px; height: 16px; }
.bd-device-id__txt { min-width: 0; }
.bd-device-id__txt b { font-size: 14px; font-weight: 600; display: block; }
.bd-device-id__txt p { margin: 2px 0 0; font-size: 11px; opacity: 0.7; }
.bd-device-meta {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px 24px 0;
}
.bd-kp-tag {
  font-size: 10px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  border: 1px solid var(--bd-ln);
  white-space: nowrap;
}
.bd-kp-tag--ok {
  background: var(--bd-kb-ok-soft, rgba(52, 211, 153, 0.12));
  color: var(--bd-kb-ok, #34d399);
  border-color: color-mix(in srgb, var(--bd-kb-ok, #34d399) 30%, transparent);
}
.bd-device-dlg .bd-srow { padding: 14px 24px; }
.bd-device-dlg .bd-srow b { font-size: 12px; font-weight: 600; }
.bd-device-dlg .bd-srow p { font-size: 11px; }
.bd-device-dlg .bd-hw-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 20px; padding: 0 24px; }
.bd-device-dlg .bd-hw-grid .bd-srow { flex-direction: column; align-items: stretch; gap: 8px; padding: 14px 0; }
.bd-device-dlg .bd-hw-grid .bd-srow > div:first-child b { font-size: 11px; font-weight: 600; color: var(--bd-mu); }
.bd-device-dlg .bd-hw-grid .bd-srow > div:first-child p { display: none; }
.bd-device-dlg .bd-hint { padding: 0 24px; }
.bd-device-dlg .bd-kp-live { padding: 8px 24px 0; margin: 0; font-size: 11px; opacity: 0.7; }
.bd-device-dlg input[type='range'].bd-inp { accent-color: var(--bd-kb-ac); }
.bd-device-danger {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding: 4px 24px 16px;
}
.bd-device-danger .bd-btn { font-size: 12px; font-weight: 500; }
@media (max-width: 640px) {
  .bd-device-dlg .bd-hw-grid { grid-template-columns: 1fr; }
}
</style>
