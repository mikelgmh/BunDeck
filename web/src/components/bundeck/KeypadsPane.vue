<template>
  <section
    class="bd-settings-group"
    aria-labelledby="bd-keypads-title"
    data-cy="keypad-section"
  >
    <!-- Hero: title + badge + description + call to action -->
    <div class="bd-kp-hero">
      <div class="bd-kp-hero__txt">
        <div class="bd-kp-hero__title">
          <h3 id="bd-keypads-title">{{ t('keypad.title') }}</h3>
        </div>
        <p class="bd-kp-hero__sub">{{ t('keypad.intro') }}</p>
      </div>
      <button class="bd-btn bd-pri bd-kp-cta" data-cy="keypad-start-wizard" @click="startWizard">
        <svg class="bd-kp-cta__ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
        {{ t('keypad.addKeypad') }}
      </button>
    </div>

    <!-- OS permission pills + fix instructions -->
    <div v-if="permEntries.length" class="bd-keypad-perms" data-cy="keypad-perms">
      <span
        v-for="p in permEntries"
        :key="p.area"
        class="bd-tag-def"
        :data-cy="`keypad-perm-${p.area}`"
        :title="permHint(p.area, p.status)"
        :style="permTone(p.status) === 'ok'
          ? 'background: var(--bd-ok, #2f9e44); color: #fff'
          : permTone(p.status) === 'err'
            ? 'background: var(--bd-err, #e03131); color: #fff'
            : 'background: var(--bd-warn, #e8890c); color: #fff'"
      >{{ p.area }}: {{ permLabel(p.status) }}</span>
    </div>
    <p v-if="helper && !helper.alive" class="bd-hint" data-cy="keypad-helper-off">
      {{ t('keypad.helperOff') }}
    </p>

    <!-- UNIFIED LIST: Stream Decks + linked keypads + detected keyboards.
         A single cards/rows system for the whole section. -->
    <div class="bd-kp-detected" data-setting="keypads">
      <div class="bd-kp-detected__hd">
        <span class="bd-kp-live-dot" aria-hidden="true"></span>
        <b>{{ t('keypad.connectedLive') }}</b>
        <span class="bd-kp-count">{{ t('keypad.devicesN', { n: unifiedRows.length }) }}</span>
        <button class="bd-btn bd-kp-refresh" data-cy="keypad-refresh" :disabled="loadingKb" @click="() => refresh({ reconnect: true })">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
          {{ t('keypad.refresh') }}
        </button>
      </div>
      <p class="bd-kp-banner">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>
        <span>{{ t('keypad.pressHintBanner') }}</span>
      </p>
      <p v-if="kbError" class="bd-err bd-kp-alert" role="alert" data-cy="keypad-error">{{ kbError }}</p>
      <p v-else-if="!loadingKb && !unifiedRows.length" class="bd-hint bd-kp-alert" data-cy="keypad-empty">
        {{ t('keypad.noDevices') }}
      </p>
      <ul v-else class="bd-kp-list" data-cy="keypad-list">
        <li
          v-for="row in unifiedRows"
          :key="row.key"
          class="bd-kp-row"
          :data-cy="`bd-device-row-${row.key}`"
        >
          <!-- Linked row (deck or keypad): informational + settings gear -->
          <template v-if="row.kind === 'deck' || row.kind === 'keypad'">
            <div class="bd-kp-row__info">
              <div class="bd-kp-row__namerow">
                <span class="bd-kp-ico bd-kp-ico--sm" aria-hidden="true">
                  <svg v-if="row.kind === 'keypad'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8"/></svg>
                  <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M10 14h.01M14 14h.01M18 14h.01"/></svg>
                </span>
                <b>{{ row.name }}</b>
                <span v-if="row.kind === 'deck'" class="bd-kp-tag" :data-cy="`bd-device-deck-tag-${row.key}`">
                  {{ row.sub }}
                </span>
                <span v-else class="bd-kp-pill">{{ row.sub }}</span>
                <span
                  class="bd-kp-tag"
                  :class="row.connected ? 'bd-kp-tag--ok' : ''"
                >
                  {{ row.connected ? t('bd.deviceConnected') : t('bd.deviceDisconnected') }}
                </span>
              </div>
              <p v-if="row.detail" class="bd-kp-row__sub">{{ row.detail }}</p>
            </div>
            <div class="bd-kp-row__ctl">
              <button
                v-if="!row.virtualDeck"
                class="bd-ibtn bd-device-gear"
                :data-cy="`bd-device-settings-${row.key}`"
                :aria-label="t('bd.deviceOpenSettings')"
                :title="t('bd.deviceOpenSettings')"
                @click="openDeviceSettings(row)"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
              </button>
            </div>
          </template>
          <!-- Detected unlinked row: informational; pressing opens the
               wizard at step 1 with that device preselected. -->
          <template v-else>
            <div class="bd-kp-row__detected">
              <button
                class="bd-kp-row__btn"
                :data-cy="`keypad-kb-${row.kb!.id}`"
                @click="adoptViaWizard(row.kb!)"
              >
                <span class="bd-kp-row__info">
                  <span class="bd-kp-row__namerow">
                    <span
                      class="bd-kp-ico bd-kp-ico--sm"
                      :data-cy="`keypad-ico-${rowIsMouse(row) ? 'mouse' : 'kb'}-${row.kb!.id}`"
                      aria-hidden="true"
                    >
                      <svg v-if="rowIsMouse(row)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="7" y="2" width="10" height="20" rx="5"/><path d="M12 6v4"/></svg>
                      <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M8 16h8"/></svg>
                    </span>
                    <b>{{ row.kb!.name }}</b>
                    <span v-if="(row.group!.count ?? 1) > 1" class="bd-kp-tag" :data-cy="`keypad-ifaces-${row.kb!.id}`">
                      {{ t('keypad.ifacesN', { n: row.group!.count }) }}
                    </span>
                    <span class="bd-kp-tag">{{ t('bd.deviceNotLinked') }}</span>
                  </span>
                  <span class="bd-kp-row__sub">{{ transportName(row.kb!.transport) }} · {{ t('keypad.tapToAdopt') }}</span>
                </span>
                <span class="bd-keylearn-manual__go" aria-hidden="true">→</span>
              </button>
            </div>
          </template>
        </li>
      </ul>
    </div>

    <!-- Configurable toast "unassigned key -> assign now" -->
    <div class="bd-kp-toast">
      <div class="bd-kp-toast__txt">
        <b>{{ t('keypad.unassignedToast') }}</b>
        <p>{{ t('keypad.unassignedToastHint') }}</p>
      </div>
      <div class="bd-ctl">
        <label class="bd-sw">
          <input
            type="checkbox"
            :checked="unassignedToast"
            data-cy="keypad-unassigned-toggle"
            :aria-label="t('keypad.unassignedToast')"
            @change="setUnassignedToast(($event.target as HTMLInputElement).checked)"
          /><span></span>
        </label>
      </div>
    </div>

    <DeviceSettingsDialog
      ref="deviceDialog"
      :api-base="apiBase"
      @notify="(msg) => emit('notify', msg)"
      @edit-keys="(id) => retrainById(id)"
      @changed="onDeviceChanged"
    />
    <KeyLearnWizard
      ref="wizard"
      :api-base="apiBase"
      :device-id="wizardDevice?.id ?? ''"
      :device-name="wizardDevice?.name ?? ''"
      :cols="wizardCols"
      :rows="wizardRows"
      :initial-map="wizardMap"
      :keyboards="keyboards"
      :preselect-usage="preselect"
      @saved="onWizardSaved"
      @adopted="onWizardAdopted"
      @error="(msg) => emit('notify', msg)"
    />
  </section>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, defineAsyncComponent } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  fetchKeyboards,
  fetchInputStatus,
  groupKeyboards,
  hasHwBinding,
  isMouseDevice,
  liveNameForKeypad,
  loadUnassignedToastPref,
  normalizeLayoutMap,
  permTone,
  saveUnassignedToastPref,
  transportKey,
  type InputHelper,
  type InputKeyboard,
  type KeyboardGroup,
  type PermStatus,
  type ReqFn,
} from '../../composables/useKeypads'
import { conflictKind } from '../../composables/useStreamDeckConflict'
import { isVirtualDeckDeviceId, type LogicalDevice } from '../../composables/useDevices'

