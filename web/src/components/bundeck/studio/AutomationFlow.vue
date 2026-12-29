<template>
  <div class="bd-flow" data-cy="bd-studio-flow">
    <header class="bd-flow-head">
      <input
        class="bd-studio-name"
        :value="draft.name ?? ''"
        :placeholder="autoName(draft, t, (ty) => actionLabelOf(ty, plugins))"
        :aria-label="t('bd.studioAutomationName')"
        data-cy="bd-studio-name"
        @input="patch({ name: ($event.target as HTMLInputElement).value })"
      />
      <label class="bd-sw" :title="t('bd.studioTabAutomations')">
        <input
          type="checkbox"
          :checked="draft.enabled !== false"
          :aria-label="t('bd.studioTabAutomations')"
          data-cy="bd-studio-enabled"
          @change="patch({ enabled: ($event.target as HTMLInputElement).checked })"
        /><span></span>
      </label>
    </header>

    <div class="bd-flow-bar">
      <p class="bd-flow-status" role="status">
        <span class="bd-studio-dot" :class="statusDot" aria-hidden="true"></span>
        <span>{{ statusText }}</span>
        <span v-if="lastRun" class="bd-flow-last" :class="{ bad: lastRun.errors?.length }">
          {{ lastRun.errors?.length
            ? t('bd.studioLastRunFailed', { when: agoLabel(lastRun.at * 1000, t) })
            : t('bd.studioLastRunOk', { when: agoLabel(lastRun.at * 1000, t) }) }}
        </span>
      </p>
      <span class="bd-sp"></span>
      <button v-if="!running" type="button" class="bd-btn" data-cy="bd-studio-run" @click="emit('run')">
        <Play :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioRunNow') }}
      </button>
      <button v-else type="button" class="bd-btn" data-cy="bd-studio-stop" @click="emit('stop')">
        <Square :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioStop') }}
      </button>
      <button
        type="button"
        class="bd-ibtn"
        :aria-label="t('bd.studioDuplicate')"
        :title="t('bd.studioDuplicate')"
        data-cy="bd-studio-duplicate"
        @click="emit('duplicate')"
      >
        <Copy :size="16" stroke-width="1.75" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="bd-btn"
        :class="confirmDelete ? 'bd-dng' : ''"
        :aria-label="t('bd.studioDelete')"
        data-cy="bd-studio-delete"
        @click="onDeleteClick"
        @blur="confirmDelete = false"
      >
        <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />{{ confirmDelete ? t('bd.studioConfirm') : t('bd.studioDelete') }}
      </button>
    </div>

    <p v-if="lastRun?.errors?.length" class="bd-flow-error" role="alert" data-cy="bd-studio-flow-error">
      {{ sanitizeError(lastRun.errors[0]) }}
    </p>
    <p v-if="saveError" class="bd-flow-error" role="alert" data-cy="bd-studio-save-error">{{ saveError }}</p>
    <p v-if="(draft as any).review && draft.enabled === false" class="bd-flow-review" role="status" data-cy="bd-studio-review-banner">
      {{ t('bd.studioReviewBanner') }}
    </p>

    <div class="bd-flow-steps">
      <!-- Paso 1: Cuándo -->
      <StudioStep :icon="iconFor(draft.trigger?.kind)" :title="t('bd.studioStepWhen')" :error="errorStep === 0">
        <TriggerBox
          :model-value="draft.trigger"
          @update:model-value="(v: any) => patch({ trigger: v })"
        />
        <template v-for="(tr, i) in draft.also ?? []" :key="i">
          <span class="bd-chip bd-studio-or" aria-hidden="true">{{ t('bd.studioOr') }}</span>
          <TriggerBox
            :model-value="tr"
            removable
            @update:model-value="(v: any) => patchAlso(i, v)"
            @remove="removeAlso(i)"
          />
        </template>
        <button
          v-if="(draft.also?.length ?? 0) < MAX_ALSO"
          type="button"
          class="bd-btn bd-studio-addtrigger"
          data-cy="bd-studio-add-trigger"
          @click="addAlso"
        >
          <Plus :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioAnotherTrigger') }}
        </button>
      </StudioStep>

      <!-- Paso 2: Solo si -->
      <StudioStep
        :icon="Funnel"
        :title="t('bd.studioStepOnlyIf')"
        :hint="draft.only?.cond ? undefined : t('bd.studioOnlyIfHint')"
        :error="errorStep === 1"
      >
        <template v-if="draft.only?.cond" #aside>
          <button
            type="button"
            class="bd-ibtn"
            :aria-label="t('bd.studioRemoveFilter')"
            :title="t('bd.studioRemoveFilter')"
            data-cy="bd-studio-only-remove"
            @click="patch({ only: undefined })"
          >
            <X :size="14" stroke-width="1.75" aria-hidden="true" />
          </button>
        </template>
        <div class="bd-fld">
          <input
            type="text"
            class="bd-inp bd-mono"
            spellcheck="false"
            autocomplete="off"
            :value="draft.only?.cond ?? ''"
            :placeholder="t('bd.studioCondLabel')"
            :aria-label="t('bd.studioCondLabel')"
            data-cy="bd-studio-only-cond"
            @input="onOnlyInput"
          />
          <span v-if="onlyBadge" class="bd-cap" :class="{ 'bd-err': onlyBadge.error }" data-cy="bd-studio-only-badge">{{ onlyBadge.text }}</span>
        </div>
      </StudioStep>

      <!-- Paso 3: Haz -->
      <StudioStep :icon="Zap" :title="t('bd.studioStepDo')" :error="errorStep === 2">
        <ActionRows
          :model-value="rows"
          :plugins="plugins"
          :detailed="detailed"
          :available-pages="availablePages"
          :api-base="apiBase"
          :script-names="scriptNames"
          @update:model-value="onRows"
          @test="(row: any) => emit('test-action', row)"
          @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
        />
      </StudioStep>

      <!-- Paso 4: Repite -->
      <StudioStep :icon="Repeat" :title="t('bd.studioStepRepeat')" :error="errorStep === 3">
        <div class="bd-kindgrid bd-repeat-modes" role="radiogroup" :aria-label="t('bd.studioStepRepeat')">
          <button
            v-for="m in repeatModes"
            :key="m.id"
            type="button"
            role="radio"
            class="bd-kindcard"
            :class="{ on: repeatMode === m.id }"
            :aria-checked="repeatMode === m.id"
            :data-cy="`bd-studio-repeat-${m.id}`"
            @click="setRepeatMode(m.id)"
          >
            <component :is="m.icon" :size="16" stroke-width="1.75" aria-hidden="true" />
            <span class="bd-kindcard-name">{{ t(modeLabels[m.id]) }}</span>
          </button>
        </div>
        <template v-if="draft.repeat">
          <div v-if="draft.repeat.mode === 'until'" class="bd-repeat-fields">
            <div class="bd-fld">
              <label class="bd-lb" for="bd-rep-times">{{ t('bd.studioRepeatTimes') }}</label>
              <input id="bd-rep-times" type="number" class="bd-inp bd-triggerbox-num" min="1"
                :value="draft.repeat.times ?? ''" data-cy="bd-studio-repeat-times"
                @input="patchRepeat({ times: numOrUndef(($event.target as HTMLInputElement).value) })" />
            </div>
            <div class="bd-fld">
              <label class="bd-lb" for="bd-rep-seconds">{{ t('bd.studioRepeatSeconds') }}</label>
              <input id="bd-rep-seconds" type="number" class="bd-inp bd-triggerbox-num" min="0"
                :value="draft.repeat.seconds ?? ''" data-cy="bd-studio-repeat-seconds"
                @input="patchRepeat({ seconds: numOrUndef(($event.target as HTMLInputElement).value) })" />
            </div>
            <div class="bd-fld">
              <label class="bd-lb" for="bd-rep-cond">{{ t('bd.studioRepeatCond') }}</label>
              <input id="bd-rep-cond" type="text" class="bd-inp bd-mono" spellcheck="false"
                :value="draft.repeat.cond ?? ''" data-cy="bd-studio-repeat-cond"
                @input="patchRepeat({ cond: ($event.target as HTMLInputElement).value || undefined })" />
            </div>
          </div>
          <div class="bd-fld">
            <label class="bd-lb" for="bd-rep-pause">{{ t('bd.studioRepeatPause') }}</label>
            <input id="bd-rep-pause" type="number" class="bd-inp bd-triggerbox-num" min="0.05" max="3600" step="0.05"
              :value="draft.repeat.pauseSec ?? 1" data-cy="bd-studio-repeat-pause"
              @input="patchRepeat({ pauseSec: Math.max(0.05, Math.min(3600, Number(($event.target as HTMLInputElement).value) || 0.05)) })" />
          </div>
          <p v-if="draft.repeat.mode === 'until' && !untilHasCriterion" class="bd-err" role="alert" data-cy="bd-studio-repeat-need">
            {{ t('bd.studioRepeatNeedCriterion') }}
          </p>
        </template>
      </StudioStep>

      <!-- Paso 5: Opciones -->
      <StudioStep :icon="Settings" :title="t('bd.studioStepOptions')" :hint="t('bd.studioOptionsHint')">
        <div class="bd-fld">
          <label class="bd-lb" for="bd-opt-cooldown">{{ t('bd.studioCooldownLabel') }}</label>
          <input
            id="bd-opt-cooldown"
            type="number"
            class="bd-inp bd-triggerbox-num"
            min="0"
            :value="draft.cooldown ?? 0"
            data-cy="bd-studio-cooldown"
            @input="patch({ cooldown: Number(($event.target as HTMLInputElement).value) || undefined })"
          />
        </div>
        <div>
          <button
            type="button"
            class="bd-btn"
            :disabled="!hasNotifyAction"
            data-cy="bd-studio-add-notify"
            @click="addNotifyRow"
          >
            <Bell :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioAddNotify') }}
          </button>
        </div>
      </StudioStep>
    </div>

    <footer class="bd-flow-foot">
      <span class="bd-cap" role="status">{{ saveStatusText }}</span>
      <span class="bd-sp"></span>
      <button type="button" class="bd-btn" data-cy="bd-studio-save-template" @click="emit('save-as-template')">
        <Bookmark :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplSaveAs') }}
      </button>
      <button type="button" class="bd-btn bd-pri" :disabled="saving" data-cy="bd-studio-save" @click="emit('save')">
        {{ t('bd.studioSave') }}
      </button>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Clock, Timer, Variable, GitBranch, Power, Zap, Funnel, Repeat, Settings,
  Play, Square, Copy, Trash2, X, Plus, Bell, Check, Hourglass, Bookmark,
} from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { getEnv } from '../../../composables/useVars'
import { ev, fmt } from '../../../composables/useExpressions'
import { autoName, actionLabelOf, agoLabel } from '../../../utils/automationText'
import { nodesToRows, rowsToNodes, newActionRow, type FlowRow } from '../../../utils/flowNodes'
import type { StudioAutomation, AutomationRun } from '../../../composables/useAutomations'
import StudioStep from './StudioStep.vue'
import TriggerBox from './TriggerBox.vue'
import { freshTrigger } from '../../../utils/automationText'
import ActionRows from './ActionRows.vue'

