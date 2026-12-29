<template>
  <div class="bd-store" data-cy="bd-store-panel">
    <!-- Filtros: fuente (Todos/Instalados/Incluidos) + solo compatibles.
         El texto lo pone el buscador compartido del drawer (prop `query`). -->
    <div class="bd-store-tools">
      <div class="bd-dtabs bd-store-src" role="group" :aria-label="t('bd.storeTab')">
        <button
          v-for="f in sourceFilters"
          :key="f.id"
          type="button"
          :class="{ on: sourceFilter === f.id }"
          :aria-pressed="sourceFilter === f.id"
          :data-cy="`bd-store-src-${f.id}`"
          @click="sourceFilter = f.id"
        >{{ f.label }}</button>
      </div>
      <label class="bd-store-compat" :title="t('bd.catalogCompatibleOnlyHint')">
        <span>{{ t('bd.catalogCompatibleOnly') }}</span>
        <span class="bd-sw">
          <input
            v-model="compatibleOnly"
            type="checkbox"
            role="switch"
            :aria-label="t('bd.catalogCompatibleOnly')"
            data-cy="bd-store-compatible-only"
          />
          <span aria-hidden="true"></span>
        </span>
      </label>
    </div>

    <p v-if="loading" class="bd-hint" role="status" data-cy="bd-store-loading">
      <span class="bd-store-ghost" aria-hidden="true"></span>
      <span class="bd-store-ghost" aria-hidden="true"></span>
      <span class="bd-store-ghost" aria-hidden="true"></span>
      {{ t('bd.catalogLoading') }}
    </p>
    <p v-else-if="loadError" class="bd-err" role="alert" data-cy="bd-store-error">
      {{ t('bd.catalogLoadError') }}
      <button type="button" class="bd-btn" data-cy="bd-store-retry" @click="refresh">{{ t('bd.catalogRetry') }}</button>
    </p>

    <template v-else>
      <div v-if="filtered.length" class="bd-store-list">
        <article
          v-for="p in filtered"
          :key="p.id"
          class="bd-store-card"
          data-cy="bd-store-card"
          :data-plugin-id="p.id"
          :data-source="p.source ?? 'builtin'"
        >
          <StorePreview
            v-if="mainActionOf(p.id)"
            :type="mainActionOf(p.id)!.type"
            :label="mainActionOf(p.id)!.name"
            :icon-name="mainActionOf(p.id)!.iconName"
            :kind="mainActionOf(p.id)!.kind"
            :surface="mainActionOf(p.id)!.surface"
            :size="mainActionOf(p.id)!.size"
            :api-base="apiBase"
          />
          <div class="bd-store-card-head">
            <span class="bd-tile" aria-hidden="true">
              <component :is="iconFor(p)" :size="20" stroke-width="1.75" />
            </span>
            <div class="bd-store-card-title">
              <b>
                {{ p.name }}
                <TriangleAlert
                  v-if="isPrivileged(p)"
                  :size="14"
                  stroke-width="1.75"
                  :title="t('bd.catalogPrivilegedHint')"
                  :aria-label="t('bd.catalogPrivilegedHint')"
                />
              </b>
              <span v-if="p.author" class="bd-hint">{{ t('bd.marketBy', { name: p.author }) }}</span>
            </div>
          </div>

          <p v-if="p.description" class="bd-store-desc">{{ p.description }}</p>

          <p class="bd-store-chips">
            <span class="bd-chip" data-cy="bd-store-cat">{{ t(`bd.cat_${p.category}`) }}</span>
            <span
              class="bd-chip"
              :title="p.installedVersion && p.installedVersion !== p.version ? t('bd.storeInstalledVersion', { v: p.installedVersion }) : undefined"
            >v{{ p.version }} · {{ t('bd.actionsCount', { n: p.actions?.length ?? 0 }) }}</span>
            <span v-if="p.source === 'builtin'" class="bd-chip" data-cy="bd-store-chip-builtin">{{ t('bd.catalogBuiltin') }}</span>
            <span v-else-if="p.installed" class="bd-chip bd-chip-ok" data-cy="bd-store-chip-installed">{{ t('bd.catalogInstalled') }}</span>
            <span v-else class="bd-chip" data-cy="bd-store-chip-not">{{ t('bd.catalogNotInstalled') }}</span>
            <span
              v-if="p.compatible === false"
              class="bd-chip bd-chip-warn"
              data-cy="bd-store-compat-no"
              :title="t('bd.catalogIncompatibleHint', { v: p.compatibility?.minVersion })"
            ><TriangleAlert :size="13" aria-hidden="true" />{{ t('bd.catalogIncompatible') }}</span>
            <span v-else class="bd-chip bd-chip-ok" data-cy="bd-store-compat-ok"><Check :size="13" aria-hidden="true" />{{ t('bd.catalogCompatible') }}</span>
          </p>

          <div class="bd-store-acts">
            <button
              v-if="p.installed"
              type="button"
              class="bd-btn bd-btn-sm"
              :data-cy="`bd-store-toggle-${p.id}`"
              @click="onToggle(p)"
            >{{ enabledOf(p) ? t('bd.catalogDeactivate') : t('bd.catalogActivate') }}</button>
            <button
              v-if="hasSettings(p.id)"
              type="button"
              class="bd-btn bd-btn-sm"
              :data-cy="`bd-store-settings-${p.id}`"
              :aria-label="`${t('bd.storeSettings')}: ${p.name}`"
              @click="emit('open-plugin-settings', p.id)"
            ><Settings :size="14" stroke-width="1.75" aria-hidden="true" /></button>
            <button
              v-if="mainActionOf(p.id)"
              type="button"
              class="bd-btn bd-btn-sm bd-pri"
              :data-cy="`bd-store-add-${p.id}`"
              :title="mainActionOf(p.id)!.name"
              @click="emit('add-action', mainActionOf(p.id)!.type)"
            >{{ t('bd.storeAddMain') }}</button>
          </div>
        </article>
      </div>

      <div v-else class="bd-store-empty" data-cy="bd-store-empty">
        <p class="bd-hint">{{ query.trim() ? t('bd.storeNoMatch', { q: query.trim() }) : t('bd.storeEmpty') }}</p>
        <button
          v-if="query.trim()"
          type="button"
          class="bd-btn bd-btn-sm"
          data-cy="bd-store-clear-search"
          @click="emit('clear-query')"
        >{{ t('bd.clearSearch') }}</button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { Check, Package, Settings, TriangleAlert } from 'lucide-vue-next'
