<template>
  <div class="bd-oblook" data-cy="bd-onboarding-look-step">
    <div class="bd-oblook-layout">
      <div class="bd-oblook-preview" data-cy="bd-onboarding-look-preview" :style="previewStyle">
        <OnboardingPackPreview :page="previewPage" :loading="previewLoading" />
      </div>

      <div class="bd-oblook-controls">
        <div class="bd-obpals" role="group" :aria-label="t('bd.palette')">
          <button
            v-for="pal in paletteOptions"
            :key="pal.id"
            type="button"
            class="bd-pal bd-oblook-pal"
            :class="{ 'is-selected': palette === pal.id }"
            :aria-pressed="palette === pal.id ? 'true' : 'false'"
            :data-cy="`bd-onboarding-look-${pal.id}`"
            @click="palette = pal.id"
          >
            <span class="bd-sw4" aria-hidden="true"><i v-for="(c, i) in pal.colors" :key="i" :style="{ background: c }" /></span>
            {{ t(PALETTE_LABEL_KEYS[pal.id]) }}
          </button>
        </div>

        <div class="bd-oblook-mode">
          <span class="bd-oblook-modelabel">{{ t('bd.colorMode') }}</span>
          <div class="bd-seg" role="group" :aria-label="t('bd.colorMode')">
            <button
              v-for="m in modeOptions"
              :key="m.id"
              type="button"
              :aria-pressed="colorMode === m.id ? 'true' : 'false'"
              :data-cy="`bd-onboarding-look-mode-${m.id}`"
              @click="colorMode = m.id"
            >{{ t(m.key) }}</button>
          </div>
          <div v-if="colorMode === 'hours'" class="bd-oblook-hours">
            <label class="bd-obsettings-time">{{ t('bd.colorFrom') }}
              <input type="time" class="bd-inp" :value="colorFrom" data-cy="bd-onboarding-look-from" @change="colorFrom = ($event.target as HTMLInputElement).value" />
            </label>
            <label class="bd-obsettings-time">{{ t('bd.colorTo') }}
              <input type="time" class="bd-inp" :value="colorTo" data-cy="bd-onboarding-look-to" @change="colorTo = ($event.target as HTMLInputElement).value" />
            </label>
          </div>
        </div>

        <div class="bd-oblook-nav">
          <NavPrefsField reduced :value="bdNavPrefs" @change="bdSetNavPrefs" />
          <p class="bd-hint">{{ t('bd.onboardingLookNavHint') }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, type CSSProperties } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  bdCustomPalette,
  bdNavPrefs,
  bdPalette,
  bdColorMode,
  bdColorFrom,
  bdColorTo,
  bdSetColorHours,
  bdSetColorMode,
  bdSetNavPrefs,
  bdSetPalette,
  type BdPalette,
} from '../../composables/useBunDeckUi'
import {
  BUILTIN_PALETTES,
  customPaletteToTokens,
  deriveVariantTokens,
  isValidTimeHHMM,
  nativeVariantOfPalette,
  resolveColorVariant,
  tokensToCssVars,
  type BdColorMode,
} from '../../utils/appearance'
import { paletteSwatchOptions, type PaletteOptionId } from '../../utils/paletteOptions'
import type { OnboardingLookChoice, OnboardingPackPage } from '../../composables/useOnboarding'
import OnboardingPackPreview from './OnboardingPackPreview.vue'
import NavPrefsField from './NavPrefsField.vue'

/**
 * Paso look-lite (W1): paletas del sistema + modo, con preview de página real
 * vestida SOLO con tokens inline de la elección (la app no cambia de aspecto
 * durante el paso). Semántica (asimetría deliberada, como en DashHub):
 * - Paleta/modo: elección en sesión; solo se aplican con Continue
 *   (`applyChoice`, lo llama el wizard al salir hacia adelante). Skip y la
 *   navegación por el rail no aplican nada.
 * - Barra embebida: guarda AL MOMENTO en el canal global (bdSetNavPrefs),
 *   igual que DashHub guarda la nav al elegir look. Lo dice el hint del bloque.
 * Sin editor de looks, sin fuente propia, sin CSS de temas (decisiones cerradas).
 */
const props = withDefaults(defineProps<{
  /** Elección ya aplicada guardada en la sesión del wizard (si la hay). */
  initial?: OnboardingLookChoice | null
  previewPage?: OnboardingPackPage | null
  previewLoading?: boolean
}>(), { initial: null, previewPage: null, previewLoading: false })

const { t } = useI18nStore()

function startingChoice(): OnboardingLookChoice {
  return props.initial ?? {
    palette: bdPalette.value,
    colorMode: bdColorMode.value,
    colorFrom: bdColorFrom.value,
    colorTo: bdColorTo.value,
  }
}

const palette = ref<BdPalette>(startingChoice().palette as BdPalette)
const colorMode = ref<BdColorMode>(startingChoice().colorMode)
const colorFrom = ref(startingChoice().colorFrom)
const colorTo = ref(startingChoice().colorTo)

