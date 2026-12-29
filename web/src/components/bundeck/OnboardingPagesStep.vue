<template>
  <div class="bd-obpages" data-cy="bd-onboarding-pages-step">
    <div class="bd-obpages-tools">
      <label class="bd-obw-sr-only" for="bd-obpages-q">{{ t('bd.onboardingPagesSearch') }}</label>
      <input
        id="bd-obpages-q"
        v-model="query"
        type="search"
        class="bd-inp bd-obpages-search"
        :placeholder="t('bd.onboardingPagesSearch')"
        autocomplete="off"
        spellcheck="false"
        data-cy="bd-onboarding-pages-search"
      />
    </div>

    <p v-if="status === 'loading'" class="bd-obpages-status" role="status" aria-live="polite" data-cy="bd-onboarding-pages-loading">
      {{ t('bd.onboardingPacksLoading') }}
    </p>
    <div v-else-if="status === 'error'" class="bd-obpages-status" data-cy="bd-onboarding-pages-error">
      <p class="bd-obpages-error-text" role="alert">{{ t('bd.onboardingPacksError') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-pages-retry" @click="onRetry?.()">
        {{ t('bd.catalogRetry') }}
      </button>
    </div>
    <div v-else class="bd-obpages-layout">
      <div class="bd-obpages-listcol">
        <p v-if="!catalog.length" class="bd-obpages-status" data-cy="bd-onboarding-pages-empty">
          {{ t('bd.onboardingPagesEmpty') }}
        </p>
        <p v-else-if="query.trim() && !filtered.length" class="bd-obpages-status" data-cy="bd-onboarding-pages-noresult">
          {{ t('bd.onboardingAppsNoResults') }}
          <button type="button" class="bd-btn" data-cy="bd-onboarding-pages-clearsearch" @click="query = ''">
            {{ t('bd.onboardingAppsClearSearch') }}
          </button>
        </p>
        <ul v-else class="bd-obpages-list" data-cy="bd-onboarding-pages-list">
          <li v-for="entry in filtered" :key="entry.page.specId">
            <label
              class="bd-obpages-row"
              :class="{ 'is-previewing': previewPage?.specId === entry.page.specId }"
              @mouseenter="schedulePreview(entry.page)"
              @focusin="schedulePreview(entry.page)"
            >
              <input
                type="checkbox"
                :checked="modelValue.includes(entry.page.specId)"
                :data-cy="`bd-onboarding-page-${entry.page.specId.replace('/', '-')}`"
                @change="togglePage(entry.page.specId, ($event.target as HTMLInputElement).checked)"
              />
              <span class="bd-obpages-row-text">
                <span class="bd-obpages-row-name">{{ entry.page.name }}</span>
                <span class="bd-obpages-row-pack">{{ entry.packName }}</span>
              </span>
            </label>
          </li>
        </ul>
      </div>
      <div class="bd-obpages-preview-col">
        <OnboardingPackPreview :page="previewPage" :loading="status === 'loading'" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import type { OnboardingPack, OnboardingPackPage } from '../../composables/useOnboarding'
import OnboardingPackPreview from './OnboardingPackPreview.vue'

/**
 * Paso páginas sueltas (2.3): catálogo = páginas de todos los packs
 * deduplicadas por specId, EXCLUYENDO las de los packs seleccionados en el
 * paso anterior (ya vendrán con el pack). Multi-selección opcional sin
 * preselección, guardada en sesión hasta finish. Preview viva al
 * hojear/enfocar (debounce 180ms, reteniendo la anterior) reutilizando el
 * mismo OnboardingPackPreview del paso packs.
 */
const props = withDefaults(
  defineProps<{
    packs: OnboardingPack[]
    status: 'loading' | 'error' | 'ready'
    modelValue: string[]
    selectedPackIds: string[]
    onRetry?: () => void
  }>(),
  { onRetry: undefined },
)
const emit = defineEmits<{ (e: 'update:modelValue', v: string[]): void }>()

const { t } = useI18nStore()
const query = ref('')
const previewSpecId = ref('')
let previewTimer: ReturnType<typeof setTimeout> | null = null

interface CatalogEntry { packId: string; packName: string; page: OnboardingPackPage }

/** Páginas elegibles: excluye packs seleccionados; dedup por specId. */
const catalog = computed<CatalogEntry[]>(() => {
  const seen = new Set<string>()
  const out: CatalogEntry[] = []
  for (const pack of props.packs) {
    if (props.selectedPackIds.includes(pack.id)) continue
    for (const page of pack.pages) {
      if (seen.has(page.specId)) continue
      seen.add(page.specId)
      out.push({ packId: pack.id, packName: pack.name, page })
    }
  }
  return out
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return catalog.value
  return catalog.value.filter(
    (e) => e.page.name.toLowerCase().includes(q) || e.packName.toLowerCase().includes(q),
  )
})

const previewPage = computed<OnboardingPackPage | null>(() => {
  const all = props.packs.flatMap((p) => p.pages)
  return all.find((p) => p.specId === previewSpecId.value) ?? filtered.value[0]?.page ?? null
})

function schedulePreview(page: OnboardingPackPage) {
  if (previewTimer) clearTimeout(previewTimer)
  if (previewSpecId.value === page.specId) return
  previewTimer = setTimeout(() => {
    previewSpecId.value = page.specId
  }, 180)
}

function togglePage(specId: string, on: boolean) {
  const next = on
    ? [...new Set([...props.modelValue, specId])]
    : props.modelValue.filter((s) => s !== specId)
  emit('update:modelValue', next)
}

// Si el pack de la página previsualizada pasa a estar seleccionado, su
// página sale del catálogo: la preview vuelve a la primera elegible.
watch(catalog, (entries) => {
  if (previewSpecId.value && !entries.some((e) => e.page.specId === previewSpecId.value)) {
    previewSpecId.value = entries[0]?.page.specId ?? ''
  }
})

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer)
})
</script>

<style scoped>
.bd-obpages {
  min-width: 0;
}
.bd-obpages-tools {
  margin-bottom: 12px;
  max-width: 480px;
}
.bd-obpages-search {
  width: 100%;
  box-sizing: border-box;
}
.bd-obpages-status {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
}
.bd-obpages-error-text {
  color: var(--bd-dng, #ec8e7e);
  margin: 0 0 10px;
}
.bd-obpages-layout {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: 18px;
  align-items: start;
}
.bd-obpages-listcol {
  min-width: 0;
}
.bd-obpages-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bd-obpages-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 12px;
  background: var(--bd-sf, #202226);
  cursor: pointer;
  min-height: 44px;
}
.bd-obpages-row:focus-within {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obpages-row.is-previewing {
  background: var(--bd-tile, #26292e);
}
.bd-obpages-row input {
  width: 18px;
  height: 18px;
  flex: none;
  accent-color: var(--bd-ac, #e0a84a);
}
.bd-obpages-row-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.bd-obpages-row-name {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bd-obpages-row-pack {
  color: var(--bd-mu, #9aa0a8);
  font-size: 12px;
}
.bd-obpages-preview-col {
  min-width: 0;
}
.bd-obw-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
@media (max-width: 720px) {
  .bd-obpages-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