import * as LucideIcons from 'lucide-vue-next'
import StorePreview from './StorePreview.vue'
import { simpleIcon } from '../../composables/useSimpleIcons'
import { mdiIcon } from '../../composables/useMdiIcons'
import { useI18nStore } from '../../composables/useI18n'
import type { ActionSize } from '../../utils/actionSize'
import type { DeckWidgetKind } from '../../composables/useDeckLayouts'

const { t } = useI18nStore()

/** Acción principal de un plugin según la Biblioteca (misma fila que añadiría el drawer). */
export interface StoreMainAction {
  type: string
  name: string
  iconName?: string
  surface: string
  kind: DeckWidgetKind
  size: ActionSize
}

interface Props {
  /** Base de la API, ej. `http://host:3001/api/v1` (patrón PluginCatalog). */
  apiBase?: string
  /** Texto del buscador compartido del drawer. */
  query?: string
  /** Detalle del daemon para hasSettings (mismo contrato que ActionsPanel). */
  detailed?: any[]
  /** Acción principal por plugin (primera fila de la Biblioteca por pid). */
  mainActions?: Record<string, StoreMainAction>
  /** Entradas ya resueltas (tests / padre): si vienen, no se hace fetch. */
  entries?: any[] | null
}

interface Emits {
  (e: 'toggle-plugin', pluginId: string, on: boolean): void
  (e: 'open-plugin-settings', pluginId: string): void
  (e: 'add-action', actionType: string): void
  (e: 'clear-query'): void
}