const DeviceSettingsDialog = defineAsyncComponent(() => import('./DeviceSettingsDialog.vue'))
const KeyLearnWizard = defineAsyncComponent(() => import('./KeyLearnWizard.vue'))

const { t } = useI18nStore()

interface Props {
  apiBase: string
  devices?: LogicalDevice[]
}

const props = withDefaults(defineProps<Props>(), { devices: () => [] })
const emit = defineEmits<{
  (e: 'notify', message: string, undo?: () => void): void
}>()

const req: ReqFn = async (path, init) => {
  const res = await fetch(`${props.apiBase}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) {
    let detail = ''
    try {
      const txt = await res.text()
      try {
        detail = String(JSON.parse(txt)?.error ?? txt)
      } catch {
        detail = txt
      }
    } catch { /* noop */ }
    throw new Error(detail || `HTTP ${res.status}`)
  }
  return res.json().catch(() => ({}))
}

const keyboards = ref<InputKeyboard[]>([])
const helper = ref<InputHelper | null>(null)
const permissions = ref<Record<string, PermStatus>>({})
/** Own logical rows (the settings dialog does not share devStore). */
const logical = ref<LogicalDevice[]>([])
const loadingKb = ref(false)
const kbError = ref('')
const unassignedToast = ref(loadUnassignedToastPref())
/** Physical Stream Decks + which one is connected. */
const streamdecks = ref<any[]>([])
const connectedSdPath = ref('')

const wizard = ref<{ show: (open?: any) => Promise<unknown> } | null>(null)
const deviceDialog = ref<{ show: (d: any) => void } | null>(null)
const wizardDevice = ref<LogicalDevice | null>(null)
const wizardMap = ref<Record<string, number>>({})
const preselect = ref<number | null>(null)
const wizardCols = computed(() => wizardDevice.value?.cols ?? 4)
const wizardRows = computed(() => wizardDevice.value?.rows ?? 5)

const keypads = computed(() => {
  const all = [...props.devices, ...logical.value]
  const seen = new Map<string, LogicalDevice>()
  for (const d of all) {
    if (d && d.kind === 'keypad' && !seen.has(d.id)) seen.set(d.id, d)
  }
  return [...seen.values()]
})
const permEntries = computed(() =>
  // The helper's internal WH_KEYBOARD_LL hook state is not shown:
  // it is noise in Settings > Hardware (only OS permissions matter).
  // The input-monitoring chip is not shown either (owner request).
  Object.entries(permissions.value ?? {})
    .filter(([area]) => {
      const a = String(area ?? '').toLowerCase()
      return a !== 'hook' && a !== 'input-monitoring'
    })
    .map(([area, status]) => ({ area, status })),
)

const transportName = (tr: unknown): string => {
  const k = transportKey(tr)
  if (k === 'usb') return t('keypad.trUsb')
  if (k === 'bt') return t('keypad.trBt')
  if (k === '2.4g') return t('keypad.tr24')
  return t('keypad.trUnknown')
}

const permLabel = (s: unknown): string => {
  const v = String(s ?? '').toLowerCase()
  if (permTone(v) === 'ok') return t('keypad.permOk')
  if (permTone(v) === 'err') return t('keypad.permFix')
  return t('keypad.permPending')
}

const permHint = (area: string, status: unknown): string =>
  t('keypad.permHint', { area, status: String(status ?? '') })

const kpSize = (kp: LogicalDevice): string => `${kp.cols ?? 4}×${kp.rows ?? 5}`

const layoutMapOf = (kp: LogicalDevice): Record<string, number> => {
  const hw = kp as LogicalDevice & { layout_map?: unknown; data?: unknown }
  try {
    const raw = (hw as any).layout_map
      ?? (typeof (hw as any).data === 'string' ? JSON.parse((hw as any).data)?.layout_map : (hw as any).data?.layout_map)
    return normalizeLayoutMap(raw)
  } catch {
    return {}
  }
}

const kpTotal = (kp: LogicalDevice): number =>
  Math.max(1, (kp.cols ?? 4) * (kp.rows ?? 5))
const mappedKeys = (kp: LogicalDevice): number => Object.keys(layoutMapOf(kp)).length

/** HID path base without the volatile suffix (`#handle:...` or trailing `#<hex>`).
 *  Helper paths rotate the handle on each reconnection; the orphan
 *  row keeps the base (MI_00) and thus links to the live group. */
const baseHwPath = (p: unknown): string | null => {
  if (typeof p !== 'string' || !p.trim()) return null
  const s = p.trim()
  const hi = s.indexOf('#handle:')
  if (hi >= 0) return s.slice(0, hi)
  const li = s.lastIndexOf('#')
  if (li > 0) {
    const tail = s.slice(li + 1)
    if (/^[0-9a-fA-F]+$/.test(tail) && !s.slice(li).includes('{') && !s.slice(li).includes('\\')) {
      return s.slice(0, li)
    }
  }
  return s
}

/** Only rows with an HW link count as linked. An orphan row
 *  after unlink (null hw_*) links to no group: if shown as
 *  Linked, the physical group would also come out free -> duplicated row. */
const boundKeypads = computed(() => keypads.value.filter((d) => hasHwBinding(d as any)))

/** Is any interface in the group already linked to a keypad?
 *  First by serial; with no serial, by VID:PID (the daemon matches
 *  the same way when recording); if the row is orphan (no vid/pid) but keeps
 *  `hw_path`, by path base (no `#handle:`). LIMITATION: identical
 *  twins with no serial share a visual row (indistinguishable);
 *  accepted and documented. */
const linkedKeypadIdFor = (members: InputKeyboard[]): string | null => {
  for (const kb of members) {
    const found = boundKeypads.value.find((d) => {
      const hw = d as LogicalDevice & { hw_serial?: string | null; hw_vid?: string | null; hw_pid?: string | null; hw_path?: string | null }
      if (kb.serial && hw.hw_serial && hw.hw_serial === kb.serial) return true
      if (kb.vid != null && kb.pid != null && hw.hw_vid != null && hw.hw_pid != null) {
        return String(hw.hw_vid).toLowerCase() === String(kb.vid).toLowerCase()
          && String(hw.hw_pid).toLowerCase() === String(kb.pid).toLowerCase()
      }
      const kbBase = baseHwPath((kb as { path?: unknown }).path)
      const hwBase = baseHwPath(hw.hw_path)
      if (kbBase && hwBase && kbBase === hwBase) return true
      return false
    })
    if (found) return found.id
  }
  return null
}

/** Compat: a single interface (the "assign now" toast carries the helper id). */
const linkedKeypadId = (kb: InputKeyboard): string | null => linkedKeypadIdFor([kb])

/* ---------- Unified rows ---------- */
interface UnifiedRow {
  key: string
  kind: 'deck' | 'keypad' | 'detected'
  name: string
  /** Short second line: model/size or mapped pills. */
  sub: string
  /** Third line: state / transport. */
  detail: string
  connected: boolean
  deckPath?: string
  deckModel?: string | null
  deckCols?: number | null
  deckRows?: number | null
  kp?: LogicalDevice
  /** User Virtual Deck (item 241): no HW gear; its settings live in
   *  the Virtual Decks subsection of this same screen. */
  virtualDeck?: boolean
  /** Group representative (name/id to show and adopt). */
  kb?: InputKeyboard
  /** Physical group (detected): all its interfaces for adopting/recording. */
  group?: KeyboardGroup
}

/** Detected grouped by physical device (one Razer with MI_00/MI_01 = 1 row). */
const kbGroups = computed<KeyboardGroup[]>(() => groupKeyboards(keyboards.value))

const deckRows = computed<UnifiedRow[]>(() => {
  // The same logical row can arrive via props AND via GET /devices
  // (logical): dedupe by stable id (merging non-null fields) or the same
  // deck renders twice.
  const byId = new Map<string, LogicalDevice>()
  for (const d of [...props.devices, ...logical.value]) {
    if (!d || d.kind !== 'deck' || !d.id) continue
    const prev = byId.get(d.id)
    if (!prev) { byId.set(d.id, d); continue }
    const merged: Record<string, unknown> = { ...(prev as any) }
    for (const [k, v] of Object.entries(d as any)) {
      if (v !== undefined && v !== null) merged[k] = v
    }
    merged.online = !!(prev.online || (d as any).online)
    byId.set(d.id, merged as LogicalDevice)
  }
  const logicalDecks = [...byId.values()]
  // Persisted evidence of a past successful connection: hw_path/geometry
  // are only filled by alignHardwareRowWithLiveGeometry (daemon) while the
  // driver reports a connected device. The seeded streamdeck-local row
  // (all null, created by ensureHardwareRow even with no hardware ever
  // plugged into this machine) has none and must not render as a
  // disconnected ghost. Rows are filtered at render only; nothing is
  // deleted from persistence.
  const hasEverConnected = (d: LogicalDevice): boolean =>
    !!d.online
    || !!String((d as any).hw_path ?? '').trim()
    || !!String(d.model ?? '').trim()
    || d.cols != null
    || d.rows != null
  const deckSub = (d: LogicalDevice): string => {
    if (isVirtualDeckDeviceId(d.id)) {
      return d.cols && d.rows
        ? `${t('bd.virtualDeckUserTitle')} · ${d.cols}×${d.rows}`
        : t('bd.virtualDeckUserTitle')
    }
    return d.cols && d.rows
      ? t('bd.deviceDeckSize', { model: (d.model ?? '').trim() || 'Stream Deck', cols: d.cols, rows: d.rows })
      : ((d.model ?? '').trim() || 'Stream Deck')
  }
  const rows: UnifiedRow[] = []
  const seenPaths = new Set<string>()
  if (streamdecks.value.length) {
    const matchedIds = new Set<string>()
    streamdecks.value.forEach((sd: any, i: number) => {
      const path = String(sd?.path ?? '')
      if (path) {
        if (seenPaths.has(path)) return
        seenPaths.add(path)
      }
      const model = String(sd?.model ?? '').trim() || 'Stream Deck'
      const cols = Number.isFinite(+sd?.cols) ? +sd.cols : null
      const rowsN = Number.isFinite(+sd?.rows) ? +sd.rows : null
      // Match by hw_path; the singleton hardware row (streamdeck-local,
      // the driver's fixed id) has hw_path=null until a first connection
      // aligns it, so also match it to the first unmatched live device —
      // otherwise live row + logical row render the same deck twice.
      let match = path
        ? logicalDecks.find((d) => !matchedIds.has(d.id) && String((d as any).hw_path ?? '') === path)
        : undefined
      if (!match) match = logicalDecks.find((d) => d.id === 'streamdeck-local' && !matchedIds.has(d.id))
      if (match) matchedIds.add(match.id)
      const name = match?.name || model
      const key = match?.id || (path ? `sd-${i}` : `deck-${i}`)
      const connected = !!path && path === connectedSdPath.value
      rows.push({
        key,
        kind: 'deck',
        name,
        sub: cols && rowsN
          ? t('bd.deviceDeckSize', { model, cols, rows: rowsN })
          : model,
        // The pill on the row already says the state (avoids a duplicated "Connected").
        detail: '',
        connected,
        deckPath: path,
        deckModel: model,
        deckCols: cols,
        deckRows: rowsN,
      })
    })
    // Logical decks with no physical presence: shown disconnected,
    // except never-connected ones (no persisted evidence).
    for (const d of logicalDecks) {
      if (matchedIds.has(d.id)) continue
      const hwPath = String((d as any).hw_path ?? '')
      if (hwPath && streamdecks.value.some((sd: any) => String(sd?.path ?? '') === hwPath)) continue
      if (hwPath && seenPaths.has(hwPath)) continue
      if (!hasEverConnected(d)) continue
      if (hwPath) seenPaths.add(hwPath)
      rows.push({
        key: d.id,
        kind: 'deck',
        name: d.name,
        sub: deckSub(d),
        detail: '',
        // Virtual Decks (item 241): presence is the WS link, not a HID path.
        connected: isVirtualDeckDeviceId(d.id) ? !!d.online : false,
        virtualDeck: isVirtualDeckDeviceId(d.id),
        deckPath: hwPath,
        deckModel: d.model,
        deckCols: d.cols,
        deckRows: d.rows,
      })
    }
  } else {
    for (const d of logicalDecks) {
      if (!hasEverConnected(d)) continue
      const hwPath = String((d as any).hw_path ?? '')
      if (hwPath && seenPaths.has(hwPath)) continue
      if (hwPath) seenPaths.add(hwPath)
      rows.push({
        key: d.id,
        kind: 'deck',
        name: d.name,
        sub: deckSub(d),
        detail: '',
        connected: !!d.online,
        virtualDeck: isVirtualDeckDeviceId(d.id),
        deckPath: hwPath,
        deckModel: d.model,
        deckCols: d.cols,
        deckRows: d.rows,
      })
    }
  }
  return rows
})

const unifiedRows = computed<UnifiedRow[]>(() => {
  const rows: UnifiedRow[] = [...deckRows.value]
  // Presence with the SAME criterion as linkedKeypadIdFor: a linked
  // row whose device is unplugged shows as Disconnected
  // (before it always showed Connected).
  const presentIds = new Set<string>()
  for (const g of kbGroups.value) {
    const id = linkedKeypadIdFor(g.members)
    if (id) presentIds.add(id)
  }
  for (const kp of boundKeypads.value) {
    rows.push({
      key: kp.id,
      kind: 'keypad',
      // If adopted with a fallback name and the live one already brings product,
      // the live one is shown (the saved one is untouched).
      name: liveNameForKeypad(kp as any, keyboards.value),
      sub: `${kpSize(kp)} · ${t('keypad.mappedCount', { n: mappedKeys(kp), total: kpTotal(kp) })}`,
      detail: t('bd.deviceLinked'),
      connected: presentIds.has(kp.id),
      kp,
    })
  }
  for (const g of kbGroups.value) {
    if (linkedKeypadIdFor(g.members)) continue
    rows.push({
      key: `kb-${g.rep.id}`,
      kind: 'detected',
      name: g.rep.name,
      sub: transportName(g.rep.transport),
      detail: t('keypad.tapToAdopt'),
      connected: false,
      kb: g.rep,
      group: g,
    })
  }
  return rows
})

const notifyDevicesChanged = () => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('bundeck:devices-changed'))
  }
}

