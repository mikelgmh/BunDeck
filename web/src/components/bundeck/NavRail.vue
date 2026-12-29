<template>
  <div class="bd-navrail-root" :data-side="nav.side" :data-bar="nav.bar">
    <!-- Modo sin manos: pestaña (button) o agarre de borde (swipe), siempre focables. -->
    <button
      v-if="immersive && !open && nav.bar === 'button'"
      type="button"
      class="bd-nav-tab"
      :class="`at-${nav.side}`"
      :aria-label="t('bd.navShowNav')"
      :title="t('bd.navShowNav')"
      data-cy="bd-nav-tab"
      @click="openNav"
    >
      <span v-if="nav.dots && dotsAtResuelto === nav.side" class="bd-nav-dots" aria-hidden="true">
        <i v-for="d in dotList" :key="d.id" :class="{ on: d.current }" />
      </span>
      <component :is="tabIcon" :size="18" stroke-width="1.75" aria-hidden="true" />
    </button>
    <button
      v-else-if="immersive && !open && nav.bar === 'swipe'"
      type="button"
      class="bd-nav-grip"
      :class="`at-${nav.side}`"
      :aria-label="t('bd.navShowNav')"
      :title="t('bd.navShowNav')"
      data-cy="bd-nav-grip"
      @pointerdown="gripDown"
      @pointermove="gripMove"
      @pointerup="gripUp"
      @pointercancel="gripUp"
      @click="openNav"
    >
      <span v-if="nav.dots && dotsAtResuelto === nav.side" class="bd-nav-dots" aria-hidden="true">
        <i v-for="d in dotList" :key="d.id" :class="{ on: d.current }" />
      </span>
    </button>
    <button
      v-if="immersive && open"
      type="button"
      class="bd-nav-scrim"
      :aria-label="t('bd.navHideNav')"
      :title="t('bd.navHideNav')"
      data-cy="bd-nav-scrim"
      @click="closeNav"
    />

    <nav
      ref="railRef"
      class="bd-nav-rail"
      :class="[`side-${nav.side}`, { slim: nav.slim, covered, open }]"
      :style="{ '--bd-nav-size': `${nav.size}px` }"
      :aria-label="t('bd.kioskPages')"
      v-bind="covered ? { inert: '', 'aria-hidden': 'true' } : {}"
      @pointerdown="poke"
      @keydown="poke"
    >
      <!-- Gancho de pin futuro: con páginas pineadas el botón de perfil ni se dibuja
           (como en DashHub, Deck.tsx:605). El pin NO está implementado (decisión cerrada). -->
      <div v-if="profiles.length > 0 && !pinnedPages" class="bd-nav-profilewrap">
        <button
          type="button"
          class="bd-nav-btn bd-nav-profile"
          :aria-label="t('bd.kioskProfiles')"
          :title="t('bd.kioskProfiles')"
          aria-haspopup="listbox"
          :aria-expanded="profileOpen ? 'true' : 'false'"
          data-cy="bd-nav-rail-profile"
          @click="profileOpen = !profileOpen"
        >
          <Layers :size="22" stroke-width="1.75" aria-hidden="true" />
        </button>
        <div v-if="profileOpen" class="bd-nav-profiles" role="listbox" :aria-label="t('bd.kioskProfiles')" data-cy="bd-nav-profiles">
          <button
            v-for="p in profiles"
            :key="p.id"
            type="button"
            role="option"
            class="bd-nav-profile-item"
            :class="{ on: p.id === selectedProfileId }"
            :aria-selected="p.id === selectedProfileId ? 'true' : 'false'"
            :data-cy="`bd-nav-profile-${p.id}`"
            @click="chooseProfile(p.id)"
          >{{ p.name }}</button>
        </div>
      </div>

      <button
        v-for="pg in pages"
        :key="pg.id"
        type="button"
        class="bd-nav-btn bd-nav-page"
        :class="{ on: pg.id === selectedPageId }"
        :aria-current="pg.id === selectedPageId ? 'page' : undefined"
        :disabled="pg.disabled"
        :title="pg.name"
        :data-cy="`bd-nav-rail-page-${pg.id}`"
        @click="choosePage(pg.id)"
      >{{ pg.name }}</button>

      <span v-if="nav.dots && dotsAtResuelto === nav.side" class="bd-nav-dots bd-nav-dots-inline">
        <button
          v-for="d in dotList"
          :key="d.id"
          type="button"
          class="bd-nav-dotbtn"
          :class="{ on: d.current }"
          :data-cy="`bd-nav-dot-${d.id}`"
          @click="choosePage(d.id)"
        ><i :class="{ on: d.current }" /></button>
      </span>

      <div class="bd-nav-end">
        <button
          v-if="showFullscreen"
          type="button"
          class="bd-nav-btn"
          :aria-label="t('bd.kioskFullscreen')"
          :title="t('bd.kioskFullscreen')"
          aria-pressed="false"
          data-cy="bd-nav-fullscreen"
          @click="toggleFullscreen"
        >
          <Maximize2 :size="20" stroke-width="1.75" aria-hidden="true" />
        </button>
      </div>
    </nav>

    <!-- Dots en borde separado de la barra (dotsAt distinto del lado). -->
    <component
      :is="immersive && !open ? 'button' : 'span'"
      v-if="nav.dots && dotsAtResuelto !== nav.side"
      class="bd-nav-spot"
      :class="`at-${dotsAtResuelto}`"
      :aria-label="immersive && !open ? t('bd.navShowNav') : undefined"
      :title="immersive && !open ? t('bd.navShowNav') : undefined"
      :data-cy="immersive && !open ? 'bd-nav-spot' : undefined"
      @click="immersive && !open ? openNav() : undefined"
    >
      <span v-if="immersive && !open" class="bd-nav-dots" aria-hidden="true">
        <i v-for="d in dotList" :key="d.id" :class="{ on: d.current }" />
      </span>
      <span v-else class="bd-nav-dots">
        <button
          v-for="d in dotList"
          :key="d.id"
          type="button"
          class="bd-nav-dotbtn"
          :class="{ on: d.current }"
          :data-cy="`bd-nav-dot-${d.id}`"
          @click="choosePage(d.id)"
        ><i :class="{ on: d.current }" /></button>
      </span>
    </component>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Layers, Maximize2 } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import { dotsSideOf, type ResolvedNav } from '../../utils/navigation'

