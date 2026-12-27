<template>
  <dialog ref="dialog" class="bd-dlg bd-keylearn" :aria-label="t('keypad.wizardTitle')" data-cy="keypad-wizard" @close="onClosed">
    <!-- Header + 2-step stepper -->
    <div class="bd-keylearn-head">
      <div class="bd-keylearn-id">
        <span class="bd-keylearn-ico" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8"/></svg>
        </span>
        <div class="bd-keylearn-id__txt">
          <b>{{ t('keypad.wizardTitle') }}</b>
          <p>{{ t('keypad.wizardSub', { name: activeDeviceName || setupName || '…' }) }}</p>
        </div>
      </div>
      <button class="bd-ibtn" :aria-label="t('keypad.cancel')" data-cy="keypad-wizard-x" @click="close(false)">✕</button>
    </div>
    <ol class="bd-keylearn-steps" :aria-label="t('keypad.wizardTitle')">
      <li :class="pillClass(1)" data-cy="keypad-wizard-step-1"><span>1</span>{{ t('keypad.stepDetect') }}</li>
      <li :class="pillClass(2)" data-cy="keypad-wizard-step-2"><span>2</span>{{ t('keypad.stepLayoutRecord') }}</li>
    </ol>

    <!-- STEP 1: detect by pressing any key + name -->
    <div v-if="step === 1" class="bd-keylearn-detect">
      <h3>{{ t('keypad.detectTitle') }}</h3>
      <p class="bd-hint bd-keylearn-detect__sub">{{ t('keypad.detectText') }}</p>
      <div
        class="bd-keylearn-radar"
        :class="{ 'is-hit': !!detectKb }"
        data-cy="keypad-wizard-detect"
        role="status"
        aria-live="polite"
      >
        <span class="bd-keylearn-radar__ico" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0"/><path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>
        </span>
        <template v-if="!detectKb">
          <b>{{ t('keypad.listening') }}</b>
          <p>{{ t('keypad.listeningHint') }}</p>
        </template>
        <template v-else>
          <b>{{ t('keypad.detectedAs', { name: detectKb.name }) }}</b>
          <p>{{ lastDetectCode ? t('keypad.receivedKey', { code: lastDetectCode }) : '' }}</p>
        </template>
      </div>
      <p v-if="detectError" class="bd-keylearn-notice" role="alert">{{ detectError }}</p>
      <div class="bd-keylearn-name1">
        <label class="bd-lb" for="bd-keylearn-name-1">{{ t('keypad.friendlyName') }}</label>
        <input
          id="bd-keylearn-name-1"
          v-model="setupName"
          type="text"
          class="bd-inp"
          :placeholder="t('keypad.namePh')"
          data-cy="keypad-wizard-name"
        />
      </div>
      <p class="bd-hint">{{ t('keypad.manualPick') }}</p>
      <div v-if="kbGroups.length" class="bd-keylearn-manual">
        <button
          v-for="g in kbGroups"
          :key="g.key"
          type="button"
          class="bd-btn bd-keylearn-manual__btn"
          :data-cy="`keypad-wizard-manual-${g.rep.id}`"
          @click="selectDetected(g.rep)"
        >
          <span
            class="bd-kp-ico bd-kp-ico--sm"
            :data-cy="`keypad-wizard-manual-ico-${manualIsMouse(g) ? 'mouse' : 'kb'}-${g.rep.id}`"
            aria-hidden="true"
          >
            <svg v-if="manualIsMouse(g)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="7" y="2" width="10" height="20" rx="5"/><path d="M12 6v4"/></svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M8 16h8"/></svg>
          </span>
          <span class="bd-keylearn-manual__name">{{ g.rep.name }}</span>
          <span v-if="g.count > 1" class="bd-tag-def">{{ t('keypad.ifacesN', { n: g.count }) }}</span>
          <span class="bd-keylearn-manual__go" aria-hidden="true">→</span>
        </button>
      </div>
      <p v-else class="bd-hint" data-cy="keypad-wizard-nomanual">{{ t('keypad.noKeyboardsManual') }}</p>
      <p v-if="notice" class="bd-keylearn-notice" data-cy="keypad-wizard-notice" role="alert">{{ notice }}</p>
    </div>

    <!-- STEP 2: unified GridStack grid (design) + integrated recording -->
    <div v-else class="bd-keylearn-record">
      <!-- Device bar + name -->
      <div class="bd-keylearn-devbar">
        <p v-if="detectKb || activeDeviceName" class="bd-keylearn-locked" data-cy="keypad-wizard-locked">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
          <span>{{ t('keypad.lockedOn') }}</span>
          <b>{{ detectKb ? detectKb.name : activeDeviceName }}</b>
          <button class="bd-keylearn-change" type="button" data-cy="keypad-wizard-change" @click="backToDetect">
            {{ t('keypad.change') }}
          </button>
        </p>
        <label class="bd-keylearn-devbar__name" for="bd-keylearn-name-2">{{ t('keypad.friendlyName') }}
          <input
            id="bd-keylearn-name-2"
            v-model="setupName"
            type="text"
            class="bd-inp"
            :placeholder="t('keypad.namePh')"
            data-cy="keypad-wizard-name"
          />
        </label>
      </div>

      <!-- Modes: record keys / edit layout -->
      <div class="bd-keylearn-modes" role="group" :aria-label="t('keypad.stepLayoutRecord')">
        <div class="bd-keylearn-modes__toggle">
          <button
            type="button"
            data-cy="keypad-wizard-mode-record"
            :class="['bd-keylearn-mode', { 'is-active': mode === 'record' }]"
            :aria-pressed="mode === 'record'"
            @click="setWizardMode('record')"
          >
            <span class="bd-keylearn-mode__dot" aria-hidden="true"></span>
            {{ t('keypad.modeRecord') }}
          </button>
          <button
            type="button"
            data-cy="keypad-wizard-mode-edit"
            :class="['bd-keylearn-mode', 'is-edit', { 'is-active': mode === 'edit' }]"
            :aria-pressed="mode === 'edit'"
            @click="setWizardMode('edit')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
            {{ t('keypad.modeEdit') }}
          </button>
        </div>

        <!-- Contextual controls: record -->
        <div v-if="mode === 'record'" class="bd-keylearn-top">
          <span class="bd-keylearn-progress" data-cy="keypad-wizard-count">{{ mappedCount }}/{{ widgets.length }}</span>
          <span class="bd-keylearn-wait">{{ auto ? nextWaiting : t('keypad.pressHint') }}</span>
          <label class="bd-keylearn-auto">
            <input type="checkbox" v-model="auto" data-cy="keypad-wizard-auto" />
            {{ t('keypad.autoMode') }}
          </label>
          <button class="bd-btn bd-btn-sm" type="button" data-cy="keypad-wizard-skip" :title="t('keypad.skipCell')" @click="skipWidget">
            {{ t('keypad.skipCell') }}
          </button>
          <button class="bd-btn bd-btn-sm" type="button" data-cy="keypad-wizard-clear" @click="clearBindings">
            {{ t('keypad.clearMap') }}
          </button>
        </div>

        <!-- Contextual controls: edit layout -->
        <div v-else class="bd-keylearn-top bd-keylearn-top--edit">
          <div class="bd-keylearn-presets" role="group" :aria-label="t('keypad.layoutLabel')">
            <button
              v-for="p in LAYOUT_PRESETS"
              :key="`${p.cols}x${p.rows}`"
              type="button"
              class="bd-keylearn-preset"
              :class="{ 'is-active': setupCols === p.cols && setupRows === p.rows }"
              :data-cy="`keypad-wizard-preset-${p.cols}x${p.rows}`"
              @click="applyPreset(p.cols, p.rows)"
            >
              <b>{{ p.cols }}×{{ p.rows }}</b>
              <span>{{ t('keypad.presetCells', { n: p.cols * p.rows }) }}{{ p.cols === 4 && p.rows === 5 ? ` · ${t('keypad.presetStandard')}` : '' }}</span>
            </button>
          </div>
          <label class="bd-keylearn-cols">{{ t('keypad.colsLabel') }}
            <input
              v-model.number="colsInput"
              type="number"
              min="2"
              max="12"
              class="bd-inp"
              data-cy="keypad-wizard-cols"
              @change="setColsInput(colsInput)"
            />
          </label>
          <button class="bd-btn bd-btn-sm" type="button" data-cy="keypad-wizard-add-key" @click="addWidget">
            + {{ t('keypad.addKey') }}
          </button>
        </div>
      </div>

      <!-- Instruction banner -->
      <p v-if="mode === 'record'" class="bd-keylearn-banner" data-cy="keypad-wizard-banner">
        <span>{{ auto ? nextWaiting : t('keypad.pressHint') }}</span>
        <span class="bd-keylearn-banner__alt">{{ t('keypad.editSwitchHint') }}</span>
      </p>
      <p v-else class="bd-keylearn-banner is-edit" data-cy="keypad-wizard-banner">
        <span>{{ t('keypad.editHint') }}</span>
      </p>

      <p v-if="lastSeen !== null" class="bd-hint" data-cy="keypad-wizard-last" aria-live="polite">
        {{ t('keypad.lastSeen', { code: describeUsage(lastSeen).code }) }}
        <span v-if="!describeUsage(lastSeen).known">· {{ t('keypad.unknownUsage') }}</span>
      </p>

      <p v-if="notice" class="bd-keylearn-notice" data-cy="keypad-wizard-notice" role="alert">{{ notice }}</p>

      <div class="bd-keylearn-gridwrap">
        <div
          ref="gsContainer"
          class="grid-stack bd-keylearn-grid"
          data-cy="keypad-wizard-grid"
          role="grid"
          :aria-label="t('keypad.wizardTitle')"
        >
          <div
            v-for="w in widgets"
            :key="w.id"
            class="grid-stack-item"
            :gs-id="w.id"
            :gs-x="w.x" :gs-y="w.y" :gs-w="w.w" :gs-h="w.h"
          >
            <div
              class="grid-stack-item-content bd-keylearn-cell"
              :class="{
                'is-mapped': w.usage !== null,
                'is-selected': selectedId === w.id && mode === 'record',
                'is-next': auto && mode === 'record' && nextFreeId === w.id,
                'is-flash': flashId === w.id,
                'is-skipped': skipped.has(w.id),
                'is-edit': mode === 'edit',
              }"
              role="gridcell"
              tabindex="0"
              :data-cy="`keypad-wizard-cell-${displayIndex(w.id)}`"
              :aria-label="cellLabel(w)"
              :aria-pressed="selectedId === w.id"
              @click="pickWidget(w.id)"
              @keydown.enter="pickWidget(w.id)"
            >
              <button
                v-if="mode === 'edit'"
                class="bd-keylearn-cell__x"
                type="button"
                :data-cy="`keypad-wizard-cell-remove-${w.id}`"
                :aria-label="t('keypad.removeKey')"
                :title="t('keypad.removeKey')"
                @click.stop="removeWidget(w.id)"
              >✕</button>
              <span class="bd-keylearn-pos">{{ displayIndex(w.id) + 1 }}</span>
              <span v-if="w.usage !== null" class="bd-keylearn-code">
                {{ describeUsage(w.usage).name ?? describeUsage(w.usage).code }}
              </span>
              <span v-else-if="skipped.has(w.id)" class="bd-keylearn-empty">{{ t('keypad.skipCell') }}</span>
              <span v-else-if="mode === 'record' && selectedId === w.id" class="bd-keylearn-empty">{{ t('keypad.pressToLink') }}</span>
              <span v-else-if="mode === 'edit'" class="bd-keylearn-empty">{{ t('keypad.gridResizeHintShort') }}</span>
              <span v-else class="bd-keylearn-empty">{{ t('keypad.cellEmpty') }}</span>
              <span v-if="(w.w > 1 || w.h > 1) && mode === 'edit'" class="bd-keylearn-size">{{ w.w }}×{{ w.h }}</span>
            </div>
          </div>
        </div>
      </div>

      <p class="bd-keylearn-tip">
        <span>{{ t('keypad.liveHint') }}</span>
        <span
          class="bd-keylearn-timer"
          :class="{ 'bd-keylearn-timer--low': secondsLeft <= 10 }"
          data-cy="keypad-wizard-timer"
          role="timer"
          :aria-label="t('keypad.timeLeft', { s: secondsLeft })"
        >{{ secondsLeft }}s</span>
      </p>

      <div v-if="mode === 'record'" class="bd-keylearn-actions">
        <button class="bd-btn" data-cy="keypad-wizard-template" @click="fillTemplate">
          {{ t('keypad.fillTemplate') }}
        </button>
      </div>
    </div>

    <div class="bd-dfoot">
      <button
        v-if="step > 1"
        class="bd-btn"
        type="button"
        data-cy="keypad-wizard-back"
        @click="goBack"
      >{{ t('keypad.wizardBack') }}</button>
      <span v-else />
      <span v-if="adopting" class="bd-hint">{{ t('keypad.saving') }}</span>
      <span v-else-if="step === 2 && saving" class="bd-hint">{{ t('keypad.saving') }}</span>
      <button class="bd-btn" data-cy="keypad-wizard-cancel" @click="close(false)">{{ t('keypad.cancel') }}</button>
      <button
        v-if="step === 1"
        class="bd-btn bd-pri"
        type="button"
        data-cy="keypad-wizard-next"
        :disabled="adopting || !canContinue"
        @click="enterStep2"
      >{{ t('keypad.wizardNext') }}</button>
      <button
        v-if="step === 2"
        class="bd-btn bd-pri"
        data-cy="keypad-wizard-save"
        :disabled="saving"
        @click="close(true)"
      >{{ t('keypad.saveKeypad') }}</button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onUnmounted } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  applyBinding,
  clampLayout,
  createKeypadForKeyboard,
  describeUsage,
  defaultLayoutMap17,
  findKeypadIdForKeyboard,
  groupKeyboards,
  hasKbIdentity,
  isMouseDevice,
  modelForSize,
  normalizeLayoutMap,
  parseUsage,
  usageForPosition,
  usageKey,
  startDetectSession,
  stopDetectSession,
  LEARN_TIMEOUT_MS,
  LAYOUT_PRESETS,
  startLearnSession,
  stopLearnSession,
  updateKeypad,
  widgetsBoundingBox,
  type InputKeyboard,
  type KeyboardGroup,
  type KeypadWidget,
  type ReqFn,
} from '../../composables/useKeypads'
import 'gridstack/dist/gridstack.min.css'

