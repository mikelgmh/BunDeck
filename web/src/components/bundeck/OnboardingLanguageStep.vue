<template>
  <div class="bd-obw-lang" data-cy="bd-onboarding-language-step">
    <div role="radiogroup" :aria-label="t('bd.language')" class="bd-obw-lang-group">
      <label v-for="opt in options" :key="opt.locale" class="bd-obw-choice">
        <input
          type="radio"
          name="bd-onboarding-language"
          :value="opt.locale"
          :checked="currentLocale === opt.locale"
          :data-cy="`bd-onboarding-lang-${opt.locale}`"
          @change="choose(opt.locale)"
        />
        <span>{{ t(opt.labelKey) }}</span>
      </label>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18nStore } from '../../composables/useI18n'

/**
 * Paso idioma (Fase 1, 1.1): mismas opciones y mismo mecanismo que Ajustes
 * (select es/en con claves toolbar.* y `setLocale` del store, que persiste
 * `ui.language` en el daemon al instante). No hay opción "auto" guardada en
 * el sistema actual: la detección por SO (detectLocale) solo resuelve el
 * idioma inicial cuando no hay nada guardado, así que el paso no inventa
 * otro mecanismo. Cambiar aquí recarga los textos sin salir del paso.
 */
const props = withDefaults(defineProps<{ apiBase?: string }>(), { apiBase: '' })

const { t, currentLocale, setLocale } = useI18nStore()

const options = computed(() => [
  { locale: 'es', labelKey: 'toolbar.spanish' },
  { locale: 'en', labelKey: 'toolbar.english' },
])

function choose(locale: string) {
  setLocale(locale, props.apiBase || undefined)
}
</script>

<style scoped>
.bd-obw-lang-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 420px;
}
.bd-obw-choice {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 52px;
  padding: 12px 16px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 12px;
  background: var(--bd-sf, #202226);
  cursor: pointer;
  font-size: 15px;
}
.bd-obw-choice:focus-within {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-choice input {
  width: 18px;
  height: 18px;
  accent-color: var(--bd-ac, #e0a84a);
  flex: none;
}
</style>