/**
 * NavRail (B3/B4) — barra lateral de navegación SOLO en superficies de uso/
 * kiosco (la monta StageBoard; en edición nunca se dibuja). Espejo
 * simplificado del rail del hub de DashHub (hub/Deck.tsx): botón de perfil
 * con selector simple, un botón por página y modo sin manos
 * (show/swipe/button + dots) según la nav resuelta (B1/B2).
 * El selector de perfiles NO es lógica nueva: emite `select-profile` y el
 * padre cambia de perfil con su handler habitual (`handleProfileChange`).
 */
export interface NavRailProfile { id: string; name: string }
export interface NavRailPage { id: string; name: string; disabled?: boolean }

const props = withDefaults(defineProps<{
  profiles: NavRailProfile[]
  pages: NavRailPage[]
  selectedProfileId: string | null
  selectedPageId: string | null
  nav: ResolvedNav
  /** Gancho futuro (sin pin implementado): oculta el botón de perfil. */
  pinnedPages?: boolean
  /** Botón de pantalla completa al final (superficies de uso; en kiosco lo
   *  conserva la barra inferior existente, por eso el padre lo apaga ahí). */
  showFullscreen?: boolean
}>(), { pinnedPages: false, showFullscreen: false })

const emit = defineEmits<{
  (e: 'select-profile', id: string): void
  (e: 'select-page', id: string): void
}>()

const { t } = useI18nStore()

const immersive = computed(() => props.nav.bar !== 'show')
const open = ref(props.nav.bar === 'show')
const profileOpen = ref(false)
const covered = computed(() => immersive.value && !open.value)
const dotsAtResuelto = computed(() => dotsSideOf(props.nav))

/** Dots: una por página hasta 10; más allá, un solo punto en la actual (DashHub). */
const dotList = computed(() => {
  const pages = props.pages
  if (!pages.length) return []
  if (pages.length > 10) return [{ id: props.selectedPageId ?? pages[0].id, current: true }]
  return pages.map((p) => ({ id: p.id, current: p.id === props.selectedPageId }))
})

const tabIcon = computed(() => ({
  left: ChevronRight,
  right: ChevronLeft,
  top: ChevronDown,
  bottom: ChevronUp,
}[props.nav.side]))

const railRef = ref<HTMLElement | null>(null)
let closeTimer: ReturnType<typeof setTimeout> | null = null

function clearCloseTimer() {
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null }
}

/** Auto-cierre a los 6 s sin interacción (NAV_MS de DashHub), solo inmersivo. */
function armCloseTimer() {
  clearCloseTimer()
  if (!immersive.value || !open.value) return
  closeTimer = setTimeout(() => { open.value = false }, 6000)
}

function poke() {
  if (open.value) armCloseTimer()
}

