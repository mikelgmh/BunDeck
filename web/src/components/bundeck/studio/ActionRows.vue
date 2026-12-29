<template>
  <div class="bd-actionrows" data-cy="bd-studio-actionrows">
    <p v-if="!rows.length" class="bd-cap" data-cy="bd-studio-actions-empty">{{ t('bd.studioNoActionsYet') }}</p>
    <template v-for="(row, i) in rows" :key="row.key">
      <ActionCard
        v-if="row.rowKind === 'action'"
        :action="row.action"
        :index="i"
        :plugins="plugins"
        :available-pages="availablePages"
        :api-base="apiBase"
        @update-param="(idx: number, k: string, v: any) => updateParam(idx, k, v)"
        @update-params="(idx: number, params: any) => updateParams(idx, params)"
        @remove="(idx: number) => removeRow(idx)"
        @toggle-enabled="(idx: number) => toggleRow(idx)"
        @test="(idx: number) => emit('test', rows[idx])"
        @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
      />
      <div v-else class="bd-readonly-row" :data-cy="`bd-studio-readonly-${i}`">
        <FileCode2 :size="16" stroke-width="1.75" aria-hidden="true" />
        <span class="bd-readonly-label bd-mono">{{ readonlyLabel(row) }}</span>
        <span class="bd-cap">{{ t('bd.studioReadonlyNode') }}</span>
        <span class="bd-sp"></span>
        <button
          type="button"
          class="bd-ibtn"
          :aria-label="t('bd.delete')"
          :title="t('bd.delete')"
          @click="removeRow(i)"
        >
          <X :size="16" stroke-width="1.75" aria-hidden="true" />
        </button>
      </div>
    </template>
    <button type="button" class="bd-btn bd-wide bd-studio-addaction" data-cy="bd-studio-add-action" @click="palette?.show()">
      <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioAddAction') }}
    </button>
    <ActionCommandPalette
      ref="palette"
      :plugins="plugins"
      :detailed="detailed"
      @pick="onPick"
      @open-plugin-settings="(id: string) => emit('open-plugin-settings', id)"
      @close="() => {}"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { FileCode2, Plus, X } from 'lucide-vue-next'
import ActionCard from '../ActionCard.vue'
import { useI18nStore } from '../../../composables/useI18n'
import { newActionRow, type FlowRow } from '../../../utils/flowNodes'

const ActionCommandPalette = defineAsyncComponent(() => import('../ActionCommandPalette.vue'))

const { t } = useI18nStore()

const props = withDefaults(defineProps<{
  modelValue: FlowRow[]
  plugins: any[]
  detailed?: any[]
  availablePages: Array<{ id: string; name: string; disabled?: boolean; disabledReason?: string }>
  apiBase?: string
  /** id de script → nombre visible (para filas script de solo lectura). */
  scriptNames?: Record<string, string>
}>(), { detailed: () => [], apiBase: '', scriptNames: undefined })

const emit = defineEmits<{
  (e: 'update:modelValue', rows: FlowRow[]): void
  (e: 'test', row: FlowRow): void
  (e: 'open-plugin-settings', pluginId: string): void
}>()

const palette = ref<{ show: () => void } | null>(null)
const rows = computed(() => props.modelValue)

function cloneRows(): FlowRow[] {
  return props.modelValue.map((r) => (r.rowKind === 'action'
    ? { ...r, action: { ...r.action, parameters: { ...(r.action.parameters ?? {}) } } }
    : { ...r }))
}

function updateParam(idx: number, key: string, value: any): void {
  const rows = cloneRows()
  const row = rows[idx]
  if (row?.rowKind !== 'action') return
  row.action.parameters = { ...row.action.parameters, [key]: value }
  emit('update:modelValue', rows)
}

function updateParams(idx: number, params: Record<string, any>): void {
  const rows = cloneRows()
  const row = rows[idx]
  if (row?.rowKind !== 'action') return
  row.action.parameters = { ...params }
  emit('update:modelValue', rows)
}

function removeRow(idx: number): void {
  const rows = cloneRows()
  rows.splice(idx, 1)
  emit('update:modelValue', rows)
}

function toggleRow(idx: number): void {
  const rows = cloneRows()
  const row = rows[idx]
  if (row?.rowKind !== 'action') return
  row.action.enabled = row.action.enabled === false ? true : false
  emit('update:modelValue', rows)
}

function onPick(type: string): void {
  emit('update:modelValue', [...cloneRows(), newActionRow(type)])
}

function readonlyLabel(row: Extract<FlowRow, { rowKind: 'readonly' }>): string {
  const node = row.node
  if (node?.kind === 'script' && typeof node.scriptId === 'string') {
    return props.scriptNames?.[node.scriptId] ?? row.label
  }
  return row.label
}
</script>

<style scoped>
.bd-actionrows {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.bd-readonly-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 1px dashed var(--bd-ln);
  border-radius: 12px;
  color: var(--bd-mu);
}
.bd-readonly-label { color: var(--bd-ink); font-size: 13px; overflow-wrap: anywhere; }
.bd-studio-addaction { margin-top: 2px; }
</style>