const refresh = async (opts?: { reconnect?: boolean }): Promise<void> => {
  loadingKb.value = true
  kbError.value = ''
  try {
    const [kb, st, devs, sdList, sdStatus] = await Promise.all([
      fetchKeyboards(req).catch(() => null),
      fetchInputStatus(req).catch(() => null),
      // Logical rows (for the already-created keypad cards).
      req('/devices').catch(() => []),
      req('/devices/streamdeck').catch(() => []),
      req('/devices/streamdeck/status').catch(() => null),
    ])
    if (Array.isArray(devs)) logical.value = devs as LogicalDevice[]
    if (Array.isArray(sdList)) streamdecks.value = sdList as any[]
    else if (sdList && typeof sdList === 'object' && Array.isArray((sdList as any).devices)) {
      streamdecks.value = (sdList as any).devices as any[]
    }
    if (st && typeof st === 'object' && (st as any).permissions) {
      permissions.value = (st as any).permissions
    }
    if (sdStatus && typeof sdStatus === 'object') {
      const anySt = sdStatus as any
      if (typeof anySt.connectedDevice === 'string') connectedSdPath.value = anySt.connectedDevice
      if (anySt.permissions && typeof anySt.permissions === 'object') {
        permissions.value = anySt.permissions
      }
    }
    if (!kb) {
      kbError.value = t('keypad.daemonMissing')
      return
    }
    keyboards.value = kb.keyboards
    helper.value = kb.helper
    permissions.value = kb.permissions ?? {}
    // Manual refresh (Re-scan button): if there is no longer an official app
    // blocking but the deck is still disconnected (busy HID / USB not yet
    // ready), retry POST /connect once and re-read the status. Manual
    // only (opts.reconnect): background/WS refreshes do not reconnect.
    if (opts?.reconnect && sdStatus && typeof sdStatus === 'object') {
      try {
        const kind = conflictKind(sdStatus as any)
        if ((kind === 'none' || kind === 'hid-busy') && !(sdStatus as any).isConnected) {
          await req('/devices/streamdeck/connect', {
            method: 'POST',
            body: JSON.stringify({}),
          }).catch(() => null)
          const st2 = await req('/devices/streamdeck/status').catch(() => null)
          if (st2 && typeof st2 === 'object') {
            const anySt2 = st2 as any
            if (typeof anySt2.connectedDevice === 'string') connectedSdPath.value = anySt2.connectedDevice
            notifyDevicesChanged()
          }
        }
      } catch { /* the next refresh retries it */ }
    }
  } catch (e) {
    kbError.value = e instanceof Error ? e.message : String(e)
  } finally {
    loadingKb.value = false
  }
}