function openNav() {
  open.value = true
  armCloseTimer()
}

function closeNav() {
  open.value = false
  profileOpen.value = false
  clearCloseTimer()
}

watch(() => props.nav.bar, (bar) => {
  if (bar === 'show') {
    open.value = true
    clearCloseTimer()
  } else {
    open.value = false
    clearCloseTimer()
  }
})

onBeforeUnmount(clearCloseTimer)

function chooseProfile(id: string) {
  profileOpen.value = false
  emit('select-profile', id)
  if (immersive.value) closeNav()
}

function choosePage(id: string) {
  emit('select-page', id)
  if (immersive.value) closeNav()
}

/** Agarre de borde: tiro hacia dentro de ≥14px (PULL_PX de DashHub) o toque abre. */
const gripFrom = ref<number | null>(null)
const GRIP_PULL_PX = 14

function gripCoord(e: PointerEvent): number {
  const inward = props.nav.side === 'left' || props.nav.side === 'top' ? 1 : -1
  return (props.nav.side === 'left' || props.nav.side === 'right' ? e.clientX : e.clientY) * inward
}

function gripDown(e: PointerEvent) {
  gripFrom.value = gripCoord(e)
  try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId) } catch { /* noop */ }
}

function gripMove(e: PointerEvent) {
  if (gripFrom.value === null) return
  if (gripCoord(e) - gripFrom.value >= GRIP_PULL_PX) {
    gripFrom.value = null
    openNav()
  }
}

function gripUp() {
  gripFrom.value = null
}

function toggleFullscreen() {
  try {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {})
    else void document.documentElement?.requestFullscreen?.().catch(() => {})
  } catch { /* sin fullscreen en este navegador: el botón no rompe nada */ }
}
</script>

