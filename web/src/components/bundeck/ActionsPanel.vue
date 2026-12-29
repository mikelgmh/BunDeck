<template>
  <div>
    <div class="bd-lib-head" data-cy="bd-actions-head">
      <h1 class="bd-ttl">{{ t('bd.actionsTitle') }}</h1>
      <div class="bd-srch">
        <Search :size="16" stroke-width="1.75" aria-hidden="true" />
        <label class="bd-sr" for="bd-q">{{ t('bd.searchActions') }}</label>
        <input
          ref="searchInput"
          type="text"
          id="bd-q"
          class="bd-inp"
          :placeholder="t('bd.searchActions')"
          autocomplete="off"
          v-model="query"
          @input="onQueryInput"
        />
      </div>
      <p class="bd-hint">{{ t('bd.actionsHint') }}</p>
    </div>
    <div>
      <template v-for="group in groups" :key="group.name">
        <div v-if="group.items.length" class="bd-grp" :data-cy="group.pid === '__intent' ? 'bd-intent-group' : undefined">
          <button
            v-if="isUnconfigured(group.pid)"
            class="bd-ibtn bd-warn"
            :aria-label="t('bd.pluginNotConfigured')"
            :title="t('bd.pluginNotConfigured')"
            data-cy="bd-plugin-unconfigured"
            @click.stop="emit('open-plugin-settings', group.pid)"
          >
            <TriangleAlert :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <h3 class="bd-sh">{{ group.name }}</h3>
          <span v-if="isDisabled(group.pid)" class="bd-chip" data-cy="bd-plugin-disabled-badge">{{ t('bd.pluginDisabled') }}</span>
          <span class="bd-sp"></span>
          <button
            v-if="isDisabled(group.pid)"
            class="bd-btn bd-btn-sm"
            data-cy="bd-plugin-enable"
            @click.stop="emit('enable-plugin', group.pid)"
          >{{ t('bd.activate') }}</button>
          <div v-if="pluginHasSettings(group.pid) || pluginHasInstructions(group.pid)" class="bd-menuwrap">
            <button
              class="bd-ibtn bd-dots"
              :aria-label="t('bd.pluginMenu')"
              :aria-expanded="openMenuFor === group.pid"
              @click.stop="openMenuFor = openMenuFor === group.pid ? null : group.pid"
              data-cy="bd-plugin-menu"
            >
              <Ellipsis :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
            <div v-if="openMenuFor === group.pid" class="bd-menu" role="menu">
              <button v-if="pluginHasSettings(group.pid)" role="menuitem" @click="openMenuFor = null; emit('open-plugin-settings', group.pid)">
                <Settings :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.pluginSettings') }}
              </button>
              <button v-if="pluginHasInstructions(group.pid)" role="menuitem" @click="openMenuFor = null; emit('open-plugin-instructions', group.pid)">
                <BookOpen :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.pluginInstructions') }}
              </button>
            </div>
          </div>
        </div>
        <button
          v-for="action in group.items"
          :key="action.type"
          class="bd-act"
          :class="{ 'is-disabled': isUnconfigured(action.pid) || action.disabled }"
          :draggable="!isUnconfigured(action.pid) && !action.disabled"
          :aria-disabled="isUnconfigured(action.pid) || action.disabled"
          :title="action.disabled ? t('bd.pluginDisabledHint') : (isUnconfigured(action.pid) ? t('bd.pluginNotConfigured') : action.name)"
          data-cy="bd-action-item"
          :data-action-type="action.type"
          :data-intent="group.pid === '__intent' ? 'true' : undefined"
          :data-plugin-disabled="action.disabled ? 'true' : undefined"
          @dragstart="onDragStart($event, action)"
          @click="onPick(action)"
          @contextmenu.prevent="onCtx($event, action)"
        >
          <component :is="action.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
          <span>{{ action.name }}</span>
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
      <p v-if="!flat.length" class="bd-hint">{{ t('bd.noActionMatch') }}</p>
      <button
        v-else-if="hiddenCount > 0"
        class="bd-btn bd-wide"
        data-cy="bd-actions-show-all"
        @click="showAll"
      >{{ t('bd.showAllActions', { n: hiddenCount }) }}</button>
    </div>
    <ContextMenu
      :show="menu.show"
      :x="menu.x"
      :y="menu.y"
      :items="menuItems"
      @item-click="onMenuItem"
      @close="menu.show = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { Search, Settings, Ellipsis, BookOpen, TriangleAlert, Variable, ToggleLeft, MessageSquare, ScrollText, SlidersHorizontal, Smartphone, Activity } from 'lucide-vue-next'
