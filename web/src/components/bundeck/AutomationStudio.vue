<template>
  <dialog
    ref="dialogEl"
    class="bd-dlg bd-studio"
    :aria-label="t('bd.studioTitle')"
    data-cy="bd-studio-dialog"
    @close="onDialogClose"
  >
    <div class="bd-studio-shell">
      <header class="bd-studio-top">
        <button ref="backBtn" type="button" class="bd-btn" data-cy="bd-studio-back" @click="close">
          <ChevronLeft :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioBack') }}
        </button>
        <h1 class="bd-studio-title">
          <Zap :size="18" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTitle') }}
        </h1>
        <span class="bd-studio-saveind" :class="saveIndClass" role="status">
          <span class="bd-studio-dot" :class="saveIndDot" aria-hidden="true"></span>{{ saveIndText }}
        </span>
      </header>

      <nav class="bd-studio-nav" :aria-label="t('bd.studioTitle')">
        <button
          v-for="tabDef in tabs"
          :key="tabDef.id"
          type="button"
          class="bd-studio-tab"
          :class="{ on: tab === tabDef.id }"
          :aria-current="tab === tabDef.id ? 'page' : undefined"
          :data-cy="`bd-studio-tab-${tabDef.id}`"
          :data-tab="tabDef.id"
          @click="go(tabDef.id)"
        >
          <component :is="tabDef.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
          <span class="bd-studio-tab-label">{{ tabDef.label }}</span>
          <span v-if="tabDef.count" class="bd-studio-count">{{ tabDef.count }}</span>
          <span
            v-if="tabDef.id === 'history' && activityApi.failedToday.value > 0"
            class="bd-studio-dot bad"
            :title="t('bd.studioFailedToday', { n: activityApi.failedToday.value })"
            aria-hidden="true"
          ></span>
        </button>
        <p class="bd-cap bd-studio-note">
          <Zap :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioRunsInBackground') }}
        </p>
      </nav>

      <main class="bd-studio-main">
        <!-- Automatizaciones: lista + detalle/guía -->
        <div v-if="tab === 'automations'" class="bd-studio-split">
          <div class="bd-studio-listcol">
            <AutomationList
              :automations="automations"
              :selected-id="selectedAutoId"
              :runs="activityApi.activity.value.runs"
              :running="activityApi.activity.value.running"
              @select="selectAutomation"
              @new="openGuide()"
              @templates="go('templates')"
            />
          </div>
          <div class="bd-studio-detailcol">
            <AutomationGuide
              v-if="guideOpen"
              :key="`guide-${guideSeq}`"
              :plugins="plugins"
              :detailed="detailed"
              :available-pages="availablePages"
              :api-base="apiBase"
              :preset-nodes="guidePresetNodes"
              :script-names="scriptNames"
              :error-text="guideError"
              @cancel="closeGuide"
              @activate="onGuideActivate"
              @show-all="onGuideShowAll"
              @test-action="onTestAction"
              @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
            />
            <AutomationFlow
              v-else-if="draft"
              :key="draft.id"
              :draft="draft"
              :plugins="plugins"
              :detailed="detailed"
              :available-pages="availablePages"
              :api-base="apiBase"
              :last-run="activityApi.lastByAutomation(draft.id)"
              :running="activityApi.activity.value.running.includes(draft.id)"
              :dirty="dirty"
              :saving="saving"
              :save-error="saveError"
              :error-step="errorStep"
              :script-names="scriptNames"
              @patch="onPatch"
              @save="saveDraft"
              @save-as-template="saveAutomationAsTemplate"
              @run="runDraft"
              @stop="stopDraft"
              @duplicate="duplicateDraft"
              @delete="deleteDraft"
              @test-action="onTestAction"
              @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
            />
            <div v-else class="bd-studio-empty">
              <span class="bd-studio-empty-icon" aria-hidden="true">
                <Zap :size="26" stroke-width="1.5" />
              </span>
              <h3>{{ t('bd.studioTabAutomations') }}</h3>
              <p>{{ t('bd.studioGuidePickFirst') }}</p>
              <button type="button" class="bd-btn bd-pri" data-cy="bd-studio-empty-new" @click="openGuide()">
                <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioNewAutomation') }}
              </button>
            </div>
          </div>
        </div>

        <ScriptsTab
          v-else-if="tab === 'sequences'"
          :scripts="scripts"
          :selected-id="selectedScriptId"
          :automations="automations"
          :plugins="plugins"
          :detailed="detailed"
          :available-pages="availablePages"
          :api-base="apiBase"
          :saving="scriptSaving"
          :save-error="scriptSaveError"
          @select="(id: string) => { selectedScriptId = id }"
          @create="createScript"
          @save="saveScript"
          @save-as-template="saveScriptAsTemplate"
          @delete="deleteScript"
          @automate="onAutomateScript"
          @open-automation="openAutomation"
          @test-action="onTestAction"
          @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
          @notify="(m: string) => emit('notify', m)"
        />

        <ApisTab
          v-else-if="tab === 'apis'"
          :api-base="apiBase"
          @count="(n: number) => { apisCount = n }"
          @open-button="onOpenApiButton"
          @close-hint="onApisCloseHint"
        />

        <div v-else-if="tab === 'webhooks'" class="bd-studio-webhooks">
          <WebhooksPane
            :api-base="apiBase"
            :plugins="plugins"
            :detailed="detailed"
            @notify="(m: string) => emit('notify', m)"
          />
        </div>

        <TemplatesTab
          v-else-if="tab === 'templates'"
          :detailed="detailed"
          :plugins="plugins"
          :user-templates="userTemplates"
          @use="installTemplate"
          @use-user="installUserTemplate"
          @delete-user="deleteUserTemplate"
          @enable-plugin="(pid: string) => emit('enable-plugin', pid)"
          @open-plugin-settings="(pid: string) => emit('open-plugin-settings', pid)"
          @goto-automations="go('automations')"
        />

        <HistoryTab
          v-else-if="tab === 'history'"
          :runs="activityApi.activity.value.runs"
          @open-automation="openAutomation"
          @goto-automations="go('automations')"
        />
      </main>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, toRef } from 'vue'