const { t } = useI18nStore()

interface Props {
  apiBase: string
  deviceId: string
  deviceName: string
  cols: number
  rows: number
  initialMap: Record<string, number>
  /** Preselected usage (unassigned key -> assign now toast). */
  preselectUsage: number | null
  /** Detected keyboards (step 1: manual list + key attribution). */
  keyboards?: InputKeyboard[]
}

const props = withDefaults(defineProps<Props>(), { preselectUsage: null, keyboards: () => [] })
const emit = defineEmits<{
  (e: 'saved', map: Record<string, number>, deviceId: string): void
  (e: 'adopted', device: { id: string; name: string }): void
  (e: 'error', message: string): void
  (e: 'closed'): void
}>()

const dialog = ref<HTMLDialogElement | null>(null)
/** 2-screen wizard (GridStack mockup): 1 = detect + choose hardware
 *  (+name), 2 = GridStack grid + integrated recording (record/edit modes). */
const step = ref<1 | 2>(1)
/** Screen-2 mode: 'record' (click-assign + mini-learn) or 'edit'
 *  (drag/resize/add/remove with free GridStack). */
const mode = ref<'record' | 'edit'>('record')

/* ---- detected keyboards grouped by physical device (same rule as
   the unified list: MI_00/MI_01 = one button; per-key attribution uses
   the flat list, so input.key arrives from any interface in the group) ---- */
const kbGroups = computed<KeyboardGroup[]>(() => groupKeyboards(props.keyboards ?? []))

