<template>
  <div class="bd-obw-apps" data-cy="bd-onboarding-apps-step">
    <div class="bd-obw-apps-tools">
      <label class="bd-obw-sr-only" for="bd-obw-apps-q">{{ t('bd.onboardingAppsSearch') }}</label>
      <input
        id="bd-obw-apps-q"
        v-model="query"
        type="search"
        class="bd-inp bd-obw-apps-search"
        :placeholder="t('bd.onboardingAppsSearch')"
        autocomplete="off"
        spellcheck="false"
        data-cy="bd-onboarding-apps-search"
      />
    </div>

    <p v-if="status === 'loading'" class="bd-obw-apps-status" role="status" aria-live="polite" data-cy="bd-onboarding-apps-loading">
      {{ t('bd.onboardingAppsLoading') }}
    </p>
    <div v-else-if="status === 'error'" class="bd-obw-apps-status" data-cy="bd-onboarding-apps-error">
      <p class="bd-obw-apps-error-text" role="alert">{{ t('bd.onboardingAppsError') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-apps-retry" @click="load">
        {{ t('bd.catalogRetry') }}
      </button>
    </div>
    <p v-else-if="!plugins.length" class="bd-obw-apps-status" data-cy="bd-onboarding-apps-empty">
      {{ t('bd.onboardingAppsEmpty') }}
    </p>
    <template v-else>
      <p v-if="query.trim() && !filtered.length" class="bd-obw-apps-status" data-cy="bd-onboarding-apps-noresult">
        {{ t('bd.onboardingAppsNoResults') }}
        <button type="button" class="bd-btn" data-cy="bd-onboarding-apps-clearsearch" @click="query = ''">
          {{ t('bd.onboardingAppsClearSearch') }}
        </button>
      </p>
      <template v-else-if="query.trim()">
        <ul class="bd-obw-apps-list">
          <li v-for="p in filtered" :key="p.id">
            <OnboardingAppRow :plugin="p" :on="!!toggles[p.id]" @toggle="flip(p)" />
          </li>
        </ul>
      </template>
      <template v-else>
        <ul v-if="primary.length" class="bd-obw-apps-list" data-cy="bd-onboarding-apps-detected-list">
          <li v-for="p in primary" :key="p.id">
            <OnboardingAppRow :plugin="p" :on="!!toggles[p.id]" @toggle="flip(p)" />
          </li>
        </ul>
        <!-- W2: sugeridos (detectados, ni en uso ni habilitados) en su grupo
             plegado; la preselección NO cambia (sugerido no auto-habilita). -->
        <details v-if="suggestedList.length" class="bd-obw-apps-more" data-cy="bd-onboarding-apps-suggested">
          <summary>{{ t('bd.onboardingAppsSuggested') }} ({{ suggestedList.length }})</summary>
          <ul class="bd-obw-apps-list">
            <li v-for="p in suggestedList" :key="p.id">
              <OnboardingAppRow :plugin="p" :on="!!toggles[p.id]" @toggle="flip(p)" />
            </li>
          </ul>
        </details>
        <details v-if="rest.length" class="bd-obw-apps-more" data-cy="bd-onboarding-apps-more">
          <summary>{{ t('bd.onboardingAppsShowAll') }} ({{ rest.length }})</summary>
          <ul class="bd-obw-apps-list">
            <li v-for="p in rest" :key="p.id">
              <OnboardingAppRow :plugin="p" :on="!!toggles[p.id]" @toggle="flip(p)" />
            </li>
          </ul>
        </details>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import type { OnboardingDetectPlugin, PluginToggleChange } from '../../composables/useOnboarding'
import OnboardingAppRow from './OnboardingAppRow.vue'

/**
 * Paso apps (Fase 1, 1.3): detección real del daemon (GET
 * /api/v1/onboarding/detect) al montar — el wizard lo abre al empezar,
 * así la detección está lista al llegar al paso. La preselección es el
 * estado del servidor (enabled, o on si está en uso): detectar NUNCA
 * cambia enabled por sí solo. Solo cuentan como cambios los toggles que
 * el usuario movió en esta sesión y que difieren del estado inicial
 * (`getChangedToggles`); el padre los aplica en finish. Saltar el paso
 * llama a `resetToggles` y no aplica nada de este paso.
 */
const props = withDefaults(
  defineProps<{ apiBase?: string; restoredToggles?: Record<string, boolean> }>(),
  { apiBase: '', restoredToggles: () => ({}) },
)
const emit = defineEmits<{ (e: 'toggles-change'): void }>()

const { t } = useI18nStore()

const status = ref<'loading' | 'error' | 'ready'>('loading')
const plugins = ref<OnboardingDetectPlugin[]>([])
const query = ref('')
const toggles = ref<Record<string, boolean>>({})
const initialToggles = ref<Record<string, boolean>>({})
const touched = ref<Set<string>>(new Set())

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return plugins.value
  return plugins.value.filter(
    (p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q),
  )
})
const primary = computed(() => filtered.value.filter((p) => p.detected === true && !p.suggested))
const suggestedList = computed(() => filtered.value.filter((p) => p.suggested === true))
const rest = computed(() => filtered.value.filter((p) => p.detected !== true && !p.suggested))