const PALETTE_LABEL_KEYS: Record<string, string> = {
  auto: 'bd.palAuto', grafito: 'bd.palGrafito', papel: 'bd.palPapel',
  medianoche: 'bd.palMedianoche', bosque: 'bd.palBosque', arena: 'bd.palArena', custom: 'bd.palCustom',
}

/** Rejilla: built-ins + auto; la custom solo si existe una guardada. */
const paletteOptions = computed(() => paletteSwatchOptions(bdCustomPalette.value))

const modeOptions: Array<{ id: BdColorMode; key: string }> = [
  { id: 'auto', key: 'bd.colorModeAuto' },
  { id: 'dark', key: 'bd.colorModeDark' },
  { id: 'light', key: 'bd.colorModeLight' },
  { id: 'hours', key: 'bd.colorModeHours' },
  { id: 'system', key: 'bd.colorModeSystem' },
]

function systemLightNow(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
      : false
  } catch {
    return false
  }
}

/**
 * Tokens inline de la elección SOLO para el contenedor de la preview:
 * resuelve paleta (`auto` → papel/grafito por sistema, como el host) y
 * variante por el modo elegido, derivando la contraria con el mismo
 * generador de Fase 3 que usa la app.
 */
const previewStyle = computed<CSSProperties>(() => {
  const light = systemLightNow()
  const resolved: PaletteOptionId = palette.value === 'auto' ? (light ? 'papel' : 'grafito') : palette.value
  const variant = resolveColorVariant({
    mode: colorMode.value,
    from: colorFrom.value,
    to: colorTo.value,
    now: new Date(),
    systemLight: light,
    nativeVariant: nativeVariantOfPalette(resolved, bdCustomPalette.value?.variant),
  })
  if (resolved === 'custom') {
    const custom = bdCustomPalette.value
    if (!custom) return {}
    const native = customPaletteToTokens(custom)
    const tokens = variant === custom.variant ? native : deriveVariantTokens(native, custom.variant, variant)
    return tokensToCssVars(tokens, variant) as CSSProperties
  }
  const builtin = BUILTIN_PALETTES[resolved as keyof typeof BUILTIN_PALETTES]
  if (!builtin) return {}
  const tokens = variant === builtin.variant
    ? builtin.tokens
    : deriveVariantTokens(builtin.tokens, builtin.variant, variant)
  return tokensToCssVars(tokens, variant) as CSSProperties
})

/** Aplica la elección por el canal global de preferencias y la devuelve (sesión). */
function applyChoice(): OnboardingLookChoice {
  bdSetPalette(palette.value)
  bdSetColorMode(colorMode.value)
  if (isValidTimeHHMM(colorFrom.value) && isValidTimeHHMM(colorTo.value)) {
    bdSetColorHours(colorFrom.value, colorTo.value)
  }
  return {
    palette: palette.value,
    colorMode: colorMode.value,
    colorFrom: colorFrom.value,
    colorTo: colorTo.value,
  }
}

/** Skip del paso: la elección en curso se descarta; manda lo ya aplicado. */
function resetToApplied() {
  const start = startingChoice()
  palette.value = start.palette as BdPalette
  colorMode.value = start.colorMode
  colorFrom.value = start.colorFrom
  colorTo.value = start.colorTo
}

defineExpose({ applyChoice, resetToApplied })
</script>

<style scoped>
.bd-oblook-layout { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 20px; align-items: start; }
.bd-oblook-preview {
  padding: 14px; border: 1px solid var(--bd-ln, #2f333a); border-radius: 14px;
  background: var(--bd-bg, #17181b); color: var(--bd-ink, #e8e9eb);
}
.bd-oblook-controls { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
.bd-obpals { display: flex; flex-wrap: wrap; gap: 8px; }
.bd-oblook-pal {
  display: inline-flex; align-items: center; gap: 8px; min-height: 44px;
  padding: 8px 12px; border: 1px solid var(--bd-ln, #2f333a); border-radius: 10px;
  background: var(--bd-sf, #202226); color: var(--bd-ink, #e8e9eb); font: inherit; font-size: 13px; cursor: pointer;
}
.bd-oblook-pal.is-selected { border-color: var(--bd-ac, #e0a84a); box-shadow: 0 0 0 1px var(--bd-ac, #e0a84a); }
.bd-oblook-mode { display: flex; flex-direction: column; gap: 8px; }
.bd-oblook-modelabel { font-size: 13px; color: var(--bd-mu, #9aa0a8); }
.bd-oblook-hours { display: flex; gap: 14px; flex-wrap: wrap; }
.bd-oblook-nav { border-top: 1px solid var(--bd-ln, #2f333a); padding-top: 14px; }
@media (max-width: 720px) {
  .bd-oblook-layout { grid-template-columns: minmax(0, 1fr); }
}
</style>
