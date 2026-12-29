<template>
  <div class="bd-obw-app-row" data-cy="bd-onboarding-app-row">
    <div class="bd-obw-app-main">
      <span class="bd-obw-app-name">{{ plugin.name }}</span>
      <span class="bd-obw-app-id bd-mono">{{ plugin.id }}</span>
      <span v-if="plugin.inUse" class="bd-obw-app-chip bd-obw-app-chip--use" data-cy="bd-onboarding-app-inuse">
        {{ t('bd.onboardingAppsInUse') }}
      </span>
    </div>
    <span
      class="bd-obw-app-chip"
      :class="`bd-obw-app-chip--${badge.tone}`"
      data-cy="bd-onboarding-app-badge"
      :data-detected="String(plugin.detected)"
    >
      {{ t(badge.labelKey) }}
    </span>
    <button
      type="button"
      class="bd-obw-app-switch"
      role="switch"
      :aria-checked="on ? 'true' : 'false'"
      :aria-label="plugin.name"
      :data-cy="`bd-onboarding-app-toggle-${plugin.id}`"
      @click="emit('toggle')"
    >
      <span class="bd-obw-app-knob" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import type { OnboardingDetectPlugin } from '../../composables/useOnboarding'

/** Fila de plugin del paso apps: nombre/id, chip En uso, badge de detección
 *  (Detectado/No detectado/Sin señal) y switch accesible (botón real). */
const props = defineProps<{ plugin: OnboardingDetectPlugin; on: boolean }>()
const emit = defineEmits<{ (e: 'toggle'): void }>()

const { t } = useI18nStore()

const badge = computed(() => {
  if (props.plugin.detected === true) return { labelKey: 'bd.onboardingAppsDetected', tone: 'ok' }
  if (props.plugin.detected === false) return { labelKey: 'bd.onboardingAppsNotDetected', tone: 'muted' }
  return { labelKey: 'bd.onboardingAppsNoSignal', tone: 'warn' }
})
</script>

<style scoped>
.bd-obw-app-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 12px;
  background: var(--bd-sf, #202226);
  min-height: 44px;
  flex-wrap: wrap;
}
.bd-obw-app-main {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
}
.bd-obw-app-name {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bd-obw-app-id {
  color: var(--bd-mu, #9aa0a8);
  font-size: 12px;
}
.bd-obw-app-chip {
  flex: none;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--bd-ln, #2f333a);
  color: var(--bd-mu, #9aa0a8);
  white-space: nowrap;
}
.bd-obw-app-chip--ok {
  color: var(--bd-ok, #86cba5);
  border-color: var(--bd-ok, #86cba5);
}
.bd-obw-app-chip--warn {
  color: var(--bd-ac, #e0a84a);
  border-color: var(--bd-ac, #e0a84a);
}
.bd-obw-app-chip--use {
  color: var(--bd-ink, #e8e9eb);
}
.bd-obw-app-switch {
  flex: none;
  width: 46px;
  height: 26px;
  border-radius: 999px;
  border: 1px solid var(--bd-ln, #2f333a);
  background: var(--bd-tile, #26292e);
  position: relative;
  cursor: pointer;
  padding: 0;
}
.bd-obw-app-switch:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-app-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: var(--bd-mu, #9aa0a8);
  transition: left 140ms ease, background 140ms ease;
}
.bd-obw-app-switch[aria-checked='true'] {
  background: var(--bd-ac, #e0a84a);
}
.bd-obw-app-switch[aria-checked='true'] .bd-obw-app-knob {
  left: 22px;
  background: #17181b;
}
@media (prefers-reduced-motion: reduce) {
  .bd-obw-app-knob {
    transition: none;
  }
}
</style>