/** Manual-list icon (step 1): mouse or keyboard (same heuristic). */
const manualIsMouse = (g: KeyboardGroup): boolean =>
  isMouseDevice({
    name: g.rep?.name,
    parentName: g.rep?.parentName,
    mi: g.rep?.mi,
    hasMouseSibling: g.rep?.hasMouseSibling,
  })

/* ---- step 1: detection ---- */
const detectKb = ref<InputKeyboard | null>(null)
const lastDetectCode = ref<string | null>(null)
const detectError = ref('')
const detectSessionId = ref<string | null>(null)

/* ---- step 2: name + GridStack grid + recording ---- */
const setupName = ref('')
const setupCols = ref(4)
const setupRows = ref(5)
const colsInput = ref(4)
const adopting = ref(false)
/** Target logical row (adopted in step 2 or the one being re-recorded). */
const activeDeviceId = ref('')
const activeDeviceName = ref('')

/* ---- grid widgets (one physical key = one widget; the anchor
   `y*cols+x` is the position persisted in `layout_map`) ---- */
let widCounter = 0
const widgets = ref<KeypadWidget[]>([])
const skipped = ref<Set<string>>(new Set())
const selectedId = ref<string | null>(null)
/** Explicit user click on a cell (record mode): that cell stays
 *  pinned as the next-bind target even if already mapped (re-record).
 *  Without this, auto-next ignored clicks on mapped cells (currentFree
 *  null -> target = next free) and the key could not be re-recorded. Consumed
 *  with the next bind and cleared when advancing in auto. */
const manualPick = ref(false)
const auto = ref(true)
const lastSeen = ref<number | null>(null)
const pendingUsage = ref<number | null>(null)
const notice = ref('')
const flashId = ref<string | null>(null)
const saving = ref(false)
const secondsLeft = ref(Math.round(LEARN_TIMEOUT_MS / 1000))
const sessionId = ref<string | null>(null)
const gsContainer = ref<HTMLElement | null>(null)

let gs: any = null
let timer: ReturnType<typeof setInterval> | null = null
let flashTimer: ReturnType<typeof setTimeout> | null = null
let detectAdvanceTimer: ReturnType<typeof setTimeout> | null = null
let boxTimer: ReturnType<typeof setTimeout> | null = null
let resolveShow: ((v: { map: Record<string, number>; deviceId: string } | null) => void) | null = null
let wsOn = false

/** Sorted widgets (row, column): recording order and numbering. */
const sortedWidgets = computed(() =>
  [...widgets.value].sort((a, b) => a.y - b.y || a.x - b.x),
)
const displayIndex = (id: string): number =>
  sortedWidgets.value.findIndex((w) => w.id === id)
const widgetById = (id: string | null): KeypadWidget | null =>
  (id !== null && widgets.value.find((w) => w.id === id)) || null
const widgetByUsage = (usage: number): KeypadWidget | null =>
  widgets.value.find((w) => w.usage === usage) || null
const anchorOf = (w: KeypadWidget): number => w.y * setupCols.value + w.x

/** Derived map widgets -> `layout_map` (`0x..` keys, wizard format). */
const deriveMap = (): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const w of sortedWidgets.value) {
    if (w.usage === null || !Number.isInteger(w.usage)) continue
    const k = usageKey(w.usage)
    if (k in out) continue
    out[k] = anchorOf(w)
  }
  return out
}

/** Dumps a map onto the widgets (by anchor; first widget wins). */
const writeMapToWidgets = (map: Record<string, number>): void => {
  for (const w of widgets.value) w.usage = null
  for (const [k, pos] of Object.entries(map)) {
    const u = parseUsage(k)
    if (u === null || !Number.isInteger(pos) || (pos as number) < 0) continue
    const w = sortedWidgets.value.find((x) => anchorOf(x) === pos && x.usage === null)
    if (w) w.usage = u
  }
}

const mappedCount = computed(() => widgets.value.filter((w) => w.usage !== null).length)
/** First free widget (unmapped and not skipped); null if the grid is full. */
const nextFreeId = computed(() => {
  const used = new Set(deriveMap() ? Object.values(deriveMap()) : [])
  for (const w of sortedWidgets.value) {
    if (used.has(anchorOf(w))) continue
    if (skipped.value.has(w.id)) continue
    return w.id
  }
  return null
})
const canContinue = computed(() => setupName.value.trim().length > 0 && (!!detectKb.value || !!activeDeviceId.value))
const nextWaiting = computed(() => {
  const n = nextFreeId.value
  if (n === null) return t('keypad.allMapped')
  return t('keypad.waitingCell', { n: displayIndex(n) + 1 })
})

const cellLabel = (w: KeypadWidget): string => {
  const pos = displayIndex(w.id) + 1
  return w.usage === null
    ? t('keypad.cellLabel', { pos })
    : t('keypad.cellLabelMapped', { pos, code: describeUsage(w.usage).code })
}

const pillClass = (n: number): string =>
  n === step.value ? 'is-active' : n < step.value ? 'is-done' : ''

