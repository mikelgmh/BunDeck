<template>
  <div class="bd-templates" data-cy="bd-studio-templates">
    <header class="bd-templates-head">
      <div>
        <h2>{{ t('bd.studioTabTemplates') }}</h2>
        <p class="bd-cap">{{ t('bd.studioTemplatesEmpty') }}</p>
      </div>
      <p class="bd-cap" role="status">{{ countText }}</p>
    </header>

    <div class="bd-templates-tools">
      <div class="bd-srch bd-templates-search" role="search">
        <Search :size="16" stroke-width="1.75" aria-hidden="true" />
        <label class="bd-sr" for="bd-tpl-q">{{ t('bd.studioTplSearchPh') }}</label>
        <input
          id="bd-tpl-q"
          type="search"
          class="bd-inp"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t('bd.studioTplSearchPh')"
          data-cy="bd-studio-tpl-search"
          :value="query"
          @input="query = ($event.target as HTMLInputElement).value"
        />
      </div>
      <div class="bd-seg" role="group" :aria-label="t('bd.studioTabTemplates')">
        <button
          v-for="opt in kindOptions"
          :key="opt.id"
          type="button"
          :aria-pressed="kindFilter === opt.id"
          :data-cy="`bd-studio-tpl-kind-${opt.id}`"
          @click="kindFilter = opt.id"
        >{{ opt.label }}</button>
      </div>
    </div>

    <div class="bd-templates-cats" role="group" :aria-label="t('bd.studioTabTemplates')">
      <button
        type="button"
        class="bd-chip"
        :aria-pressed="catFilter === 'all'"
        data-cy="bd-studio-tpl-cat-all"
        @click="catFilter = 'all'"
      >
        {{ t('bd.studioTplAll') }}<span class="bd-cap">{{ pool.length }}</span>
      </button>
      <button
        v-for="cat in TEMPLATE_CATEGORIES"
        :key="cat.id"
        type="button"
        class="bd-chip"
        :disabled="catCount(cat.id) === 0"
        :aria-pressed="catFilter === cat.id"
        :data-cy="`bd-studio-tpl-cat-${cat.id}`"
        @click="catFilter = cat.id"
      >
        <component :is="iconOf(cat.icon)" :size="14" stroke-width="1.75" aria-hidden="true" />
        {{ t(`bd.tplGroup_${cat.id}`) }}<span class="bd-cap">{{ catCount(cat.id) }}</span>
      </button>
    </div>

    <div v-if="!sections.length && !mineShown.length" class="bd-templates-none" data-cy="bd-studio-tpl-none">
      <p class="bd-cap">{{ t('bd.studioTplNone') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-studio-tpl-reset" @click="resetFilters">
        <RefreshCw :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplShowAll') }}
      </button>
    </div>

    <section v-if="mineShown.length" class="bd-tpl-section" aria-labelledby="tpl-mine-title">
      <h3 id="tpl-mine-title">
        <Sparkles :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplMine') }}
        <span class="bd-cap">{{ mineShown.length }}</span>
      </h3>
      <ul class="bd-tpl-grid" role="list">
        <li v-for="ut in mineShown" :key="ut.id" class="bd-tpl-card" :data-cy="`bd-studio-tpl-user-${ut.id}`">
          <div class="bd-tpl-card-body">
            <div class="bd-tpl-card-top">
              <component :is="ut.kind === 'automation' ? Zap : Play" :size="18" stroke-width="1.75" aria-hidden="true" />
              <span class="bd-cap bd-tpl-kind">{{ ut.kind === 'automation' ? t('bd.studioTplAutomations') : t('bd.studioTplSequences') }}</span>
            </div>
            <h4>{{ ut.name }}</h4>
            <p class="bd-cap">{{ t('bd.studioTplMine') }}</p>
          </div>
          <div class="bd-tpl-card-foot">
            <button type="button" class="bd-btn bd-pri" :data-cy="`bd-studio-tpl-use-user-${ut.id}`" @click="emit('use-user', ut)">
              <Plus :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplUse') }}
            </button>
            <span class="bd-sp"></span>
            <button
              type="button"
              class="bd-btn bd-dng"
              :data-cy="`bd-studio-tpl-delete-user-${ut.id}`"
              @click="emit('delete-user', ut.id)"
            >
              <Trash2 :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplDeleteMine') }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <section
      v-for="sec in sections"
      :key="sec.id"
      class="bd-tpl-section"
      :aria-labelledby="`tpl-${sec.id}`"
    >
      <h3 :id="`tpl-${sec.id}`">
        <component :is="iconOf(sec.icon)" :size="16" stroke-width="1.75" aria-hidden="true" />
        {{ t(`bd.tplGroup_${sec.id}`) }}
        <span class="bd-cap">{{ sec.items.length }}</span>
      </h3>
      <ul class="bd-tpl-grid" role="list">
        <li
          v-for="{ tpl, states } in sec.items"
          :key="tpl.id"
          class="bd-tpl-card"
          :class="{ blocked: firstProblem(states) }"
          :data-cy="`bd-studio-tpl-${tpl.id}`"
        >
          <div class="bd-tpl-card-body">
            <div class="bd-tpl-card-top">
              <component :is="iconOf(tpl.icon)" :size="18" stroke-width="1.75" aria-hidden="true" />
              <span class="bd-cap bd-tpl-kind">
                <component :is="tpl.kind === 'automation' ? Zap : Play" :size="12" stroke-width="1.75" aria-hidden="true" />
                {{ tpl.kind === 'automation' ? t('bd.studioTplAutomations') : t('bd.studioTplSequences') }}
              </span>
            </div>
            <h4>{{ t(`bd.tpl_${tpl.id}`) }}</h4>
            <p class="bd-cap">{{ t(`bd.tpl_${tpl.id}Desc`) }}</p>
            <ul v-if="states.length" class="bd-tpl-needs" role="list">
              <li
                v-for="st in states"
                :key="st.id"
                class="bd-cap"
                :class="{ 'bd-tpl-need-bad': st.state !== 'ok' }"
                :title="st.state === 'missing' ? t('bd.studioTplNeeds', { name: st.name }) : st.state === 'off' ? t('bd.studioTplEnablePlugin', { name: st.name }) : st.state === 'pending' ? t('bd.studioTplConfigure', { name: st.name }) : st.name"
              >
                <component :is="needIcon(st.state)" :size="12" stroke-width="1.75" aria-hidden="true" />
                {{ st.state === 'ok' ? st.name : t(needLabelKey(st.state), { name: st.name }) }}
              </li>
            </ul>
          </div>
          <div class="bd-tpl-card-foot">
            <button
              v-if="!firstProblem(states)"
              type="button"
              class="bd-btn bd-pri"
              :data-cy="`bd-studio-tpl-use-${tpl.id}`"
              @click="emit('use', tpl)"
            >
              <Plus :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplUse') }}
            </button>
            <button
              v-else-if="firstProblem(states)!.state === 'off'"
              type="button"
              class="bd-btn"
              :data-cy="`bd-studio-tpl-enable-${tpl.id}`"
              @click="emit('enable-plugin', firstProblem(states)!.id)"
            >
              <Power :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplEnablePlugin', { name: firstProblem(states)!.name }) }}
            </button>
            <button
              v-else-if="firstProblem(states)!.state === 'pending'"
              type="button"
              class="bd-btn"
              :data-cy="`bd-studio-tpl-configure-${tpl.id}`"
              @click="emit('open-plugin-settings', firstProblem(states)!.id)"
            >
              <Settings :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioTplConfigure', { name: firstProblem(states)!.name }) }}
            </button>
            <span v-else class="bd-cap" :data-cy="`bd-studio-tpl-needs-${tpl.id}`">
              {{ t('bd.studioTplNeeds', { name: firstProblem(states)!.name }) }}
            </span>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import * as LucideIcons from 'lucide-vue-next'
import {
  Check, CircleOff, Play, Plus, Power, RefreshCw, Search, Settings, Sparkles, Trash2, TriangleAlert, Zap,
} from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { AUTOMATION_TEMPLATES, TEMPLATE_CATEGORIES, type AutomationTemplate, type TemplateCategory } from '../../../automationTemplates'
import { computePendingPlugins } from '../../../utils/pluginSettings'
import type { UserTemplate } from '../../../composables/useAutomations'

const { t } = useI18nStore()

const props = withDefaults(defineProps<{
  /** Entradas detailed de /plugins (para estado de needs). */
  detailed?: any[]
  /** Entradas [pid, data] del editor (existencia de plugins). */
  plugins?: any[]
  userTemplates?: UserTemplate[]
}>(), { detailed: () => [], plugins: () => [], userTemplates: () => [] })

const emit = defineEmits<{
  (e: 'use', tpl: AutomationTemplate): void
  (e: 'use-user', ut: UserTemplate): void
  (e: 'delete-user', id: string): void
  (e: 'enable-plugin', pluginId: string): void
  (e: 'open-plugin-settings', pluginId: string): void
  (e: 'goto-automations'): void
}>()

const icons = LucideIcons as Record<string, any>
const iconOf = (name: string) => icons[name] ?? icons.Package

const query = ref('')
const kindFilter = ref<'all' | 'automation' | 'sequence'>('all')
const catFilter = ref<'all' | TemplateCategory>('all')

const kindOptions = computed(() => [
  { id: 'all' as const, label: t('bd.studioTplAll') },
  { id: 'automation' as const, label: t('bd.studioTplAutomations') },
  { id: 'sequence' as const, label: t('bd.studioTplSequences') },
])

// --- Estado de needs (misma fuente única que el resto de la casa) ---
type NeedStateName = 'ok' | 'off' | 'pending' | 'missing'
interface NeedState { id: string; name: string; state: NeedStateName }

const pendingIds = computed(() => {
  const entries = (props.detailed ?? []).map((p: any) => ({
    id: String(p.id),
    name: p.name,
    schema: p.manifest?.settingsSchema ?? p.manifest?.ui?.settingsSchema ?? null,
    manifest: p.manifest,
    missing: Array.isArray(p.missing) ? p.missing : undefined,
    requiresConfiguration: p.requiresConfiguration,
  }))
  return new Set(computePendingPlugins(entries).map((p) => p.id))
})

const detailedById = computed(() => {
  const m = new Map<string, any>()
  for (const p of props.detailed ?? []) if (p?.id) m.set(String(p.id), p)
  return m
})

const knownPluginIds = computed(() => {
  const ids = new Set<string>()
  for (const entry of props.plugins ?? []) {
    if (Array.isArray(entry)) ids.add(String(entry[0]))
    else if (entry?.id) ids.add(String(entry.id))
  }
  for (const id of detailedById.value.keys()) ids.add(id)
  return ids
})

function needStates(tpl: AutomationTemplate): NeedState[] {
  return (tpl.needs ?? []).map((id) => {
    const det = detailedById.value.get(id)
    const name = String(det?.name ?? id)
    if (!det && !knownPluginIds.value.has(id)) return { id, name, state: 'missing' as const }
    if (det && det.enabled === false) return { id, name, state: 'off' as const }
    if (pendingIds.value.has(id)) return { id, name, state: 'pending' as const }
    return { id, name, state: 'ok' as const }
  })
}

function firstProblem(states: NeedState[]): NeedState | undefined {
  return states.find((s) => s.state !== 'ok')
}

function needIcon(state: NeedStateName) {
  if (state === 'ok') return Check
  if (state === 'off') return CircleOff
  return TriangleAlert
}
function needLabelKey(state: NeedStateName): string {
  if (state === 'off') return 'bd.studioTplEnablePlugin'
  if (state === 'pending') return 'bd.studioTplConfigure'
  return 'bd.studioTplNeeds'
}

// --- Filtrado (búsqueda sin acentos, como el buscador de webhooks) ---
const fold = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

const pool = computed(() => {
  const words = fold(query.value.trim()).split(/\s+/).filter(Boolean)
  const all = AUTOMATION_TEMPLATES.map((tpl) => ({ tpl, states: needStates(tpl) }))
  return all.filter(({ tpl }) => {
    if (kindFilter.value !== 'all' && tpl.kind !== kindFilter.value) return false
    if (!words.length) return true
    const text = fold(`${t(`bd.tpl_${tpl.id}`)} ${t(`bd.tpl_${tpl.id}Desc`)} ${t(`bd.tplGroup_${tpl.cat}`)} ${(tpl.needs ?? []).join(' ')}`)
    return words.every((w) => text.includes(w))
  })
})

const catCount = (cat: TemplateCategory) => pool.value.filter((x) => x.tpl.cat === cat).length

const sections = computed(() =>
  TEMPLATE_CATEGORIES
    .filter((c) => catFilter.value === 'all' || c.id === catFilter.value)
    .map((c) => ({
      ...c,
      items: pool.value
        .filter((x) => x.tpl.cat === c.id)
        .sort((a, b) => Number(!!firstProblem(a.states)) - Number(!!firstProblem(b.states))),
    }))
    .filter((s) => s.items.length),
)

const mineShown = computed(() =>
  props.userTemplates.filter((ut) => {
    if (kindFilter.value !== 'all' && ut.kind !== kindFilter.value) return false
    const words = fold(query.value.trim()).split(/\s+/).filter(Boolean)
    if (!words.length) return true
    return words.every((w) => fold(ut.name).includes(w))
  }),
)

const countText = computed(() =>
  pool.value.length,
)

function resetFilters(): void {
  query.value = ''
  kindFilter.value = 'all'
  catFilter.value = 'all'
}
</script>

<style scoped>
.bd-templates {
  height: 100%;
  overflow-y: auto;
  padding: 26px 32px 48px;
  scrollbar-width: thin;
}
.bd-templates-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
  max-width: 1100px;
}
.bd-templates-head h2 { margin: 0 0 4px; font-size: 22px; font-weight: 600; }
.bd-templates-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  max-width: 1100px;
}
.bd-templates-search { flex: 1 1 240px; min-width: 0; }
.bd-templates-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 20px;
  max-width: 1100px;
}
.bd-templates-none {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 24px 0;
}
.bd-tpl-section { margin-bottom: 26px; max-width: 1100px; }
.bd-tpl-section h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 16px;
  font-weight: 600;
}
.bd-tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.bd-tpl-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
  border: 1px solid var(--bd-ln);
  border-radius: 12px;
  background: var(--bd-sf);
  min-width: 0;
}
.bd-tpl-card.blocked { opacity: 0.85; }
.bd-tpl-card-body { display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 0; }
.bd-tpl-card-top { display: flex; align-items: center; gap: 8px; color: var(--bd-mu); }
.bd-tpl-kind { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; }
.bd-tpl-card h4 { margin: 0; font-size: 15px; font-weight: 600; }
.bd-tpl-card p { margin: 0; line-height: 1.45; }
.bd-tpl-needs {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}
.bd-tpl-needs li { display: inline-flex; align-items: center; gap: 5px; }
.bd-tpl-need-bad { color: #e5806f; }
.bd-tpl-card-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
@media (max-width: 820px) {
  .bd-templates { padding: 16px 16px 32px; }
}
</style>
