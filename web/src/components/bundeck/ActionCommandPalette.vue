<template>
  <dialog ref="dlg" class="bd-dlg bd-flex bd-cmd" :aria-label="t('bd.paletteTitle')" @close="emit('close')">
    <div class="bd-dh">
      <h2>{{ t('bd.paletteTitle') }}</h2>
      <span class="bd-sp"></span>
      <button class="bd-ibtn" :aria-label="t('bd.close')" @click="close()">
        <X :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
    </div>
    <div class="bd-srch" style="margin: 0 16px">
      <Search :size="16" stroke-width="1.75" aria-hidden="true" />
      <label class="bd-sr" for="bd-cq">{{ t('bd.searchActions') }}</label>
      <input
        ref="searchInput"
        type="text"
        id="bd-cq"
        class="bd-inp"
        :placeholder="t('bd.searchActions')"
        autocomplete="off"
        v-model="query"
        @keydown="onInputKey"
      />
    </div>
    <p class="bd-hint" style="padding: 8px 20px 0">{{ t('bd.paletteHint') }}</p>
    <div class="bd-pb bd-cmd-list" ref="listEl" role="listbox" :aria-label="t('bd.paletteTitle')">
      <template v-for="group in groups" :key="group.name">
        <template v-if="group.items.length">
          <h3 class="bd-sh" style="margin: 8px 8px 2px" :data-cy="group.pid === '__intent' ? 'bd-palette-intent' : undefined">{{ group.name }}</h3>
          <button
            v-for="(a, idx) in group.items"
            :key="a.type"
            role="option"
            class="bd-act"
            :class="{ 'is-disabled': isUnconfigured(a.pid) || a.disabled }"
            :aria-selected="flatIndex(a) === activeIndex"
            :aria-disabled="isUnconfigured(a.pid) || a.disabled"
            :title="a.disabled ? t('bd.pluginDisabledHint') : undefined"
            data-cy="bd-palette-item"
            :data-intent="group.pid === '__intent' ? 'true' : undefined"
            @click="pick(a)"
            @keydown="onItemKey($event, a)"
            @mouseenter="activeIndex = flatIndex(a)"
          >
            <component :is="a.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
            <span>{{ a.name }}</span>
            <span v-if="a.disabled" class="bd-chip" data-cy="bd-palette-disabled-badge">{{ t('bd.pluginDisabled') }}</span>
            <span v-if="a.surface === 'control' || a.surface === 'data'" class="bd-icogrp">
              <span
                v-if="a.surface === 'control'"
                class="bd-ico"
                :title="a.freeModeOnly ? t('bd.actFreeOnlyHint') : t('bd.actControlHint')"
                data-cy="bd-palette-badge-control"
              ><SlidersHorizontal :size="13" stroke-width="2" aria-hidden="true" /></span>
              <span
                v-if="a.surface === 'control' && a.freeModeOnly"
                class="bd-ico"
                :title="t('bd.actFreeOnlyHint')"
                data-cy="bd-palette-badge-free"
              ><Smartphone :size="13" stroke-width="2" aria-hidden="true" /></span>
              <span
                v-else-if="a.surface === 'data'"
                class="bd-ico"
                :title="t('bd.actDataHint')"
                data-cy="bd-palette-badge-data"
              ><Activity :size="13" stroke-width="2" aria-hidden="true" /></span>
            </span>
          </button>
        </template>
      </template>
      <p v-if="!flat.length" class="bd-hint" style="padding: 16px">{{ t('bd.noActionMatch') }}</p>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue'
import { Search, X, Settings, SlidersHorizontal, Smartphone, Activity } from 'lucide-vue-next'
import * as LucideIcons from 'lucide-vue-next'
import { simpleIcon } from '../../composables/useSimpleIcons'
import { mdiIcon } from '../../composables/useMdiIcons'
import { useI18nStore } from '../../composables/useI18n'
import { usePluginLocale } from '../../composables/usePluginLocale'
import { actionSurfaceKind, isActionOfferedOnSurface, matchesActionQuery } from '../../composables/useActionPresentation'
import { intentTypesFor, matchesActionQueryWithIntent } from '../../composables/useActionIntent'
import { LOCAL_ACTIONS } from '../../composables/useKeyEngine'

const { t } = useI18nStore()
const { currentLocale, localizeActionField, localizeManifestField } = usePluginLocale()

interface Props {
  plugins: any[]
  detailed?: any[]
  /**
   * Palette for a dial gesture (item 232): filters out control/data surface
   * actions (free-mode widgets, meaningless in a dial list) and puts
   * multimedia ones first (volume/mute). Declared Elgato controllers are
   * honored per mode (item 235): an Encoder-only action is offered here
   * but not in the key palette, and a Keypad-only one vice versa.
   */
  encoderMode?: boolean
}