/** Icon of the detected row: mouse or keyboard per the heuristic
 *  shared with the helper (no hardcoding: uses `isMouseDevice`). */
const rowIsMouse = (row: UnifiedRow): boolean =>
  isMouseDevice({
    name: row.kb?.name,
    parentName: row.kb?.parentName,
    mi: row.kb?.mi,
    hasMouseSibling: row.kb?.hasMouseSibling,
  })

/** ONLY adoption path: the "Añadir y aprender" wizard (step 1 with
 *  the device preselected; the user presses a key or picks
 *  from the manual list and continues to name+design+recording). */
const adoptViaWizard = (kb: InputKeyboard): void => {
  wizardDevice.value = null
  wizardMap.value = {}
  preselect.value = null
  nextTick(() => {
    void wizard.value?.show({ step: 1, keyboard: kb }).then(() => {
      preselect.value = null
    })
  })
}

/** Wizard step 1: detect by pressing a key (or pick manually). */
const startWizard = (): void => {
  wizardDevice.value = null
  wizardMap.value = {}
  preselect.value = null
  void wizard.value?.show({ step: 1 }).then(() => {
    preselect.value = null
  })
}

/** Settings gear: opens the per-device dialog (deck or keypad). */
const openDeviceSettings = (row: UnifiedRow): void => {
  if (row.kind === 'deck') {
    deviceDialog.value?.show({
      kind: 'deck',
      path: row.deckPath ?? '',
      name: row.name,
      model: row.deckModel ?? null,
      cols: row.deckCols ?? null,
      rows: row.deckRows ?? null,
      connected: row.connected,
    })
    return
  }
  if (row.kind === 'keypad' && row.kp) {
    deviceDialog.value?.show({ ...(row.kp as object), online: (row.kp as any).online ?? row.connected, connected: row.connected } as any)
  }
}