import {
  Activity, ChevronLeft, Globe, Play, Sparkles, Webhook, Zap, Plus,
} from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import { useAutomationActivity } from '../../composables/useAutomationActivity'
import {
  fetchAutomations, createAutomation, updateAutomation, deleteAutomation,
  runAutomationNow, stopAutomation, fetchScripts, createScript as apiCreateScript,
  updateScript as apiUpdateScript, deleteScript as apiDeleteScript,
  executeStudioAction, fetchUserTemplates, saveUserTemplates,
  type StudioAutomation, type StudioScript, type ApiSourceHit, type UserTemplate,
} from '../../composables/useAutomations'
import type { AutomationTemplate } from '../../automationTemplates'
import type { FlowRow } from '../../utils/flowNodes'
import AutomationList from './studio/AutomationList.vue'
import AutomationFlow from './studio/AutomationFlow.vue'
import AutomationGuide from './studio/AutomationGuide.vue'
import ScriptsTab from './studio/ScriptsTab.vue'
import ApisTab from './studio/ApisTab.vue'
import HistoryTab from './studio/HistoryTab.vue'
import TemplatesTab from './studio/TemplatesTab.vue'

const WebhooksPane = defineAsyncComponent(() => import('./WebhooksPane.vue'))

const { t } = useI18nStore()

export interface StudioJump {
  tab?: StudioTab
  id?: string
  /** Nodos pren-rellenados al abrir la guía (desde Secuencias). */
  guideNodes?: any[]
}

type StudioTab = 'automations' | 'sequences' | 'apis' | 'webhooks' | 'templates' | 'history'

const props = withDefaults(defineProps<{
  apiBase: string
  plugins: any[]
  detailed?: any[]
  availablePages: Array<{ id: string; name: string; disabled?: boolean; disabledReason?: string }>
}>(), { detailed: () => [], availablePages: () => [] })

const emit = defineEmits<{
  (e: 'notify', message: string): void
  (e: 'open-button', hit: ApiSourceHit): void
  (e: 'open-plugin-settings', pluginId: string): void
  (e: 'enable-plugin', pluginId: string): void
}>()

const dialogEl = ref<HTMLDialogElement | null>(null)
const backBtn = ref<HTMLElement | null>(null)
const invoker = ref<HTMLElement | null>(null)
const open = ref(false)
const tab = ref<StudioTab>('automations')

const automations = ref<StudioAutomation[]>([])
const scripts = ref<StudioScript[]>([])
const selectedAutoId = ref<string | undefined>(undefined)
const selectedScriptId = ref<string | undefined>(undefined)
const draft = ref<StudioAutomation | null>(null)
const dirty = ref(false)
const saving = ref(false)
const saveError = ref('')
const errorStep = ref<number | undefined>(undefined)
const apisCount = ref(0)

