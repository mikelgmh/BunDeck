<template>
  <div class="bd-srow bd-col" data-setting="custompalette" data-cy="bd-custom-palette-editor">
    <div><b>{{ t('bd.customPaletteTitle') }}</b><p>{{ t('bd.customPaletteHint') }}</p></div>

    <div class="bd-custom-grid">
      <label v-for="f in colorFields" :key="f.key" class="bd-custom-field">
        <span>{{ t(f.labelKey) }}</span>
        <input
          type="color"
          :value="draft[f.key]"
          :aria-label="t(f.labelKey)"
          :data-cy="`bd-custom-${f.key}`"
          @input="draft[f.key] = ($event.target as HTMLInputElement).value"
        />
        <span class="bd-mono bd-custom-hex">{{ draft[f.key] }}</span>
      </label>
      <label class="bd-custom-field">
        <span>{{ t('bd.rounding') }}</span>
        <span class="bd-custom-radius">
          <input
            type="range"
            class="bd-inp"
            min="8"
            max="28"
            step="4"
            :value="draft.radius"
            :aria-label="t('bd.rounding')"
            data-cy="bd-custom-radius"
            @input="draft.radius = +($event.target as HTMLInputElement).value"
          />
          <output>{{ draft.radius }} px</output>
        </span>
      </label>
    </div>

    <div
      class="bd-custom-preview"
      :style="previewStyle"
      data-cy="bd-custom-preview"
      aria-hidden="true"
    >
      <span class="bd-custom-preview-tile" :style="previewTileStyle">
        <span class="bd-custom-preview-accent" :style="previewAccentStyle" />
        <span>Aa</span>
      </span>
      <span class="bd-custom-preview-text">BunDeck</span>
    </div>

    <div class="bd-ctl">
      <button type="button" class="bd-btn bd-pri" data-cy="bd-custom-save" @click="save">
        {{ t('bd.customSave') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  bdCustomPalette, bdPalette, bdRadius, bdResolvedPalette, bdResolvedVariant, bdSetCustomPalette,
} from '../../composables/useBunDeckUi'
import {
  BUILTIN_PALETTES,
  correctCustomPalette,
  customPaletteToTokens,
  type CustomPaletteDraft,
} from '../../utils/appearance'

/**
 * Editor de paleta custom mínima (3.2): acento/fondo/superficie/texto con
 * <input type=color> (patrón existente del repo; no hay ColorPickerPopover)
 * y radio con el mismo rango que el ajuste de esquinas (8–28px paso 4).
 * La preview refleja el borrador CORREGIDO en vivo pero NO se aplica a la
 * app hasta Guardar. Al guardar: corrector de contraste (texto ≥7 contra
 * fondo y superficie, acento ≥4.5), slot custom único sobrescrito, queda
 * seleccionada y sincroniza por el canal ui.appearance existente.
 * Cambiar a una built-in no borra la custom guardada.
 */
const { t } = useI18nStore()

const colorFields = [
  { key: 'accent' as const, labelKey: 'bd.customAccent' },
  { key: 'bg' as const, labelKey: 'bd.customBg' },
  { key: 'tile' as const, labelKey: 'bd.customTile' },
  { key: 'text' as const, labelKey: 'bd.customText' },
]

function draftFromSavedOrCurrent(): CustomPaletteDraft {
  const saved = bdCustomPalette.value
  if (saved) {
    return { accent: saved.accent, bg: saved.bg, tile: saved.tile, text: saved.text, radius: saved.radius }
  }
  const resolved = bdResolvedPalette.value
  const base = BUILTIN_PALETTES[resolved as keyof typeof BUILTIN_PALETTES] ?? BUILTIN_PALETTES.grafito
  return {
    accent: base.tokens.ac,
    bg: base.tokens.bg,
    tile: base.tokens.sf,
    text: base.tokens.ink,
    radius: bdRadius.value,
  }
}

const draft = reactive<CustomPaletteDraft>(draftFromSavedOrCurrent())

// Precarga al entrar en Personalizada y cuando llega una custom por sync
// (recargar tras guardar muestra ya los valores corregidos guardados).
watch(
  [bdPalette, bdCustomPalette],
  () => {
    if (bdPalette.value !== 'custom') return
    const next = draftFromSavedOrCurrent()
    draft.accent = next.accent
    draft.bg = next.bg
    draft.tile = next.tile
    draft.text = next.text
    draft.radius = next.radius
  },
  { immediate: true },
)

const previewTokens = computed(() =>
  customPaletteToTokens({
    ...correctCustomPalette({ ...draft }),
    variant: bdResolvedVariant.value,
  }),
)

const previewStyle = computed(() => ({
  background: previewTokens.value.bg,
  color: previewTokens.value.ink,
  borderColor: previewTokens.value.ln,
  borderRadius: `${draft.radius}px`,
}))
const previewTileStyle = computed(() => ({ background: previewTokens.value.sf }))
const previewAccentStyle = computed(() => ({ background: previewTokens.value.ac }))

function save() {
  bdSetCustomPalette({ ...draft })
}
</script>

<style scoped>
.bd-custom-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  margin: 10px 0 14px;
}
.bd-custom-field {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.bd-custom-field input[type='color'] {
  width: 44px;
  height: 32px;
  padding: 2px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 8px;
  background: var(--bd-sf, #202226);
  cursor: pointer;
}
.bd-custom-hex {
  font-size: 12px;
  color: var(--bd-mu, #9aa0a8);
  min-width: 58px;
}
.bd-custom-radius {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.bd-custom-preview {
  display: flex;
  align-items: center;
  gap: 14px;
  border: 1px solid;
  padding: 14px 16px;
  margin-bottom: 12px;
  max-width: 420px;
}
.bd-custom-preview-tile {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 10px;
  font-weight: 600;
}
.bd-custom-preview-accent {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  display: inline-block;
}
</style>