/** "Editar / re-grabar teclas" from the dialog: direct step 3. */
const retrainById = (id: string): void => {
  const kp = keypads.value.find((d) => d.id === id)
  if (!kp) return
  retrain(kp)
}

const retrain = (kp: LogicalDevice): void => {
  // With no hardware link recording is a dead end (the daemon
  // cannot grab any device and the radar never detects): warn
  // and point to re-adopting from the detected list.
  if (!hasHwBinding(kp as any)) {
    emit('notify', t('keypad.noBinding', { name: kp.name }))
    return
  }
  wizardDevice.value = kp
  wizardMap.value = layoutMapOf(kp)
  preselect.value = null
  void wizard.value?.show({
    step: 3,
    deviceId: kp.id,
    deviceName: kp.name,
    cols: kp.cols ?? 4,
    rows: kp.rows ?? 5,
    map: wizardMap.value,
  }).then(() => {
    preselect.value = null
  })
}

const onDeviceChanged = async (): Promise<void> => {
  try {
    const devs = await req('/devices').catch(() => [])
    if (Array.isArray(devs)) logical.value = devs as LogicalDevice[]
  } catch { /* the list refreshes with the next event */ }
  notifyDevicesChanged()
}

/** Step 3 already persisted the map (inline PUT in the wizard): just refresh here. */
const onWizardSaved = async (m: Record<string, number>, deviceId: string): Promise<void> => {
  const id = deviceId || wizardDevice.value?.id
  if (!id) return
  try {
    const devs = await req('/devices').catch(() => [])
    if (Array.isArray(devs)) logical.value = devs as LogicalDevice[]
  } catch { /* the list refreshes with the next event */ }
  notifyDevicesChanged()
  emit('notify', t('keypad.mapSaved', { n: Object.keys(m).length }))
}