const guideOpen = ref(false)
const guidePresetNodes = ref<any[] | undefined>(undefined)
const guideSeq = ref(0)
const guideError = ref('')

const scriptSaving = ref(false)
const scriptSaveError = ref('')
const userTemplates = ref<UserTemplate[]>([])

const activityApi = useAutomationActivity(toRef(props, 'apiBase'), open)

const scriptNames = computed(() => Object.fromEntries(scripts.value.map((s) => [s.id, s.name])))

/** Clon plano para borradores (los proxies reactivos no aceptan structuredClone). */
const clonePlain = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

const tabs = computed(() => [
  { id: 'automations' as const, icon: Zap, label: t('bd.studioTabAutomations'), count: automations.value.length },
  { id: 'sequences' as const, icon: Play, label: t('bd.studioTabSequences'), count: scripts.value.length },
  { id: 'apis' as const, icon: Globe, label: t('bd.studioTabApis'), count: apisCount.value },
  { id: 'webhooks' as const, icon: Webhook, label: t('bd.studioTabWebhooks'), count: 0 },
  { id: 'templates' as const, icon: Sparkles, label: t('bd.studioTabTemplates'), count: 0 },
  { id: 'history' as const, icon: Activity, label: t('bd.studioTabHistory'), count: 0 },
])

const saveIndText = computed(() => {
  if (saving.value) return t('bd.studioSaving')
  if (saveError.value) return t('bd.studioSaveError')
  return dirty.value ? t('bd.studioUnsaved') : t('bd.studioSaved')
})
const saveIndClass = computed(() => (saving.value ? 'is-saving' : saveError.value ? 'is-error' : dirty.value ? 'is-dirty' : 'is-saved'))
const saveIndDot = computed(() => (saveError.value ? 'bad' : saving.value ? 'live' : dirty.value ? '' : 'on'))

function go(next: StudioTab): void {
  tab.value = next
}

async function loadAll(): Promise<void> {
  try {
    const [autos, scrs] = await Promise.all([
      fetchAutomations(props.apiBase).catch(() => []),
      fetchScripts(props.apiBase).catch(() => []),
    ])
    automations.value = autos
    scripts.value = scrs
    userTemplates.value = await fetchUserTemplates(props.apiBase).catch(() => [])
    if (!selectedAutoId.value && autos.length) selectedAutoId.value = autos[0].id
    if (!selectedScriptId.value && scrs.length) selectedScriptId.value = scrs[0].id
    syncDraftFromSelection()
  } catch { /* best-effort: la shell queda con lo que haya */ }
}

function syncDraftFromSelection(): void {
  const found = automations.value.find((a) => a.id === selectedAutoId.value)
  draft.value = found ? clonePlain(found) : null
  dirty.value = false
  saveError.value = ''
  errorStep.value = undefined
}

function selectAutomation(id: string): void {
  guideOpen.value = false
  selectedAutoId.value = id
  syncDraftFromSelection()
}

function openAutomation(id: string): void {
  go('automations')
  selectAutomation(id)
}

function show(jump?: StudioJump): void {
  if (dialogEl.value?.open) return
  invoker.value = (document.activeElement as HTMLElement | null) ?? null
  if (jump?.tab) tab.value = jump.tab
  if (jump?.id) {
    if (tab.value === 'sequences') selectedScriptId.value = jump.id
    else selectedAutoId.value = jump.id
  }
  if (jump?.guideNodes) {
    guidePresetNodes.value = jump.guideNodes
    guideSeq.value += 1
    guideOpen.value = true
    guideError.value = ''
    tab.value = 'automations'
  }
  dialogEl.value?.showModal()
  open.value = true
  try { history.replaceState(null, '', '#automations') } catch { /* noop */ }
  void loadAll()
  nextTick(() => backBtn.value?.focus())
}

function close(): void {
  dialogEl.value?.close()
}

function onDialogClose(): void {
  open.value = false
  guideOpen.value = false
  guidePresetNodes.value = undefined
  try { history.replaceState(null, '', location.pathname + location.search) } catch { /* noop */ }
  invoker.value?.focus?.()
}

defineExpose({ show, close })