const { t } = useI18nStore()

const MAX_ALSO = 4

const props = withDefaults(defineProps<{
  draft: StudioAutomation
  plugins: any[]
  detailed?: any[]
  availablePages: Array<{ id: string; name: string; disabled?: boolean; disabledReason?: string }>
  apiBase?: string
  lastRun?: AutomationRun
  running?: boolean
  dirty?: boolean
  saving?: boolean
  saveError?: string
  /** Paso (0..3) al que mapear el error de guardado, si el padre lo identificó. */
  errorStep?: number
  scriptNames?: Record<string, string>
}>(), { detailed: () => [], apiBase: '', running: false, dirty: false, saving: false })

const emit = defineEmits<{
  (e: 'patch', partial: Partial<StudioAutomation>): void
  (e: 'save'): void
  (e: 'save-as-template'): void
  (e: 'run'): void
  (e: 'stop'): void
  (e: 'duplicate'): void
  (e: 'delete'): void
  (e: 'test-action', row: FlowRow): void
  (e: 'open-plugin-settings', pluginId: string): void
}>()

const draft = computed(() => props.draft)
const rows = ref<FlowRow[]>(nodesToRows(props.draft.nodes))

watch(() => props.draft.id, () => {
  rows.value = nodesToRows(props.draft.nodes)
})