/** Step 2 adopted (created/updated) the row: refresh and notify. */
const onWizardAdopted = async (device: { id: string; name: string }): Promise<void> => {
  try {
    const devs = await req('/devices').catch(() => [])
    if (Array.isArray(devs)) logical.value = devs as LogicalDevice[]
  } catch { /* the list refreshes with the next event */ }
  notifyDevicesChanged()
  emit('notify', t('keypad.created', { name: device.name }))
}

const setUnassignedToast = (on: boolean) => {
  unassignedToast.value = on
  saveUnassignedToastPref(on)
}

/** External open (the "assign now" toast): by id or first keypad. */
const openById = (deviceId?: string | null, usage?: number | null) => {
  // `deviceId` can be the logical id or the helper id (`input.key` carries
  // the helper's): resolve to the linked keypad before falling back to the first.
  let target = (deviceId && keypads.value.find((d) => d.id === deviceId)) ?? null
  if (!target && deviceId) {
    const kb = keyboards.value.find((k) => k.id === deviceId)
    target = (kb && keypads.value.find((d) => d.id === linkedKeypadId(kb))) ?? null
  }
  target ??= keypads.value[0] ?? null
  if (!target) {
    emit('notify', t('keypad.noKeypadYet'))
    return
  }
  const u = usage != null && Number.isFinite(usage) ? usage : null
  retrainWithPreselect(target, u)
}