const req: ReqFn = async (path, init) => {
  const res = await fetch(`${props.apiBase}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json().catch(() => ({}))
}

const stopTimer = () => {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

const stopWs = () => {
  if (typeof window !== 'undefined' && wsOn) {
    wsOn = false
    window.removeEventListener('bundeck:input-learn', onLearnWs as EventListener)
    window.removeEventListener('bundeck:input-key', onKeyWs as EventListener)
  }
}

/* ---------------- GridStack (screen 2) ---------------- */

const destroyGs = () => {
  try { gs?.destroy?.(false) } catch { /* noop */ }
  gs = null
}

const syncFromDom = () => {
  if (!gsContainer.value) return
  const els = gsContainer.value.querySelectorAll<HTMLElement>(':scope > .grid-stack-item')
  const byId = new Map(widgets.value.map((w) => [w.id, w]))
  for (const el of els) {
    const id = el.getAttribute('gs-id') ?? el.getAttribute('data-gs-id') ?? ''
    const w = byId.get(id)
    if (!w) continue
    const node = (el as any).gridstackNode ?? null
    const gx = (v: unknown, fb: number): number => {
      const n = Number(v)
      return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fb
    }
    w.x = gx(node?.x ?? el.getAttribute('gs-x'), w.x)
    w.y = gx(node?.y ?? el.getAttribute('gs-y'), w.y)
    w.w = Math.max(1, gx(node?.w ?? el.getAttribute('gs-w'), w.w))
    w.h = Math.max(1, gx(node?.h ?? el.getAttribute('gs-h'), w.h))
  }
}

const syncNode = (el: any) => {
  try {
    const node = (el as any)?.gridstackNode ?? (typeof gs?.getNode === 'function' ? gs.getNode(el) : null)
    const id = node?.id ?? (el as HTMLElement)?.getAttribute?.('gs-id') ?? null
    if (!id) return
    const w = widgets.value.find((x) => x.id === String(id))
    if (!w) return
    w.x = Math.max(0, Number(node?.x ?? w.x))
    w.y = Math.max(0, Number(node?.y ?? w.y))
    w.w = Math.max(1, Number(node?.w ?? w.w))
    w.h = Math.max(1, Number(node?.h ?? w.h))
  } catch { /* noop */ }
}

const scheduleBox = () => {
  if (boxTimer) clearTimeout(boxTimer)
  boxTimer = setTimeout(() => {
    boxTimer = null
    const box = widgetsBoundingBox(widgets.value)
    setupCols.value = Math.max(setupCols.value, box.cols)
    colsInput.value = setupCols.value
    setupRows.value = Math.max(setupRows.value, box.rows)
  }, 200)
}

const initGs = async () => {
  destroyGs()
  await nextTick()
  if (!gsContainer.value) return
  try {
    const { GridStack } = await import('gridstack')
    if (!gsContainer.value) return
    const inst = GridStack.init(
      {
        column: Math.max(1, setupCols.value),
        float: true,
        disableOneColumnMode: true,
        staticGrid: mode.value === 'record',
        resizable: { handles: 'se' },
        draggable: { handle: '.bd-keylearn-cell' },
      } as any,
      gsContainer.value,
    )
    gs = inst
    if (typeof gs.makeWidget === 'function') {
      for (const item of gsContainer.value.querySelectorAll<HTMLElement>(':scope > .grid-stack-item')) {
        if (!(item as any).gridstackNode) gs.makeWidget(item)
      }
    }
    gs.on?.('change', (_e: any, items: any) => {
      if (Array.isArray(items)) for (const it of items) syncNode(it?.el ?? it)
      else syncFromDom()
      scheduleBox()
    })
    gs.on?.('dragstop', (_e: any, el: any) => { syncNode(el); scheduleBox() })
    gs.on?.('resizestop', (_e: any, el: any) => { syncNode(el); scheduleBox() })
  } catch {
    gs = null
  }
}

const ensureWidgetsMade = async () => {
  await nextTick()
  try {
    if (!gs || typeof gs.makeWidget !== 'function' || !gsContainer.value) return
    for (const item of gsContainer.value.querySelectorAll<HTMLElement>(':scope > .grid-stack-item')) {
      if (!(item as any).gridstackNode) gs.makeWidget(item)
    }
  } catch { /* noop */ }
}

const queueInitGs = () => {
  void initGs()
}

const setWizardMode = (m: 'record' | 'edit') => {
  mode.value = m
  notice.value = ''
  manualPick.value = false
  if (m === 'record') {
    selectedId.value = nextFreeId.value
  }
  try {
    gs?.setStatic?.(m === 'record')
  } catch { /* no grid yet */ }
}

/* ---------------- grid construction ---------------- */

/** Dense colsxrows grid (1x1): default and re-recording base. */
const buildDense = (cols: number, rows: number): KeypadWidget[] => {
  const out: KeypadWidget[] = []
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      out.push({ id: `w${widCounter++}`, x, y, w: 1, h: 1, usage: null })
    }
  }
  return out
}

/** Geometry of the mockup's "classic numpad" preset (+, Enter and wide 0 keys). */
const NUMPAD_SPANS = [
  { x: 0, y: 0, w: 1, h: 1 }, { x: 1, y: 0, w: 1, h: 1 }, { x: 2, y: 0, w: 1, h: 1 }, { x: 3, y: 0, w: 1, h: 1 },
  { x: 0, y: 1, w: 1, h: 1 }, { x: 1, y: 1, w: 1, h: 1 }, { x: 2, y: 1, w: 1, h: 1 }, { x: 3, y: 1, w: 1, h: 2 },
  { x: 0, y: 2, w: 1, h: 1 }, { x: 1, y: 2, w: 1, h: 1 }, { x: 2, y: 2, w: 1, h: 1 },
  { x: 0, y: 3, w: 1, h: 1 }, { x: 1, y: 3, w: 1, h: 1 }, { x: 2, y: 3, w: 1, h: 1 }, { x: 3, y: 3, w: 1, h: 2 },
  { x: 0, y: 4, w: 2, h: 1 }, { x: 2, y: 4, w: 1, h: 1 },
]

/** Rebuilds the widgets keeping usages in reading order. */
const rebuildPreserving = (make: () => KeypadWidget[]): void => {
  const usages = sortedWidgets.value
    .map((w) => w.usage)
    .filter((u): u is number => u !== null)
  const fresh = make()
  // If fewer cells than usages fit, the first ones are kept.
  const n = Math.min(usages.length, fresh.length)
  const ordered = [...fresh].sort((a, b) => a.y - b.y || a.x - b.x)
  for (let i = 0; i < n; i++) ordered[i].usage = usages[i]
  widgets.value = fresh
  skipped.value = new Set()
  manualPick.value = false
  selectedId.value = nextFreeId.value
}

const applyPreset = (cols: number, rows: number) => {
  const geo = clampLayout(cols, rows)
  setupCols.value = geo.cols
  setupRows.value = geo.rows
  colsInput.value = geo.cols
  if (geo.cols === 4 && geo.rows === 5) {
    rebuildPreserving(() =>
      NUMPAD_SPANS.map((s) => ({ id: `w${widCounter++}`, ...s, usage: null })),
    )
  } else {
    rebuildPreserving(() => buildDense(geo.cols, geo.rows))
  }
  queueInitGs()
}

const setColsInput = (v: unknown) => {
  const n = Math.trunc(Number(v))
  const cols = Number.isFinite(n) ? Math.min(12, Math.max(2, n)) : setupCols.value
  setupCols.value = cols
  colsInput.value = cols
  rebuildPreserving(() => buildDense(cols, setupRows.value))
  queueInitGs()
}

const firstFreeSpot = (): { x: number; y: number } => {
  const taken = new Set(widgets.value.map((w) => `${w.x},${w.y}`))
  for (let y = 0; y < setupRows.value; y++) {
    for (let x = 0; x < setupCols.value; x++) {
      if (!taken.has(`${x},${y}`)) return { x, y }
    }
  }
  return { x: 0, y: setupRows.value }
}

const addWidget = async () => {
  const spot = firstFreeSpot()
  const w: KeypadWidget = {
    id: `w${widCounter++}`,
    x: spot.x, y: spot.y, w: 1, h: 1, usage: null,
  }
  widgets.value.push(w)
  if (spot.y >= setupRows.value) setupRows.value = spot.y + 1
  selectedId.value = w.id
  if (!gs) queueInitGs()
  else await ensureWidgetsMade()
}

const removeWidget = async (id: string) => {
  if (widgets.value.length <= 1) {
    notice.value = t('keypad.atLeastOne')
    return
  }
  const el = gsContainer.value?.querySelector<HTMLElement>(`[gs-id="${id}"]`)
  try {
    if (el && gs && typeof gs.removeWidget === 'function') gs.removeWidget(el, false)
  } catch { /* noop */ }
  widgets.value = widgets.value.filter((w) => w.id !== id)
  skipped.value.delete(id)
  if (selectedId.value === id) {
    selectedId.value = nextFreeId.value
    manualPick.value = false
  }
  scheduleBox()
  await ensureWidgetsMade()
}

/* ---------------- recording over widgets ---------------- */

const bindWidgetUsage = (usage: number, target: KeypadWidget) => {
  const r = applyBinding(deriveMap(), usage, anchorOf(target))
  writeMapToWidgets(r.map)
  skipped.value.delete(target.id)
  // The manual pick is consumed by the bind: auto-next rules again.
  manualPick.value = false
  if (r.movedFrom !== null && r.movedFrom !== anchorOf(target)) {
    notice.value = t('keypad.reassigned', {
      code: describeUsage(usage).code,
      from: displayIndex(widgets.value.find((w) => anchorOf(w) === r.movedFrom)?.id ?? '') + 1 || r.movedFrom + 1,
      to: displayIndex(target.id) + 1,
    })
  } else if (r.evictedUsage !== null && r.evictedUsage !== usage) {
    notice.value = t('keypad.cellReplaced', {
      pos: displayIndex(target.id) + 1,
      old: describeUsage(r.evictedUsage).code,
      code: describeUsage(usage).code,
    })
  } else {
    notice.value = ''
  }
  // In auto, the next unmapped (and not skipped) widget lights up.
  if (auto.value) {
    selectedId.value = nextFreeId.value
  }
}

/** WS `input.learn` event {session, usage, code, dev[, down, ts]} -> bind.
 *  Falling edge only: `up` events (down === false) are ignored so as not to
 *  re-move the binding on release (S+A and chords). Missing `down` = down
 *  (compat with old payloads with no edge). `ts` for debug only. */
const onLearnWs = (ev: Event) => {
  if (step.value !== 2) return
  const p = (ev as CustomEvent).detail ?? {}
  if (p.down === false) return
  if (typeof p.ts === 'number' && Number.isFinite(p.ts)) {
    // Latency diagnostic helper->daemon->ws (same machine, comparable clocks).
    console.debug(`[input-latency] learn usage=${p.usage ?? p.code} dt=${Date.now() - p.ts}ms`)
  }
  const usage = parseUsage(p.usage ?? p.code)
  if (usage === null) return
  if (sessionId.value && p.session && p.session !== sessionId.value) return
  lastSeen.value = usage
  pendingUsage.value = null
  const current = widgetById(selectedId.value)
  const currentFree = current && current.usage === null && !skipped.value.has(current.id) ? current : null
  if (auto.value) {
    const nextId = nextFreeId.value
    // Manual pick (click on any cell, mapped or not): that cell is the
    // next bind's target and allows re-recording (overwriting its usage).
    // With no manual pick, auto-next rules (current free cell or next free one).
    const target = (manualPick.value && current) ? current : (currentFree ?? widgetById(nextId))
    if (!target) {
      notice.value = t('keypad.mapFull')
      return
    }
    const existing = widgetByUsage(usage)
    if (existing) {
      // Already recorded in another cell...
      if (existing.id === target.id) {
        // ...or in the same one: confirmation flash only (live test).
        flashWidget(existing.id)
        manualPick.value = false
        return
      }
      // Explicit re-record: the user touched a cell other than the
      // next free one (free or already mapped with manual pick) -> move.
      // Without this, the pending click-assign + the later learn of the
      // same key moved it from cell 0 to 1, a repeated key press
      // shifted it to the next free cell and click on a mapped cell
      // was ignored (target fell to the next free one).
      if (manualPick.value || target.id !== nextId) {
        bindWidgetUsage(usage, target)
        return
      }
      // Repeated or auto: confirmation flash only (live test).
      flashWidget(existing.id)
      return
    }
    bindWidgetUsage(usage, target)
  } else if (current) {
    if (widgetByUsage(usage) === current) {
      flashWidget(current.id)
      return
    }
    bindWidgetUsage(usage, current)
  } else {
    // Manual with no cell: saved as pending until a cell is touched.
    pendingUsage.value = usage
    notice.value = t('keypad.pickCellFirst', { code: describeUsage(usage).code })
  }
}

/** WS `input.key` event: step 1 = detection; step 2 = live monitor. */
const onKeyWs = (ev: Event) => {
  const p = (ev as CustomEvent).detail ?? {}
  if (step.value === 1) {
    if (!p.down) return
    const dev = String(p.dev ?? '')
    if (!dev) return
    // The list can be stale (helper ids rotate with `#handle:`
    // on reconnect): if the id is missing, identity is rebuilt from
    // the event itself (the daemon attaches vid/pid/serial/path) so as not to
    // create orphan rows that would never record.
    const kb = props.keyboards.find((k) => k.id === dev) ?? {
      id: dev,
      vid: (p.vid ?? null) as InputKeyboard['vid'],
      pid: (p.pid ?? null) as InputKeyboard['pid'],
      serial: (typeof p.serial === 'string' && p.serial ? p.serial : null) as InputKeyboard['serial'],
      name: dev,
      path: (typeof p.path === 'string' && p.path ? p.path : null) as InputKeyboard['path'],
      transport: 'unknown',
      usages: [],
      parentName: null,
      mi: null,
      hasMouseSibling: false,
    }
    const code = typeof p.code === 'string' && p.code ? p.code : null
    if (code) lastDetectCode.value = code
    selectDetected(kb)
    return
  }
  if (step.value !== 2) return
  if (p.dev && activeDeviceId.value && p.dev !== activeDeviceId.value) {
    // `dev` in the event is the helper id; do not filter aggressively: the flash
    // only makes sense if the key is already mapped here.
  }
  const usage = parseUsage(p.usage ?? p.code)
  if (usage === null) return
  lastSeen.value = usage
  const w = widgetByUsage(usage)
  if (w !== null && p.down !== false) {
    flashWidget(w.id)
  }
}