function patch(partial: Partial<StudioAutomation>): void {
  emit('patch', partial)
}

function onRows(next: FlowRow[]): void {
  rows.value = next
  patch({ nodes: rowsToNodes(next) })
}

const ICONS: Record<string, any> = {
  time: Clock, interval: Timer, timer: Timer, change: Variable, var: Variable,
  when: GitBranch, start: Power, event: Zap, load: Clock,
}
const iconFor = (kind?: string) => ICONS[String(kind ?? '')] ?? Zap

function patchAlso(i: number, v: any): void {
  const also = [...(draft.value.also ?? [])]
  also[i] = v
  patch({ also })
}
function removeAlso(i: number): void {
  const also = [...(draft.value.also ?? [])]
  also.splice(i, 1)
  patch({ also: also.length ? also : undefined })
}
function addAlso(): void {
  patch({ also: [...(draft.value.also ?? []), freshTrigger('interval')] })
}

const onlyBadge = computed(() => {
  const src = String(draft.value.only?.cond ?? '')
  if (!src.trim()) return null
  try {
    return { text: `${t('bd.studioCondNow')}: ${fmt(ev(src, getEnv()))}`, error: false }
  } catch (e: any) {
    return { text: String(e?.message ?? e), error: true }
  }
})

function onOnlyInput(e: Event): void {
  const v = (e.target as HTMLInputElement).value
  patch({ only: v.trim() ? { cond: v } : undefined })
}

