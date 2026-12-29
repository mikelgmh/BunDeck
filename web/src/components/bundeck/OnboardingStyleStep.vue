<template>
  <div class="bd-obw-style" data-cy="bd-onboarding-style-step">
    <button
      type="button"
      class="bd-obw-style-card"
      :class="{ 'is-selected': modelValue === 'minimal' }"
      :aria-pressed="modelValue === 'minimal'"
      data-cy="bd-onboarding-style-minimal"
      @click="emit('update:modelValue', 'minimal')"
    >
      <span class="bd-obw-style-preview bd-obw-style-preview--minimal" aria-hidden="true">
        <i /><i /><i /><i />
      </span>
      <span class="bd-obw-style-name">{{ t('bd.onboardingStyleMinimal') }}</span>
      <span class="bd-obw-style-desc">{{ t('bd.onboardingStyleMinimalDesc') }}</span>
    </button>
    <button
      type="button"
      class="bd-obw-style-card"
      :class="{ 'is-selected': modelValue === 'complete' }"
      :aria-pressed="modelValue === 'complete'"
      data-cy="bd-onboarding-style-complete"
      @click="emit('update:modelValue', 'complete')"
    >
      <span class="bd-obw-style-preview bd-obw-style-preview--complete" aria-hidden="true">
        <i v-for="n in 12" :key="n" />
      </span>
      <span class="bd-obw-style-name">{{ t('bd.onboardingStyleComplete') }}</span>
      <span class="bd-obw-style-desc">{{ t('bd.onboardingStyleCompleteDesc') }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { useI18nStore } from '../../composables/useI18n'
import type { OnboardingStyleChoice } from '../../composables/useOnboarding'

/**
 * Paso estilo (Fase 1, 1.2): dos Choice cards con preview CSS simple
 * (páginas grandes vs completas; la preview viva es Fase 2). La elección
 * SOLO se registra en el estado del wizard: se aplica en finish (padre →
 * daemon), nunca al entrar en el paso. Default = complete (seed actual).
 */
defineProps<{ modelValue: OnboardingStyleChoice }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: OnboardingStyleChoice): void }>()

const { t } = useI18nStore()
</script>

<style scoped>
.bd-obw-style {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 14px;
  max-width: 640px;
}
.bd-obw-style-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: stretch;
  text-align: left;
  padding: 16px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 14px;
  background: var(--bd-sf, #202226);
  color: var(--bd-ink, #e8e9eb);
  font: inherit;
  cursor: pointer;
  min-height: 52px;
}
.bd-obw-style-card:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-style-card.is-selected {
  border-color: var(--bd-ac, #e0a84a);
  box-shadow: 0 0 0 1px var(--bd-ac, #e0a84a);
}
.bd-obw-style-preview {
  display: grid;
  gap: 6px;
  margin-bottom: 4px;
}
.bd-obw-style-preview i {
  display: block;
  border-radius: 8px;
  background: var(--bd-tile, #26292e);
  border: 1px solid var(--bd-ln, #2f333a);
}
.bd-obw-style-preview--minimal {
  grid-template-columns: repeat(2, 1fr);
}
.bd-obw-style-preview--minimal i {
  height: 44px;
}
.bd-obw-style-preview--complete {
  grid-template-columns: repeat(4, 1fr);
}
.bd-obw-style-preview--complete i {
  height: 20px;
  border-radius: 5px;
}
.bd-obw-style-name {
  font-size: 16px;
  font-weight: 600;
}
.bd-obw-style-desc {
  color: var(--bd-mu, #9aa0a8);
  font-size: 13px;
  line-height: 1.5;
}
</style>