const flashWidget = (id: string) => {
  flashId.value = id
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    flashId.value = null
    flashTimer = null
  }, 450)
}

const pickWidget = (id: string) => {
  if (mode.value === 'edit') return
  selectedId.value = id
  // Pins the cell as the next bind's target (lit as
  // selected): allows re-recording already-mapped cells in auto.
  manualPick.value = true
  if (pendingUsage.value !== null) {
    const u = pendingUsage.value
    pendingUsage.value = null
    const w = widgetById(id)
    if (w) bindWidgetUsage(u, w)
  } else {
    notice.value = t('keypad.cellWaiting', { pos: displayIndex(id) + 1 })
  }
}

/** Marks the target cell as skipped (double keys like Enter or +). */
const skipWidget = () => {
  const target = widgetById(selectedId.value) ?? widgetById(nextFreeId.value)
  if (!target) {
    notice.value = t('keypad.mapFull')
    return
  }
  target.usage = null
  skipped.value = new Set(skipped.value).add(target.id)
  selectedId.value = nextFreeId.value
  manualPick.value = false
  notice.value = ''
}

const fillTemplate = () => {
  setupCols.value = 4
  setupRows.value = 5
  colsInput.value = 4
  widgets.value = buildDense(4, 5)
  skipped.value = new Set()
  writeMapToWidgets(defaultLayoutMap17())
  selectedId.value = nextFreeId.value
  manualPick.value = false
  notice.value = t('keypad.templateFilled')
  queueInitGs()
}

const clearBindings = () => {
  for (const w of widgets.value) w.usage = null
  skipped.value = new Set()
  selectedId.value = widgetById(sortedWidgets.value[0]?.id ?? null)?.id ?? null
  manualPick.value = false
  notice.value = ''
}

/* ---------------- navigation between steps ---------------- */

const setStep = (n: 1 | 2) => {
  step.value = n
  notice.value = ''
  if (n === 2) {
    startRecordTimer()
  } else {
    stopTimer()
  }
}

const startRecordTimer = () => {
  stopTimer()
  secondsLeft.value = Math.round(LEARN_TIMEOUT_MS / 1000)
  timer = setInterval(() => {
    secondsLeft.value -= 1
    if (secondsLeft.value <= 0) void close(true)
  }, 1000)
}

/** Live device name to preload the friendly name (editable).
 *  It is the device-list name (`GET /api/v1/input/keyboards`,
 *  e.g. `Razer BlackWidow`), not the generic one: the user adjusts it if
 *  they want and it saves as before on keypad creation. */
const liveDefaultName = (kb: InputKeyboard | null | undefined): string => {
  const n = typeof kb?.name === 'string' ? kb.name.trim() : ''
  return n || t('keypad.newKeypadDefault')
}

/** Step 1 -> adopts the pressed key and advances to step 2. */
const selectDetected = (kb: InputKeyboard) => {
  if (step.value !== 1 || detectKb.value) return
  // With no identity (neither vid+pid nor path) the resulting row would never match
  // any device: do not advance (avoid an orphan row with dead recording
  // ) and keep listening in case the identified device arrives.
  if (!hasKbIdentity(kb)) {
    detectError.value = t('keypad.unknownDevice')
    return
  }
  detectKb.value = kb
  setupName.value = liveDefaultName(kb)
  void stopDetectSession(req)
  detectSessionId.value = null
  if (detectAdvanceTimer) clearTimeout(detectAdvanceTimer)
  detectAdvanceTimer = setTimeout(() => {
    detectAdvanceTimer = null
    if (step.value === 1) void enterStep2()
  }, 450)
}

const backToDetect = () => {
  detectKb.value = null
  lastDetectCode.value = null
  destroyGs()
  setStep(1)
  void startDetectSession(req)
    .then((s) => {
      detectSessionId.value = s
    })
    .catch(() => {
      detectSessionId.value = null
    })
}

const goBack = () => {
  if (step.value === 2) {
    void stopLearnSession(req)
    sessionId.value = null
    backToDetect()
  }
}

/** Step 1 -> creates/updates the logical row and opens the grid with recording.
 *  Adopt idempotency (double-click, reopen, retry): if a row already
 *  exists linked to the same vid/pid(+serial), PUT update
 *  (name/geometry) instead of POST create. If `learn/start` fails (orphan
 *  row with no hw, daemon down), the grid is NOT entered: with no session
 *  recording is mute and the timer would end up autosaving an empty map. */