const retrainWithPreselect = (kp: LogicalDevice, pre: number | null) => {
  if (!hasHwBinding(kp as any)) {
    emit('notify', t('keypad.noBinding', { name: kp.name }))
    return
  }
  wizardDevice.value = kp
  wizardMap.value = layoutMapOf(kp)
  preselect.value = pre
  void wizard.value?.show({
    step: 3,
    deviceId: kp.id,
    deviceName: kp.name,
    cols: kp.cols ?? 4,
    rows: kp.rows ?? 5,
    map: wizardMap.value,
    preselect: pre,
  }).then(() => {
    preselect.value = null
  })
}

/** WS `input.devices` / `input.perm` -> refreshes the list and permissions. */
const onInputDevices = () => {
  void refresh()
}
const onInputPerm = (ev: Event) => {
  const p = (ev as CustomEvent).detail ?? {}
  if (p && typeof p === 'object') {
    permissions.value = { ...permissions.value, ...(p.permissions ?? p) }
  }
}

onMounted(() => {
  void refresh()
  if (typeof window !== 'undefined') {
    window.addEventListener('bundeck:input-devices', onInputDevices as EventListener)
    window.addEventListener('bundeck:input-perm', onInputPerm as EventListener)
    // Reloads rows when another client creates/unlinks keypads.
    window.addEventListener('bundeck:devices-changed', onInputDevices as EventListener)
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('bundeck:input-devices', onInputDevices as EventListener)
    window.removeEventListener('bundeck:input-perm', onInputPerm as EventListener)
    window.removeEventListener('bundeck:devices-changed', onInputDevices as EventListener)
  }
})