// --- Borrador del editor Flow ---
function onPatch(partial: Partial<StudioAutomation>): void {
  if (!draft.value) return
  const next: any = { ...draft.value }
  for (const [k, v] of Object.entries(partial)) {
    if (v === undefined) delete next[k]
    else next[k] = v
  }
  // nodes llega ya convertido por AutomationFlow (rowsToNodes).
  draft.value = next
  dirty.value = true
}

function mapErrorStep(msg: string): number | undefined {
  if (/repeat/i.test(msg)) return 3
  if (/only/i.test(msg)) return 1
  if (/[Cc]iclo/.test(msg)) return 2
  if (/trigger|everyMin|everySec|days|holdSec|varName|at debe/i.test(msg)) return 0
  return undefined
}

async function saveDraft(): Promise<void> {
  if (!draft.value || saving.value) return
  saving.value = true
  saveError.value = ''
  try {
    const saved = await updateAutomation(props.apiBase, draft.value)
    const i = automations.value.findIndex((a) => a.id === saved.id)
    if (i >= 0) automations.value[i] = saved
    draft.value = clonePlain(saved)
    dirty.value = false
    errorStep.value = undefined
    emit('notify', t('bd.studioSavedOk'))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    saveError.value = msg
    errorStep.value = mapErrorStep(msg)
  } finally {
    saving.value = false
  }
}