const enterStep2 = async () => {
  // Anti-double-click guard: the CTA already goes `:disabled="adopting"`, but the
  // second click/key can slip in before the re-render.
  if (adopting.value) return
  const name = setupName.value.trim()
  if (!name || (!detectKb.value && !activeDeviceId.value)) return
  adopting.value = true
  notice.value = ''
  try {
    if (activeDeviceId.value) {
      const geo = clampLayout(setupCols.value, setupRows.value)
      setupCols.value = geo.cols
      setupRows.value = geo.rows
      await updateKeypad(req, activeDeviceId.value, {
        name,
        cols: geo.cols,
        rows: geo.rows,
        layout_model: modelForSize(geo.cols, geo.rows),
      })
      activeDeviceName.value = name
    } else if (detectKb.value) {
      const geo = clampLayout(setupCols.value, setupRows.value)
      setupCols.value = geo.cols
      setupRows.value = geo.rows
      // Adopt idempotency (double-click, reopen, retry).
      let existingId: string | null = null
      try {
        const devs = await req('/devices')
        const list = Array.isArray(devs) ? devs : []
        existingId = findKeypadIdForKeyboard(list, detectKb.value)
      } catch {
        existingId = null
      }
      if (existingId) {
        await updateKeypad(req, existingId, {
          name,
          cols: geo.cols,
          rows: geo.rows,
          layout_model: modelForSize(geo.cols, geo.rows),
        })
        activeDeviceId.value = existingId
        try {
          const got = await req(`/devices/${encodeURIComponent(existingId)}`)
          activeDeviceName.value = typeof got?.name === 'string' ? got.name : name
        } catch {
          activeDeviceName.value = name
        }
        emit('adopted', { id: existingId, name: activeDeviceName.value })
      } else {
        const created = await createKeypadForKeyboard(req, detectKb.value, {
          name,
          cols: geo.cols,
          rows: geo.rows,
        })
        // Second line of defense: the backend returns 200 + reused:true
        // if the row was created between the GET and the POST (race). Applies
        // name/geometry with PUT so as not to clobber its layout_map.
        if (created && (created as { reused?: unknown }).reused === true && typeof created?.id === 'string') {
          await updateKeypad(req, created.id, {
            name,
            cols: geo.cols,
            rows: geo.rows,
            layout_model: modelForSize(geo.cols, geo.rows),
          }).catch(() => null)
        }
        const id = typeof created?.id === 'string' ? created.id : null
        if (!id) throw new Error(t('keypad.adoptError'))
        activeDeviceId.value = id
        activeDeviceName.value = typeof created?.name === 'string' ? created.name : name
        emit('adopted', { id, name: activeDeviceName.value })
      }
    }
    // Recording needs the real grab: learn/start on the adopted row.
    let session: string | null = null
    let learnDetail = ''
    try {
      session = await startLearnSession(req, activeDeviceId.value)
    } catch (e) {
      session = null
      learnDetail = e instanceof Error ? e.message : String(e)
    }
    if (!session) {
      notice.value = t('keypad.learnError')
      emit('error', learnDetail || notice.value)
      return
    }
    sessionId.value = session
    if (!widgets.value.length) {
      widgets.value = buildDense(setupCols.value, setupRows.value)
      colsInput.value = setupCols.value
    }
    selectedId.value = nextFreeId.value
    mode.value = 'record'
    setStep(2)
    queueInitGs()
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e)
    emit('error', notice.value)
  } finally {
    adopting.value = false
  }
}

export interface WizardOpen {
  step?: 1 | 2 | 3
  keyboard?: InputKeyboard | null
  deviceId?: string
  deviceName?: string
  cols?: number
  rows?: number
  map?: Record<string, number>
  preselect?: number | null
}

/** Opens the modal on the indicated screen; resolves with the map on save. */
const show = (open?: WizardOpen | 1 | 2 | 3 | null): Promise<{ map: Record<string, number>; deviceId: string } | null> => {
  const opts: WizardOpen = typeof open === 'number' ? { step: open } : (open ?? {})
  // Compat: the old step 3 (recording) is now screen 2 (grid+recording).
  const raw = opts.step ?? 1
  const target: 1 | 2 = raw >= 2 ? 2 : 1
  // Base state.
  step.value = target
  detectKb.value = opts.keyboard ?? null
  lastDetectCode.value = null
  detectError.value = ''
  setupName.value = opts.deviceName ?? props.deviceName ?? ''
  const geo = clampLayout(opts.cols ?? props.cols, opts.rows ?? props.rows)
  setupCols.value = geo.cols
  setupRows.value = geo.rows
  colsInput.value = geo.cols
  activeDeviceId.value = opts.deviceId ?? props.deviceId ?? ''
  activeDeviceName.value = opts.deviceName ?? props.deviceName ?? ''
  mode.value = 'record'
  skipped.value = new Set()
  auto.value = true
  lastSeen.value = null
  pendingUsage.value = null
  manualPick.value = false
  notice.value = ''
  saving.value = false
  adopting.value = false
  flashId.value = null
  destroyGs()
  stopTimer()
  const initialMap = normalizeLayoutMap(opts.map ?? props.initialMap)
  widgets.value = buildDense(geo.cols, geo.rows)
  writeMapToWidgets(initialMap)
  selectedId.value = nextFreeId.value
  if (typeof dialog.value?.showModal === 'function' && !dialog.value.open) {
    try {
      dialog.value.showModal()
    } catch { /* already open */ }
  }
  if (typeof window !== 'undefined' && !wsOn) {
    wsOn = true
    window.addEventListener('bundeck:input-learn', onLearnWs as EventListener)
    window.addEventListener('bundeck:input-key', onKeyWs as EventListener)
  }
  if (target === 1) {
    // Adoption via the unified list: the detected row opens step 1 with
    // that device already preselected (pinned, advancing to step 2).
    if (opts.keyboard) {
      detectKb.value = opts.keyboard
      setupName.value = liveDefaultName(opts.keyboard)
      detectError.value = ''
      if (detectAdvanceTimer) clearTimeout(detectAdvanceTimer)
      detectAdvanceTimer = setTimeout(() => {
        detectAdvanceTimer = null
        if (step.value === 1) void enterStep2()
      }, 450)
    } else {
      detectKb.value = null
      if (!setupName.value) setupName.value = ''
      void startDetectSession(req)
        .then((s) => {
          detectSessionId.value = s
          if (!s) detectError.value = t('keypad.detectError')
        })
        .catch(() => {
          detectSessionId.value = null
          detectError.value = t('keypad.detectError')
        })
    }
  } else if (activeDeviceId.value) {
    // Direct re-recording on screen 2 (grid + learn on the row).
    const pre = opts.preselect !== undefined ? opts.preselect : (opts.map !== undefined ? null : (props.preselectUsage ?? null))
    if (pre !== null && Number.isFinite(pre)) {
      lastSeen.value = pre
      if (usageForPosition(deriveMap(), pre) === null) {
        pendingUsage.value = pre
        notice.value = t('keypad.preselected', { code: describeUsage(pre).code })
      }
    }
    // Real recording on the row (the error shows: with no session the
    // grid is mute and the timer would autosave empty).
    void startLearnSession(req, activeDeviceId.value)
      .then((s) => {
        sessionId.value = s
        if (!s) {
          notice.value = t('keypad.learnError')
          emit('error', notice.value)
        }
      })
      .catch((e) => {
        sessionId.value = null
        notice.value = t('keypad.learnError')
        emit('error', e instanceof Error ? e.message : String(e))
      })
    startRecordTimer()
    queueInitGs()
  } else if (opts.keyboard) {
    // Screen 2 with a preselected keyboard but no row: adopt + record.
    detectKb.value = opts.keyboard
    setupName.value = opts.deviceName ?? liveDefaultName(opts.keyboard)
    void enterStep2()
  }
  return new Promise((resolve) => {
    resolveShow = resolve
  })
}

/** Grid persistence patch: map + bounding-box geometry + name. */
const buildSavePatch = (): Record<string, unknown> => {
  syncFromDom()
  const { map, cols: boxCols, rows: boxRows } = (() => {
    const box = widgetsBoundingBox(widgets.value)
    const cols = Math.max(setupCols.value, box.cols)
    const rows = Math.max(setupRows.value, box.rows)
    setupCols.value = cols
    setupRows.value = rows
    const seen = new Set<number>()
    const out: Record<string, number> = {}
    for (const w of sortedWidgets.value) {
      if (w.usage === null || !Number.isInteger(w.usage)) continue
      const pos = w.y * cols + w.x
      if (seen.has(pos)) continue
      seen.add(pos)
      out[usageKey(w.usage)] = pos
    }
    return { map: out, cols, rows }
  })()
  const patch: Record<string, unknown> = {
    layout_map: map,
    cols: boxCols,
    rows: boxRows,
    layout_model: modelForSize(boxCols, boxRows),
  }
  const name = setupName.value.trim()
  if (name) patch.name = name
  return patch
}