defineExpose({ refresh, openById })
</script>

<style scoped>
/* KeypadsPane (unified list): fidelity to the mockup (xs/sm typography,
   11px hints, rounded-2xl cards, 12-24px paddings). Indigo accent only on
   non-buttons; .bd-btn.bd-pri stay white via the theme. */
.bd-kp-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
}
.bd-kp-hero__txt { min-width: 0; }
.bd-kp-hero__title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bd-kp-hero__title h3 {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}
.bd-kp-hero__sub {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 18px;
  opacity: 0.75;
}
.bd-kp-cta {
  flex: none;
  font-size: 12px;
  font-weight: 600;
  min-height: 40px;
  padding: 8px 16px;
  border-radius: 12px;
}
.bd-kp-cta__ico { width: 16px; height: 16px; }
.bd-keypad-perms {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 12px;
}
/* Unified list: a single card with header, banner and rows (same
   system for decks, linked keypads and detected ones). */
.bd-kp-detected {
  border: 1px solid var(--bd-ln);
  border-radius: 16px;
  margin-top: 12px;
  overflow: hidden;
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.bd-kp-detected__hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--bd-ln);
  background: color-mix(in srgb, currentColor 4%, transparent);
}
.bd-kp-detected__hd b { font-size: 12px; font-weight: 500; }
.bd-kp-count {
  font-size: 11px;
  opacity: 0.6;
  font-variant-numeric: tabular-nums;
}
.bd-kp-refresh { margin-left: auto; font-size: 12px; }
.bd-kp-refresh svg { width: 14px; height: 14px; }
.bd-kp-live-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--bd-kb-ok, #34d399);
  flex-shrink: 0;
  animation: bd-kp-pulse 1.6s ease-in-out infinite;
}
@keyframes bd-kp-pulse { 50% { opacity: 0.45; } }
.bd-kp-banner {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 8px 16px;
  font-size: 11px;
  opacity: 0.75;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.07));
  border-bottom: 1px solid var(--bd-ln);
}
.bd-kp-banner svg {
  width: 14px;
  height: 14px;
  flex: none;
  color: var(--bd-kb-ac, #6366f1);
}
.bd-kp-alert { padding: 12px 16px; }
.bd-kp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.bd-kp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
}
.bd-kp-row + .bd-kp-row { border-top: 1px solid var(--bd-ln); }
.bd-kp-row:hover { background: color-mix(in srgb, currentColor 4%, transparent); }
.bd-kp-row__info { min-width: 0; flex: 1 1 auto; }
.bd-kp-row__namerow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bd-kp-row__namerow b { font-size: 12px; font-weight: 500; }
.bd-kp-ico {
  width: 36px;
  height: 36px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  flex: none;
  margin-top: 2px;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.14));
  color: var(--bd-kb-ac, #6366f1);
}
.bd-kp-ico svg { width: 20px; height: 20px; }
.bd-kp-ico--sm { width: 28px; height: 28px; margin-top: 0; }
.bd-kp-ico--sm svg { width: 15px; height: 15px; }
.bd-kp-pill {
  font-size: 10px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bd-kb-ac-soft, rgba(99, 102, 241, 0.14));
  color: var(--bd-kb-ac, #6366f1);
  white-space: nowrap;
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
.bd-kp-row__sub { margin: 2px 0 0; font-size: 11px; opacity: 0.6; }
.bd-kp-row__ctl { flex: none; }
/* Detected row: the adoption block spans the full width. */
.bd-kp-row__detected {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
}
.bd-kp-row__detected .bd-kp-row__btn { width: 100%; }
.bd-kp-row__btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 0;
  background: none;
  border: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.bd-keylearn-manual__go { color: var(--bd-kb-ac, #6366f1); font-weight: 700; }
/* Settings gear of the linked row. */
.bd-device-gear {
  width: 32px;
  height: 32px;
  border-radius: 10px;
  display: inline-grid;
  place-items: center;
}
.bd-device-gear svg { width: 17px; height: 17px; }
.bd-device-gear:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
/* "unassigned key" toast: subtle card with switch. */
.bd-kp-toast {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border: 1px solid var(--bd-ln);
  border-radius: 16px;
  padding: 16px;
  margin-top: 12px;
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.bd-kp-toast__txt b { font-size: 12px; font-weight: 500; display: block; }
.bd-kp-toast__txt p { margin: 2px 0 0; font-size: 11px; opacity: 0.7; max-width: 520px; }
</style>