<style scoped>
.bd-navrail-root { position: fixed; inset: 0; pointer-events: none; z-index: 60; }
.bd-nav-rail {
  pointer-events: auto;
  position: absolute;
  display: flex;
  gap: 4px;
  padding: 6px;
  background: var(--bd-sf, #202226);
  border: 1px solid var(--bd-ln, #2f333a);
  overflow-y: auto;
  overflow-x: hidden;
  transition: transform 180ms ease;
}
.bd-nav-rail.side-left { top: 0; bottom: 0; left: 0; width: var(--bd-nav-size, 60px); flex-direction: column; border-right-width: 1px; border-top: none; border-bottom: none; border-left: none; }
.bd-nav-rail.side-right { top: 0; bottom: 0; right: 0; width: var(--bd-nav-size, 60px); flex-direction: column; border-left-width: 1px; border-top: none; border-bottom: none; border-right: none; }
.bd-nav-rail.side-top { left: 0; right: 0; top: 0; height: var(--bd-nav-size, 60px); flex-direction: row; align-items: center; overflow-x: auto; overflow-y: hidden; border-bottom-width: 1px; border-top: none; border-left: none; border-right: none; }
.bd-nav-rail.side-bottom { left: 0; right: 0; bottom: 0; height: var(--bd-nav-size, 60px); flex-direction: row; align-items: center; overflow-x: auto; overflow-y: hidden; border-top-width: 1px; border-bottom: none; border-left: none; border-right: none; }
.bd-nav-rail.covered { visibility: hidden; }
.bd-nav-rail.side-left.covered { transform: translateX(-105%); }
.bd-nav-rail.side-right.covered { transform: translateX(105%); }
.bd-nav-rail.side-top.covered { transform: translateY(-105%); }
.bd-nav-rail.side-bottom.covered { transform: translateY(105%); }
.bd-nav-btn {
  pointer-events: auto;
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  min-height: 44px; min-width: 44px;
  padding: 6px 4px;
  border: 1px solid transparent; border-radius: 8px;
  background: transparent; color: var(--bd-ink, #e8e9eb); font: inherit; font-size: 11px;
  cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.bd-nav-btn:hover:not(:disabled) { background: var(--bd-bg, #17181b); }
.bd-nav-btn:focus-visible, .bd-nav-tab:focus-visible, .bd-nav-grip:focus-visible, .bd-nav-spot:focus-visible { outline: 2px solid var(--bd-ac, #e0a84a); outline-offset: 2px; }
.bd-nav-btn.on { background: var(--bd-bg, #17181b); border-color: var(--bd-ln, #2f333a); box-shadow: inset 0 0 0 1px var(--bd-ac, #e0a84a); }
.bd-nav-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.bd-nav-rail.slim .bd-nav-btn { min-height: 36px; min-width: 36px; font-size: 10px; }
.bd-nav-end { margin-top: auto; display: flex; flex-direction: column; gap: 4px; }
.side-top .bd-nav-end, .side-bottom .bd-nav-end { margin-top: 0; margin-left: auto; flex-direction: row; }
.bd-nav-profilewrap { position: relative; display: flex; flex-direction: column; }
.bd-nav-profiles {
  position: absolute; top: calc(100% + 4px); left: 0; z-index: 5;
  display: flex; flex-direction: column; gap: 2px; min-width: 160px; max-width: 240px;
  padding: 6px; border: 1px solid var(--bd-ln, #2f333a); border-radius: 10px;
  background: var(--bd-sf, #202226); box-shadow: 0 8px 24px rgb(0 0 0 / 35%);
}
.side-right .bd-nav-profiles { left: auto; right: 0; }
.bd-nav-profile-item {
  text-align: left; padding: 8px 10px; border: 1px solid transparent; border-radius: 8px;
  background: transparent; color: var(--bd-ink, #e8e9eb); font: inherit; font-size: 13px; cursor: pointer;
}
.bd-nav-profile-item.on { border-color: var(--bd-ln, #2f333a); box-shadow: inset 0 0 0 1px var(--bd-ac, #e0a84a); }
.bd-nav-tab, .bd-nav-grip, .bd-nav-spot {
  pointer-events: auto;
  position: absolute; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  background: var(--bd-sf, #202226); color: var(--bd-ink, #e8e9eb);
  border: 1px solid var(--bd-ln, #2f333a); cursor: pointer; font: inherit;
}
.bd-nav-tab { min-width: 36px; min-height: 36px; padding: 6px; z-index: 4; }
.bd-nav-tab.at-left { left: 0; top: 50%; transform: translateY(-50%); border-left: none; border-radius: 0 10px 10px 0; }
.bd-nav-tab.at-right { right: 0; top: 50%; transform: translateY(-50%); border-right: none; border-radius: 10px 0 0 10px; }
.bd-nav-tab.at-top { top: 0; left: 50%; transform: translateX(-50%); border-top: none; border-radius: 0 0 10px 10px; }
.bd-nav-tab.at-bottom { bottom: 0; left: 50%; transform: translateX(-50%); border-bottom: none; border-radius: 10px 10px 0 0; }
.bd-nav-grip { padding: 0; z-index: 4; }
.bd-nav-grip.at-left { left: 0; top: 0; bottom: 0; width: 14px; border-left: none; }
.bd-nav-grip.at-right { right: 0; top: 0; bottom: 0; width: 14px; border-right: none; }
.bd-nav-grip.at-top { top: 0; left: 0; right: 0; height: 14px; border-top: none; }
.bd-nav-grip.at-bottom { bottom: 0; left: 0; right: 0; height: 14px; border-bottom: none; }
.bd-nav-scrim { pointer-events: auto; position: absolute; inset: 0; background: transparent; border: none; cursor: default; z-index: 1; }
.bd-nav-rail { z-index: 3; }
.bd-nav-spot { padding: 6px 10px; z-index: 2; }
.bd-nav-spot.at-left { left: 0; top: 50%; transform: translateY(-50%); border-left: none; border-radius: 0 10px 10px 0; }
.bd-nav-spot.at-right { right: 0; top: 50%; transform: translateY(-50%); border-right: none; border-radius: 10px 0 0 10px; }
.bd-nav-spot.at-top { top: 0; left: 50%; transform: translateX(-50%); border-top: none; border-radius: 0 0 10px 10px; }
.bd-nav-spot.at-bottom { bottom: 0; left: 0; right: 0; margin: 0 auto; width: max-content; border-bottom: none; border-radius: 10px 10px 0 0; }
.bd-nav-dots { display: inline-flex; gap: 5px; align-items: center; }
.bd-nav-dots i { width: 7px; height: 7px; border-radius: 999px; background: var(--bd-mu, #9aa0a8); display: block; }
.bd-nav-dotbtn { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; min-height: 24px; padding: 4px; border: none; border-radius: 6px; background: transparent; cursor: pointer; }
.bd-nav-dotbtn:focus-visible { outline: 2px solid var(--bd-ac, #e0a84a); outline-offset: 1px; }
.bd-nav-dots i.on { background: var(--bd-ac, #e0a84a); }
.bd-nav-dots-inline { padding: 6px 2px; }
.side-top .bd-nav-dots-inline, .side-bottom .bd-nav-dots-inline { padding: 2px 6px; }
@media (prefers-reduced-motion: reduce) {
  .bd-nav-rail { transition: none; }
}
</style>