// --- Repite ---
type RepeatMode = 'once' | 'again' | 'until'
const repeatMode = computed<RepeatMode>(() => {
  const r = draft.value.repeat
  return !r ? 'once' : r.mode === 'until' ? 'until' : 'again'
})
const repeatModes = [
  { id: 'once' as const, icon: Check },
  { id: 'again' as const, icon: Repeat },
  { id: 'until' as const, icon: Hourglass },
]
const modeLabels: Record<RepeatMode, string> = {
  once: 'bd.studioRepeatOnce', again: 'bd.studioRepeatAgain', until: 'bd.studioRepeatUntil',
}

function setRepeatMode(mode: RepeatMode): void {
  if (mode === repeatMode.value) return
  if (mode === 'once') patch({ repeat: undefined })
  else if (mode === 'again') patch({ repeat: { mode: 'again', pauseSec: draft.value.repeat?.pauseSec ?? 1 } })
  else patch({ repeat: { mode: 'until', pauseSec: draft.value.repeat?.pauseSec ?? 1, times: 10 } })
}
function patchRepeat(partial: Record<string, any>): void {
  const cur = { ...(draft.value.repeat ?? { mode: 'again' as const }) }
  for (const [k, v] of Object.entries(partial)) {
    if (v === undefined) delete (cur as any)[k]
    else (cur as any)[k] = v
  }
  patch({ repeat: cur })
}
function numOrUndef(v: string): number | undefined {
  const n = Number(v)
  return v.trim() === '' || !Number.isFinite(n) ? undefined : n
}
const untilHasCriterion = computed(() => {
  const r = draft.value.repeat
  return !!r && r.mode === 'until' && (r.times !== undefined || r.seconds !== undefined || !!String(r.cond ?? '').trim())
})

