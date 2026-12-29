<template>
  <div @pointerleave="onPanelPointerLeave">
    <div class="bd-lib-head" data-cy="bd-actions-head">
      <h1 class="bd-ttl">{{ t('bd.actionsTitle') }}</h1>
      <div class="bd-srch">
        <Search :size="16" stroke-width="1.75" aria-hidden="true" />
        <label class="bd-sr" for="bd-q">{{ drawerTab === 'store' ? t('bd.searchStore') : t('bd.searchActions') }}</label>
        <input
          ref="searchInput"
          type="text"
          id="bd-q"
          class="bd-inp"
          :placeholder="drawerTab === 'store' ? t('bd.searchStore') : t('bd.searchActions')"
          autocomplete="off"
          v-model="query"
          @input="onQueryInput"
        />
      </div>
      <p class="bd-hint">{{ drawerTab === 'store' ? t('bd.storeHint') : t('bd.actionsHint') }}</p>
    </div>

    <!-- Biblioteca | Tienda (T1.3): la búsqueda se comparte y se conserva al
         cambiar de tab (patrón drawer de DashHub); el panel a dos columnas
         de Biblioteca queda intacto debajo de su tab. -->
    <div class="bd-dtabs bd-drawer-tabs" role="tablist" :aria-label="t('bd.actionsTitle')">
      <button
        type="button"
        role="tab"
        :aria-selected="drawerTab === 'library'"
        :class="{ on: drawerTab === 'library' }"
        data-cy="bd-drawer-tab-library"
        @click="drawerTab = 'library'"
      ><LayoutGrid :size="15" stroke-width="1.75" aria-hidden="true" />{{ t('bd.libraryTab') }}</button>
      <button
        type="button"
        role="tab"
        :aria-selected="drawerTab === 'store'"
        :class="{ on: drawerTab === 'store' }"
        data-cy="bd-drawer-tab-store"
        @click="drawerTab = 'store'"
      ><Store :size="15" stroke-width="1.75" aria-hidden="true" />{{ t('bd.storeTab') }}</button>
    </div>

    <StorePanel
      v-if="drawerTab === 'store'"
      :api-base="apiBase"
      :query="query"
      :detailed="detailed"
      :main-actions="mainActionsByPid"
      :install-progress="installProgress"
      @toggle-plugin="(id, on) => emit('toggle-plugin', id, on)"
      @open-plugin-settings="(id) => emit('open-plugin-settings', id)"
      @add-action="onStoreAddAction"
      @clear-query="clearQuery"
    />

    <div v-else class="bd-lib2-cols">
      <!-- Columna 1: navegación por plugin (drawer a dos columnas). Los
           avisos de no-configurado/deshabilitado van como badge en el item. -->
      <nav class="bd-lib2-nav" :aria-label="t('bd.pluginsNav')">
        <button
          v-for="nav in navGroups"
          :key="nav.pid"
          type="button"
          class="bd-lib2-navitem"
          :class="{ 'is-active': nav.pid === selectedPid }"
          :aria-pressed="nav.pid === selectedPid ? 'true' : undefined"
          data-cy="bd-plugin-nav-item"
          :data-pid="nav.pid"
          @click="selectPlugin(nav.pid)"
        >
          <span class="bd-lib2-navname">{{ nav.name }}</span>
          <span
            v-if="isUnconfigured(nav.pid)"
            class="bd-lib2-navbadge bd-lib2-navwarn"
            data-cy="bd-nav-unconfigured"
            :title="t('bd.pluginNotConfigured')"
          ><TriangleAlert :size="13" stroke-width="1.75" aria-hidden="true" /></span>
          <span
            v-else-if="isDisabled(nav.pid)"
            class="bd-lib2-navbadge"
            data-cy="bd-nav-disabled"
          >{{ t('bd.pluginDisabled') }}</span>
        </button>
      </nav>

      <!-- Columna 2: acciones del plugin elegido; con búsqueda, resultados
           aplanados de todos los plugins con su origen visible. -->
      <div class="bd-lib2-items" data-cy="bd-actions-items">
        <div v-if="!searching && selectedGroup" class="bd-grp" data-cy="bd-plugin-head">
          <button
            v-if="isUnconfigured(selectedGroup.pid)"
            class="bd-ibtn bd-warn"
            :aria-label="t('bd.pluginNotConfigured')"
            :title="t('bd.pluginNotConfigured')"
            data-cy="bd-plugin-unconfigured"
            @click.stop="emit('open-plugin-settings', selectedGroup.pid)"
          >
            <TriangleAlert :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <h3 class="bd-sh">{{ selectedGroup.name }}</h3>
          <span v-if="isDisabled(selectedGroup.pid)" class="bd-chip" data-cy="bd-plugin-disabled-badge">{{ t('bd.pluginDisabled') }}</span>
          <span class="bd-sp"></span>
          <button
            v-if="isDisabled(selectedGroup.pid)"
            class="bd-btn bd-btn-sm"
            data-cy="bd-plugin-enable"
            @click.stop="emit('enable-plugin', selectedGroup.pid)"
          >{{ t('bd.activate') }}</button>
          <div v-if="pluginHasSettings(selectedGroup.pid) || pluginHasInstructions(selectedGroup.pid)" class="bd-menuwrap">
            <button
              class="bd-ibtn bd-dots"
              :aria-label="t('bd.pluginMenu')"
              :aria-expanded="openMenuFor === selectedGroup.pid"
              @click.stop="openMenuFor = openMenuFor === selectedGroup.pid ? null : selectedGroup.pid"
              data-cy="bd-plugin-menu"
            >
              <Ellipsis :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
            <div v-if="openMenuFor === selectedGroup.pid" class="bd-menu" role="menu">
              <button v-if="pluginHasSettings(selectedGroup.pid)" role="menuitem" @click="openMenuFor = null; emit('open-plugin-settings', selectedGroup.pid)">
                <Settings :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.pluginSettings') }}
              </button>
              <button v-if="pluginHasInstructions(selectedGroup.pid)" role="menuitem" @click="openMenuFor = null; emit('open-plugin-instructions', selectedGroup.pid)">
                <BookOpen :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.pluginInstructions') }}
              </button>
            </div>
          </div>
        </div>

        <template v-for="section in displaySections" :key="section.key">
          <div
            v-if="section.title"
            class="bd-grp"
            :data-cy="section.intent ? 'bd-intent-group' : undefined"
          >
            <h3 class="bd-sh">{{ section.title }}</h3>
          </div>
          <button
            v-for="action in section.items"
            :key="action.type"
            class="bd-act"
            :class="{ 'is-disabled': isUnconfigured(action.pid) || action.disabled }"
            :draggable="!isUnconfigured(action.pid) && !action.disabled"
            :aria-disabled="isUnconfigured(action.pid) || action.disabled"
            :title="action.disabled ? t('bd.pluginDisabledHint') : (isUnconfigured(action.pid) ? t('bd.pluginNotConfigured') : action.name)"
            data-cy="bd-action-item"
            :data-action-type="action.type"
            :data-intent="section.intent ? 'true' : undefined"
            :data-plugin-disabled="action.disabled ? 'true' : undefined"
            @dragstart="onDragStart($event, action)"
            @click="onPick(action)"
            @contextmenu.prevent="onCtx($event, action)"
            @pointerdown="onItemPointerDown($event)"
            @pointerenter="onItemPointerEnter($event, action)"
            @pointerleave="onItemPointerLeave"
            @focus="onItemFocus($event, action)"
            @blur="onItemBlur($event)"
          >
            <component :is="action.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
            <span class="bd-lib2-name">{{ action.name }}</span>
            <span v-if="searching" class="bd-lib2-origin">{{ action.group }}</span>
            <span v-if="action.surface === 'control' || action.surface === 'data'" class="bd-icogrp">
              <span
                v-if="action.surface === 'control'"
                class="bd-ico"
                :title="action.freeModeOnly ? t('bd.actFreeOnlyHint') : t('bd.actControlHint')"
                data-cy="bd-action-badge-control"
              ><SlidersHorizontal :size="13" stroke-width="2" aria-hidden="true" /></span>
              <span
                v-if="action.surface === 'control' && action.freeModeOnly"
                class="bd-ico"
                :title="t('bd.actFreeOnlyHint')"
                data-cy="bd-action-badge-free"
              ><Smartphone :size="13" stroke-width="2" aria-hidden="true" /></span>
              <span
                v-else-if="action.surface === 'data'"
                class="bd-ico"
                :title="t('bd.actDataHint')"
                data-cy="bd-action-badge-data"
              ><Activity :size="13" stroke-width="2" aria-hidden="true" /></span>
            </span>
          </button>
        </template>

        <p v-if="searching && !flat.length" class="bd-hint">{{ t('bd.noActionMatch') }}</p>
        <button
          v-else-if="hiddenCount > 0"
          class="bd-btn bd-wide"
          data-cy="bd-actions-show-all"
          @click="showAll"
        >{{ t('bd.showAllActions', { n: hiddenCount }) }}</button>
      </div>
    </div>

    <ContextMenu
      :show="menu.show"
      :x="menu.x"
      :y="menu.y"
      :items="menuItems"
      @item-click="onMenuItem"
      @close="menu.show = false"
    />

    <!-- Peek (Fase 1): widget real con DeckWidgetView en contenedor inert;
         decorativo a propósito (sin aria-live: el item ya va etiquetado).
         position:fixed como ContextMenu, sin Teleport: hereda las vars
         --bd-* de .bundeck y el gating [data-anim]. -->
    <div
      v-if="peek"
      class="bd-peek"
      data-cy="bd-action-peek"
      aria-hidden="true"
      :style="{ left: `${peek.x}px`, top: `${peek.y}px` }"
    >
      <div
        class="bd-peek-stage"
        inert
        :style="{
          width: `${peekStage.w}px`,
          height: `${peekStage.h}px`,
          gridTemplateColumns: `repeat(${peek.size.w}, minmax(0, 1fr))`,
        }"
      >
        <DeckWidgetView :widget="peek.widget" readonly />
      </div>
      <div class="bd-peek-cap">
        <span class="bd-lib2-navname">{{ peek.plugin }}</span>
        <span class="bd-peek-size" data-cy="bd-action-peek-size">{{ peek.size.w }}×{{ peek.size.h }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { Search, Settings, Ellipsis, BookOpen, TriangleAlert, Variable, ToggleLeft, MessageSquare, ScrollText, SlidersHorizontal, Smartphone, Activity, LayoutGrid, Store } from 'lucide-vue-next'
import ContextMenu from '../ContextMenu.vue'
import DeckWidgetView from './DeckWidgetView.vue'
import StorePanel from './StorePanel.vue'
import { dynamicIcon } from '../../composables/useDynamicIcon'
import { useI18nStore } from '../../composables/useI18n'
import { usePluginLocale } from '../../composables/usePluginLocale'
import { actionSurfaceKind, matchesActionQuery } from '../../composables/useActionPresentation'
import { intentTypesFor, matchesActionQueryWithIntent } from '../../composables/useActionIntent'
import { LOCAL_ACTIONS } from '../../composables/useKeyEngine'
import { resolveActionSize, actionPreviewKind, type ActionSize } from '../../utils/actionSize'
import { actionToDeckWidget } from '../../utils/packPreview'
import type { DeckWidget, DeckWidgetKind } from '../../composables/useDeckLayouts'

const { t } = useI18nStore()
const { currentLocale, localizeActionField, localizeManifestField } = usePluginLocale()

interface Props {
  plugins: any[]
  detailed?: any[]
  /** Modo de la página destino: decide el tamaño anunciado en el Peek y
   *  (vía BunDeckApp) el de creación en libre/celdas. Classic = siempre 1×1. */
  layoutMode?: 'classic' | 'gridstack' | 'cells'
  /** Base de la API para el catálogo mergeado de la Tienda (patrón PluginCatalog). */
  apiBase?: string
  /** Progreso WS de instalación (para el modal de la Tienda online, T2b.5). */
  installProgress?: { key: string; stage: string; message: string } | null
}

interface Emits {
  (e: 'action-pick', actionType: string): void
  (e: 'action-logs', payload: { actionType: string }): void
  (e: 'open-plugin-settings', pluginId: string): void
  (e: 'open-plugin-instructions', pluginId: string): void
  (e: 'enable-plugin', pluginId: string): void
  (e: 'toggle-plugin', pluginId: string, on: boolean): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const query = ref('')
const debouncedQuery = ref('')
// Biblioteca | Tienda (T1.3): la query y la selección de plugin de Biblioteca
// viven fuera del swap de tab y se conservan al volver.
const drawerTab = ref<'library' | 'store'>('library')
const clearQuery = () => {
  query.value = ''
  debouncedQuery.value = ''
  if (queryTimer) clearTimeout(queryTimer)
}
let queryTimer: ReturnType<typeof setTimeout> | null = null
const onQueryInput = () => {
  // La lista se reconstruye (plugins × acciones) por tecla: sin debounce el
  // filtrado corre en cada keystroke y el hover/listado va con lag.
  if (queryTimer) clearTimeout(queryTimer)
  queryTimer = setTimeout(() => { debouncedQuery.value = query.value }, 150)
}
const searchInput = ref<HTMLInputElement | null>(null)
const openMenuFor = ref<string | null>(null)

/** Iconos locales: imports nombrados (tree-shaken). Los de plugins llegan
 *  por nombre dinámico y se resuelven diferidos (ver useDynamicIcon). */
const localIcons: Record<string, any> = { Variable, ToggleLeft, MessageSquare }
const resolveIcon = (name: unknown, fallback: any = Settings) =>
  (typeof name === 'string' && localIcons[name]) || dynamicIcon(name) || fallback

const manifestOf = (pid: string) => {
  const det = (props.detailed ?? []).find((p: any) => p.id === pid)
  if (det?.manifest) return det.manifest
  const entry = (props.plugins ?? []).find(([id]: any[]) => id === pid)
  return entry?.[1]?.manifest ?? null
}
const pluginHasSettings = (pid: string) => {
  const m = manifestOf(pid)
  return !!(m?.settingsSchema ?? m?.ui?.settingsSchema)
}
const pluginHasInstructions = (pid: string) => {
  const m = manifestOf(pid)
  return typeof m?.instructions === 'string' && m.instructions.length > 0
}

/**
 * Gating genérico (a prueba de futuro): un grupo está "sin configurar"
 * cuando el detalle del daemon dice requiresConfiguration && !configured.
 * Sin entrada en detailed (versiones viejas del daemon) no se bloquea.
 */
const detailOf = (pid: string) => (props.detailed ?? []).find((p: any) => p.id === pid)
const isUnconfigured = (pid: string) => {
  const d = detailOf(pid)
  if (!d) return false
  if (typeof d.configured === 'boolean') return d.requiresConfiguration === true && d.configured === false
  // Fallback para daemons sin `configured`: required vs values si vinieran.
  const required: string[] = d.missing ?? d.manifest?.settingsSchema?.required ?? []
  return required.length > 0 && (d.missing ?? []).length > 0
}

/**
 * Plugin desactivado: el daemon ya no lo carga (no registra acciones),
 * pero `/plugins/actions` lo incluye con `enabled:false` para
 * descubribilidad (el usuario que nunca abre Plugins también ve que
 * existe Discord/Voicemod/etc.). Fallback: si el daemon es viejo y no
 * lo incluye, se deduce de `detailed[].enabled === false`.
 */
const isDisabled = (pid: string) => {
  if (pid === 'local') return false
  const entry = (props.plugins ?? []).find(([id]: any[]) => id === pid)
  if (entry && (entry[1] as any)?.enabled === false) return true
  const d = detailOf(pid)
  if (d && (d as any).enabled === false) return true
  return false
}

interface ActionItem {
  type: string
  name: string
  group: string
  pid: string
  icon: any
  iconName?: string
  surface: string
  freeModeOnly: boolean
  disabled: boolean
  /** Sección real del manifiesto (`section`), si la declara. */
  section?: string
  /** Tamaño libre resuelto (metadato > default de tipo > 1×1). */
  size: ActionSize
  kind: DeckWidgetKind
}

const sectionOf = (adata: any): string | undefined =>
  typeof adata?.section === 'string' && adata.section.trim() ? adata.section : undefined

const all = computed<ActionItem[]>(() => {
  const list: ActionItem[] = []
  const logicGroup = t('bd.logicGroup')
  for (const l of LOCAL_ACTIONS) {
    list.push({ type: l.type, name: t(l.nameKey), group: logicGroup, pid: 'local', icon: resolveIcon(l.icon), iconName: l.icon, surface: 'plain', freeModeOnly: false, disabled: false, size: resolveActionSize(null), kind: 'action' })
  }
  const seen = new Set<string>()
  for (const entry of props.plugins ?? []) {
    const [pid, pdata] = entry
    seen.add(pid)
    const group = localizeManifestField(pdata?.manifest, 'name', currentLocale.value, pdata?.manifest?.name ?? pid)
    const disabled = isDisabled(pid)
    for (const [aid, adata] of pdata?.actions ?? []) {
      // Las acciones ocultas (alias heredados) siguen funcionando pero no se listan
      if ((adata as any)?.hidden === true) continue
      list.push({
        type: `${pid}.${aid}`,
        name: localizeActionField(adata, 'name', currentLocale.value, aid),
        group,
        pid,
        icon: resolveIcon(adata?.icon),
        iconName: typeof adata?.icon === 'string' ? adata.icon : undefined,
        // Clase de presentación: ejecución | dato dinámico | control.
        surface: actionSurfaceKind(adata),
        freeModeOnly: (adata as any)?.freeModeOnly === true,
        disabled,
        section: sectionOf(adata),
        size: resolveActionSize(adata),
        kind: actionPreviewKind(adata),
      })
    }
  }
  // Fallback para daemons viejos cuyo `/plugins/actions` solo trae cargados:
  // construye las filas de deshabilitados desde `detailed[].manifest.actions`.
  for (const d of props.detailed ?? []) {
    const pid = (d as any)?.id
    if (!pid || pid === 'local' || seen.has(pid)) continue
    if ((d as any)?.enabled !== false) continue
    const manifest = (d as any)?.manifest
    const actions = Array.isArray(manifest?.actions) ? manifest.actions : []
    if (!actions.length) continue
    const group = localizeManifestField(manifest, 'name', currentLocale.value, manifest?.name ?? pid)
    for (const adata of actions) {
      const aid = (adata as any)?.id
      if (typeof aid !== 'string' || !aid) continue
      if ((adata as any)?.hidden === true) continue
      list.push({
        type: `${pid}.${aid}`,
        name: localizeActionField(adata, 'name', currentLocale.value, aid),
        group,
        pid,
        icon: resolveIcon((adata as any)?.icon),
        iconName: typeof (adata as any)?.icon === 'string' ? (adata as any).icon : undefined,
        surface: actionSurfaceKind(adata),
        freeModeOnly: (adata as any)?.freeModeOnly === true,
        disabled: true,
        section: sectionOf(adata),
        size: resolveActionSize(adata),
        kind: actionPreviewKind(adata),
      })
    }
  }
  return list
})

const flat = computed(() => {
  const q = debouncedQuery.value.trim().toLowerCase()
  if (!q) return all.value
  // Intención ES/EN ("quiero mutear") además del texto literal.
  return all.value.filter((a) => matchesActionQueryWithIntent(a, q, matchesActionQuery))
})

/**
 * Rescatadas por intención: el tipo está sugerido para la consulta pero el
 * nombre/grupo no matchea el texto. Van en un grupo "Sugeridas" primero, sin
 * duplicarse en el resto de resultados (como antes de las dos columnas).
 */
const intentOnly = computed(() => {
  const q = debouncedQuery.value.trim().toLowerCase()
  if (!q) return []
  const wanted = intentTypesFor(q)
  if (!wanted.length) return []
  return all.value.filter((a) => wanted.includes(a.type) && !matchesActionQuery(a, q))
})

// --- Dos columnas: nav por plugin + items del elegido -------------------
interface NavGroup { pid: string; name: string; items: ActionItem[] }
const navGroups = computed<NavGroup[]>(() => {
  const map = new Map<string, NavGroup>()
  for (const a of all.value) {
    if (!map.has(a.pid)) map.set(a.pid, { pid: a.pid, name: a.group, items: [] })
    map.get(a.pid)!.items.push(a)
  }
  return [...map.values()]
})

const searching = computed(() => debouncedQuery.value.trim().length > 0)
const selectedPid = ref<string | null>(null)
// Selección por defecto: el primer grupo (lógica local, como el primer item
// histórico). Si el plugin elegido desaparece (p. ej. se desactiva del
// todo), se vuelve al primero; al limpiar la búsqueda se recuerda la
// selección de nav (no se toca selectedPid al buscar).
watch(navGroups, (gs) => {
  if (!gs.some((g) => g.pid === selectedPid.value)) {
    selectedPid.value = gs[0]?.pid ?? null
  }
}, { immediate: true })

const selectedGroup = computed(() => navGroups.value.find((g) => g.pid === selectedPid.value) ?? null)
const selectedItems = computed(() => selectedGroup.value?.items ?? [])

/**
 * Render progresivo: la biblioteca (plugins × acciones) supera las 50 filas
 * fácil; el grid clásico no (máx 8×6 = 48 celdas), así que la ventana vive
 * aquí. En modo nav acota la lista del plugin; buscando, los resultados.
 * Las rescatadas por intención siempre entran en la primera ventana.
 */
const VISIBLE_PAGE = 50
const visibleLimit = ref(VISIBLE_PAGE)
watch(debouncedQuery, () => { visibleLimit.value = VISIBLE_PAGE })
const shownFlat = computed(() => {
  if (flat.value.length <= visibleLimit.value) return flat.value
  const rescued = new Set(intentOnly.value.map((a) => a.type))
  const head = flat.value.filter((a) => rescued.has(a.type))
  const room = Math.max(0, visibleLimit.value - head.length)
  return [...head, ...flat.value.filter((a) => !rescued.has(a.type)).slice(0, room)]
})
const shownNavItems = computed(() => selectedItems.value.slice(0, visibleLimit.value))
const hiddenCount = computed(() => searching.value
  ? Math.max(0, flat.value.length - shownFlat.value.length)
  : Math.max(0, selectedItems.value.length - shownNavItems.value.length))
const showAll = () => { visibleLimit.value = Number.POSITIVE_INFINITY }

interface DisplaySection { key: string; title?: string; intent?: boolean; items: ActionItem[] }
const displaySections = computed<DisplaySection[]>(() => {
  if (searching.value) {
    const secs: DisplaySection[] = []
    if (intentOnly.value.length) {
      secs.push({ key: '__intent', title: t('bd.intentGroup'), intent: true, items: intentOnly.value })
    }
    const rescued = new Set(intentOnly.value.map((a) => a.type))
    secs.push({ key: '__search', items: shownFlat.value.filter((a) => !rescued.has(a.type)) })
    return secs
  }
  const items = shownNavItems.value
  // Agrupar por `section` SOLO si algún item la declara de verdad; si no,
  // lista plana (no se inventan secciones).
  if (!items.some((a) => a.section)) return [{ key: '__plugin', items }]
  const secs: DisplaySection[] = []
  const byKey = new Map<string, DisplaySection>()
  for (const a of items) {
    const key = a.section ?? ''
    if (!byKey.has(key)) {
      const sec: DisplaySection = { key: `sec:${key}`, title: key || undefined, items: [] }
      byKey.set(key, sec)
      secs.push(sec)
    }
    byKey.get(key)!.items.push(a)
  }
  return secs
})

const selectPlugin = (pid: string) => {
  selectedPid.value = pid
  visibleLimit.value = VISIBLE_PAGE
  openMenuFor.value = null
  clearPeek()
}

// --- Peek al hover/foco (DashHub, Fase 1) --------------------------------
// Ratón fino (mouse/pen) o foco: tras ~220 ms reteniendo la anterior;
// al salir, ~120 ms. Táctil nunca (pointerType touch + foco tras tap).
const PEEK_SHOW_MS = 220
const PEEK_HIDE_MS = 120
interface Peek { action: ActionItem; widget: DeckWidget; size: ActionSize; plugin: string; x: number; y: number }
const peek = ref<Peek | null>(null)
let peekShowTimer: ReturnType<typeof setTimeout> | null = null
let peekHideTimer: ReturnType<typeof setTimeout> | null = null
let suppressFocusPeek = false

const peekStage = computed(() => {
  const s = peek.value?.size ?? { w: 1, h: 1 }
  return {
    w: Math.min(280, Math.max(124, s.w * 96)),
    h: Math.min(210, Math.max(68, s.h * 78)),
  }
})

function clearPeekTimers() {
  if (peekShowTimer) { clearTimeout(peekShowTimer); peekShowTimer = null }
  if (peekHideTimer) { clearTimeout(peekHideTimer); peekHideTimer = null }
}
// Declarada como función para poder usarla antes en selectPlugin/watch.
function clearPeek() {
  clearPeekTimers()
  peek.value = null
}
function schedulePeekHide() {
  if (peekHideTimer) clearTimeout(peekHideTimer)
  peekHideTimer = setTimeout(() => { peek.value = null }, PEEK_HIDE_MS)
}
function setPeek(action: ActionItem, el: HTMLElement) {
  const size: ActionSize = (props.layoutMode === 'gridstack' || props.layoutMode === 'cells') ? action.size : { w: 1, h: 1 }
  const rect = el.getBoundingClientRect()
  const cardW = Math.min(304, Math.max(150, size.w * 96 + 24))
  const vw = window.innerWidth || rect.right + cardW
  const vh = window.innerHeight || 600
  let x = rect.right + 10
  if (x + cardW > vw - 8) x = Math.max(8, rect.left - cardW - 10)
  const y = Math.max(8, Math.min(rect.top, Math.max(8, vh - 240)))
  peek.value = {
    action,
    widget: actionToDeckWidget({ type: action.type, name: action.name, icon: action.iconName, kind: action.kind }, size),
    size,
    plugin: action.group,
    x,
    y,
  }
}
function schedulePeek(action: ActionItem, el: HTMLElement) {
  if (peekHideTimer) { clearTimeout(peekHideTimer); peekHideTimer = null }
  if (peekShowTimer) clearTimeout(peekShowTimer)
  peekShowTimer = setTimeout(() => setPeek(action, el), PEEK_SHOW_MS)
}
const onItemPointerDown = (e: PointerEvent) => {
  suppressFocusPeek = e.pointerType === 'touch'
}
const onItemPointerEnter = (e: PointerEvent, action: ActionItem) => {
  if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return
  suppressFocusPeek = false
  schedulePeek(action, e.currentTarget as HTMLElement)
}
const onItemPointerLeave = () => {
  if (peekShowTimer) { clearTimeout(peekShowTimer); peekShowTimer = null }
  schedulePeekHide()
}
const onPanelPointerLeave = () => {
  if (peekShowTimer) { clearTimeout(peekShowTimer); peekShowTimer = null }
  schedulePeekHide()
}
const onItemFocus = (e: FocusEvent, action: ActionItem) => {
  if (suppressFocusPeek) return
  schedulePeek(action, e.currentTarget as HTMLElement)
}
const onItemBlur = (e: FocusEvent) => {
  // Al pasar el foco a OTRO item, su handler de foco programa el nuevo
  // Peek (cancelando la ocultación); a cualquier otro destino, se oculta.
  const next = e.relatedTarget as HTMLElement | null
  const nextItem = next?.closest?.('[data-cy="bd-action-item"]')
  if (nextItem && nextItem !== (e.currentTarget as HTMLElement)) return
  if (peekShowTimer) { clearTimeout(peekShowTimer); peekShowTimer = null }
  schedulePeekHide()
}
// Al buscar, la lista se reconstruye: la tarjeta anclada perdería su item.
watch(debouncedQuery, () => clearPeek())
// Al cambiar de tab el Peek (anclado a un item de Biblioteca) no tiene sentido.
watch(drawerTab, () => clearPeek())
// El scroll mueve los items bajo la tarjeta fija: se oculta (luego vuelve
// al re-entrar/focar). Captura: el scroll del panel no burbujea siempre.
const onWindowScroll = () => { if (peek.value) clearPeek() }

const onDragStart = (event: DragEvent, action: { type: string; name: string; pid: string; disabled?: boolean }) => {
  clearPeek()
  if (isUnconfigured(action.pid) || (action as any).disabled || isDisabled(action.pid)) {
    event.preventDefault()
    return
  }
  event.dataTransfer?.setData('application/json', JSON.stringify({ type: action.type, name: action.name }))
  event.dataTransfer!.effectAllowed = 'copy'
}

/** Primera fila de la Biblioteca por pid: la "acción principal" de cada
 *  ficha de la Tienda (mismo orden y mismos adata que añadiría el drawer). */
const mainActionsByPid = computed(() => {
  const out: Record<string, { type: string; name: string; iconName?: string; surface: string; kind: DeckWidgetKind; size: ActionSize }> = {}
  for (const a of all.value) {
    if (a.pid === 'local' || out[a.pid]) continue
    out[a.pid] = { type: a.type, name: a.name, iconName: a.iconName, surface: a.surface, kind: a.kind, size: a.size }
  }
  return out
})

/** Añadir desde la Tienda = mismo camino que pulsar la fila en Biblioteca
 *  (`onPick`: deshabilitado→activar, sin configurar→ajustes, resto→action-pick). */
const onStoreAddAction = (actionType: string) => {
  const item = all.value.find((a) => a.type === actionType)
  if (item) onPick(item)
}

const onPick = (action: { type: string; pid: string; disabled?: boolean }) => {
  // Plugin desactivado: 1 clic lo activa (el usuario lo descubre aquí sin
  // pasar por Ajustes → Plugins). El 2º clic ya añade la acción.
  if ((action as any).disabled || isDisabled(action.pid)) {
    emit('enable-plugin', action.pid)
    return
  }
  // Las acciones sin configurar no se pueden añadir: abren la modal de configuración.
  if (isUnconfigured(action.pid)) {
    emit('open-plugin-settings', action.pid)
    return
  }
  emit('action-pick', action.type)
}

const focusSearch = () => {
  searchInput.value?.focus()
}

// Menú contextual sobre filas de acción: «Ver registros» emite el tipo
// de acción (sin buttonId: el diálogo muestra la columna botón).
const menu = ref({ show: false, x: 0, y: 0, actionType: '' })
const menuItems = computed(() => [
  { id: 'action-logs', label: t('bd.viewLogs'), icon: ScrollText, danger: false },
])
const onCtx = (e: MouseEvent, action: { type: string; pid: string; disabled?: boolean }) => {
  if ((action as any).disabled || isDisabled(action.pid)) return
  menu.value = { show: true, x: e.clientX, y: e.clientY, actionType: action.type }
}
const onMenuItem = () => {
  emit('action-logs', { actionType: menu.value.actionType })
  menu.value.show = false
}

// Cierra el menú ⋯ al pulsar fuera
const onDocClick = (e: MouseEvent) => {
  if (!(e.target as HTMLElement).closest?.('.bd-menuwrap')) openMenuFor.value = null
}
onMounted(() => {
  document.addEventListener('click', onDocClick)
  window.addEventListener('scroll', onWindowScroll, true)
})
onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('scroll', onWindowScroll, true)
  clearPeekTimers()
  if (queryTimer) clearTimeout(queryTimer)
})