interface Emits {
  (e: 'pick', actionType: string): void
  (e: 'open-plugin-settings', pluginId: string): void
  (e: 'enable-plugin', pluginId: string): void
  (e: 'close'): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const dlg = ref<HTMLDialogElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const query = ref('')
const activeIndex = ref(0)

const icons = LucideIcons as Record<string, any>

const detailOf = (pid: string) => (props.detailed ?? []).find((p: any) => p.id === pid)
const isUnconfigured = (pid: string) => {
  const d = detailOf(pid)
  if (!d) return false
  if (typeof d.configured === 'boolean') return d.requiresConfiguration === true && d.configured === false
  const required: string[] = d.missing ?? d.manifest?.settingsSchema?.required ?? []
  return required.length > 0 && (d.missing ?? []).length > 0
}
const isDisabled = (pid: string) => {
  if (pid === 'local') return false
  const entry = (props.plugins ?? []).find(([id]: any[]) => id === pid)
  if (entry && (entry[1] as any)?.enabled === false) return true
  const d = detailOf(pid)
  if (d && (d as any).enabled === false) return true
  return false
}
const manifestOf = (pid: string) => {
  const det = (props.detailed ?? []).find((p: any) => p.id === pid)
  if (det?.manifest) return det.manifest
  const entry = (props.plugins ?? []).find(([id]: any[]) => id === pid)
  return entry?.[1]?.manifest ?? null
}

const all = computed(() => {
  const list: Array<{ type: string; name: string; group: string; pid: string; icon: any; surface: string; freeModeOnly: boolean; disabled: boolean; controllers?: string[] }> = []
  const logicGroup = t('bd.logicGroup')
  for (const l of LOCAL_ACTIONS) {
    list.push({ type: l.type, name: t(l.nameKey), group: logicGroup, pid: 'local', icon: icons[l.icon] ?? simpleIcon(l.icon) ?? mdiIcon(l.icon) ?? Settings, surface: 'plain', freeModeOnly: false, disabled: false })
  }
  const seen = new Set<string>()
  for (const entry of props.plugins ?? []) {
    const [pid, pdata] = entry
    seen.add(pid)
    const group = localizeManifestField(pdata?.manifest ?? manifestOf(pid), 'name', currentLocale.value, pdata?.manifest?.name ?? manifestOf(pid)?.name ?? pid)
    const disabled = isDisabled(pid)
    for (const [aid, adata] of pdata?.actions ?? []) {
      if ((adata as any)?.hidden === true) continue
      list.push({
        type: `${pid}.${aid}`,
        name: localizeActionField(adata, 'name', currentLocale.value, aid),
        group,
        pid,
        icon: icons[adata?.icon] ?? simpleIcon(adata?.icon) ?? mdiIcon(adata?.icon) ?? Settings,
        surface: actionSurfaceKind(adata),
        freeModeOnly: (adata as any)?.freeModeOnly === true,
        disabled,
        controllers: Array.isArray((adata as any)?.controllers) ? (adata as any).controllers : undefined
      })
    }
  }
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
        icon: icons[(adata as any)?.icon] ?? simpleIcon((adata as any)?.icon) ?? mdiIcon((adata as any)?.icon) ?? Settings,
        surface: actionSurfaceKind(adata),
        freeModeOnly: (adata as any)?.freeModeOnly === true,
        disabled: true,
        controllers: Array.isArray((adata as any)?.controllers) ? (adata as any).controllers : undefined
      })
    }
  }
  // Declared-controllers surface filter (both modes): an Encoder-only
  // Elgato action never appears as a key action and vice versa.
  let base = list.filter((a) => isActionOfferedOnSurface(a, props.encoderMode === true))
  if (props.encoderMode) {
    const dialFriendly = base.filter((a) => a.surface === 'plain' && a.type.startsWith('multimedia.'))
    const rest = base.filter((a) => !(a.surface === 'plain' && a.type.startsWith('multimedia.')) && a.surface === 'plain')
    base = [...dialFriendly, ...rest]
  }
  const q = query.value.trim().toLowerCase()
  if (!q) return base
  return base.filter((a) => matchesActionQueryWithIntent(a, q, matchesActionQuery))
})

const flat = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return all.value
  return all.value.filter((a) => matchesActionQueryWithIntent(a, q, matchesActionQuery))
})

/** Rescued by intent (see ActionsPanel): first group, no duplicates. */
const intentOnly = computed(() => {
  const q = query.value.trim().toLowerCase()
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
  for (const a of flat.value) {
    if (rescued.has(a.type)) continue
    if (!map.has(a.group)) map.set(a.group, { name: a.group, pid: a.pid, items: [] })
    map.get(a.group)!.items.push(a)
  }
  return [...map.values()]
})

const flatIndex = (a: { type: string }) => flat.value.findIndex((x) => x.type === a.type)

watch(query, () => { activeIndex.value = 0 })

function focusItem(i: number) {
  const items = listEl.value?.querySelectorAll('[data-cy="bd-palette-item"]') as NodeListOf<HTMLElement> | undefined
  items?.[i]?.focus()
}

function pick(a: { type: string; pid: string; disabled?: boolean }) {
  if ((a as any).disabled || isDisabled(a.pid)) {
    emit('enable-plugin', a.pid)
    return
  }
  if (isUnconfigured(a.pid)) {
    emit('open-plugin-settings', a.pid)
    return
  }
  emit('pick', a.type)
  close()
}

function onInputKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIndex.value = 0
    nextTick(() => focusItem(0))
  } else if (e.key === 'Enter') {
    const first = flat.value[0]
    if (first) pick(first)
  } else if (e.key === 'Escape') {
    close()
  }
}

function onItemKey(e: KeyboardEvent, a: { type: string; pid: string }) {
  const i = flat.value.findIndex((x) => x.type === a.type)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    const n = (i + 1) % flat.value.length
    activeIndex.value = n
    focusItem(n)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (i <= 0) {
      searchInput.value?.focus()
    } else {
      activeIndex.value = i - 1
      focusItem(i - 1)
    }
  } else if (e.key === 'Enter') {
    e.preventDefault()
    pick(a)
  }
}

function show() {
  query.value = ''
  activeIndex.value = 0
  if (!dlg.value?.open) dlg.value?.showModal()
  nextTick(() => searchInput.value?.focus())
}

function close() {
  dlg.value?.close()
}

defineExpose({ show, close })
</script>
