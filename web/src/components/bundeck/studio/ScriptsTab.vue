<template>
  <div class="bd-scripts-split" data-cy="bd-studio-scripts">
    <div class="bd-scripts-list">
      <ul class="bd-scripts-rows" role="listbox" :aria-label="t('bd.studioTabSequences')">
        <li v-for="s in scripts" :key="s.id">
          <button
            type="button"
            role="option"
            class="bd-autorow"
            :class="{ on: s.id === selectedId }"
            :aria-selected="s.id === selectedId"
            :data-cy="`bd-studio-script-${s.id}`"
            @click="emit('select', s.id)"
          >
            <Play :size="18" stroke-width="1.75" aria-hidden="true" />
            <span class="bd-autorow-text">
              <span class="bd-autorow-name">{{ s.name || t('bd.studioTabSequences') }}</span>
              <span class="bd-cap bd-autorow-sub">{{ t('bd.studioSeqActions', { n: s.nodes?.length ?? 0 }) }}</span>
            </span>
          </button>
        </li>
      </ul>
      <button type="button" class="bd-btn bd-wide" data-cy="bd-studio-script-new" @click="emit('create')">
        <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioSeqNew') }}
      </button>
    </div>

    <div v-if="draft" class="bd-script-detail" data-cy="bd-studio-script-detail">
      <header class="bd-script-head">
        <input
          class="bd-studio-name"
          :value="draft.name"
          :aria-label="t('bd.studioAutomationName')"
          data-cy="bd-studio-script-name"
          @input="draft.name = ($event.target as HTMLInputElement).value; markDirty()"
        />
        <button
          type="button"
          class="bd-btn"
          :class="confirmDelete ? 'bd-dng' : ''"
          :data-cy="`bd-studio-script-delete`"
          @click="onDeleteClick"
          @blur="confirmDelete = false"
        >
          <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />{{ confirmDelete ? t('bd.studioConfirm') : t('bd.studioDelete') }}
        </button>
      </header>
      <p v-if="saveError" class="bd-flow-error" role="alert" data-cy="bd-studio-script-error">{{ saveError }}</p>

      <StudioStep :icon="Zap" :title="t('bd.studioSeqStepDo')">
        <ActionRows
          :model-value="rows"
          :plugins="plugins"
          :detailed="detailed"
          :available-pages="availablePages"
          :api-base="apiBase"
          :script-names="scriptNames"
          @update:model-value="onRows"
          @test="(row: FlowRow) => emit('test-action', row)"
          @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
        />
        <div class="bd-script-recordrow">
          <button
            type="button"
            class="bd-btn"
            :data-cy="`bd-studio-script-record`"
            @click="toggleRecord"
          >
            <component :is="recording ? Square : CircleDot" :size="14" stroke-width="1.75" aria-hidden="true" />
            {{ recording ? t('bd.studioSeqRecording') : t('bd.studioSeqRecord') }}
          </button>
          <span v-if="recordError" class="bd-cap bd-err" role="alert">{{ recordError }}</span>
        </div>
      </StudioStep>

      <StudioStep :icon="Play" :title="t('bd.studioSeqStepStart')" :hint="usedHint">
        <div v-if="usedByAutomations.length" class="bd-script-usedchips">
          <button
            v-for="a in usedByAutomations"
            :key="a.id"
            type="button"
            class="bd-chip"
            :data-cy="`bd-studio-script-usedby-${a.id}`"
            @click="emit('open-automation', a.id)"
          >
            <Zap :size="14" stroke-width="1.75" aria-hidden="true" />{{ a.name || a.id }}
          </button>
        </div>
        <p class="bd-cap">{{ t('bd.studioSeqNoButtonHint') }}</p>
        <div>
          <button type="button" class="bd-btn" data-cy="bd-studio-script-automate" @click="emit('automate', draft.id)">
            <Zap :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioSeqAutomate') }}
          </button>
        </div>
      </StudioStep>

      <footer class="bd-script-foot">
        <span class="bd-cap" role="status">{{ dirty ? t('bd.studioUnsaved') : t('bd.studioSaved') }}</span>
        <span class="bd-sp"></span>
        <button type="button" class="bd-btn" data-cy="bd-studio-script-save-template" @click="saveAsTemplate">
          <Bookmark :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplSaveAs') }}
        </button>
        <button type="button" class="bd-btn bd-pri" :disabled="saving" data-cy="bd-studio-script-save" @click="save">
          {{ t('bd.studioSave') }}
        </button>
      </footer>
    </div>
    <div v-else class="bd-script-empty">
      <p class="bd-cap">{{ t('bd.studioSeqEmpty') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Bookmark, CircleDot, Play, Plus, Square, Trash2, Zap } from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import {
  executeStudioAction,
  type StudioAutomation,
  type StudioScript,
} from '../../../composables/useAutomations'
import { nodesToRows, rowsToNodes, scriptRefsInNodes, newActionRow, type FlowRow } from '../../../utils/flowNodes'
import StudioStep from './StudioStep.vue'
import ActionRows from './ActionRows.vue'

const { t } = useI18nStore()

const props = withDefaults(defineProps<{
  scripts: StudioScript[]
  selectedId?: string
  automations: StudioAutomation[]
  plugins: any[]
  detailed?: any[]
  availablePages: Array<{ id: string; name: string; disabled?: boolean; disabledReason?: string }>
  apiBase: string
  saving?: boolean
  saveError?: string
}>(), { detailed: () => [], saving: false, saveError: '' })

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'create'): void
  (e: 'save', script: StudioScript): void
  (e: 'delete', id: string): void
  (e: 'save-as-template', script: StudioScript): void
  (e: 'automate', scriptId: string): void
  (e: 'open-automation', id: string): void
  (e: 'test-action', row: FlowRow): void
  (e: 'open-plugin-settings', pluginId: string): void
  (e: 'notify', message: string): void
}>()