const close = async (save: boolean) => {
  // Save with inline persistence: the PUT goes here (not in the parent) so
  // that a 400 (e.g. invalid layout_map) does NOT close the wizard: the
  // error shows in `notice` and what is bound is kept with extra time to
  // retry. An empty map never clobbers the good one: it closes with no PUT (before,
  // the timeout autosaved `{}` over it at 30 s).
  if (save && step.value === 2 && activeDeviceId.value) {
    const patch = buildSavePatch()
    if (Object.keys((patch.layout_map ?? {}) as Record<string, number>).length === 0) {
      finishClose(null)
      return
    }
    stopTimer()
    saving.value = true
    try {
      await updateKeypad(req, activeDeviceId.value, patch as any)
    } catch (e) {
      saving.value = false
      notice.value = e instanceof Error ? e.message : String(e)
      emit('error', notice.value)
      // Stay open with what is bound intact + 30 extra seconds.
      startRecordTimer()
      return
    }
    saving.value = false
    finishClose({ ...(patch.layout_map as Record<string, number>) })
    return
  }
  finishClose(null)
}

/** Real dialog close + resolution (only after persisting or discarding). */
const finishClose = (savedMap: Record<string, number> | null) => {
  stopTimer()
  stopWs()
  destroyGs()
  if (detectAdvanceTimer) {
    clearTimeout(detectAdvanceTimer)
    detectAdvanceTimer = null
  }
  if (boxTimer) {
    clearTimeout(boxTimer)
    boxTimer = null
  }
  void stopDetectSession(req)
  detectSessionId.value = null
  void stopLearnSession(req)
  sessionId.value = null
  try {
    dialog.value?.close()
  } catch {
    /* already closed (timeout) */
  }
  const r = resolveShow
  resolveShow = null
  if (savedMap && activeDeviceId.value) {
    emit('saved', { ...savedMap }, activeDeviceId.value)
    r?.({ map: { ...savedMap }, deviceId: activeDeviceId.value })
  } else {
    r?.(null)
  }
  emit('closed')
}

const onClosed = () => {
  // Native close (Escape): equals saving what was recorded. If the PUT fails,
  // the dialog is already closed: it reopens to show the error inline without
  // losing what is bound instead of resolving silently.
  if (!resolveShow) return
  if (step.value === 2 && activeDeviceId.value) {
    const patch = buildSavePatch()
    const pending = { ...((patch.layout_map ?? {}) as Record<string, number>) }
    if (Object.keys(pending).length === 0) {
      const r = resolveShow
      resolveShow = null
      r?.(null)
      emit('closed')
      return
    }
    const devId = activeDeviceId.value
    stopTimer()
    saving.value = true
    void updateKeypad(req, devId, patch as any).then(
      () => {
        saving.value = false
        const r = resolveShow
        resolveShow = null
        emit('saved', { ...pending }, devId)
        r?.({ map: { ...pending }, deviceId: devId })
        emit('closed')
      },
      (e) => {
        saving.value = false
        notice.value = e instanceof Error ? e.message : String(e)
        emit('error', notice.value)
        try {
          if (typeof dialog.value?.showModal === 'function' && !dialog.value.open) {
            dialog.value.showModal()
          }
        } catch { /* already open */ }
        startRecordTimer()
      },
    )
    return
  }
  const r = resolveShow
  resolveShow = null
  r?.(null)
  emit('closed')
}

onUnmounted(() => {
  stopTimer()
  stopWs()
  destroyGs()
  if (flashTimer) clearTimeout(flashTimer)
  if (detectAdvanceTimer) clearTimeout(detectAdvanceTimer)
  if (boxTimer) clearTimeout(boxTimer)
})

defineExpose({ show })
</script>

<style scoped>
/* KeyLearnWizard: 2 screens (detect / GridStack grid + recording).
   Fidelity to the example mockup: radar with ring, device bar, record/edit
   mode toggle, contextual toolbars, GridStack canvas. Indigo only
   on non-buttons; .bd-btn.bd-pri (Continue/Save) stay white. */