const props = withDefaults(defineProps<Props>(), { apiBase: '/api/v1', query: '', detailed: () => [], entries: null })
const emit = defineEmits<Emits>()

const items = ref<any[]>([])
const loading = ref(false)
const loadError = ref('')
const sourceFilter = ref<'all' | 'installed' | 'included'>('all')
const compatibleOnly = ref(false)

const sourceFilters = computed(() => [
  { id: 'all' as const, label: t('bd.catalogAll') },
  { id: 'installed' as const, label: t('bd.catalogInstalled') },
  { id: 'included' as const, label: t('bd.catalogBuiltin') },
])

const icons = LucideIcons as Record<string, any>
const iconFor = (p: any) => icons[p.icon] ?? simpleIcon(p.icon) ?? mdiIcon(p.icon) ?? Package
const isPrivileged = (p: any) => (p.permissions ?? []).some((perm: string) => ['shell', 'system', 'filesystem'].includes(perm))
const manifestOf = (pid: string) => (props.detailed ?? []).find((d: any) => d.id === pid)?.manifest ?? null
const hasSettings = (pid: string) => {
  const m = manifestOf(pid)
  return !!m?.settingsSchema || !!m?.ui?.settingsSchema
}
const mainActionOf = (pid: string): StoreMainAction | undefined => props.mainActions?.[pid]
const enabledOf = (p: any) => {
  const det = (props.detailed ?? []).find((d: any) => d.id === p.id)
  if (det && typeof det.enabled === 'boolean') return det.enabled
  return p.enabled === true
}

const norm = (s: string) =>
  (s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

const filtered = computed(() => {
  const needle = norm((props.query ?? '').trim())
  return items.value.filter((p) => {
    if (sourceFilter.value === 'installed' && !p.installed) return false
    if (sourceFilter.value === 'included' && p.source !== 'builtin') return false
    if (compatibleOnly.value && p.compatible === false) return false
    if (!needle) return true
    const hay = norm([
      p.id, p.name, p.description, p.author, p.category,
      ...((p.keywords ?? []) as string[]),
      ...((p.actions ?? []) as any[]).map((a) => `${a.id} ${a.name} ${a.description ?? ''}`),
    ].join(' '))
    return needle.split(/\s+/).every((tok) => hay.includes(tok))
  })
})

const onToggle = (p: any) => {
  const on = !enabledOf(p)
  // Optimista local: el padre recarga el detalle real tras el toggle del daemon.
  p.enabled = on
  emit('toggle-plugin', p.id, on)
}

const refresh = async () => {
  if (props.entries) {
    items.value = props.entries
    loading.value = false
    loadError.value = ''
    return
  }
  loading.value = true
  loadError.value = ''
  try {
    const res = await fetch(`${props.apiBase}/catalog`, { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    items.value = Array.isArray(data) ? data : (data.plugins ?? [])
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

onMounted(refresh)
watch(() => props.apiBase, refresh)
watch(() => props.entries, (e) => { if (e) items.value = e }, { immediate: true })

defineExpose({ refresh })
</script>

<style scoped>
.bd-store-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.bd-store-src { flex: none; }
.bd-store-compat {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--bd-mu);
  cursor: pointer;
}
.bd-store-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bd-store-card {
  border: 1px solid var(--bd-ln);
  border-radius: 12px;
  padding: 10px;
  background: var(--bd-bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.bd-store-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.bd-store-card-title {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.bd-store-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--bd-mu);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.bd-store-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 0;
  align-items: center;
}
.bd-store-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.bd-store-ghost {
  display: block;
  height: 12px;
  border-radius: 6px;
  background: var(--bd-sf);
  margin-bottom: 6px;
}
.bd-store-empty {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
}
</style>