const scriptNames = computed(() => Object.fromEntries(props.scripts.map((s) => [s.id, s.name])))

const draft = ref<StudioScript | null>(null)
const rows = ref<FlowRow[]>([])
const dirty = ref(false)
const confirmDelete = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | null = null
// --- Grabar macro (input-macro): acción play opaca al parar ---
const recording = ref(false)
const recordError = ref('')

watch(
  () => props.selectedId,
  (id) => {
    const s = props.scripts.find((x) => x.id === id) ?? props.scripts[0] ?? null
    draft.value = s ? (JSON.parse(JSON.stringify(s)) as StudioScript) : null
    rows.value = nodesToRows(s?.nodes ?? [])
    dirty.value = false
    confirmDelete.value = false
    recording.value = false
    recordError.value = ''
  },
  { immediate: true },
)

function markDirty(): void { dirty.value = true }

function onRows(next: FlowRow[]): void {
  rows.value = next
  markDirty()
}

const usedByAutomations = computed(() => {
  if (!draft.value) return []
  return props.automations.filter((a) => scriptRefsInNodes(a.nodes ?? []).includes(draft.value!.id))
})
const usedHint = computed(() => {
  const n = usedByAutomations.value.length
  if (!n) return t('bd.studioSeqUsedNone')
  if (n === 1) return t('bd.studioSeqUsedOnce')
  return t('bd.studioSeqUsedMany', { n })
})

function saveAsTemplate(): void {
  if (!draft.value) return
  emit('save-as-template', { ...draft.value, nodes: rowsToNodes(rows.value) })
}

function save(): void {
  if (!draft.value) return
  emit('save', { ...draft.value, nodes: rowsToNodes(rows.value) })
  dirty.value = false
}

function onDeleteClick(): void {
  if (!confirmDelete.value) {
    confirmDelete.value = true
    if (confirmTimer) clearTimeout(confirmTimer)
    confirmTimer = setTimeout(() => { confirmDelete.value = false }, 3500)
    return
  }
  if (confirmTimer) clearTimeout(confirmTimer)
  confirmDelete.value = false
  if (draft.value) emit('delete', draft.value.id)
}

function execResultMacro(res: any): any {
  return res?.result?.macro ?? res?.macro ?? res?.result?.result?.macro ?? null
}

async function toggleRecord(): Promise<void> {
  recordError.value = ''
  try {
    if (!recording.value) {
      await executeStudioAction(props.apiBase, {
        type: 'input-macro.record-start',
        parameters: { name: draft.value?.name ?? '' },
      })
      recording.value = true
      return
    }
    const res = await executeStudioAction(props.apiBase, {
      type: 'input-macro.record-stop',
      parameters: {},
    })
    recording.value = false
    const macro = execResultMacro(res)
    const macroId = macro?.id
    const warning = res?.result?.warning ?? res?.warning
    if (!macroId || macro?.eventCount === 0) {
      recordError.value = String(warning || t('bd.studioSeqEmpty'))
      return
    }
    const row = newActionRow('input-macro.play')
    row.action.parameters = { macroId, speed: 1, repetitions: 1 }
    onRows([...rows.value, row])
    emit('notify', t('bd.studioSeqRecorded'))
  } catch (e) {
    recording.value = false
    recordError.value = e instanceof Error ? e.message : String(e)
  }
}
</script>

<style scoped>
.bd-scripts-split {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  height: 100%;
  min-height: 0;
}
.bd-scripts-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  padding: 16px 12px;
  border-right: 1px solid var(--bd-ln);
}
.bd-scripts-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  scrollbar-width: thin;
}
.bd-autorow {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  min-height: 52px;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--bd-ink);
  text-align: left;
  cursor: pointer;
}
.bd-autorow:hover { background: var(--bd-sf); }
.bd-autorow.on { background: var(--bd-as); border-color: var(--bd-ln); }
.bd-autorow-text { display: flex; flex: 1; flex-direction: column; gap: 2px; min-width: 0; }
.bd-autorow-name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bd-script-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  padding: 22px 32px 48px;
  scrollbar-width: thin;
}
.bd-script-detail > * { width: 100%; max-width: 760px; }
.bd-script-head { display: flex; align-items: center; gap: 12px; }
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
.bd-flow-error {
  margin: 0;
  padding: 9px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, #e5806f 14%, transparent);
  color: #e5806f;
  font-size: 13px;
}
.bd-script-recordrow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.bd-script-usedchips { display: flex; flex-wrap: wrap; gap: 6px; }
.bd-script-foot {
  position: sticky;
  bottom: -48px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 0;
  background: var(--bd-bg);
}
.bd-script-empty { padding: 32px; }
@media (max-width: 820px) {
  .bd-scripts-split { display: block; overflow-y: auto; }
  .bd-scripts-list { border-right: 0; border-bottom: 1px solid var(--bd-ln); }
  .bd-scripts-rows { max-height: 172px; }
  .bd-script-detail { padding: 16px 16px 32px; overflow: visible; }
  .bd-script-foot { bottom: 0; }
}
</style>