.bd-keylearn {
  min-width: min(560px, 94vw);
  width: min(720px, 94vw);
  height: fit-content;
  max-height: 92vh;
  border-radius: 16px;
}
.bd-keylearn-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 24px;
  border-bottom: 1px solid var(--bd-ln);
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.bd-keylearn-id {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.bd-keylearn-ico {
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
.bd-keylearn-ico svg { width: 16px; height: 16px; }
.bd-keylearn-id__txt { min-width: 0; }
.bd-keylearn-id b {
  font-size: 14px;
  font-weight: 600;
  display: block;
}
.bd-keylearn-id p {
  margin: 2px 0 0;
  font-size: 11px;
  opacity: 0.7;
}
.bd-keylearn-steps {
  list-style: none;
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  margin: 0;
  padding: 14px 24px 0;
}
.bd-keylearn-steps li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 500;
  border: 1px solid var(--bd-ln);
  opacity: 0.55;
}
.bd-keylearn-steps li span {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  background: color-mix(in srgb, currentColor 14%, transparent);
  flex: none;
}
.bd-keylearn-steps li.is-active {
  opacity: 1;
  font-weight: 600;
  border-color: color-mix(in srgb, var(--bd-kb-ac, #6366f1) 45%, transparent);
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.1));
  color: var(--bd-kb-ac, #6366f1);
}
.bd-keylearn-steps li.is-active span {
  background: var(--bd-kb-ac, #6366f1);
  color: #fff;
}
.bd-keylearn-steps li.is-done { opacity: 1; }
.bd-keylearn-steps li.is-done span {
  background: var(--bd-kb-ok, #34d399);
  color: #06281e;
}
.bd-keylearn-detect {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  padding: 8px 24px 24px;
}
.bd-keylearn-record {
  margin-top: 12px;
  padding: 8px 24px 24px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bd-keylearn-detect h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  text-align: center;
}
.bd-keylearn-detect__sub {
  margin: 0 auto;
  max-width: 420px;
  text-align: center;
  font-size: 12px;
}
.bd-keylearn-radar {
  position: relative;
  border: 2px dashed color-mix(in srgb, var(--bd-kb-ac, #6366f1) 55%, transparent);
  border-radius: 16px;
  padding: 32px 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  max-width: 420px;
  margin: 8px auto 0;
  width: 100%;
  background: color-mix(in srgb, var(--bd-kb-ac, #6366f1) 5%, transparent);
}
.bd-keylearn-radar__ico {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 16px;
  display: grid;
  place-items: center;
  margin-bottom: 12px;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.14));
  color: var(--bd-kb-ac, #6366f1);
}
.bd-keylearn-radar__ico::before {
  content: '';
  position: absolute;
  inset: -4px;
  border-radius: inherit;
  border: 2px solid var(--bd-kb-ac, #6366f1);
  animation: bd-kl-ring 1.6s cubic-bezier(0.24, 0, 0.38, 1) infinite;
}
@keyframes bd-kl-ring {
  0% { transform: scale(0.95); opacity: 0.8; }
  70% { transform: scale(1.08); opacity: 0; }
  100% { transform: scale(1.08); opacity: 0; }
}
.bd-keylearn-radar__ico svg { width: 28px; height: 28px; }
.bd-keylearn-radar b {
  font-size: 13px;
  font-weight: 600;
}
.bd-keylearn-radar p {
  margin: 0;
  font-size: 12px;
  opacity: 0.7;
}
.bd-keylearn-radar.is-hit {
  border-style: solid;
  border-color: var(--bd-kb-ok, #34d399);
}
.bd-keylearn-name1 {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 420px;
  margin: 0 auto;
  width: 100%;
}
.bd-keylearn-manual {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 420px;
  margin: 0 auto;
  width: 100%;
}
.bd-keylearn-manual__btn {
  justify-content: space-between;
  font-size: 12px;
  border-radius: 12px;
  min-height: 40px;
}
.bd-keylearn-manual__btn .bd-kp-ico--sm {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-grid;
  place-items: center;
  flex: none;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.14));
  color: var(--bd-kb-ac, #6366f1);
}
.bd-keylearn-manual__btn .bd-kp-ico--sm svg { width: 15px; height: 15px; }
.bd-keylearn-manual__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  text-align: left;
}
.bd-keylearn-manual__go { color: var(--bd-kb-ac, #6366f1); font-weight: 700; }
/* Screen 2: device bar + name (as in the example). */
.bd-keylearn-devbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--bd-ln);
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.bd-keylearn-locked {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  margin: 0;
}
.bd-keylearn-locked svg {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--bd-kb-ok, #34d399);
}
.bd-keylearn-locked b { font-weight: 600; }
.bd-keylearn-change {
  margin-left: auto;
  font-size: 11px;
  text-decoration: underline;
  opacity: 0.7;
  flex: none;
}
.bd-keylearn-change:hover { opacity: 1; }
.bd-keylearn-devbar__name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
}
.bd-keylearn-devbar__name .bd-inp { flex: 1 1 auto; min-width: 0; }
/* Record/edit mode toggle + contextual toolbars. */
.bd-keylearn-modes {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border: 1px solid var(--bd-ln);
  border-radius: 12px;
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.bd-keylearn-modes__toggle {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--bd-ln);
  background: color-mix(in srgb, #000 20%, transparent);
}
.bd-keylearn-mode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: none;
  background: none;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  opacity: 0.65;
}
.bd-keylearn-mode svg { width: 14px; height: 14px; }
.bd-keylearn-mode.is-active {
  opacity: 1;
  font-weight: 600;
  background: var(--bd-kb-ac, #6366f1);
  color: #fff;
}
.bd-keylearn-mode.is-edit.is-active {
  background: var(--bd-warn, #e8890c);
  color: #fff;
}
.bd-keylearn-mode__dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: currentColor;
}
.bd-keylearn-mode.is-active .bd-keylearn-mode__dot {
  animation: bd-kl-blink 1.2s ease-in-out infinite;
}
@keyframes bd-kl-blink { 50% { opacity: 0.35; } }
.bd-lb {
  font-size: 12px;
  font-weight: 600;
}
.bd-keylearn-presets {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.bd-keylearn-preset {
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid var(--bd-ln);
  background: color-mix(in srgb, currentColor 4%, transparent);
  display: flex;
  flex-direction: column;
  gap: 2px;
  cursor: pointer;
  text-align: left;
  font-size: 12px;
}
.bd-keylearn-preset:hover { border-color: color-mix(in srgb, currentColor 35%, transparent); }
.bd-keylearn-preset b {
  font-size: 12px;
  font-weight: 600;
}
.bd-keylearn-preset span {
  font-size: 11px;
  opacity: 0.7;
}
.bd-keylearn-preset.is-active {
  border-color: var(--bd-kb-ac, #6366f1);
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.12));
  outline: 2px solid color-mix(in srgb, var(--bd-kb-ac, #6366f1) 50%, transparent);
  outline-offset: 1px;
}
.bd-keylearn-cols {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.bd-keylearn-cols .bd-inp {
  width: 64px;
}
.bd-keylearn-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex: 1 1 auto;
}
.bd-keylearn-top--edit { gap: 10px; }
.bd-keylearn-progress {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 4px 10px;
  border-radius: 8px;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.14));
  color: var(--bd-kb-ac, #6366f1);
  white-space: nowrap;
}
.bd-keylearn-wait {
  font-size: 12px;
  opacity: 0.75;
  flex: 1 1 auto;
  min-width: 140px;
}
.bd-keylearn-auto {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}
.bd-keylearn-auto input { accent-color: var(--bd-kb-ac, #6366f1); }
.bd-keylearn-top .bd-btn-sm { min-height: 28px; padding: 2px 10px; font-size: 12px; }
.bd-keylearn-banner {
  margin: 0;
  padding: 8px 14px;
  border-radius: 12px;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.1));
  border: 1px solid color-mix(in srgb, var(--bd-kb-ac, #6366f1) 30%, transparent);
}
.bd-keylearn-banner.is-edit {
  background: color-mix(in srgb, var(--bd-warn, #e8890c) 10%, transparent);
  border-color: color-mix(in srgb, var(--bd-warn, #e8890c) 35%, transparent);
}
.bd-keylearn-banner__alt {
  font-size: 11px;
  opacity: 0.7;
}
.bd-keylearn-timer {
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  font-size: 11px;
  padding: 2px 10px;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 12%, transparent);
  white-space: nowrap;
}
.bd-keylearn-timer--low {
  background: var(--bd-err, #e03131);
  color: #fff;
}
.bd-keylearn-notice {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--bd-warn, #e8890c);
}
/* Screen-2 GridStack canvas. */
.bd-keylearn-gridwrap {
  padding: 12px;
  border: 1px solid var(--bd-ln);
  border-radius: 16px;
  background: color-mix(in srgb, #000 25%, transparent);
}
.bd-keylearn-grid {
  border: none;
  background: transparent;
  min-height: 180px;
  padding: 0;
}
.bd-keylearn-cell {
  min-height: 64px;
  border-radius: 12px !important;
  border: 1px solid var(--bd-ln);
  background: color-mix(in srgb, currentColor 5%, transparent);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  cursor: pointer;
  position: relative;
  padding: 6px;
  font-size: 12px;
  overflow: hidden;
}
.bd-keylearn-cell.is-selected {
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.2));
  border-color: var(--bd-kb-ac, #6366f1);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--bd-kb-ac, #6366f1) 40%, transparent);
  transform: scale(1.02);
  z-index: 1;
}
.bd-keylearn-cell.is-next {
  outline: 2px solid color-mix(in srgb, var(--bd-kb-ac, #6366f1) 60%, transparent);
  outline-offset: 1px;
}
.bd-keylearn-cell.is-flash {
  background: var(--bd-kb-ok, #34d399);
  color: #06281e;
  transition: none;
}
.bd-keylearn-cell.is-mapped {
  border-color: color-mix(in srgb, var(--bd-kb-ok, #34d399) 45%, transparent);
  background: var(--bd-kb-ok-soft, rgba(52, 211, 153, 0.1));
}
.bd-keylearn-cell.is-skipped {
  opacity: 0.55;
}
.bd-keylearn-cell.is-edit {
  cursor: move;
}
.bd-keylearn-pos {
  position: absolute;
  top: 6px;
  left: 8px;
  font-size: 10px;
  opacity: 0.6;
  font-variant-numeric: tabular-nums;
}
.bd-keylearn-code {
  font-weight: 600;
  font-size: 12px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
}
.bd-keylearn-empty {
  font-size: 11px;
  opacity: 0.55;
}
.bd-keylearn-cell.is-selected .bd-keylearn-empty { opacity: 1; color: var(--bd-kb-ac, #6366f1); }
.bd-keylearn-size {
  font-size: 10px;
  opacity: 0.6;
  font-variant-numeric: tabular-nums;
}
.bd-keylearn-cell__x {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: none;
  cursor: pointer;
  font-size: 10px;
  line-height: 1;
  background: var(--bd-err, #e03131);
  color: #fff;
  z-index: 2;
}
.bd-keylearn-tip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
  padding: 0 4px;
  font-size: 11px;
  opacity: 0.75;
}
.bd-keylearn-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.bd-keylearn-actions .bd-btn { font-size: 12px; }
.bd-dfoot .bd-btn { font-size: 12px; font-weight: 500; }
.bd-dfoot .bd-btn.bd-pri { font-weight: 600; }
@media (prefers-reduced-motion: reduce) {
  .bd-keylearn-radar__ico::before { animation: none; }
  .bd-keylearn-mode.is-active .bd-keylearn-mode__dot { animation: none; }
}
</style>