import ContextMenu from '../ContextMenu.vue'
import { dynamicIcon } from '../../composables/useDynamicIcon'
import { useI18nStore } from '../../composables/useI18n'
import { usePluginLocale } from '../../composables/usePluginLocale'
import { actionSurfaceKind, matchesActionQuery } from '../../composables/useActionPresentation'
import { intentTypesFor, matchesActionQueryWithIntent } from '../../composables/useActionIntent'
import { LOCAL_ACTIONS } from '../../composables/useKeyEngine'

const { t } = useI18nStore()
const { currentLocale, localizeActionField, localizeManifestField } = usePluginLocale()

interface Props {
  plugins: any[]
  detailed?: any[]
}

interface Emits {
  (e: 'action-pick', actionType: string): void
  (e: 'action-logs', payload: { actionType: string }): void
  (e: 'open-plugin-settings', pluginId: string): void
  (e: 'open-plugin-instructions', pluginId: string): void
  (e: 'enable-plugin', pluginId: string): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const query = ref('')
const debouncedQuery = ref('')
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

const all = computed(() => {
  const list: Array<{ type: string; name: string; group: string; pid: string; icon: any; surface: string; freeModeOnly: boolean; disabled: boolean }> = []
  const logicGroup = t('bd.logicGroup')
  for (const l of LOCAL_ACTIONS) {
    list.push({ type: l.type, name: t(l.nameKey), group: logicGroup, pid: 'local', icon: resolveIcon(l.icon), surface: 'plain', freeModeOnly: false, disabled: false })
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
        // Clase de presentación: ejecución | dato dinámico | control.
        surface: actionSurfaceKind(adata),
        freeModeOnly: (adata as any)?.freeModeOnly === true,
        disabled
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
        surface: actionSurfaceKind(adata),
        freeModeOnly: (adata as any)?.freeModeOnly === true,
        disabled: true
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
 * nombre/grupo no matchea el texto. Van en un grupo "Sugeridas" primero,
 * sin duplicarse en su grupo de plugin.
 */
const intentOnly = computed(() => {
  const q = debouncedQuery.value.trim().toLowerCase()
  if (!q) return []
  const wanted = intentTypesFor(q)
  if (!wanted.length) return []
  return all.value.filter((a) => wanted.includes(a.type) && !matchesActionQuery(a, q))
})

const groups = computed(() => {
  const rescued = new Set(intentOnly.value.map((a) => a.type))
  const map = new Map<string, { name: string; pid: string; items: typeof flat.value }>()
  if (intentOnly.value.length) {
    map.set('__intent', { name: t('bd.intentGroup'), pid: '__intent', items: intentOnly.value })
  }
  for (const a of shownFlat.value) {
    if (rescued.has(a.type)) continue
    if (!map.has(a.group)) map.set(a.group, { name: a.group, pid: a.pid, items: [] })
    map.get(a.group)!.items.push(a)
  }
  return [...map.values()]
})

/**
 * Render progresivo: la biblioteca (plugins × acciones) supera las 50 filas
 * fácil; el grid clásico no (máx 8×6 = 48 celdas), así que la ventana vive
 * aquí. Las rescatadas por intención siempre entran en la primera ventana.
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
const hiddenCount = computed(() => Math.max(0, flat.value.length - shownFlat.value.length))
const showAll = () => { visibleLimit.value = Number.POSITIVE_INFINITY }

const onDragStart = (event: DragEvent, action: { type: string; name: string; pid: string; disabled?: boolean }) => {
  if (isUnconfigured(action.pid) || (action as any).disabled || isDisabled(action.pid)) {
    event.preventDefault()
    return
  }
  event.dataTransfer?.setData('application/json', JSON.stringify({ type: action.type, name: action.name }))
  event.dataTransfer!.effectAllowed = 'copy'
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
onMounted(() => document.addEventListener('click', onDocClick))
onUnmounted(() => document.removeEventListener('click', onDocClick))

defineExpose({ focusSearch })
</script>