function flip(p: OnboardingDetectPlugin) {
  toggles.value[p.id] = !toggles.value[p.id]
  touched.value = new Set([...touched.value, p.id])
  emit('toggles-change')
}

function getChangedToggles(): PluginToggleChange[] {
  const changes: PluginToggleChange[] = []
  for (const p of plugins.value) {
    if (!touched.value.has(p.id)) continue
    if (toggles.value[p.id] !== initialToggles.value[p.id]) {
      changes.push({ id: p.id, enabled: !!toggles.value[p.id] })
    }
  }
  return changes
}

function resetToggles() {
  toggles.value = { ...initialToggles.value }
  touched.value = new Set()
  emit('toggles-change')
}

/**
 * Plugins que quedarán enabled tras finish (conjunto "elegidos" (a) del
 * paso settings 2B): tocados → su toggle actual; no tocados → el enabled
 * del servidor. Un plugin en uso pero deshabilitado y sin tocar NO entra
 * (finish no lo habilitará).
 */
function getFinalEnabledIds(): string[] {
  return plugins.value
    .filter((p) => (touched.value.has(p.id) ? !!toggles.value[p.id] : !!p.enabled))
    .map((p) => p.id)
}

/**
 * Señales de detección del SERVIDOR (sin toggles de sesión) para el match de
 * packs (W3) y el grupo «después» de settings (W4). Vacío hasta cargar.
 */
function getDetectionSignals(): Record<string, { detected: boolean | null; inUse: boolean; enabled: boolean }> {
  const out: Record<string, { detected: boolean | null; inUse: boolean; enabled: boolean }> = {}
  for (const p of plugins.value) {
    out[p.id] = { detected: p.detected, inUse: !!p.inUse, enabled: !!p.enabled }
  }
  return out
}

/**
 * Habilitados en el servidor que el usuario NO ha tocado en este paso (W4):
 * son los «después» de settings si tampoco los piden los packs elegidos.
 */
function getUntouchedEnabledIds(): string[] {
  return plugins.value.filter((p) => p.enabled && !touched.value.has(p.id)).map((p) => p.id)
}

/** Toggles tocados en sesión (id → valor final), para persistir/reanudar (2.5). */
function getSessionToggles(): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const id of touched.value) out[id] = !!toggles.value[id]
  return out
}

async function load() {
  status.value = 'loading'
  if (!props.apiBase) {
    status.value = 'error'
    return
  }
  try {
    const res = await fetch(`${props.apiBase}/onboarding/detect`, {
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = await res.json()
    if (!Array.isArray(body?.plugins)) throw new Error('Respuesta de detección inválida')
    plugins.value = body.plugins as OnboardingDetectPlugin[]
    const initial: Record<string, boolean> = {}
    for (const p of plugins.value) initial[p.id] = !!(p.enabled || p.inUse)
    initialToggles.value = initial
    toggles.value = { ...initial }
    touched.value = new Set()
    // Reanudación (2.5): los toggles restaurados mandan sobre los defaults
    // enabled||inUse, solo para ids que la detección actual conoce (los
    // desconocidos se descartan aquí y nunca llegan a finish).
    for (const [id, v] of Object.entries(props.restoredToggles ?? {})) {
      if (id in toggles.value && typeof v === 'boolean') {
        toggles.value[id] = v
        touched.value.add(id)
      }
    }
    status.value = 'ready'
    emit('toggles-change')
  } catch {
    status.value = 'error'
  }
}

onMounted(() => {
  void load()
})

defineExpose({ getChangedToggles, resetToggles, load, getFinalEnabledIds, getSessionToggles, getDetectionSignals, getUntouchedEnabledIds })
</script>

<style scoped>
.bd-obw-apps {
  max-width: 640px;
  min-width: 0;
}
.bd-obw-apps-tools {
  margin-bottom: 12px;
}
.bd-obw-apps-search {
  width: 100%;
  box-sizing: border-box;
}
.bd-obw-apps-status {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
}
.bd-obw-apps-error-text {
  color: var(--bd-dng, #ec8e7e);
  margin: 0 0 10px;
}
.bd-obw-apps-list {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bd-obw-apps-more summary {
  cursor: pointer;
  padding: 8px 4px;
  color: var(--bd-mu, #9aa0a8);
  font-size: 14px;
}
.bd-obw-apps-more summary:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