async function runDraft(): Promise<void> {
  if (!draft.value) return
  try {
    const res = await runAutomationNow(props.apiBase, draft.value.id)
    if (res?.skipped === 'busy') emit('notify', t('bd.studioRunningNow'))
    else if (res?.skipped === 'conditions') emit('notify', String(res.errors?.[0] ?? res.skipped))
    else if (res?.errors?.length) emit('notify', String(res.errors[0]))
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
  void activityApi.reload()
}

async function stopDraft(): Promise<void> {
  if (!draft.value) return
  try {
    await stopAutomation(props.apiBase, draft.value.id)
  } catch { /* best-effort */ }
  void activityApi.reload()
}

async function duplicateDraft(): Promise<void> {
  if (!draft.value) return
  try {
    const source = automations.value.find((a) => a.id === draft.value!.id) ?? draft.value
    const created = await createAutomation(props.apiBase, {
      ...clonePlain(source),
      id: undefined,
      name: t('bd.studioCopyOf', { name: source.name || draft.value!.name }),
      enabled: false,
    } as any)
    automations.value = [created, ...automations.value]
    selectedAutoId.value = created.id
    syncDraftFromSelection()
    emit('notify', t('bd.studioDuplicated'))
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

async function deleteDraft(): Promise<void> {
  if (!draft.value) return
  const id = draft.value.id
  try {
    await deleteAutomation(props.apiBase, id)
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
    return
  }
  automations.value = automations.value.filter((a) => a.id !== id)
  selectedAutoId.value = automations.value[0]?.id
  syncDraftFromSelection()
  emit('notify', t('bd.studioDeleted'))
  void activityApi.reload()
}

async function onTestAction(row: FlowRow): Promise<void> {
  if (row.rowKind !== 'action') return
  try {
    await executeStudioAction(props.apiBase, { type: row.action.type, parameters: row.action.parameters ?? {} })
    emit('notify', t('bd.studioTestActionOk'))
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

// --- Guía ---
function openGuide(nodes?: any[]): void {
  guidePresetNodes.value = nodes
  guideSeq.value += 1
  guideError.value = ''
  guideOpen.value = true
}

function closeGuide(): void {
  guideOpen.value = false
  guidePresetNodes.value = undefined
  guideError.value = ''
}

async function onGuideActivate(d: StudioAutomation): Promise<void> {
  guideError.value = ''
  try {
    const created = await createAutomation(props.apiBase, d as any)
    automations.value = [created, ...automations.value]
    guideOpen.value = false
    guidePresetNodes.value = undefined
    selectedAutoId.value = created.id
    syncDraftFromSelection()
    emit('notify', t('bd.studioGuideIsOn'))
    void activityApi.reload()
  } catch (e) {
    guideError.value = e instanceof Error ? e.message : String(e)
  }
}

async function onGuideShowAll(d: StudioAutomation): Promise<void> {
  guideError.value = ''
  try {
    const created = await createAutomation(props.apiBase, d as any)
    automations.value = [created, ...automations.value]
    guideOpen.value = false
    guidePresetNodes.value = undefined
    selectedAutoId.value = created.id
    syncDraftFromSelection()
    emit('notify', t('bd.studioCreated'))
  } catch (e) {
    guideError.value = e instanceof Error ? e.message : String(e)
  }
}

// --- Secuencias ---
async function createScript(): Promise<void> {
  try {
    const created = await apiCreateScript(props.apiBase, { name: t('bd.studioSeqNew'), nodes: [] } as any)
    scripts.value = [created, ...scripts.value]
    selectedScriptId.value = created.id
    emit('notify', t('bd.studioSequenceAdded'))
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

async function saveScript(s: StudioScript): Promise<void> {
  scriptSaving.value = true
  scriptSaveError.value = ''
  try {
    const saved = await apiUpdateScript(props.apiBase, s)
    const i = scripts.value.findIndex((x) => x.id === saved.id)
    if (i >= 0) scripts.value[i] = saved
    emit('notify', t('bd.studioSequenceSaved'))
  } catch (e) {
    scriptSaveError.value = e instanceof Error ? e.message : String(e)
  } finally {
    scriptSaving.value = false
  }
}

async function deleteScript(id: string): Promise<void> {
  try {
    await apiDeleteScript(props.apiBase, id)
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
    return
  }
  scripts.value = scripts.value.filter((s) => s.id !== id)
  if (selectedScriptId.value === id) selectedScriptId.value = scripts.value[0]?.id
}

/** Nombre único con sufijo (patrón Gallery: «Nombre», «Nombre 2»…). */
function uniqueName(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing)
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base} ${n}`)) n += 1
  return `${base} ${n}`
}

async function installTemplateData(kind: 'automation' | 'sequence', data: Record<string, any>, baseName: string, templateId?: string): Promise<void> {
  try {
    if (kind === 'automation') {
      const name = uniqueName(baseName, automations.value.map((a) => a.name))
      const created = await createAutomation(props.apiBase, {
        ...data,
        name,
        enabled: false,
        review: true,
        ...(templateId ? { templateId } : {}),
      } as any)
      automations.value = [created, ...automations.value]
      selectedAutoId.value = created.id
      guideOpen.value = false
      syncDraftFromSelection()
      go('automations')
      emit('notify', t('bd.studioTplAddedPaused'))
    } else {
      const name = uniqueName(baseName, scripts.value.map((s) => s.name))
      const created = await apiCreateScript(props.apiBase, {
        name,
        nodes: Array.isArray(data.nodes) ? data.nodes : [],
        ...(templateId ? { templateId } : {}),
      } as any)
      scripts.value = [created, ...scripts.value]
      selectedScriptId.value = created.id
      go('sequences')
      emit('notify', t('bd.studioTplAddedSequence'))
    }
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

function installTemplate(tpl: AutomationTemplate): void {
  void installTemplateData(tpl.kind, tpl.make(), t(`bd.tpl_${tpl.id}`), tpl.id)
}

function installUserTemplate(ut: UserTemplate): void {
  void installTemplateData(ut.kind, ut.data, ut.name, ut.id)
}

async function persistUserTemplates(next: UserTemplate[]): Promise<boolean> {
  try {
    await saveUserTemplates(props.apiBase, next)
    userTemplates.value = next
    return true
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
    return false
  }
}

function newUserTemplateId(): string {
  return `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

async function saveAutomationAsTemplate(): Promise<void> {
  if (!draft.value) return
  const d: any = draft.value
  const ut: UserTemplate = {
    id: newUserTemplateId(),
    name: d.name || d.id,
    kind: 'automation',
    data: {
      trigger: d.trigger,
      ...(d.also?.length ? { also: d.also } : {}),
      ...(d.only ? { only: d.only } : {}),
      ...(d.cooldown ? { cooldown: d.cooldown } : {}),
      ...(d.repeat ? { repeat: d.repeat } : {}),
      ...(d.scriptId ? { scriptId: d.scriptId } : {}),
      nodes: d.nodes ?? [],
    },
  }
  if (await persistUserTemplates([...userTemplates.value, ut])) {
    emit('notify', t('bd.studioTplSaved'))
  }
}

async function saveScriptAsTemplate(script: StudioScript): Promise<void> {
  const ut: UserTemplate = {
    id: newUserTemplateId(),
    name: script.name,
    kind: 'sequence',
    data: { nodes: script.nodes ?? [], ...(script.inputs?.length ? { inputs: script.inputs } : {}) },
  }
  if (await persistUserTemplates([...userTemplates.value, ut])) {
    emit('notify', t('bd.studioTplSaved'))
  }
}

async function deleteUserTemplate(id: string): Promise<void> {
  const next = userTemplates.value.filter((u) => u.id !== id)
  if (await persistUserTemplates(next)) {
    emit('notify', t('bd.studioTplDeleted'))
  }
}

function onAutomateScript(scriptId: string): void {
  go('automations')
  openGuide([{ kind: 'script', scriptId }])
}

// --- APIs ---
function onOpenApiButton(hit: ApiSourceHit): void {
  emit('open-button', hit)
  close()
}

function onApisCloseHint(): void {
  emit('notify', t('bd.studioApisCreateHint'))
  close()
}
</script>

<style scoped>
dialog.bd-studio {
  width: 100dvw;
  height: 100dvh;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: var(--bd-bg);
  color: var(--bd-ink);
}
.bd-studio-shell {
  display: grid;
  grid-template: 'top top' 56px 'nav main' minmax(0, 1fr) / 232px minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  font-size: 14px;
  background: var(--bd-bg);
}
.bd-studio-top {
  grid-area: top;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 18px 0 10px;
  background: var(--bd-sf);
  border-bottom: 1px solid var(--bd-ln);
}
.bd-studio-title {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 9px;
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.bd-studio-saveind {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--bd-mu);
  font-size: 13px;
  white-space: nowrap;
}
.bd-studio-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bd-mu);
  opacity: 0.5;
}
.bd-studio-dot.on { background: #4ec27a; opacity: 1; }
.bd-studio-dot.bad { background: #ef6a5b; opacity: 1; }
.bd-studio-dot.live { background: var(--bd-ac); opacity: 1; animation: bd-studio-ind-pulse 1.2s steps(9) infinite; }
@keyframes bd-studio-ind-pulse { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) {
  .bd-studio-dot.live { animation: none; }
}
.bd-studio-nav {
  grid-area: nav;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 14px 12px;
  background: var(--bd-sf);
  border-right: 1px solid var(--bd-ln);
  min-height: 0;
  overflow-y: auto;
}
.bd-studio-tab {
  display: flex;
  align-items: center;
  gap: 11px;
  height: 42px;
  padding: 0 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--bd-mu);
  font: inherit;
  text-align: left;
  cursor: pointer;
  flex: none;
}
.bd-studio-tab:hover { background: var(--bd-bg); color: var(--bd-ink); }
.bd-studio-tab.on { background: var(--bd-ac); color: var(--bd-bg); }
.bd-studio-tab-label { flex: 1; }
.bd-studio-count {
  min-width: 22px;
  padding: 1px 7px;
  border-radius: 99px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  font-size: 12px;
  text-align: center;
}
.bd-studio-note {
  display: flex;
  gap: 8px;
  margin: auto 4px 0;
  line-height: 1.45;
}
.bd-studio-main {
  grid-area: main;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.bd-studio-split {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  height: 100%;
  min-height: 0;
}
.bd-studio-listcol {
  min-height: 0;
  padding: 16px 12px;
  border-right: 1px solid var(--bd-ln);
}
.bd-studio-detailcol { min-height: 0; min-width: 0; overflow: hidden; }
.bd-studio-webhooks {
  height: 100%;
  overflow-y: auto;
  padding: 20px 24px 40px;
  scrollbar-width: thin;
}
.bd-studio-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  padding: 24px;
  text-align: center;
}
.bd-studio-empty-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: var(--bd-sf);
  border: 1px solid var(--bd-ln);
  color: var(--bd-mu);
}
.bd-studio-empty h3 { margin: 0; font-size: 18px; font-weight: 600; }
.bd-studio-empty p { max-width: 48ch; margin: 0; color: var(--bd-mu); line-height: 1.5; }
@media (max-width: 820px) {
  .bd-studio-shell {
    grid-template: 'top' 56px 'nav' auto 'main' minmax(0, 1fr) / minmax(0, 1fr);
  }
  .bd-studio-title, .bd-studio-note { display: none; }
  .bd-studio-top { justify-content: space-between; }
  .bd-studio-nav {
    flex-direction: row;
    padding: 8px 12px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .bd-studio-split { display: block; overflow-y: auto; }
  .bd-studio-listcol { border-right: 0; border-bottom: 1px solid var(--bd-ln); padding: 12px 16px; }
  .bd-studio-listcol :deep(.bd-autolist-rows) { max-height: 172px; }
  .bd-studio-detailcol { overflow: visible; }
}
</style>
