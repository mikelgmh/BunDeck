<template>
  <div class="bd-obp" data-cy="bd-onboarding-pack-preview" :aria-busy="loading ? 'true' : 'false'">
    <div
      v-if="page"
      class="bd-obp-grid"
      inert
      :style="{
        gridTemplateColumns: `repeat(${page.cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${page.rows}, minmax(0, 1fr))`,
        aspectRatio: `${page.cols} / ${page.rows}`,
      }"
      data-cy="bd-onboarding-pack-preview-grid"
    >
      <DeckWidgetView
        v-for="w in widgets"
        :key="w.id"
        :widget="w"
        readonly
      />
    </div>
    <div v-else-if="loading" class="bd-obp-skeleton" role="status" aria-live="polite" data-cy="bd-onboarding-pack-preview-skeleton">
      <span v-for="n in 8" :key="n" aria-hidden="true" />
      <span class="bd-obw-sr-only">{{ t('bd.onboardingPacksLoading') }}</span>
    </div>
    <p v-else class="bd-obp-empty" data-cy="bd-onboarding-pack-preview-empty">
      {{ t('bd.onboardingPacksNoPreview') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import DeckWidgetView from './DeckWidgetView.vue'
import { useI18nStore } from '../../composables/useI18n'
import { packPageToDeckWidgets } from '../../utils/packPreview'
import type { OnboardingPackPage } from '../../composables/useOnboarding'

/**
 * Preview VIVA de una página de pack (2.2): render real con DeckWidgetView
 * (misma superficie de uso que DeckUseView) dentro de un contenedor inert —
 * objetos en memoria, cero escritura en BD/stores, sin interacción posible.
 * Mientras llega otra página, la anterior se retiene (lo decide el padre
 * con su debounce); el skeleton solo aparece sin nada previo que mostrar.
 */
const props = withDefaults(
  defineProps<{ page: OnboardingPackPage | null; loading?: boolean }>(),
  { loading: false },
)

const { t } = useI18nStore()

const widgets = computed(() => (props.page ? packPageToDeckWidgets(props.page) : []))
</script>

<style scoped>
.bd-obp {
  min-width: 0;
}
.bd-obp-grid {
  display: grid;
  gap: 6px;
  width: 100%;
  min-height: 120px;
}
.bd-obp-skeleton {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.bd-obp-skeleton span:not(.bd-obw-sr-only) {
  height: 44px;
  border-radius: 10px;
  border: 1px solid var(--bd-ln, #2f333a);
  background: var(--bd-sf, #202226);
  opacity: 0.6;
}
.bd-obp-empty {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
  margin: 0;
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
