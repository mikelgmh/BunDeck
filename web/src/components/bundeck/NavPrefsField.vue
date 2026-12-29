<template>
  <div class="bd-navpref" :data-cy="reduced ? 'bd-navpref-reduced' : 'bd-navpref'">
    <div class="bd-navpref-row">
      <span class="bd-navpref-label">{{ t('bd.navBarTitle') }}</span>
      <div class="bd-seg" role="group" :aria-label="t('bd.navBarTitle')">
        <button
          v-for="opt in barOptions"
          :key="opt.id"
          type="button"
          :aria-pressed="resolved.bar === opt.id ? 'true' : 'false'"
          :data-cy="`bd-navpref-bar-${opt.id}`"
          @click="emit('change', { bar: opt.id })"
        >{{ t(opt.key) }}</button>
      </div>
    </div>
    <div class="bd-navpref-row">
      <span class="bd-navpref-label">{{ t('bd.navSide') }}</span>
      <div class="bd-seg" role="group" :aria-label="t('bd.navSide')">
        <button
          v-for="opt in sideOptions"
          :key="opt.id"
          type="button"
          :aria-pressed="resolved.side === opt.id ? 'true' : 'false'"
          :data-cy="`bd-navpref-side-${opt.id}`"
          @click="emit('change', { side: opt.id })"
        >{{ t(opt.key) }}</button>
      </div>
    </div>
    <div class="bd-navpref-row">
      <span class="bd-navpref-label">{{ t('bd.navSize') }}</span>
      <select
        class="bd-inp bd-navpref-size"
        :value="String(resolved.size)"
        :aria-label="t('bd.navSize')"
        data-cy="bd-navpref-size"
        @change="emit('change', { size: Number(($event.target as HTMLSelectElement).value) as NavSize })"
      >
        <option v-for="s in NAV_SIZES" :key="s" :value="String(s)">{{ s }} px</option>
      </select>
    </div>
    <template v-if="!reduced">
      <div class="bd-navpref-row">
        <span class="bd-navpref-label">{{ t('bd.navStyle') }}</span>
        <div class="bd-seg" role="group" :aria-label="t('bd.navStyle')">
          <button
            v-for="opt in styleOptions"
            :key="opt.id"
            type="button"
            :aria-pressed="resolved.nav === opt.id ? 'true' : 'false'"
            :data-cy="`bd-navpref-style-${opt.id}`"
            @click="emit('change', { nav: opt.id })"
          >{{ t(opt.key) }}</button>
        </div>
      </div>
      <div class="bd-navpref-row">
        <span class="bd-navpref-label">{{ t('bd.navDots') }}</span>
        <label class="bd-sw">
          <input
            type="checkbox"
            :checked="resolved.dots"
            :aria-label="t('bd.navDots')"
            data-cy="bd-navpref-dots"
            @change="emit('change', { dots: ($event.target as HTMLInputElement).checked })"
          />
          <span></span>
        </label>
      </div>
      <div class="bd-navpref-row">
        <span class="bd-navpref-label">{{ t('bd.navSwipeAxis') }}</span>
        <div class="bd-seg" role="group" :aria-label="t('bd.navSwipeAxis')">
          <button
            v-for="opt in swipeOptions"
            :key="opt.id"
            type="button"
            :aria-pressed="resolved.swipe === opt.id ? 'true' : 'false'"
            :data-cy="`bd-navpref-swipe-${opt.id}`"
            @click="emit('change', { swipe: opt.id })"
          >{{ t(opt.key) }}</button>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  NAV_SIZES,
  resolveNav,
  type NavBarMode,
  type NavPrefs,
  type NavSide,
  type NavSize,
  type NavStyle,
  type NavSwipeAxis,
} from '../../utils/navigation'

/**
 * NavPrefsField (B5) — controles de la barra de navegación sobre las prefs
 * GLOBALES (B2). Se muestra con la resolución efectiva (defaults incluidos)
 * y emite parches por campo; el anfitrión persiste con `bdSetNavPrefs`.
 * `reduced` = solo visible/lado/tamaño, para el bloque embebido del wizard
 * (W1), calcando dónde DashHub pone la barra en su paso look sin paso propio.
 */
const props = withDefaults(defineProps<{
  value: NavPrefs
  reduced?: boolean
}>(), { reduced: false })

const emit = defineEmits<{ (e: 'change', patch: Partial<NavPrefs>): void }>()

const { t } = useI18nStore()

const resolved = computed(() => resolveNav(props.value, undefined))

const barOptions: Array<{ id: NavBarMode; key: string }> = [
  { id: 'show', key: 'bd.navBarShow' },
  { id: 'swipe', key: 'bd.navBarSwipe' },
  { id: 'button', key: 'bd.navBarButton' },
]
const sideOptions: Array<{ id: NavSide; key: string }> = [
  { id: 'left', key: 'bd.navSideLeft' },
  { id: 'right', key: 'bd.navSideRight' },
  { id: 'top', key: 'bd.navSideTop' },
  { id: 'bottom', key: 'bd.navSideBottom' },
]
const styleOptions: Array<{ id: NavStyle; key: string }> = [
  { id: 'full', key: 'bd.navStyleFull' },
  { id: 'slim', key: 'bd.navStyleSlim' },
]
const swipeOptions: Array<{ id: NavSwipeAxis; key: string }> = [
  { id: 'x', key: 'bd.navSwipeX' },
  { id: 'y', key: 'bd.navSwipeY' },
]
</script>

<style scoped>
.bd-navpref { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.bd-navpref-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.bd-navpref-label { min-width: 150px; font-size: 13px; color: var(--bd-mu, #9aa0a8); }
.bd-navpref-size { width: 110px; }
</style>
