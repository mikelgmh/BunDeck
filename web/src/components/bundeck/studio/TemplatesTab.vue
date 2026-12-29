<template>
  <div class="bd-templates-empty" data-cy="bd-studio-templates">
    <span class="bd-studio-empty-icon" aria-hidden="true">
      <Sparkles :size="26" stroke-width="1.5" />
    </span>
    <h3>{{ t('bd.studioTemplatesEmptyTitle') }}</h3>
    <p>{{ t('bd.studioTemplatesEmpty') }}</p>
    <button type="button" class="bd-btn bd-pri" data-cy="bd-studio-templates-cta" @click="emit('goto-automations')">
      {{ t('bd.studioGoAutomations') }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { Sparkles } from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'

const { t } = useI18nStore()

const emit = defineEmits<{ (e: 'goto-automations'): void }>()
</script>

<style scoped>
.bd-templates-empty {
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
.bd-templates-empty h3 { margin: 0; font-size: 18px; font-weight: 600; }
.bd-templates-empty p { max-width: 48ch; margin: 0; color: var(--bd-mu); line-height: 1.5; }
</style>
