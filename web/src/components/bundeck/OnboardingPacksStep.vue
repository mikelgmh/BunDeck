<template>
  <div class="bd-obpacks" data-cy="bd-onboarding-packs-step">
    <p v-if="status === 'loading'" class="bd-obpacks-status" role="status" aria-live="polite" data-cy="bd-onboarding-packs-loading">
      {{ t('bd.onboardingPacksLoading') }}
    </p>
    <div v-else-if="status === 'error'" class="bd-obpacks-status" data-cy="bd-onboarding-packs-error">
      <p class="bd-obpacks-error-text" role="alert">{{ t('bd.onboardingPacksError') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-packs-retry" @click="onRetry?.()">
        {{ t('bd.catalogRetry') }}
      </button>
    </div>
    <p v-else-if="!packs.length" class="bd-obpacks-status" data-cy="bd-onboarding-packs-empty">
      {{ t('bd.onboardingPacksEmpty') }}
    </p>
    <div v-else class="bd-obpacks-layout">
      <ul class="bd-obpacks-list" data-cy="bd-onboarding-packs-list">
        <li v-for="pack in scoredPacks" :key="pack.id">
          <button
            type="button"
            class="bd-obpacks-tile"
            :class="{ 'is-selected': modelValue.includes(pack.id), 'is-previewing': previewPack?.id === pack.id }"
            :aria-pressed="modelValue.includes(pack.id)"
            :data-cy="`bd-onboarding-pack-${pack.id}`"
            @click="togglePack(pack)"
            @mouseenter="schedulePreview(pack)"
            @focus="schedulePreview(pack)"
          >
            <span class="bd-obpacks-tile-icon" aria-hidden="true">
              <component :is="iconOf(pack)" :size="20" stroke-width="1.75" />
            </span>
            <span class="bd-obpacks-tile-text">
              <span class="bd-obpacks-tile-name">{{ pack.name }} <span v-if="packScore(pack) > 0" class="bd-obpacks-foryou" :data-cy="`bd-onboarding-pack-foryou-${pack.id}`">{{ t('bd.onboardingPackForYou') }}</span></span>
              <span class="bd-obpacks-tile-desc">{{ pack.description }}</span>
            </span>
          </button>
        </li>
      </ul>

      <div class="bd-obpacks-preview-col">
        <div v-if="previewPack && previewPack.pages.length > 1" class="bd-obpacks-page-sep" role="group" :aria-label="previewPack.name" data-cy="bd-onboarding-pack-pages">
          <button
            v-for="page in previewPack.pages"
            :key="page.specId"
            type="button"
            class="bd-btn bd-obpacks-page-chip"
            :aria-pressed="previewPage?.specId === page.specId"
            :data-cy="`bd-onboarding-pack-page-${page.specId.replace('/', '-')}`"
            @click="previewPageSpecId = page.specId"
          >
            {{ page.name }}
          </button>
        </div>
        <OnboardingPackPreview :page="previewPage" :loading="status === 'loading'" />
      </div>
    </div>

    <div v-if="anyAutos" class="bd-obpacks-autos">
      <label class="bd-sw" :title="t('bd.onboardingPacksAutos')">
        <input
          type="checkbox"
          :checked="autosEnabled"
          :aria-label="t('bd.onboardingPacksAutos')"
          data-cy="bd-onboarding-packs-autos"
          @change="emit('update:autosEnabled', ($event.target as HTMLInputElement).checked)"
        /><span></span>
      </label>
      <span>
        <b>{{ t('bd.onboardingPacksAutos') }}</b>
        <span class="bd-obpacks-tile-desc bd-obpacks-autos-hint">{{ t('bd.onboardingPacksAutosHint') }}</span>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import * as LucideIcons from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import type { OnboardingPack, OnboardingPackPage } from '../../composables/useOnboarding'
import { collectPluginIdsFromActions } from '../../utils/pluginSettings'
import OnboardingPackPreview from './OnboardingPackPreview.vue'

/** Señales de detección del daemon por plugin (W3), tal como las expone apps. */
export interface PackPluginSignal { detected: boolean | null; inUse: boolean; enabled: boolean }

/**
 * Paso packs (2.2): lista multi-selección SIN preselección (ninguno viene
 * marcado; elegir es opcional y solo se registra en sesión hasta finish).
 * La preview cambia al hojear/enfocar una tarjeta con debounce de 180ms
 * (patrón DashHub/casa): mientras tanto se retiene la preview anterior
 * (sin parpadeo). Click en la tarjeta selecciona y previsualiza al momento.
 */
const props = withDefaults(
  defineProps<{
    packs: OnboardingPack[]
    status: 'loading' | 'error' | 'ready'
    modelValue: string[]
    /** Señales de detección para el orden «para ti» (W3); sin ellas, orden actual. */
    pluginSignals?: Record<string, PackPluginSignal>
    /** Fase C4: switch global de automatizaciones de pack (defecto ON). */
    autosEnabled?: boolean
    onRetry?: () => void
  }>(),
  { onRetry: undefined, pluginSignals: undefined, autosEnabled: true },
)
const emit = defineEmits<{
  (e: 'update:modelValue', v: string[]): void
  (e: 'update:autosEnabled', v: boolean): void
}>()

/** El switch solo se muestra si algún pack del catálogo adjunta automatizaciones. */
const anyAutos = computed(() => props.packs.some((p) => (p.autos?.length ?? 0) > 0))

const { t } = useI18nStore()
const icons = LucideIcons as Record<string, any>
const iconOf = (pack: OnboardingPack) => icons[pack.icon] ?? icons.Package

/**
 * Match simple (W3): por cada plugin referenciado por las acciones de las
 * páginas del pack, +2 si está detectado en este PC y +3 si está en uso o
 * habilitado (señales ya cargadas en el wizard, sin llamadas nuevas).
 * Orden estable: empate conserva el orden del catálogo; sin señales, el
 * orden actual intacto y sin etiqueta «Para ti».
 */
function packScore(pack: OnboardingPack): number {
  const signals = props.pluginSignals
  if (!signals) return 0
  const ids = new Set<string>()
  for (const page of pack.pages) collectPluginIdsFromActions(page.buttons, ids)
  let score = 0
  for (const id of ids) {
    const s = signals[id]
    if (!s) continue
    if (s.detected === true) score += 2
    if (s.inUse || s.enabled) score += 3
  }
  return score
}

const scoredPacks = computed(() => {
  if (!props.pluginSignals) return props.packs
  return [...props.packs].sort((a, b) => packScore(b) - packScore(a))
})

const previewPackId = ref('')
const previewPageSpecId = ref('')
let previewTimer: ReturnType<typeof setTimeout> | null = null

const previewPack = computed(() => props.packs.find((p) => p.id === previewPackId.value) ?? null)
const previewPage = computed<OnboardingPackPage | null>(() => {
  if (!previewPack.value) return null
  return previewPack.value.pages.find((p) => p.specId === previewPageSpecId.value)
    ?? previewPack.value.pages[0]
    ?? null
})

function showPreview(pack: OnboardingPack) {
  previewPackId.value = pack.id
  previewPageSpecId.value = pack.pages[0]?.specId ?? ''
}

function schedulePreview(pack: OnboardingPack) {
  if (previewTimer) clearTimeout(previewTimer)
  if (previewPackId.value === pack.id) return
  previewTimer = setTimeout(() => showPreview(pack), 180)
}

function togglePack(pack: OnboardingPack) {
  if (previewTimer) clearTimeout(previewTimer)
  showPreview(pack)
  const next = props.modelValue.includes(pack.id)
    ? props.modelValue.filter((id) => id !== pack.id)
    : [...props.modelValue, pack.id]
  emit('update:modelValue', next)
}

// Al cargar el catálogo, previsualizar el primer pack sin selección alguna.
watch(
  () => props.packs,
  (packs) => {
    if (!previewPackId.value && packs.length) showPreview(packs[0])
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer)
})
</script>

<style scoped>
.bd-obpacks {
  min-width: 0;
}
.bd-obpacks-status {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
}
.bd-obpacks-error-text {
  color: var(--bd-dng, #ec8e7e);
  margin: 0 0 10px;
}
.bd-obpacks-layout {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: 18px;
  align-items: start;
}
.bd-obpacks-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.bd-obpacks-tile {
  width: 100%;
  display: flex;
  gap: 12px;
  align-items: flex-start;
  text-align: left;
  padding: 12px 14px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 12px;
  background: var(--bd-sf, #202226);
  color: var(--bd-ink, #e8e9eb);
  font: inherit;
  cursor: pointer;
  min-height: 52px;
}
.bd-obpacks-tile:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obpacks-tile.is-selected {
  border-color: var(--bd-ac, #e0a84a);
  box-shadow: 0 0 0 1px var(--bd-ac, #e0a84a);
}
.bd-obpacks-tile.is-previewing {
  background: var(--bd-tile, #26292e);
}
.bd-obpacks-tile-icon {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  border: 1px solid var(--bd-ln, #2f333a);
  color: var(--bd-ac, #e0a84a);
}
.bd-obpacks-tile-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bd-obpacks-tile-name {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bd-obpacks-foryou {
  font-size: 11px; font-weight: 600; color: var(--bd-ac, #e0a84a);
  border: 1px solid var(--bd-ac, #e0a84a); border-radius: 999px; padding: 1px 7px; white-space: nowrap;
}
.bd-obpacks-tile-desc {
  color: var(--bd-mu, #9aa0a8);
  font-size: 13px;
  line-height: 1.45;
}
.bd-obpacks-autos {
  grid-column: 1 / -1;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 12px;
  background: var(--bd-sf, #202226);
}
.bd-obpacks-autos-hint { display: block; margin-top: 2px; }
.bd-obpacks-preview-col {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bd-obpacks-page-sep {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
@media (max-width: 720px) {
  .bd-obpacks-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
