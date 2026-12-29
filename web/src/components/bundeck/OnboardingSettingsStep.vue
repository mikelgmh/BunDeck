<template>
  <div class="bd-obsettings" data-cy="bd-onboarding-settings-step">
    <div class="bd-obsettings-head">
      <span
        v-if="pending.length"
        class="bd-obsettings-count"
        data-cy="bd-onboarding-settings-count"
      >
        {{ t('bd.onboardingSettingsPendingCount', { n: pendingCountTotal }) }}
      </span>
      <button
        v-if="pending.length"
        type="button"
        class="bd-btn"
        data-cy="bd-onboarding-settings-gofirst"
        @click="goFirstPending"
      >
        {{ t('bd.onboardingSettingsGoFirst') }}
      </button>
    </div>

    <p v-if="status === 'loading'" class="bd-obsettings-status" role="status" aria-live="polite" data-cy="bd-onboarding-settings-loading">
      {{ t('bd.onboardingSettingsLoading') }}
    </p>
    <div v-else-if="status === 'error'" class="bd-obsettings-status" data-cy="bd-onboarding-settings-error">
      <p class="bd-obsettings-error-text" role="alert">{{ t('bd.onboardingSettingsError') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-settings-retry" @click="loadAll">
        {{ t('bd.catalogRetry') }}
      </button>
    </div>
    <p v-else-if="!pending.length && !laterPending.length" class="bd-obsettings-status" data-cy="bd-onboarding-settings-alldone">
      {{ t('bd.onboardingSettingsAllDone') }}
    </p>
    <div v-if="status === 'ready' && failedIds.size" class="bd-obsettings-status" data-cy="bd-onboarding-settings-partial-error">
      <p class="bd-obsettings-error-text" role="alert">{{ t('bd.onboardingSettingsError') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-settings-retry-failed" @click="loadAll">
        {{ t('bd.catalogRetry') }}
      </button>
    </div>

    <section
      v-for="plugin in pending"
      :key="plugin.id"
      :ref="(el) => setSectionRef(plugin.id, el)"
      class="bd-obsettings-plugin"
      :data-cy="`bd-onboarding-settings-plugin-${plugin.id}`"
    >
      <h2 class="bd-obsettings-plugin-name">{{ plugin.name }}</h2>
      <div v-for="field in plugin.fields" :key="field.key" class="bd-fld">
        <label :for="`obsettings-${plugin.id}-${field.key}`"><b>{{ field.title }}</b></label>
        <p v-if="field.description" class="bd-hint">{{ field.description }}</p>
        <select
          v-if="field.enum"
          :id="`obsettings-${plugin.id}-${field.key}`"
          class="bd-inp"
          :value="effectiveValue(plugin.id, field.key)"
          :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
          @change="onFieldChange(plugin.id, field, ($event.target as HTMLSelectElement).value)"
        >
          <option value="">{{ t('bd.chooseOption') }}</option>
          <option v-for="opt in field.enum" :key="String(opt)" :value="opt">{{ fieldLabel(field, opt) }}</option>
        </select>
        <label v-else-if="field.type === 'boolean'" class="bd-sw">
          <input
            type="checkbox"
            :checked="effectiveValue(plugin.id, field.key) === true || effectiveValue(plugin.id, field.key) === 'true'"
            :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
            @change="onFieldChange(plugin.id, field, ($event.target as HTMLInputElement).checked)"
          />
          <span></span>
        </label>
        <input
          v-else-if="field.type === 'number' || field.type === 'integer'"
          :id="`obsettings-${plugin.id}-${field.key}`"
          class="bd-inp"
          type="number"
          :min="field.minimum"
          :max="field.maximum"
          :placeholder="field.placeholder"
          :value="effectiveValue(plugin.id, field.key)"
          :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
          @change="onFieldChange(plugin.id, field, ($event.target as HTMLInputElement).value)"
        />
        <input
          v-else
          :id="`obsettings-${plugin.id}-${field.key}`"
          class="bd-inp"
          :type="field.secret ? 'password' : 'text'"
          :placeholder="field.placeholder"
          :value="effectiveValue(plugin.id, field.key) ?? ''"
          autocomplete="off"
          :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
          @change="onFieldChange(plugin.id, field, ($event.target as HTMLInputElement).value)"
        />
      </div>
      <p v-if="saveErrors[plugin.id]" class="bd-obsettings-error-text" role="alert" :data-cy="`bd-onboarding-settings-saveerror-${plugin.id}`">
        {{ saveErrors[plugin.id] }}
      </p>
    </section>

    <!-- W4: pendientes de habilitados no elegidos, colapsados y fuera del contador. -->
    <details v-if="laterPending.length" class="bd-obsettings-later" data-cy="bd-onboarding-settings-later">
      <summary>{{ t('bd.onboardingSettingsLater') }} ({{ laterPending.reduce((a, p) => a + p.missingKeys.length, 0) }})</summary>
      <section
        v-for="plugin in laterPending"
        :key="`later-${plugin.id}`"
        class="bd-obsettings-plugin"
        :data-cy="`bd-onboarding-settings-later-plugin-${plugin.id}`"
      >
        <h2 class="bd-obsettings-plugin-name">{{ plugin.name }}</h2>
        <div v-for="field in plugin.fields" :key="field.key" class="bd-fld">
          <label :for="`obsettings-later-${plugin.id}-${field.key}`"><b>{{ field.title }}</b></label>
          <p v-if="field.description" class="bd-hint">{{ field.description }}</p>
          <select
            v-if="field.enum"
            :id="`obsettings-later-${plugin.id}-${field.key}`"
            class="bd-inp"
            :value="effectiveValue(plugin.id, field.key)"
            :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
            @change="onFieldChange(plugin.id, field, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ t('bd.chooseOption') }}</option>
            <option v-for="opt in field.enum" :key="String(opt)" :value="opt">{{ fieldLabel(field, opt) }}</option>
          </select>
          <label v-else-if="field.type === 'boolean'" class="bd-sw">
            <input
              type="checkbox"
              :checked="effectiveValue(plugin.id, field.key) === true || effectiveValue(plugin.id, field.key) === 'true'"
              :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
              @change="onFieldChange(plugin.id, field, ($event.target as HTMLInputElement).checked)"
            />
            <span></span>
          </label>
          <input
            v-else-if="field.type === 'number' || field.type === 'integer'"
            :id="`obsettings-later-${plugin.id}-${field.key}`"
            class="bd-inp"
            type="number"
            :min="field.minimum"
            :max="field.maximum"
            :placeholder="field.placeholder"
            :value="effectiveValue(plugin.id, field.key)"
            :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
            @change="onFieldChange(plugin.id, field, ($event.target as HTMLInputElement).value)"
          />
          <input
            v-else
            :id="`obsettings-later-${plugin.id}-${field.key}`"
            class="bd-inp"
            :type="field.secret ? 'password' : 'text'"
            :placeholder="field.placeholder"
            :value="effectiveValue(plugin.id, field.key) ?? ''"
            autocomplete="off"
            :data-cy="`bd-onboarding-settings-field-${plugin.id}-${field.key}`"
            @change="onFieldChange(plugin.id, field, ($event.target as HTMLInputElement).value)"
          />
        </div>
        <p v-if="saveErrors[plugin.id]" class="bd-obsettings-error-text" role="alert" :data-cy="`bd-onboarding-settings-saveerror-${plugin.id}`">
          {{ saveErrors[plugin.id] }}
        </p>
      </section>
    </details>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import { usePluginLocale } from '../../composables/usePluginLocale'
import {
  computePendingPlugins,
  type PluginSettingsEntry,
  type PluginSettingsField,
} from '../../utils/pluginSettings'

/**
 * Paso settings pendientes (2B, 2.4): solo plugins ELEGIDOS (enabled tras
 * finish según apps + referenciados por packs/páginas seleccionados) con
 * requeridos sin rellenar, SOLO esos campos. La verdad de "pendiente" es
 * utils/pluginSettings.computePendingPlugins —la misma que usa el aviso en
 * Ajustes→Plugins—: sin esquema requerido declarado, nunca pendiente.
 *
 * Guardado: PUT /plugins/:id/settings EXISTENTE al editar cada campo. Ese
 * endpoint valida los requeridos sobre el merge (contrato vigente con
 * test en daemon: plugin-settings.test.ts): mientras el plugin siga
 * incompleto el daemon rechaza y el valor queda solo en sesión (este
 * componente, nunca en sessionStorage); en cuanto el merge completa los
 * requeridos, el guardado inmediato persiste. `flushCompletedSettings`
 * reintenta al salir del paso los completos con guardado fallido.
 * Continue nunca se bloquea: lo pendiente se salta y queda el aviso en
 * Ajustes→Plugins.
 */
const props = withDefaults(
  defineProps<{
    apiBase?: string
    chosenPluginIds: string[]
    /** W4: habilitados no elegidos; sus pendientes van colapsados en «Después»
     *  y NO cuentan para el contador del paso ni del rail. */
    laterPluginIds?: string[]
    pluginNames?: Record<string, string>
    active?: boolean
  }>(),
  { apiBase: '', chosenPluginIds: () => [], laterPluginIds: () => [], pluginNames: () => ({}), active: false },
)
const emit = defineEmits<{
  (e: 'pending-change', count: number, ids: string[]): void
}>()

const { t } = useI18nStore()
const { currentLocale, localizeProp } = usePluginLocale()
const localizeField = (p: any) => localizeProp(p, currentLocale.value)

interface Bundle {
  schema: any
  values: Record<string, any>
  secretFields: string[]
  missing: string[]
  requiresConfiguration?: boolean
}

const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const bundles = ref<Record<string, Bundle>>({})
const edits = ref<Record<string, Record<string, any>>>({})
const saveErrors = ref<Record<string, string>>({})
const failedIds = ref<Set<string>>(new Set())
const visited = ref(false)
const sectionRefs = ref<Record<string, HTMLElement>>({})

function setSectionRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) sectionRefs.value[id] = el
  else delete sectionRefs.value[id]
}

const loadedChosen = computed(() => props.chosenPluginIds.filter((id) => bundles.value[id]))

const entries = computed<PluginSettingsEntry[]>(() =>
  loadedChosen.value.map((id) => {
    const b = bundles.value[id]
    return {
      id,
      name: props.pluginNames?.[id],
      schema: b.schema,
      values: { ...b.values, ...(edits.value[id] ?? {}) },
      missing: b.missing,
      requiresConfiguration: b.requiresConfiguration,
      secretFields: b.secretFields,
    }
  }),
)

const pending = computed(() => computePendingPlugins(entries.value, localizeField))

/**
 * Grupo «después» (W4): pendientes de plugins habilitados NO elegidos.
 * Se cargan con los elegidos pero se muestran colapsados; el contador del
 * paso y del rail sigue contando SOLO `pending` (elegidos), sin cambios.
 */
const laterEntries = computed<PluginSettingsEntry[]>(() =>
  (props.laterPluginIds ?? [])
    .filter((id) => !props.chosenPluginIds.includes(id) && bundles.value[id])
    .map((id) => {
      const b = bundles.value[id]
      return {
        id,
        name: props.pluginNames?.[id],
        schema: b.schema,
        values: { ...b.values, ...(edits.value[id] ?? {}) },
        missing: b.missing,
        requiresConfiguration: b.requiresConfiguration,
        secretFields: b.secretFields,
      }
    }),
)
const laterPending = computed(() => computePendingPlugins(laterEntries.value, localizeField))
const pendingCountTotal = computed(() =>
  pending.value.reduce((acc, p) => acc + p.missingKeys.length, 0),
)

watch(
  pendingCountTotal,
  (n) => emit('pending-change', n, pending.value.map((p) => p.id)),
  { immediate: true },
)

function effectiveValue(pluginId: string, key: string): any {
  if (edits.value[pluginId] && key in edits.value[pluginId]) return edits.value[pluginId][key]
  return bundles.value[pluginId]?.values?.[key]
}

function fieldLabel(field: PluginSettingsField, opt: any): string {
  const found = (field.options ?? []).find((o: any) => String(o.value) === String(opt))
  return found?.label ?? String(opt)
}

async function loadAll() {
  if (!props.apiBase) {
    status.value = 'error'
    return
  }
  status.value = 'loading'
  const ids = [...new Set([...props.chosenPluginIds, ...(props.laterPluginIds ?? [])])]
  const results = await Promise.allSettled(
    ids.map(async (id) => {
      const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(id)}/settings`, {
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      return { id, data }
    }),
  )
  const nextBundles: Record<string, Bundle> = {}
  const failed = new Set<string>()
  for (const r of results) {
    if (r.status === 'fulfilled') {
      const { id, data } = r.value
      nextBundles[id] = {
        schema: data.schema ?? null,
        values: data.values ?? {},
        secretFields: Array.isArray(data.secretFields) ? data.secretFields : [],
        missing: Array.isArray(data.missing) ? data.missing : [],
        requiresConfiguration: data.requiresConfiguration,
      }
    }
  }
  ids.forEach((id, i) => {
    if (results[i].status === 'rejected') failed.add(id)
  })
  bundles.value = nextBundles
  failedIds.value = failed
  status.value = Object.keys(nextBundles).length || !ids.length ? 'ready' : 'error'
}

watch(
  () => props.active,
  (active) => {
    if (active && !visited.value) {
      visited.value = true
      void loadAll()
    }
  },
  { immediate: true },
)

watch(
  () => [...props.chosenPluginIds, ...(props.laterPluginIds ?? [])].sort().join(','),
  () => {
    if (!visited.value) return
    const allIds = [...props.chosenPluginIds, ...(props.laterPluginIds ?? [])]
    const missingIds = allIds.filter((id) => !bundles.value[id])
    if (missingIds.length) void loadAll()
  },
)

async function trySave(pluginId: string): Promise<boolean> {
  const pluginEdits = { ...(edits.value[pluginId] ?? {}) }
  if (!Object.keys(pluginEdits).length || !props.apiBase) return true
  try {
    const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId)}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: pluginEdits }),
      signal: AbortSignal.timeout(10000),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(String(data?.error ?? `HTTP ${res.status}`))
    if (bundles.value[pluginId]) {
      bundles.value[pluginId] = {
        ...bundles.value[pluginId],
        values: data.values ?? { ...bundles.value[pluginId].values, ...pluginEdits },
      }
    }
    const remaining = { ...(edits.value[pluginId] ?? {}) }
    for (const k of Object.keys(pluginEdits)) delete remaining[k]
    edits.value = { ...edits.value, [pluginId]: remaining }
    delete saveErrors.value[pluginId]
    return true
  } catch (e) {
    saveErrors.value = { ...saveErrors.value, [pluginId]: String((e as Error)?.message ?? e) }
    return false
  }
}

function onFieldChange(pluginId: string, field: PluginSettingsField, raw: any) {
  let value: any = raw
  if (field.type === 'number' || field.type === 'integer') {
    value = raw === '' || raw === null || raw === undefined ? '' : Number(raw)
  }
  edits.value = {
    ...edits.value,
    [pluginId]: { ...(edits.value[pluginId] ?? {}), [field.key]: value },
  }
  void trySave(pluginId)
}

/** Reintenta guardar los plugins completos con ediciones en sesión (al
 *  salir del paso). Los incompletos no se envían: el endpoint los
 *  rechazaría por contrato y quedan pendientes con su aviso en Ajustes. */
async function flushCompletedSettings() {
  for (const id of Object.keys(edits.value)) {
    if (!Object.keys(edits.value[id] ?? {}).length) continue
    const entry = entries.value.find((e) => e.id === id)
    if (!entry) continue
    const stillPending = computePendingPlugins([entry], localizeField)
    if (stillPending.length) continue
    await trySave(id)
  }
}

function goFirstPending() {
  const first = pending.value[0]
  if (!first) return
  const el = sectionRefs.value[first.id]
  if (!el) return
  el.scrollIntoView({ block: 'start', behavior: 'smooth' })
  void nextTick(() => {
    const focusable = el.querySelector<HTMLElement>('input, select, textarea, button')
    focusable?.focus()
  })
}

defineExpose({ flushCompletedSettings, loadAll, getPendingCount: () => pendingCountTotal.value })
</script>

<style scoped>
.bd-obsettings-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.bd-obsettings-count {
  font-size: 13px;
  font-weight: 600;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--bd-ac, #e0a84a);
  color: var(--bd-ac, #e0a84a);
}
.bd-obsettings-status {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
}
.bd-obsettings-error-text {
  color: var(--bd-dng, #ec8e7e);
  line-height: 1.5;
  margin: 0 0 10px;
}
.bd-obsettings {
  min-width: 0;
}
.bd-obsettings-plugin {
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 14px;
  background: var(--bd-sf, #202226);
  padding: 14px 16px;
  margin-bottom: 12px;
  max-width: 560px;
  min-width: 0;
  box-sizing: border-box;
}
@media (max-width: 720px) {
  .bd-obsettings-plugin {
    max-width: none;
  }
  .bd-obsettings-plugin .bd-inp {
    width: 100%;
    box-sizing: border-box;
  }
}
.bd-obsettings-plugin-name {
  font-size: 16px;
  margin: 0 0 10px;
}
.bd-obsettings-head .bd-btn:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
</style>