defineExpose({ focusSearch })
</script>

<style scoped>
/* Drawer a dos columnas (Fase 1): nav de plugins estrecha + lista. El panel
   mide ~280 px útiles en escritorio: la nav se trunca con ellipsis y la
   lista ocupa el resto sin scroll horizontal del panel. Estilos nuevos
   scoped (bundeck.css intacto); se reutilizan las clases globales .bd-act,
   .bd-grp, .bd-chip, .bd-btn, .bd-ibtn del panel. */
.bd-lib2-cols {
  display: grid;
  grid-template-columns: 104px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
  min-width: 0;
}
.bd-lib2-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bd-lib2-navitem {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  border-radius: 8px;
  text-align: left;
  font-size: 12px;
  line-height: 1.25;
  color: var(--bd-mu);
  background: transparent;
}
.bd-lib2-navitem:hover {
  background: var(--bd-sf);
  color: var(--bd-tx);
}
.bd-lib2-navitem.is-active {
  background: var(--bd-sf);
  color: var(--bd-tx);
  font-weight: 700;
  box-shadow: inset 0 0 0 1px var(--bd-ln);
}
.bd-lib2-navitem:focus-visible {
  outline: 2px solid var(--bd-ac);
  outline-offset: 1px;
}
.bd-lib2-navname {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-lib2-navbadge {
  flex: none;
  margin-left: auto;
  font-size: 10px;
  font-weight: 700;
  color: var(--bd-mu);
}
.bd-lib2-navwarn {
  display: inline-flex;
  color: var(--bd-warn, #e0a84a);
}
.bd-lib2-items {
  min-width: 0;
}
.bd-lib2-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-lib2-origin {
  flex: none;
  max-width: 42%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--bd-mu);
}

/* Estrecho (patrón .bd-dnav de la casa a 700 px): una columna, la nav pasa
   a fila horizontal con scroll propio; el panel no gana scroll horizontal. */
@media (max-width: 700px) {
  .bd-lib2-cols {
    grid-template-columns: minmax(0, 1fr);
  }
  .bd-lib2-nav {
    flex-direction: row;
    overflow-x: auto;
    padding-bottom: 4px;
  }
  .bd-lib2-navitem {
    flex: none;
    width: auto;
    white-space: nowrap;
  }
}

/* Peek del drawer: fija junto al item, flipping por JS si no cabe. La
   entrada solo anima con el ajuste de animaciones ON ([data-anim='1'] en
   .bundeck, patrón Fase 3) y nunca con reduced-motion. */
.bd-peek {
  position: fixed;
  z-index: 80;
  pointer-events: none;
  background: var(--bd-bg);
  border: 1px solid var(--bd-ln);
  border-radius: 12px;
  padding: 10px;
  color: var(--bd-tx);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
}
.bundeck[data-anim='1'] .bd-peek {
  animation: bd-peek-in 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes bd-peek-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .bundeck[data-anim='1'] .bd-peek {
    animation: none;
  }
}
.bd-peek-stage {
  display: grid;
  gap: 6px;
  margin: 0 auto;
}
.bd-peek-cap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--bd-mu);
}
.bd-peek-size {
  margin-left: auto;
  flex: none;
  font-family: var(--bd-mono, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  color: var(--bd-tx);
}
/* Segmented Biblioteca|Tienda: reutiliza .bd-dtabs global (patrón de la casa
   en PluginsPane/Ajustes); aquí solo el aire sobre el contenido. */
.bd-drawer-tabs {
  margin: 2px 0 10px;
  padding: 0;
}
</style>