// --- Opciones: aviso como acción notify existente ---
const hasNotifyAction = computed(() =>
  (props.plugins ?? []).some((entry: any) => {
    const [pid, pdata] = Array.isArray(entry) ? entry : [entry?.id, entry]
    if (pid !== 'notify') return false
    return (pdata?.actions ?? []).some((a: any) => (Array.isArray(a) ? a[0] : a?.id) === 'show')
  }),
)
function addNotifyRow(): void {
  const row = newActionRow('notify.show')
  row.action.parameters = { title: '', message: '' }
  onRows([...rows.value, row])
}

// --- Estado / barra ---
const statusDot = computed(() => {
  if (props.running) return 'live'
  if (draft.value.enabled === false) return ''
  return props.lastRun?.errors?.length ? 'bad' : 'on'
})

function nextTimeText(): string | null {
  const tr = draft.value.trigger
  if (!tr || tr.kind !== 'time' || !/^\d{2}:\d{2}$/.test(String(tr.at ?? ''))) return null
  const [h, m] = String(tr.at).split(':').map(Number)
  const now = new Date()
  for (let add = 0; add < 8; add++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add, h, m)
    if (d <= now) continue
    const iso = ((d.getDay() + 6) % 7) + 1
    if (tr.days?.length && !tr.days.includes(iso)) continue
    return d.toLocaleString(undefined, { weekday: 'long', hour: '2-digit', minute: '2-digit' })
  }
  return null
}

const statusText = computed(() => {
  if (props.running) return t('bd.studioRunningNow')
  if (draft.value.enabled === false) {
    return (draft.value as any).review ? t('bd.studioCheckThenOn') : t('bd.studioPausedWontRun')
  }
  const next = nextTimeText()
  return next ? t('bd.studioNextRun', { when: next }) : t('bd.studioListening')
})

function sanitizeError(msg: unknown): string {
  return String(msg ?? '').split('\n')[0].slice(0, 300)
}

const saveStatusText = computed(() => {
  if (props.saving) return t('bd.studioSaving')
  if (props.saveError) return t('bd.studioSaveError')
  return props.dirty ? t('bd.studioUnsaved') : t('bd.studioSaved')
})

// --- Borrar en dos clics (patrón DeleteButton) ---
const confirmDelete = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | null = null
function onDeleteClick(): void {
  if (!confirmDelete.value) {
    confirmDelete.value = true
    if (confirmTimer) clearTimeout(confirmTimer)
    confirmTimer = setTimeout(() => { confirmDelete.value = false }, 3500)
    return
  }
  if (confirmTimer) clearTimeout(confirmTimer)
  confirmDelete.value = false
  emit('delete')
}
</script>

<style scoped>
.bd-flow {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  height: 100%;
  overflow-y: auto;
  padding: 22px 32px 48px;
  scrollbar-width: thin;
}
.bd-flow > * { width: 100%; max-width: 760px; }
.bd-flow-head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.bd-studio-name {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  padding: 4px 2px;
  border: 0;
  background: transparent;
  color: var(--bd-ink);
  font: inherit;
  font-size: 22px;
  font-weight: 600;
}
.bd-studio-name:focus { outline: 2px solid var(--bd-ac); outline-offset: 2px; border-radius: 6px; }
.bd-flow-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.bd-flow-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin: 0;
  color: var(--bd-mu);
  font-size: 13px;
}
.bd-flow-last.bad { color: #e5806f; }
.bd-flow-review {
  margin: 0;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--bd-as);
  color: var(--bd-ink);
  font-size: 13px;
}
.bd-flow-error {
  margin: 0;
  padding: 9px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, #e5806f 14%, transparent);
  color: #e5806f;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.bd-flow-steps {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 8px;
}
.bd-studio-or { align-self: flex-start; pointer-events: none; }
.bd-studio-addtrigger { align-self: flex-start; }
.bd-repeat-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.bd-repeat-fields .bd-fld { margin-bottom: 0; flex: 1 1 160px; }
.bd-flow-foot {
  position: sticky;
  bottom: -48px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 0;
  background: var(--bd-bg);
}
@media (max-width: 820px) {
  .bd-flow { padding: 16px 16px 32px; }
  .bd-flow-foot { bottom: 0; }
}
</style>
