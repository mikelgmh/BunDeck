<template>
  <div class="bd-guide" data-cy="bd-studio-guide">
    <!-- Elección inicial de tipo (solo antes del primer paso) -->
    <template v-if="!picked">
      <h2 ref="titleEl" tabindex="-1" class="bd-guide-h2">{{ t('bd.studioGuidePickFirst') }}</h2>
      <div class="bd-guide-pick">
        <h4>{{ t('bd.studioStartMoment') }}</h4>
        <div class="bd-kindgrid">
          <button v-for="c in momentCards" :key="c.kind" type="button" class="bd-kindcard" :data-cy="`bd-guide-card-${c.kind}`" @click="pick(c.kind)">
            <component :is="c.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
            <span class="bd-kindcard-name">{{ c.name }}</span>
            <span class="bd-cap bd-kindcard-hint">{{ c.hint }}</span>
          </button>
        </div>
        <h4>{{ t('bd.studioStartHappens') }}</h4>
        <div class="bd-kindgrid">
          <button v-for="c in happenCards" :key="c.kind" type="button" class="bd-kindcard" :data-cy="`bd-guide-card-${c.kind}`" @click="pick(c.kind)">
            <component :is="c.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
            <span class="bd-kindcard-name">{{ c.name }}</span>
            <span class="bd-cap bd-kindcard-hint">{{ c.hint }}</span>
          </button>
        </div>
      </div>
      <div class="bd-guide-foot">
        <button type="button" class="bd-btn" data-cy="bd-guide-cancel" @click="emit('cancel')">{{ t('bd.webhookCancel') }}</button>
      </div>
    </template>

    <template v-else>
      <ol class="bd-guide-steps">
        <li v-for="(s, i) in STEPS" :key="s.id">
          <button
            type="button"
            :class="{ done: step > i + 1 && missing !== i + 1 }"
            :aria-current="step === i + 1 ? 'step' : undefined"
            :data-cy="`bd-guide-step-${s.id}`"
            @click="step = i + 1"
          >
            <span class="bd-guide-n">{{ step > i + 1 && missing !== i + 1 ? '✓' : i + 1 }}</span>
            {{ s.label }}
          </button>
        </li>
      </ol>
      <h2 ref="titleEl" tabindex="-1" class="bd-guide-h2">{{ STEPS[step - 1].label }}</h2>

      <p class="bd-recap" data-cy="bd-guide-recap">
        <span
          v-for="(chip, i) in recapChips"
          :key="i"
          class="bd-chip bd-recap-chip"
          :class="{ on: chip.ready }"
        >{{ chip.text }}</span>
      </p>

      <div class="bd-guide-body">
        <template v-if="step === 1">
          <StudioStep :icon="iconFor(draft.trigger?.kind)" :title="t('bd.studioStepWhen')">
            <TriggerBox :model-value="draft.trigger" @update:model-value="(v: any) => { draft.trigger = v }" />
            <template v-for="(tr, i) in draft.also ?? []" :key="i">
              <span class="bd-chip bd-studio-or" aria-hidden="true">{{ t('bd.studioOr') }}</span>
              <TriggerBox
                :model-value="tr"
                removable
                @update:model-value="(v: any) => { (draft.also as any[])[i] = v }"
                @remove="removeAlso(i)"
              />
            </template>
            <button
              v-if="(draft.also?.length ?? 0) < 4"
              type="button"
              class="bd-btn bd-guide-addtrigger"
              data-cy="bd-guide-add-trigger"
              @click="addAlso"
            >
              <Plus :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioAnotherTrigger') }}
            </button>
          </StudioStep>
          <StudioStep :icon="Funnel" :title="t('bd.studioStepOnlyIf')" :hint="draft.only?.cond ? undefined : t('bd.studioOnlyIfHint')">
            <div class="bd-fld">
              <input
                type="text"
                class="bd-inp bd-mono"
                spellcheck="false"
                :value="draft.only?.cond ?? ''"
                :placeholder="t('bd.studioCondLabel')"
                :aria-label="t('bd.studioCondLabel')"
                data-cy="bd-guide-only"
                @input="onOnlyInput"
              />
              <span v-if="onlyBadge" class="bd-cap" :class="{ 'bd-err': onlyBadge.error }">{{ onlyBadge.text }}</span>
            </div>
          </StudioStep>
        </template>

        <template v-else-if="step === 2">
          <StudioStep :icon="Zap" :title="t('bd.studioStepDo')">
            <ActionRows
              :model-value="rows"
              :plugins="plugins"
              :detailed="detailed"
              :available-pages="availablePages"
              :api-base="apiBase"
              :script-names="scriptNames"
              @update:model-value="(v: FlowRow[]) => { rows = v }"
              @test="(row: FlowRow) => emit('test-action', row)"
              @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
            />
          </StudioStep>
        </template>

        <template v-else>
          <StudioStep :icon="Pencil" :title="t('bd.studioGuideName')">
            <input
              type="text"
              class="bd-inp bd-guide-name"
              :value="nameDraft"
              :placeholder="autoName(draft, t, (ty) => actionLabelOf(ty, plugins))"
              :aria-label="t('bd.studioGuideName')"
              data-cy="bd-guide-name"
              @input="nameDraft = ($event.target as HTMLInputElement).value"
            />
          </StudioStep>
          <p v-if="missing" class="bd-cap bd-err" role="status" data-cy="bd-guide-missing">
            {{ missing === 1 ? t('bd.studioGuideNoTrigger') : t('bd.studioGuideNoAction') }}
          </p>
        </template>
      </div>

      <footer class="bd-guide-foot">
        <button v-if="step > 1" type="button" class="bd-btn" data-cy="bd-guide-back" @click="step--">
          <ChevronLeft :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioGuideBack') }}
        </button>
        <button type="button" class="bd-btn" data-cy="bd-guide-all" @click="emitShowAll">{{ t('bd.studioGuideAll') }}</button>
        <span class="bd-sp"></span>
        <button v-if="step < 3" type="button" class="bd-btn bd-pri" data-cy="bd-guide-next" @click="step++">
          {{ t('bd.studioGuideNext') }}<ChevronRight :size="14" stroke-width="1.75" aria-hidden="true" />
        </button>
        <button v-else-if="missing" type="button" class="bd-btn bd-pri" data-cy="bd-guide-fix" @click="step = missing">
          {{ t('bd.studioGuideFix') }}
        </button>
        <button v-else type="button" class="bd-btn bd-pri" data-cy="bd-guide-activate" @click="activate">
          <Power :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioGuideTurnOn') }}
        </button>
      </footer>
      <p v-if="errorText" class="bd-err" role="alert" data-cy="bd-guide-error">{{ errorText }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue'
import {
  Clock, Timer, Variable, GitBranch, Power, Funnel, Zap, Pencil,
  ChevronLeft, ChevronRight, Plus,
} from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { getEnv } from '../../../composables/useVars'
import { ev, fmt } from '../../../composables/useExpressions'
import { describeTrigger, isTriggerReady, autoName, actionLabelOf } from '../../../utils/automationText'
import { nodesToRows, rowsToNodes, type FlowRow } from '../../../utils/flowNodes'
import type { StudioAutomation } from '../../../composables/useAutomations'
import StudioStep from './StudioStep.vue'
import TriggerBox from './TriggerBox.vue'
import { freshTrigger, type CreatableKind } from '../../../utils/automationText'
import ActionRows from './ActionRows.vue'

const { t } = useI18nStore()

const props = withDefaults(defineProps<{
  plugins: any[]
  detailed?: any[]
  availablePages: Array<{ id: string; name: string; disabled?: boolean; disabledReason?: string }>
  apiBase?: string
  /** Nodos pre-rellenados en el paso Haz (p. ej. llamar a una secuencia). */
  presetNodes?: any[]
  scriptNames?: Record<string, string>
  /** Error del servidor al Activar (se muestra sin perder lo escrito). */
  errorText?: string
}>(), { detailed: () => [], apiBase: '', presetNodes: undefined, errorText: '' })

const emit = defineEmits<{
  (e: 'cancel'): void
  (e: 'activate', draft: StudioAutomation): void
  (e: 'show-all', draft: StudioAutomation): void
  (e: 'test-action', row: FlowRow): void
  (e: 'open-plugin-settings', pluginId: string): void
}>()

const picked = ref(false)
const step = ref(1)
const nameDraft = ref('')
const titleEl = ref<HTMLElement | null>(null)
const draft = ref<any>({
  name: '',
  enabled: false,
  trigger: null,
  nodes: [],
})
const rows = ref<FlowRow[]>(nodesToRows(props.presetNodes ?? []))

watch(step, () => nextTick(() => titleEl.value?.focus()))

const STEPS = computed(() => [
  { id: 'when', label: t('bd.studioGuideWhen') },
  { id: 'do', label: t('bd.studioGuideDo') },
  { id: 'finish', label: t('bd.studioGuideFinish') },
])

const momentCards = computed(() => [
  { kind: 'time' as const, icon: Clock, name: t('bd.studioCardTime'), hint: t('bd.studioCardTimeHint') },
  { kind: 'interval' as const, icon: Timer, name: t('bd.studioCardInterval'), hint: t('bd.studioCardIntervalHint') },
  { kind: 'start' as const, icon: Power, name: t('bd.studioCardStart'), hint: t('bd.studioCardStartHint') },
])
const happenCards = computed(() => [
  { kind: 'change' as const, icon: Variable, name: t('bd.studioCardChange'), hint: t('bd.studioCardChangeHint') },
  { kind: 'when' as const, icon: GitBranch, name: t('bd.studioCardWhen'), hint: t('bd.studioCardWhenHint') },
])

const ICONS: Record<string, any> = {
  time: Clock, interval: Timer, timer: Timer, change: Variable, var: Variable,
  when: GitBranch, start: Power, event: Zap, load: Clock,
}
const iconFor = (kind?: string) => ICONS[String(kind ?? '')] ?? Zap

function pick(kind: CreatableKind): void {
  draft.value.trigger = freshTrigger(kind)
  picked.value = true
  step.value = 1
  nextTick(() => titleEl.value?.focus())
}

function addAlso(): void {
  draft.value.also = [...(draft.value.also ?? []), freshTrigger('interval')]
}
function removeAlso(i: number): void {
  const also = [...(draft.value.also ?? [])]
  also.splice(i, 1)
  draft.value.also = also.length ? also : undefined
}

function onOnlyInput(e: Event): void {
  const v = (e.target as HTMLInputElement).value
  draft.value.only = v.trim() ? { cond: v } : undefined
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

/** 0 = todo listo; 1 = falta trigger listo; 2 = falta acción. */
const missing = computed(() => {
  const starts = [draft.value.trigger, ...(draft.value.also ?? [])]
  if (!draft.value.trigger || !starts.every((tr: any) => isTriggerReady(tr))) return 1
  if (!rows.value.length) return 2
  return 0
})

const recapChips = computed(() => {
  const chips: Array<{ text: string; ready: boolean }> = []
  for (const tr of [draft.value.trigger, ...(draft.value.also ?? [])]) {
    if (!tr) continue
    chips.push({ text: describeTrigger(tr, t), ready: isTriggerReady(tr) })
  }
  if (draft.value.only?.cond) chips.push({ text: String(draft.value.only.cond), ready: true })
  const live = rows.value.filter((r) => r.rowKind === 'readonly' || r.action.enabled !== false)
  for (const r of live.slice(0, 4)) {
    chips.push({
      text: r.rowKind === 'action' ? actionLabelOf(r.action.type, props.plugins) : r.label,
      ready: true,
    })
  }
  if (live.length > 4) chips.push({ text: `+${live.length - 4}`, ready: true })
  return chips
})

function buildDraft(enabled: boolean): StudioAutomation {
  const nodes = rowsToNodes(rows.value)
  const withName = { ...draft.value, nodes }
  return {
    ...withName,
    name: nameDraft.value.trim() || autoName(withName, t, (ty) => actionLabelOf(ty, props.plugins)),
    enabled,
  }
}

function activate(): void {
  if (missing.value) return
  emit('activate', buildDraft(true))
}

function emitShowAll(): void {
  // Ver todo = persistir como borrador desactivada y abrir el editor completo.
  if (!draft.value.trigger) return
  emit('show-all', buildDraft(false))
}
</script>

<style scoped>
.bd-guide {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  height: 100%;
  overflow-y: auto;
  padding: 22px 32px 48px;
  scrollbar-width: thin;
}
.bd-guide > * { width: 100%; max-width: 760px; }
.bd-guide-h2 {
  margin: 10px 0 0;
  font-size: 24px;
  font-weight: 600;
  outline: none;
}
.bd-guide-pick h4 {
  margin: 18px 0 8px;
  color: var(--bd-mu);
  font-size: 13px;
  font-weight: 500;
}
.bd-kindgrid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
}
.bd-kindcard {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 9px;
  align-items: center;
  padding: 12px 14px;
  border: 1px solid var(--bd-ln);
  border-radius: 12px;
  background: transparent;
  color: var(--bd-mu);
  text-align: left;
  cursor: pointer;
}
.bd-kindcard:hover { border-color: var(--bd-mu); color: var(--bd-ink); }
.bd-kindcard-name { font-weight: 500; color: var(--bd-ink); }
.bd-kindcard-hint { grid-column: 1 / -1; }
.bd-guide-steps {
  display: flex;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.bd-guide-steps li { flex: 1; }
.bd-guide-steps button {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 2px;
  border: 0;
  border-bottom: 2px solid var(--bd-ln);
  background: transparent;
  color: var(--bd-mu);
  font: inherit;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.bd-guide-steps button.done { border-color: var(--bd-ac); }
.bd-guide-steps button[aria-current='step'] { border-color: var(--bd-ac); color: var(--bd-ink); }
.bd-guide-n {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--bd-sf);
  font-size: 13px;
}
.bd-guide-steps button[aria-current='step'] .bd-guide-n,
.bd-guide-steps button.done .bd-guide-n {
  background: var(--bd-ac);
  color: var(--bd-bg);
}
.bd-recap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0;
}
.bd-recap-chip {
  height: auto;
  min-height: 30px;
  padding-block: 4px;
  color: var(--bd-mu);
  pointer-events: none;
}
.bd-recap-chip.on {
  background: var(--bd-ac);
  border-color: var(--bd-ac);
  color: var(--bd-bg);
}
.bd-guide-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.bd-guide-addtrigger { align-self: flex-start; }
.bd-guide-name { font-size: 16px; }
.bd-guide-foot {
  position: sticky;
  bottom: -48px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 14px 0;
  background: var(--bd-bg);
}
@media (max-width: 820px) {
  .bd-guide { padding: 16px 16px 32px; }
  .bd-guide-foot { bottom: 0; }
}
</style>
