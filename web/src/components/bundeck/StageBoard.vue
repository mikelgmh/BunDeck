<template>
  <section class="bd-stage" :class="{ 'bd-kiosk': kiosk }" :data-cy="kiosk ? 'bd-kiosk-grid' : undefined">
    <div v-if="!kiosk" class="bd-tool">
      <div class="bd-tgrp">
        <div class="bd-seg bd-modeseg" role="group" :aria-label="t('bd.mode')">
          <button data-md="edit" :aria-pressed="mode === 'edit' && !kiosk" @click="$emit('mode-change', 'edit')">
            {{ t('bd.edit') }}
          </button>
          <button data-md="use" :aria-pressed="mode === 'use' && !kiosk" @click="$emit('mode-change', 'use')">
            {{ t('bd.use') }}
          </button>
          <button data-md="kiosk" :aria-pressed="kiosk" data-cy="bd-mode-kiosk" :title="t('bd.kioskHint')" @click="$emit('kiosk-enter')">
            {{ t('bd.kiosk') }}
          </button>
        </div>
        <label class="bd-modesel">
          <span class="bd-sr">{{ t('bd.mode') }}</span>
          <select
            class="bd-inp"
            data-cy="bd-mode-select"
            :aria-label="t('bd.mode')"
            :value="kiosk ? 'kiosk' : mode"
            @change="onModeSelect(($event.target as HTMLSelectElement).value)"
          >
            <option value="edit">{{ t('bd.edit') }}</option>
            <option value="use">{{ t('bd.use') }}</option>
            <option value="kiosk">{{ t('bd.kiosk') }}</option>
          </select>
        </label>
      </div>
      <div class="bd-tgrp bd-mid">
        <div v-if="mode === 'edit'" class="bd-seg" role="group" aria-label="layout">
          <button :aria-pressed="(layoutMode ?? 'classic') === 'cells'" data-cy="bd-layout-cells" :disabled="!currentPage || isLayoutLocked || !!editingLayoutKey" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : (!currentPage ? t('bd.layoutLoadingPage') : t('bd.layoutCellsHint')))" @click="$emit('layout-mode-change', 'cells')">
            {{ t('bd.layoutCells') }}
          </button>
          <button :aria-pressed="(layoutMode ?? 'classic') === 'classic'" data-cy="bd-layout-classic" :disabled="!currentPage || isLayoutLocked || !!editingLayoutKey" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : (!currentPage ? t('bd.layoutLoadingPage') : ''))" @click="$emit('layout-mode-change', 'classic')">
            {{ t('bd.layoutClassic') }}
          </button>
          <button :aria-pressed="(layoutMode ?? 'classic') === 'gridstack'" data-cy="bd-layout-gridstack" :disabled="!currentPage || isLayoutLocked || !!editingLayoutKey" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : (!currentPage ? t('bd.layoutLoadingPage') : t('bd.layoutGridstackHint')))" @click="$emit('layout-mode-change', 'gridstack')">
            {{ t('bd.layoutGridstack') }}<span class="bd-segbadge">{{ t('bd.advancedBadge') }}</span>
          </button>
        </div>

        <div class="bd-step" v-if="mode === 'edit'" data-cy="bd-grid-rows">
          <span>{{ t('bd.rows') }}</span>
          <button data-d="r-1" :aria-label="t('bd.decreaseRow')" :disabled="!canDecRow || isLayoutLocked || !!editingLayoutKey" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : (decRowBlocked ? t('bd.gridShrinkBlocked') : undefined))" @click="$emit('grid-size-change', 0, -1)">−</button>
          <output>{{ gridRows }}</output>
          <button data-d="r1" :aria-label="t('bd.increaseRow')" :disabled="gridRows >= stepperLimits.rowsMax || isLayoutLocked || !!editingLayoutKey" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : undefined)" @click="$emit('grid-size-change', 0, 1)">+</button>
        </div>
        <div class="bd-step" v-if="mode === 'edit'" data-cy="bd-grid-cols">
          <span>{{ t('bd.columns') }}</span>
          <button data-d="c-1" :aria-label="t('bd.decreaseCol')" :disabled="!canDecCol || isLayoutLocked || !!editingLayoutKey" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : (decColBlocked ? t('bd.gridShrinkBlocked') : undefined))" @click="$emit('grid-size-change', -1, 0)">−</button>
          <output>{{ gridCols }}</output>
          <button data-d="c1" :aria-label="t('bd.increaseCol')" :disabled="gridCols >= stepperLimits.colsMax || isLayoutLocked || !!editingLayoutKey" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : undefined)" @click="$emit('grid-size-change', 1, 0)">+</button>
        </div>
        <button
          v-if="isGsMode && mode === 'edit'"
          type="button"
          class="bd-btn bd-pri bd-gs-add-tool"
          data-cy="bd-gs-add-tool"
          :disabled="!currentPage || busy || isLayoutLocked || !!editingLayoutKey"
          :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (editingLayoutKey ? t('bd.layoutEditingShort') : (!currentPage ? t('bd.layoutLoadingPage') : t('bd.gsAddHint')))"
          @click="$emit('gs-add')"
        >
          <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.gsAddKey') }}
        </button>
        <label v-if="mode === 'use'" class="bd-usel" data-cy="bd-preview-dev"><span>{{ t('bd.previewAs') }}</span><select :value="previewDeviceId ?? ''" :aria-label="t('bd.previewAs')" @change="$emit('preview-device-change', ($event.target as HTMLSelectElement).value || null)"><option value="">{{ t('bd.deviceNoScreen') }}…</option><option v-for="d in devices" :key="d.id" :value="d.id">{{ displayName(d) }}</option></select></label>
      </div>

      <div class="bd-tgrp">
        <div v-if="visibleDevices.length" class="bd-dvwrap">
        <button
          type="button"
          class="bd-dvtrig"
          :class="{ 'bd-haswarn': unassignedCount > 0 }"
          :aria-expanded="devOpen"
          aria-controls="bd-dvpop"
          data-cy="bd-devices-btn"
          @click.stop="devOpen = !devOpen"
        >
          <MonitorSmartphone :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.devicesTrigger') }}</span><span class="bd-dvbadge" data-cy="bd-devices-badge">{{ unassignedCount > 0 ? `⚠ ${visibleDevices.length - unassignedCount}/${visibleDevices.length}` : visibleDevices.length }}</span>
        </button>
        <div v-if="devOpen" id="bd-dvpop" class="bd-dvpop" data-cy="bd-devices-pop" role="dialog" :aria-label="t('bd.devicesTitle', { name: profileName })">
          <div class="bd-dvpop-hd"><b>{{ t('bd.devicesTitle', { name: profileName }) }}</b><button class="bd-btn" data-cy="bd-devices-manage" @click="devOpen = false; $emit('manage-devices')">{{ t('bd.devicesManage') }}</button></div>
          <div class="bd-dvpop-list">
            <label v-for="d in visibleDevices" :key="d.id" class="bd-dv" :class="{ 'bd-warn2': !assignments[d.id], 'bd-active': d.id === previewDeviceId }" :aria-current="d.id === previewDeviceId ? 'true' : undefined" :data-cy="`bd-device-row-${d.id}`">
              <span class="bd-dv-info"><span class="bd-dvi"><i class="bd-dot" :class="{ 'bd-ok': !!d.online }" :title="d.online ? t('bd.deviceOnline') : t('bd.deviceOffline')" aria-hidden="true"></i><component :is="deviceIcon(d.kind)" :size="18" stroke-width="1.75" aria-hidden="true" /></span><span class="bd-dvn"><span>{{ displayName(d) }}</span><small>{{ deviceSub(d) }}</small></span></span>
              <span v-if="assignments[d.id]" class="bd-dv-ctl">
                <select :value="assignments[d.id] ?? ''" :aria-label="displayName(d)" :data-cy="`bd-device-page-${d.id}`" :title="noCompatibleTitle(d)" @change="$emit('device-assign', d.id, ($event.target as HTMLSelectElement).value || null)">
                  <option value="">{{ t('bd.deviceNoScreen') }}</option>
                  <option v-for="p in currentPages" :key="p.id" :value="p.id" :disabled="!compatOf(p, d).ok">{{ pageOptionLabel(p, d) }}</option>
                </select>
                <button v-if="mode === 'edit' && canAddPage(d)" type="button" class="bd-btn bd-dv-add" :data-cy="`bd-device-add-page-${d.id}`" :title="t('bd.deviceAddPageHint', { device: displayName(d) })" :aria-label="`${t('bd.deviceAddPage')}: ${displayName(d)}`" @click.stop="$emit('device-add-page', d.id)">
                  <Plus :size="16" stroke-width="1.75" aria-hidden="true" />
                </button>
              </span>
              <button v-else type="button" class="bd-btn" :data-cy="`bd-device-add-${d.id}`" :title="t('bd.deviceAddScreenHint', { device: displayName(d) })" @click.stop="$emit('device-add-screen', d.id)">
                {{ t('bd.deviceAddScreen') }}
              </button>
            </label>
          </div>
          <div v-if="externalGroups.length" class="bd-dvpop-ft" data-cy="bd-devices-external-hint">
            <span>{{ t('bd.devicesExternalHint', { n: externalGroups.length }) }}</span>
            <button class="bd-btn" data-cy="bd-devices-add-external" @click="devOpen = false; $emit('manage-devices')">{{ t('bd.devicesAddExternal') }}</button>
          </div>
        </div>
        </div>
      </div>

    </div>

    <div
      class="bd-floor"
      ref="floorRef"
      @pointerdown="onSwipeDown"
      @pointerup="onSwipeUp"
      @click.capture="onSwipeClickCapture"
    >
     <div class="bd-stack">
      <div v-if="showNoScreen" class="bd-gs-empty-state" data-cy="bd-no-screen">
        <p><b>{{ t('bd.deviceNoScreen') }}</b></p>
        <p class="bd-hint">{{ t('bd.deviceNoScreenHint', { name: previewDevice ? displayName(previewDevice) : '', profile: profileName }) }}</p>
      </div>
      <template v-else>
      <div v-if="showFreeNote" class="bd-freenote" data-cy="bd-free-note"><Smartphone :size="15" stroke-width="1.75" aria-hidden="true" /><span><b>{{ t('bd.freeNote') }}</b></span></div>
      <div v-if="showLockedNote" class="bd-locknote" data-cy="bd-locked-note"><Lock :size="15" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.hardwareLockedNote', { device: lockedDeviceName }) }}</span></div>
      <div v-if="isEditingLayout" class="bd-lnote" data-cy="bd-layout-editing"><component :is="editingLayoutDef?.scroll ? Smartphone : Monitor" :size="15" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.layoutEditing', { name: editingLayoutKey, size: `${editingLayoutDef!.cols}×${editingLayoutDef!.rows}` }) }}</span><button type="button" class="bd-btn bd-btn-sm" data-cy="bd-layout-exit" @click="$emit('layout-edit-exit')">{{ t('bd.layoutExit') }}</button></div>
      <div v-if="navTrail.length > 1" class="bd-crumb">
        <button class="bd-btn" @click="$emit('nav-back')">
          <ArrowLeft :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.back') }}
        </button>
        <span>
          <template v-for="(name, i) in navTrail" :key="i">
            <b v-if="i === navTrail.length - 1">{{ name }}</b>
            <template v-else>{{ name }} › </template>
          </template>
        </span>
      </div>

      <div
        v-if="(layoutMode ?? 'classic') === 'classic'"
        ref="container"
        :key="domVersion"
        data-swapy-container
        class="bd-plate"
        :data-l="labelMode"
        :style="plateStyle"
        @keydown="onKeyNav"
      >
        <div v-for="index in gridCols * gridRows" :key="`slot-${index - 1}`" :data-swapy-slot="`slot-${index - 1}`">
          <div
            :key="getButton(index - 1) ? `item-${getButton(index - 1)!.id}` : `empty-${index - 1}`"
            :data-swapy-item="getButton(index - 1) ? `item-${getButton(index - 1)!.id}` : `empty-${index - 1}`"
            style="width: 100%; height: 100%"
          >
            <button
              class="bd-key"
              :class="{
                'bd-empty': !getButton(index - 1),
                'bd-hit': executingButtons.includes(index - 1),
                'bd-guess': guessedButtons?.includes(index - 1)
              }"
              :data-id="`${Math.floor((index - 1) / gridCols)}:${(index - 1) % gridCols}`"
              :aria-pressed="selectedButton === index - 1"
              :aria-busy="executingButtons.includes(index - 1)"
              :aria-label="keyAriaLabel(index - 1)"
              :tabindex="mode === 'use' && !getButton(index - 1) ? -1 : undefined"
              :style="keyColorVar(index - 1)"
              data-cy="bd-key"
              @click="onKeyClick($event, index - 1)"
              @dblclick="mode === 'edit' ? $emit('button-execute', index - 1) : null"
              @pointerdown="onPressStart($event, index - 1)"
              @pointerup="onPressUp($event, index - 1)"
              @pointercancel="onPressCancel($event)"
              @pointerleave="onPressCancel($event)"
              @contextmenu.prevent.stop="showContextMenu($event, index - 1)"
              @dragover.prevent="onDragOver($event, index - 1)"
              @dragleave="onDragLeave($event)"
              @drop.prevent="onDrop($event, index - 1)"
            >
              <template v-if="getButton(index - 1)">
                <Marquee v-if="keyTop(index - 1)" class="bd-tt" :text="keyTop(index - 1)" :style="keyTextStyle(index - 1)" :speed="marqueeSpeedOf(index - 1)" />
                <component
                  v-if="keyDyn(index - 1)"
                  :is="'span'"
                  class="bd-dyn bd-data-swap"
                  :key="keyDyn(index - 1)"
                >{{ keyDyn(index - 1) }}</component>
                <img
                  v-else-if="keyImage(index - 1)"
                  :src="keyImage(index - 1)"
                  class="bd-kimg"
                  alt=""
                  aria-hidden="true"
                  draggable="false"
                />
                <component
                  v-else-if="keyIcon(index - 1)"
                  :is="keyIcon(index - 1)"
                  :size="28"
                  :stroke-width="1.75"
                  aria-hidden="true"
                />
                <span v-else-if="keyEmoji(index - 1)" style="font-size: 24px" aria-hidden="true">{{ keyEmoji(index - 1) }}</span>
                <Marquee v-if="keyBottom(index - 1)" class="bd-tb" :text="keyBottom(index - 1)" :style="keyTextStyle(index - 1)" :speed="marqueeSpeedOf(index - 1)" />
                <Marquee v-else-if="labelMode !== 'n' && showTitleOf(index - 1) && keyLabel(index - 1)" class="bd-keylabel" :text="keyLabel(index - 1)" :style="keyTextStyle(index - 1)" :speed="marqueeSpeedOf(index - 1)" />
                <span v-if="keyBadge(index - 1)" class="bd-cbadge">{{ keyBadge(index - 1) }}</span>
                <span v-if="actionCount(index - 1) > 1" class="bd-bdg">
                  {{ actionCount(index - 1) }}
                </span>
                <span v-if="executingButtons.includes(index - 1)" class="bd-spinner" aria-hidden="true"></span>
              </template>
              <Plus v-else-if="mode === 'edit' && !kiosk" :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
      <div
        v-else
        class="bd-gs-viewport"
        :class="{ 'bd-gs-view-scroll': gsViewStyle }"
        :style="gsViewStyle"
        data-cy="bd-gs-viewport"
      >
        <div
          class="bd-gs-wrap"
          :style="{ '--bd-c': gsCols, '--bd-r': gsRowsLayout, '--bd-gs-unit': `${gsCellSize}px`, '--bd-total-r': gsTotalRows }"
        >
          <div
            ref="gsContainer"
            class="grid-stack bd-gs"
            :class="{ 'bd-gs--ready': gsReady }"
            :style="{ visibility: gsReady || gsFailed ? undefined : 'hidden' }"
            data-cy="bd-gs-plate"
            @keydown="onKeyNav"
            @dragover.prevent="onGsDragOver"
            @drop.prevent="onGsDrop"
          >
            <div
              v-for="b in gsItems"
              :key="b.id"
              class="grid-stack-item"
              :gs-id="b.id"
              :gs-x="b.x"
              :gs-y="b.y"
              :gs-w="b.w"
              :gs-h="b.h"
              :data-gs-id="b.id"
            >
              <div class="grid-stack-item-content">
                <div
                  v-if="isControlSurface(b.position)"
                  class="bd-key vol-key"
                  :class="{ 'bd-sel': selectedButton === b.position }"
                  :aria-label="keyAriaLabel(b.position)"
                  :style="keyColorVar(b.position)"
                  :data-position="b.position"
                  data-cy="bd-key-vol"
                  @click="onKeyClick($event, b.position)"
                  @contextmenu.prevent.stop="showContextMenu($event, b.position)"
                  @dragover.prevent="onDragOver($event, b.position)"
                  @dragleave="onDragLeave($event)"
                  @drop.prevent="onDrop($event, b.position)"
                >
                  <ControlSurface
                    :action="controlActionOf(b.position)!"
                    :api-base="apiBase ?? ''"
                    :legacy-app="volumeAppOf(b.position)"
                    :label="keyLabel(b.position) || ''"
                    :readonly="mode !== 'use'"
                    :position="b.position"
                  />
                </div>
                <button
                  v-else
                  class="bd-key"
                  :class="{ 'bd-hit': executingButtons.includes(b.position), 'bd-guess': guessedButtons?.includes(b.position) }"
                  :aria-pressed="selectedButton === b.position"
                  :aria-busy="executingButtons.includes(b.position)"
                  :aria-label="keyAriaLabel(b.position)"
                  :style="keyColorVar(b.position)"
                  :data-position="b.position"
                  data-cy="bd-key"
                  @click="onKeyClick($event, b.position)"
                  @dblclick="mode === 'edit' ? $emit('button-execute', b.position) : null"
                  @pointerdown="onPressStart($event, b.position)"
                  @pointerup="onPressUp($event, b.position)"
                  @pointercancel="onPressCancel($event)"
                  @pointerleave="onPressCancel($event)"
                  @contextmenu.prevent.stop="showContextMenu($event, b.position)"
                  @dragover.prevent="onDragOver($event, b.position)"
                  @dragleave="onDragLeave($event)"
                  @drop.prevent="onDrop($event, b.position)"
                >
                  <template v-if="getButton(b.position)">
                    <Marquee v-if="keyTop(b.position)" class="bd-tt" :text="keyTop(b.position)" :style="keyTextStyle(b.position)" :speed="marqueeSpeedOf(b.position)" />
                    <component v-if="keyDyn(b.position)" :is="'span'" class="bd-dyn bd-data-swap" :key="keyDyn(b.position)">{{ keyDyn(b.position) }}</component>
                    <img
                      v-else-if="keyImage(b.position)"
                      :src="keyImage(b.position)"
                      class="bd-kimg"
                      alt=""
                      aria-hidden="true"
                      draggable="false"
                    />
                    <component
                      v-else-if="keyIcon(b.position)"
                      :is="keyIcon(b.position)"
                      :size="28"
                      :stroke-width="1.75"
                      aria-hidden="true"
                    />
                    <span v-else-if="keyEmoji(b.position)" style="font-size: 24px" aria-hidden="true">{{ keyEmoji(b.position) }}</span>
                    <Marquee v-if="keyBottom(b.position)" class="bd-tb" :text="keyBottom(b.position)" :style="keyTextStyle(b.position)" :speed="marqueeSpeedOf(b.position)" />
                    <Marquee v-else-if="labelMode !== 'n' && showTitleOf(b.position) && keyLabel(b.position)" class="bd-keylabel" :text="keyLabel(b.position)" :style="keyTextStyle(b.position)" :speed="marqueeSpeedOf(b.position)" />
                    <span v-if="keyBadge(b.position)" class="bd-cbadge">{{ keyBadge(b.position) }}</span>
                    <span v-if="actionCount(b.position) > 1" class="bd-bdg">{{ actionCount(b.position) }}</span>
                    <span v-if="executingButtons.includes(b.position)" class="bd-spinner" aria-hidden="true"></span>
                  </template>
                  <Plus v-else-if="mode === 'edit' && !kiosk" :size="16" stroke-width="1.75" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      </template>
      <div v-if="!kiosk && mode === 'edit'" class="bd-pages">
        <template v-for="page in currentPages" :key="page.id">
          <input
            v-if="renamingPageId === page.id"
            class="bd-inp bd-pin"
            type="text"
            :value="page.name"
            :aria-label="t('bd.renamePage')"
            data-cy="bd-page-rename-input"
            @keydown.enter="commitRename(($event.target as HTMLInputElement).value)"
            @keydown.escape="renamingPageId = null"
            @blur="commitRename(($event.target as HTMLInputElement).value)"
            :ref="(el) => { if (el) (el as HTMLInputElement).focus() }"
          />
          <div v-else class="bd-page" :class="{ 'bd-with-menu': mode === 'edit' }">
            <button
              class="bd-chip"
              :aria-pressed="page.id === currentPage?.id"
              :disabled="busy || pageBlocked(page)"
              :title="pageTitle(page)"
              :data-cy="`bd-page-${page.id}`"
              @click="$emit('page-select', page.id)"
            >
              <Folder v-if="page.is_folder === 1" :size="14" stroke-width="1.75" aria-hidden="true" /><Move v-else-if="pageLayoutOf(page) !== 'classic'" :size="14" stroke-width="1.75" aria-hidden="true" />{{ page.name }}<span v-if="pageDevices(page).length" class="bd-dvs" :title="t('bd.shownOn', { devices: pageDevices(page).map((d) => displayName(d)).join(', ') })"><component v-for="d in pageDevices(page).slice(0, 1)" :key="d.id" :is="deviceIcon(d.kind)" :size="12" stroke-width="1.75" aria-hidden="true" /></span>
            </button>
            <button
              v-if="mode === 'edit'"
              class="bd-pagemenu-btn"
              :title="t('bd.pageMenu')"
              :aria-label="`${t('bd.pageMenu')}: ${page.name}`"
              :aria-expanded="menuPageId === page.id"
              aria-haspopup="menu"
              :disabled="busy"
              :data-cy="`bd-page-menu-${page.id}`"
              @click.stop="menuPageId = menuPageId === page.id ? null : page.id"
            >
              <Ellipsis :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
            <div v-if="menuPageId === page.id" class="bd-menu" role="menu">
              <button role="menuitem" @click="openRename(page.id)">
                <Pencil :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.rename') }}
              </button>
              <template v-if="page.id === currentPage?.id && pageLayoutOf(page) !== 'classic'">
                <button
                  role="menuitem"
                  data-cy="bd-layout-edit-phone"
                  :disabled="isLayoutLocked"
                  :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : undefined"
                  @click="menuPageId = null; $emit('layout-edit-start', 'phone')"
                >
                  <Smartphone :size="16" stroke-width="1.75" aria-hidden="true" />{{ layoutsOfPage(page).phone ? t('bd.layoutEditPhone') : t('bd.layoutNewPhone') }}
                </button>
                <button
                  role="menuitem"
                  data-cy="bd-layout-edit-screen"
                  :disabled="isLayoutLocked"
                  :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : undefined"
                  @click="menuPageId = null; $emit('layout-edit-start', screenLayoutKey)"
                >
                  <Monitor :size="16" stroke-width="1.75" aria-hidden="true" />{{ layoutsOfPage(page)[screenLayoutKey] ? t('bd.layoutEditScreen', { size: screenLayoutKey }) : t('bd.layoutNewScreen', { size: screenLayoutKey }) }}
                </button>
                <button
                  v-for="key in namedLayoutKeysOf(page)"
                  :key="key"
                  role="menuitem"
                  :data-cy="`bd-layout-edit-${key}`"
                  :disabled="isLayoutLocked"
                  :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : undefined"
                  @click="menuPageId = null; $emit('layout-edit-start', key)"
                >
                  <MonitorSmartphone :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.layoutEditNamed', { name: key }) }}
                </button>
                <button
                  v-for="key in existingLayoutKeysOf(page)"
                  :key="`del-${key}`"
                  role="menuitem"
                  class="bd-dng"
                  :data-cy="`bd-layout-delete-${key}`"
                  :disabled="isLayoutLocked"
                  :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : undefined"
                  @click="menuPageId = null; $emit('layout-delete', key)"
                >
                  <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.layoutDeleteNamed', { name: key }) }}
                </button>
              </template>
              <button
                role="menuitem"
                class="bd-dng"
                :disabled="currentPages.length < 2"
                @click="menuPageId = null; $emit('page-delete', page)"
              >
                <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.delete') }}
              </button>
            </div>
          </div>
        </template>
        <template v-if="mode === 'edit'">
          <button class="bd-pageadd" :class="{ 'bd-spin': busy }" :disabled="busy" :title="t('bd.addPage')" :aria-label="t('bd.addPage')" @click="$emit('page-create')" data-cy="bd-page-add">
            <RefreshCw v-if="busy" :size="16" stroke-width="1.75" aria-hidden="true" />
            <Plus v-else :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
        </template>
      </div>

      <p v-if="!kiosk" class="bd-cap">{{ caption }}</p>
     </div>
    </div>

    <!-- Barra de navegación (B3): solo superficies de uso/kiosco; en edición no se monta. -->
    <NavRail
      v-if="mode === 'use' || kiosk"
      :profiles="railProfiles"
      :pages="railPages"
      :selected-profile-id="selectedProfileId ?? null"
      :selected-page-id="currentPage?.id ?? null"
      :nav="bdResolvedNav"
      :show-fullscreen="!kiosk"
      @select-profile="$emit('profile-select', $event)"
      @select-page="$emit('page-select', $event)"
    />

    <ContextMenu
      :show="contextMenu.show"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :items="contextMenuItems"
      @item-click="handleContextMenuItem"
      @close="hideContextMenu"
    />
  </section>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import type { Swapy } from 'swapy'
import 'gridstack/dist/gridstack.min.css'
// GridStack y Swapy se importan en dinámico (initGs/initializeSwapy): los
// imports estáticos engordan el chunk inicial y gridstack rompe el SSR
// de Astro (gridstack-engine sin extensión).
import {
  Plus, Pencil, Trash2, Folder, ArrowLeft, RefreshCw, Ellipsis, Play, FileUp, FileDown, Move, Monitor, Smartphone, Tablet, MonitorSmartphone, ScrollText, Keyboard, Lock, CopyPlus
} from 'lucide-vue-next'
import ControlSurface from './ControlSurface.vue'
import NavRail from './NavRail.vue'
import Marquee from './widgets/shared/Marquee.vue'
import { bdResolvedNav } from '../../composables/useBunDeckUi'
import { isSwipeBlockedTarget, pageDeltaForSwipe } from '../../utils/navigation'
import { marqueeSpeedFrom } from '../../composables/useMarquee'
import { findControlAction } from '../../composables/useActionPresentation'
import { dynamicIcon } from '../../composables/useDynamicIcon'
import {
  gridResizeFits,
  GRID_COLS_MAX,
  GRID_COLS_MIN,
  GRID_ROWS_MAX,
  GRID_ROWS_MIN,
} from '../../composables/useDeckLayouts'
import ContextMenu from '../ContextMenu.vue'
import { useI18nStore } from '../../composables/useI18n'
import { bdAnimations, bdLongPressMs } from '../../composables/useBunDeckUi'
import { createPressFx, playPressFx, clearHoldFx } from '../../composables/usePressFx'
import { pressFeedback } from '../../composables/useFeedback'
import { hasLongContent } from '../../composables/usePressActions'
import { checkPageCompatibility, parseLayoutMode, resolvePageSize, resolveDeckSize, pageLockedBy, type LogicalDevice, type CompatView } from '../../composables/useDevices'
import { pageLayoutsOf, resolvePageLayout, screenSizeKey, type ResolvedPageLayout } from '../../utils/pageLayouts'
import { fetchKeyboards, groupKeyboards, baseHwPath, hasHwBinding, liveNameForKeypad, type InputKeyboard } from '../../composables/useKeypads'
import { assetUrl, isAssetRef } from '../../composables/useKeyShare'
import type { ButtonEntity, PageData } from '../../types/streamdeck'

const { t } = useI18nStore()

interface Props {
  gridCols: number
  gridRows: number
  /** Tamaño real de tecla; en modo libre una celda mide keySize + 12px. */
  keySize?: number
  /** 'classic' = rejilla fija por position; 'gridstack' = redimensionable
   *  por x/y/w/h con filas crecientes; 'cells' = como libre pero con
   *  cols×rows declaradas fijas (mismo motor, otra validación). */
  layoutMode?: 'classic' | 'gridstack' | 'cells'
  selectedButton: number | null
  executingButtons: number[]
  /** Guess optimista (2.6, solo uso): posiciones con anillo bd-guess. */
  guessedButtons?: number[]
  buttonConfig: any
  getButton: (position: number) => ButtonEntity | undefined
  /** Todos los botones de la página (para modo gridstack). */
  allButtons?: ButtonEntity[]
  getButtonData: (position: number) => any
  /** Datos con apariencia condicional ya aplicada (opcional). */
  displayData?: (position: number) => any
  mode: 'edit' | 'use'
  /** Modo kiosco: solo grid, sin toolbar ni navegación de páginas ni menús. */
  kiosk?: boolean
  labelMode: 'a' | 'h' | 'n'
  currentPages: PageData[]
  currentPage: PageData | null
  navTrail: string[]
  profileName: string
  busy: boolean
  /** Base de la API (puerto 3001): las imágenes `/assets/…` cuelgan de ahí. */
  apiBase?: string
  /** Dispositivos lógicos + qué pantalla muestra cada uno en este perfil. */
  devices?: LogicalDevice[]
  assignments?: Record<string, string>
  /** HW físico detectado (GET /devices/streamdeck/status → isConnected).
   *  Se pasa desde BunDeckApp junto a `devices`: cubre el caso en que el
   *  HW está conectado pero su fila lógica aún no existe en la lista. */
  hwConnected?: boolean
  /** Dispositivo simulado en modo uso ("Probar en"). */
  previewDeviceId?: string | null
  /** `profiles.data` del perfil actual (herencia del tamaño de página). */
  profileData?: any
  /** Umbral de hold en ms (por defecto el ajuste `bdLongPressMs`). */
  longPressMs?: number | null
  /** Nombre de la pantalla/sesión actual (preview o propia): clave de
   *  layout por nombre en la resolución por dispositivo. */
  screenName?: string
  /** Layout por dispositivo en edición (solo modo edit): el lienzo muestra
   *  sus placements y los gestos escriben en at[clave], nunca en la base. */
  editingLayoutKey?: string | null
  /** Perfiles para la barra de navegación en uso (B3); vacío = sin botón de perfil. */
  profiles?: Array<{ id: string; name: string }>
  /** Perfil activo para marcar en la barra de navegación (B3). */
  selectedProfileId?: string | null
}

interface Emits {
  (e: 'button-click', position: number): void
  (e: 'button-execute', position: number): void
  (e: 'button-long-press', position: number): void
  /** Toque corto en modo uso (el engine decide click/double/triple). */
  (e: 'button-tap', position: number): void
  /** Pulsar físico en modo uso (hold-to-mute): el engine ejecuta la lista `press` + reglas touch-start. */
  (e: 'button-press', position: number): void
  /** Soltar físico en modo uso (hold-to-mute): el engine ejecuta la lista `release` + reglas touch-end. */
  (e: 'button-release', position: number): void
  (e: 'button-delete', position: number): void
  (e: 'button-duplicate', position: number): void
  (e: 'button-export', position: number): void
  (e: 'button-import', position: number): void
  (e: 'button-logs', position: number): void
  (e: 'swap', event: any): void
  (e: 'grid-size-change', deltaX: number, deltaY: number): void
  (e: 'mode-change', mode: 'edit' | 'use'): void
  (e: 'kiosk-enter'): void
  (e: 'layout-mode-change', mode: 'classic' | 'gridstack' | 'cells'): void
  /** GridStack: widgets movidos/redimensionados [{id,x,y,w,h}]. */
  (e: 'layout-change', items: Array<{ id: string; x: number; y: number; w: number; h: number }>): void
  /** GridStack: pedir una tecla nueva 1×1 en la primera celda libre. */
  (e: 'gs-add'): void
  /** GridStack: soltar una acción en una celda vacía crea allí una tecla. */
  (e: 'action-drop-empty', x: number, y: number, actionType: string): void
  (e: 'page-select', pageId: string): void
  /** Cambio de perfil desde la barra de navegación en uso (B3): el padre
   *  aplica su handler habitual de perfiles, sin lógica paralela aquí. */
  (e: 'profile-select', profileId: string): void
  (e: 'page-create'): void
  (e: 'page-delete', page: PageData | null): void
  (e: 'page-rename', pageId: string, name: string): void
  (e: 'nav-back'): void
  (e: 'action-drop', position: number, actionType: string): void
  (e: 'device-assign', deviceId: string, pageId: string | null): void
  /** Crear una pantalla nueva para un dispositivo sin asignar ("add screen"). */
  (e: 'device-add-screen', deviceId: string): void
  /** Crear OTRA página para un device ya asignado (mismo tamaño) y asignarla. */
  (e: 'device-add-page', deviceId: string): void
  /** Abrir/crear el layout por dispositivo `key` de la página actual (libre). */
  (e: 'layout-edit-start', key: string): void
  /** Borrar el layout por dispositivo `key` de la página actual. */
  (e: 'layout-delete', key: string): void
  /** Salir de la edición de layout (vuelve la vista base, sin recargar). */
  (e: 'layout-edit-exit'): void
  (e: 'preview-device-change', deviceId: string | null): void
  (e: 'manage-devices'): void
}

const props = withDefaults(defineProps<Props>(), {
  keySize: 76,
  kiosk: false,
  devices: () => [],
  assignments: () => ({}),
  hwConnected: false,
  previewDeviceId: null,
  profileData: undefined,
  profiles: () => [],
  selectedProfileId: null,
})
const emit = defineEmits<Emits>()

/** El <select> de modo (viewport estrecho) reutiliza los mismos eventos que
 *  las tabs: 'mode-change' para edit/use y 'kiosk-enter' para kiosco (los
 *  guards y la confirmación de salida viven en el padre, sin duplicar). */
const onModeSelect = (value: string) => {
  if (value === 'kiosk') emit('kiosk-enter')
  else emit('mode-change', value === 'use' ? 'use' : 'edit')
}

const container = ref<HTMLElement | null>(null)
const swapy = ref<Swapy | null>(null)
const gsContainer = ref<HTMLElement | null>(null)
let gs: any = null
const gsReady = ref(false)
// GridStack se importa en dinámico: hasta que posiciona los widgets, los
// nodos se apilan sin estilo (flash de "botones enormes" al cambiar a Libre).
// La placa se mantiene oculta (pero con su sitio reservado) hasta que
// GridStack la adopta; si la init falla del todo se muestra igual para no
// dejar la página vacía.
const gsFailed = ref(false)

/** Viewport actual para la resolución por dispositivo (mismo criterio de
 *  medida que el fit de kiosco: visualViewport ?? clientWidth/innerWidth). */
const viewportSize = ref({ w: 1024, h: 768 })
const updateViewportSize = () => {
  if (typeof window === 'undefined') return
  try {
    const vv = (window as any).visualViewport
    viewportSize.value = {
      w: Math.max(1, Math.round(vv?.width ?? document.documentElement.clientWidth ?? window.innerWidth)),
      h: Math.max(1, Math.round(vv?.height ?? document.documentElement.clientHeight ?? window.innerHeight)),
    }
  } catch { /* sin viewport medible: se conserva el último */ }
}
onMounted(() => {
  updateViewportSize()
  window.addEventListener('resize', updateViewportSize)
  window.addEventListener('orientationchange', updateViewportSize)
  try { window.visualViewport?.addEventListener('resize', updateViewportSize) } catch { /* Safari antiguo */ }
})
onUnmounted(() => {
  if (typeof window === 'undefined') return
  window.removeEventListener('resize', updateViewportSize)
  window.removeEventListener('orientationchange', updateViewportSize)
  try { window.visualViewport?.removeEventListener('resize', updateViewportSize) } catch { /* noop */ }
})

/** Layouts por dispositivo de la página actual (solo páginas libres). */
const currentPageLayouts = computed(() => pageLayoutsOf((props.currentPage as any)?.data))
const hasCurrentPageLayouts = computed(() => Object.keys(currentPageLayouts.value).length > 0)

const screenInfo = computed(() => ({
  name: props.screenName ?? null,
  width: viewportSize.value.w,
  height: viewportSize.value.h,
}))

/** Resolución para la pantalla actual: SOLO en uso/kiosco y SOLO si la
 *  página declara layouts (migración cero: sin layouts, ni auto-stack ni
 *  recolocación — la placa se pinta exactamente como hasta ahora). */
const resolvedUseLayout = computed<ResolvedPageLayout | null>(() => {
  if (props.mode === 'edit') return null
  if ((props.layoutMode ?? 'classic') === 'classic') return null
  if (!props.currentPage || !hasCurrentPageLayouts.value) return null
  return resolvePageLayout({
    widgets: baseGeomItems.value,
    cols: props.gridCols,
    rows: props.gridRows,
    layouts: currentPageLayouts.value,
    screen: screenInfo.value,
  })
})

/** Resolución del layout en edición (forzada por clave, sin segregación):
 *  incluye los recolocados para que el usuario los vea y pueda moverlos. */
const editingLayoutDef = computed(() => {
  const key = props.editingLayoutKey
  return key ? (currentPageLayouts.value[key] ?? null) : null
})
const isEditingLayout = computed(() => props.mode === 'edit' && !!props.editingLayoutKey && !!editingLayoutDef.value)
const resolvedEditLayout = computed<ResolvedPageLayout | null>(() => {
  if (!isEditingLayout.value || !props.currentPage) return null
  return resolvePageLayout({
    widgets: baseGeomItems.value,
    cols: props.gridCols,
    rows: props.gridRows,
    layouts: currentPageLayouts.value,
    screen: screenInfo.value,
    forceKey: props.editingLayoutKey,
  })
})
/** Resolución activa del lienzo: edición de layout manda sobre uso. */
const activeResolvedLayout = computed(() => resolvedEditLayout.value ?? resolvedUseLayout.value)
const gsCols = computed(() => activeResolvedLayout.value?.cols ?? Math.max(1, props.gridCols))
const gsRowsLayout = computed(() => activeResolvedLayout.value?.rows ?? Math.max(1, props.gridRows))
/** Alto visible (view) con scroll en uso: el resto desplaza en el viewport. */
const gsViewStyle = computed<Record<string, string> | undefined>(() => {
  const r = resolvedUseLayout.value
  if (!r?.scroll || !r.view) return undefined
  return { maxHeight: `${r.view * gsCellSize.value + 56}px` }
})

/** Geometría base de los widgets (la de siempre, derivada de x/y/w/h o
 *  position enrollada): entrada de la resolución por dispositivo. */
const baseGeomItems = computed(() => {
  const list = (props.allButtons ?? []).slice()
  const cols = Math.max(1, props.gridCols)
  const rows = Math.max(1, props.gridRows)
  return list.map((b) => {
    // El ancho clásico puede cambiar después de guardar una geometría libre.
    // GridStack no pinta widgets que empiezan fuera de las columnas actuales.
    const w = Math.min(cols, Math.max(1, Math.round(Number(b.w) || 1)))
    const h = Math.max(1, Math.round(Number(b.h) || 1))
    // Sin geometría (tecla clásica con x/y NULL): deriva de position, pero
    // ENVUELTA a las filas configuradas. Antes una position más allá del grid
    // (p. ej. 99 en 5×3 → y=19) estiraba el modo libre a decenas de filas
    // con el stepper marcando 3 ("tropecientas filas").
    const pos = Number.isInteger(b.position) ? (b.position as number) : 0
    const rawX = Number.isFinite(b.x) ? Number(b.x) : pos % cols
    const rawY = Number.isFinite(b.y) ? Number(b.y) : Math.floor(pos / cols) % rows
    const x = Math.min(Math.max(0, Math.floor(rawX)), cols - w)
    const y = Math.max(0, Math.floor(rawY))
    return { id: b.id, position: b.position, x, y, w, h }
  })
})

/** Items GridStack: misma tecla/drawers, geometría x/y/w/h del daemon.
 *  En uso con layouts por dispositivo: placements resueltos para esta
 *  pantalla (los leftOut no se renderizan); en el resto, la base intacta. */
const gsItems = computed(() => {
  const resolved = activeResolvedLayout.value
  if (!resolved) return baseGeomItems.value
  const byId = new Map(baseGeomItems.value.map((b) => [b.id, b]))
  return resolved.placements
    .filter((p) => byId.has(p.id))
    .map((p) => ({ id: p.id, position: byId.get(p.id)!.position, x: p.x, y: p.y, w: p.w, h: p.h }))
})

const gsTotalRows = computed(() =>
  Math.max(gsRowsLayout.value, 1, ...gsItems.value.map((item) => item.y + item.h))
)

/** Libre y celdas comparten render/motor GridStack; difieren en filas
 *  (celdas: declaradas fijas vía gsMaxRow) y validación (daemon). */
const isGsMode = computed(() => {
  const m = props.layoutMode ?? 'classic'
  return m === 'gridstack' || m === 'cells'
})
const isCellsMode = computed(() => (props.layoutMode ?? 'classic') === 'cells')

/** Aviso "modo libre": solo si hay un Stream Deck detectado. Criterio OR:
 *  - algún dispositivo lógico con kind === 'deck' (HW con fila lógica), O
 *  - `hwConnected` (HW conectado según GET /devices/streamdeck/status,
 *    aunque su fila lógica aún no exista). Sin deck no se muestra. */
const hasDeckDetected = computed(
  () => (props.devices ?? []).some((d) => d?.kind === 'deck') || !!props.hwConnected
)
const showFreeNote = computed(
  () => isGsMode.value && props.mode === 'edit' && hasDeckDetected.value
)

/** Página libre bloqueada por hardware ("add screen" en un keypad): el
 *  layout lo manda el diseño de sus ajustes, sin drag ni resize (solo
 *  asignar acciones). `lockedByDevice` vive en `page.data`. */
const lockedDeviceId = computed(() =>
  pageLockedBy((props.currentPage as any)?.data)
)
const isLayoutLocked = computed(() => isGsMode.value && !!lockedDeviceId.value)
const lockedDeviceName = computed(() => {
  const d = deviceList.value.find((x) => x.id === lockedDeviceId.value)
  return d ? displayName(d) : (lockedDeviceId.value ?? '')
})
/** Aviso visible en el propio panel (también en modo uso). */
const showLockedNote = computed(() => !props.kiosk && isLayoutLocked.value)

// ---- Dispositivos y pantallas por perfil ----
const devOpen = ref(false)
const deviceList = computed(() => props.devices ?? [])
/** Teclados vivos del helper (GET /input/keyboards): solo para mostrar el
 *  nombre real en keypads adoptados con fallback (`Teclado HID (vid:pid)`).
 *  Reutiliza `liveNameForKeypad`, igual que Ajustes > Hardware. */
const liveKeyboards = ref<InputKeyboard[]>([])
const loadLiveKeyboards = async (): Promise<void> => {
  try {
    if (!props.apiBase) return
    const res = await fetch(`${props.apiBase}/input/keyboards`, {
      headers: { 'Content-Type': 'application/json' },
    })
    if (!res.ok) return
    const body = await res.json().catch(() => null)
    const list = Array.isArray(body?.keyboards) ? body.keyboards : []
    liveKeyboards.value = list as InputKeyboard[]
  } catch { /* sin helper: se muestra el nombre guardado */ }
}
const onLiveKeyboards = (): void => {
  void loadLiveKeyboards()
}
watch(() => props.apiBase, () => {
  void loadLiveKeyboards()
})
/** Nº de interfaces HID del grupo físico (para el subtítulo). Mismo criterio
 *  que `linkedKeypadIdFor` de Ajustes > Hardware: serie, VID:PID y —para
 *  filas vinculadas solo por path— base del `hw_path` (sin `#handle:`). */
const ifaceCountOf = (d: LogicalDevice): number => {
  if (d.kind !== 'keypad' || !liveKeyboards.value.length) return 0
  const hw = d as LogicalDevice & { hw_vid?: unknown; hw_pid?: unknown; hw_serial?: unknown; hw_path?: unknown }
  for (const g of groupKeyboards(liveKeyboards.value)) {
    const hit = g.members.some((kb) => {
      if (kb.serial && hw.hw_serial && String(hw.hw_serial) === String(kb.serial)) return true
      if (kb.vid != null && kb.pid != null && hw.hw_vid != null && hw.hw_pid != null) {
        return String(hw.hw_vid).toLowerCase() === String(kb.vid).toLowerCase()
          && String(hw.hw_pid).toLowerCase() === String(kb.pid).toLowerCase()
      }
      const hwBase = baseHwPath(hw.hw_path)
      if (hwBase && baseHwPath((kb as { path?: unknown }).path) === hwBase) return true
      return false
    })
    if (hit) return g.members.length
  }
  return 0
}
/** Nombre a mostrar: keypads con fallback usan el producto vivo. */
const displayName = (d: LogicalDevice): string =>
  d.kind === 'keypad' ? liveNameForKeypad(d as any, liveKeyboards.value) : d.name
/** Keypads con enlace HW (mismo criterio que Ajustes > Hardware: una fila
 *  huérfana tras unlink no cuenta como vinculada). */
const boundKeypads = computed(() =>
  deviceList.value.filter((d) => d.kind === 'keypad' && hasHwBinding(d as any))
)
/** ¿Alguna interfaz del grupo ya está enlazada? Serie → VID:PID → base del
 *  path. Idéntico a `linkedKeypadIdFor` de KeypadsPane. */
const linkedKeypadIdForGroups = (members: InputKeyboard[]): string | null => {
  for (const kb of members) {
    const found = boundKeypads.value.find((d) => {
      const hw = d as LogicalDevice & { hw_serial?: unknown; hw_vid?: unknown; hw_pid?: unknown; hw_path?: unknown }
      if (kb.serial && hw.hw_serial && String(hw.hw_serial) === String(kb.serial)) return true
      if (kb.vid != null && kb.pid != null && hw.hw_vid != null && hw.hw_pid != null) {
        return String(hw.hw_vid).toLowerCase() === String(kb.vid).toLowerCase()
          && String(hw.hw_pid).toLowerCase() === String(kb.pid).toLowerCase()
      }
      const kbBase = baseHwPath((kb as { path?: unknown }).path)
      const hwBase = baseHwPath(hw.hw_path)
      if (kbBase && hwBase && kbBase === hwBase) return true
      return false
    })
    if (found) return found.id
  }
  return null
}
/** Grupos físicos detectados sin keypad vinculado ("Not linked" en
 *  Ajustes > Hardware). Sin helper o sin libres → vacío (sin sección). */
const externalGroups = computed(() => {
  if (!liveKeyboards.value.length) return []
  try {
    return groupKeyboards(liveKeyboards.value).filter((g) => !linkedKeypadIdForGroups(g.members))
  } catch { return [] }
})
/** El desplegable solo gestiona pantallas: únicamente lo que está en línea.
 *  Los desconectados (otro origen, invitados idos, hardware apagado) se
 *  gestionan en Acceso remoto y no ensucian la asignación. */
const visibleDevices = computed(() => deviceList.value.filter((d) => !!d.online))
const previewDevice = computed(() =>
  props.previewDeviceId ? (deviceList.value.find((d) => d.id === props.previewDeviceId) ?? null) : null
)
const showNoScreen = computed(() =>
  props.mode === 'use' && !!previewDevice.value && !props.assignments?.[previewDevice.value.id]
)
const unassignedCount = computed(() =>
  visibleDevices.value.filter((d) => !props.assignments?.[d.id]).length
)
const pageViewOf = (p: PageData): CompatView => ({
  id: p.id,
  name: p.name,
  is_folder: p.is_folder,
  parent_id: (p as any).parent_id ?? null,
  grid_cols: (p as any).grid_cols ?? null,
  grid_rows: (p as any).grid_rows ?? null,
  data: (p as any).data,
})
const compatOf = (p: PageData, d: LogicalDevice) =>
  checkPageCompatibility(pageViewOf(p), d, props.profileData)
const pageLayoutOf = (p: PageData) => parseLayoutMode((p as any).data)
const layoutsOfPage = (p: PageData) => pageLayoutsOf((p as any).data)
/** Clave `WxH` del viewport actual (para "esta pantalla" en el menú). */
const screenLayoutKey = computed(() => screenSizeKey(viewportSize.value.w, viewportSize.value.h))
/** Claves con botón propio en el menú (phone/esta pantalla): el resto son "denominadas". */
const namedLayoutKeysOf = (p: PageData): string[] =>
  Object.keys(layoutsOfPage(p)).filter((k) => k !== 'phone' && k !== screenLayoutKey.value)
const existingLayoutKeysOf = (p: PageData): string[] => Object.keys(layoutsOfPage(p))
const pageDevices = (p: PageData) =>
  deviceList.value.filter((d) => props.assignments?.[d.id] === p.id)
const deviceIcon = (kind: string) =>
  kind === 'deck' ? Monitor : kind === 'keypad' ? Keyboard : kind === 'tablet' ? Tablet : Smartphone
const deckSizeOf = (d: LogicalDevice) => {
  const s = resolveDeckSize(d)
  return s ? `${s.cols}×${s.rows}` : ''
}
const deviceSub = (d: LogicalDevice) => {
  const base = d.kind === 'deck' || d.kind === 'keypad'
    ? t('bd.deviceDeckView', { size: deckSizeOf(d) })
    : t('bd.deviceAnyView')
  const ifaces = ifaceCountOf(d)
  const extra = ifaces > 1 ? ` · ${t('keypad.ifacesN', { n: ifaces })}` : ''
  return `${base}${extra} · ${d.online ? t('bd.deviceOnline') : t('bd.deviceOffline')}`
}
/** Motivo legible de incompatibilidad (o null si es compatible). */
const reasonText = (p: PageData, d: LogicalDevice): string | null => {
  const c = compatOf(p, d)
  if (c.ok) return null
  if (c.why === 'free-mode') return t('bd.deviceCompatFree')
  if (c.why === 'cells-mode') return t('bd.deviceCompatCells')
  const size = resolvePageSize(pageViewOf(p), props.profileData)
  const want = resolveDeckSize(d)
  return t('bd.deviceCompatSize', {
    size: `${size.cols}×${size.rows}`,
    want: want ? `${want.cols}×${want.rows}` : '',
  })
}
const pageViewLabel = (p: PageData): string => {
  if (pageLayoutOf(p) === 'gridstack') return t('bd.layoutGridstack')
  if (pageLayoutOf(p) === 'cells') return t('bd.layoutCells')
  const size = resolvePageSize(pageViewOf(p), props.profileData)
  return `${size.cols}×${size.rows}`
}
const pageOptionLabel = (p: PageData, d: LogicalDevice): string => {
  const base = `${p.name} · ${pageViewLabel(p)}`
  const reason = reasonText(p, d)
  return reason ? `${base} (${reason})` : base
}
/** En modo uso, el dispositivo simulado no puede abrir páginas incompatibles. */
const pageBlocked = (p: PageData): boolean => {
  if (props.mode !== 'use' || !previewDevice.value) return false
  return !compatOf(p, previewDevice.value).ok
}

/** Páginas para la barra de navegación (B3): mismas bloqueadas que la tira. */
const railPages = computed(() =>
  props.currentPages.map((p) => ({ id: p.id, name: p.name, disabled: pageBlocked(p) })),
)
const railProfiles = computed(() => props.profiles ?? [])

/**
 * Swipe entre páginas (B6): SOLO en uso/kiosco, eje según la nav resuelta,
 * umbral/dominancia de `pageDeltaForSwipe` (60px, 1.5×). No roba el gesto si
 * empezó sobre un slider/control, un contenedor con scroll propio o un
 * `[data-noswipe]` (isSwipeBlockedTarget). El click que cierra el gesto se
 * suprime en captura para no ejecutar la tecla bajo el dedo.
 */
const swipeStart = ref<{ x: number; y: number } | null>(null)
const swipeSuppressClick = ref(false)
const swipeEnabled = computed(() => props.mode === 'use' || props.kiosk)

function onSwipeDown(e: PointerEvent) {
  if (!swipeEnabled.value || e.pointerType === 'mouse' && e.button !== 0) return
  if (isSwipeBlockedTarget(e.target as Element | null, bdResolvedNav.value.swipe)) return
  swipeStart.value = { x: e.clientX, y: e.clientY }
}

function onSwipeUp(e: PointerEvent) {
  const start = swipeStart.value
  swipeStart.value = null
  if (!start || !swipeEnabled.value) return
  const delta = pageDeltaForSwipe(e.clientX - start.x, e.clientY - start.y, bdResolvedNav.value.swipe)
  if (!delta) return
  const idx = props.currentPages.findIndex((p) => p.id === props.currentPage?.id)
  const next = props.currentPages[idx + delta]
  if (!next || pageBlocked(next)) return
  swipeSuppressClick.value = true
  emit('page-select', next.id)
}

function onSwipeClickCapture(e: MouseEvent) {
  if (!swipeSuppressClick.value) return
  swipeSuppressClick.value = false
  e.preventDefault()
  e.stopPropagation()
}
const pageTitle = (p: PageData): string | undefined => {
  const parts: string[] = []
  const devs = pageDevices(p)
  if (devs.length) parts.push(t('bd.shownOn', { devices: devs.map((d) => displayName(d)).join(', ') }))
  if (props.mode === 'use' && previewDevice.value) {
    const reason = reasonText(p, previewDevice.value)
    if (reason) parts.push(reason)
  }
  return parts.length ? parts.join(' — ') : undefined
}
/** Botón "+" por fila: solo keypad/deck online (el popover ya solo lista
 *  online). En modo uso no se muestra (el padre filtra por mode). */
const canAddPage = (d: LogicalDevice): boolean =>
  (d.kind === 'keypad' || d.kind === 'deck') && !!d.online
const noCompatibleTitle = (d: LogicalDevice): string | undefined => {
  if (d.kind !== 'deck' && d.kind !== 'keypad') return undefined
  const anyOk = props.currentPages.some((p) => compatOf(p, d).ok)
  return anyOk ? undefined : t('bd.deviceNoCompatible', { size: deckSizeOf(d) })
}

/** Igual que el ejemplo: unidad = tecla + 12px; margen 6px por lado deja
 *  el contenido de cada celda cuadrado y del mismo tamaño que la tecla fija.
 *  En kiosco + libre la unidad la impone el fit (kioskFit): celdas cuadradas
 *  que encajan en el viewport; GridStack recibe ese valor vía cellHeight. */
const GS_GUTTER = 12
const GS_MARGIN = 6
const gsCellSize = computed(() => {
  if (props.kiosk && isGsMode.value && kioskFit.value != null) {
    return Math.max(12, Math.floor(kioskFit.value))
  }
  return Math.max(1, Math.round(props.keySize)) + GS_GUTTER
})
let gsChangeTimer: ReturnType<typeof setTimeout> | null = null
/** Nodos pendientes de persistir (por id): solo gestos del usuario. */
const pendingGs = new Map<string, { id: string; x: number; y: number; w: number; h: number }>()

const destroyGs = () => {
  if (gsChangeTimer) {
    clearTimeout(gsChangeTimer)
    gsChangeTimer = null
  }
  pendingGs.clear()
  clearHoldTimer()
  fx.cancel()
  destroyFxNodes()
  try { gs?.destroy(false) } catch { /* noop */ }
  gs = null
  gsReady.value = false
  gsFailed.value = false
}

const emitGsLayout = (items: any[]) => {
  if (!Array.isArray(items)) return
  emit(
    'layout-change',
    items.map((it: any) => ({
      id: String(it.id ?? it.el?.getAttribute?.('gs-id') ?? ''),
      x: Number(it.x ?? 0),
      y: Number(it.y ?? 0),
      w: Number(it.w ?? 1),
      h: Number(it.h ?? 1),
    }))
  )
}

const initGs = async (retries = 2) => {
  if (!gsContainer.value || !isGsMode.value) return
  destroyGs()
  try {
    const { GridStack } = await import('gridstack')
    if (!gsContainer.value || !isGsMode.value) return
    const instance = GridStack.init(
      {
        column: gsCols.value,
        cellHeight: gsCellSize.value,
        margin: GS_MARGIN,
        // float:true = posicionamiento libre: los widgets se quedan donde se
        // sueltan aunque queden huecos (p. ej. uno en cada esquina). Con
        // float:false GridStack aplica "gravedad" y los junta.
        float: true,
        disableOneColumnMode: true,
        minRow: Math.max(1, gsRowsLayout.value),
        // El arrastre no extiende la placa más allá del contenido existente:
        // sin maxRow, soltar abajo crecía las filas con el stepper sin tocar.
        // (column ya acota el ancho; las columnas heredadas fuera de rango
        // las reubica el propio GridStack al adoptar.)
        maxRow: gsMaxRow.value,
        staticGrid: props.mode !== 'edit' || isLayoutLocked.value,
        resizable: { handles: 'se' },
        // El agarre es la propia tecla (.bd-key): GridStack omite el mousedown
        // en <button>, salvo cuando el botón ES el handle (el handle forma
        // parte de dragEls, ver DDDraggable #2703). Así todo el botón arrastra
        // en edición y el clic sin mover sigue seleccionando/ejecutando.
        draggable: { handle: '.bd-key' },
      } as any,
      gsContainer.value
    )
    if (!instance) throw new Error('GridStack no pudo inicializar la cuadrícula')
    gs = instance
    // Algunas versiones no adoptan los hijos que Vue ya había renderizado.
    // Registrarlos explícitamente evita que el modo Libre quede visualmente vacío
    // o con widgets a ancho completo ("botón enorme").
    // OJO: no llamar a gs.compact(): compacta con gravedad y junta los
    // widgets aunque el usuario los haya separado.
    if (typeof gs.makeWidget === 'function') {
      for (const item of gsContainer.value.querySelectorAll<HTMLElement>(':scope > .grid-stack-item')) {
        if (!(item as any).gridstackNode) gs.makeWidget(item)
      }
    }
    gsReady.value = true
    // Persistir SOLO al terminar un gesto del usuario (dragstop/resizestop).
    // El evento 'change' también lo emite GridStack al adoptar/montar los
    // widgets que Vue ya renderizó (init, makeWidget, column(),
    // updateOptions...) y al resolver colisiones heredadas: persistirlo
    // reescribía la geometría guardada en cada visita a la página (widgets
    // históricos fuera de rango teletransportados por el clamp, solapes
    // "resueltos" por GridStack, nodos fantasma duplicados con sufijo `_1`
    // cuyos PUTs devolvían 500 "Botón no encontrado").
    const queueGsNode = (el: any) => {
      try {
        const node = (el as any)?.gridstackNode
          ?? (typeof gs.getNode === 'function' ? gs.getNode(el) : null)
          ?? null
        const id = node?.id
          ?? (el as HTMLElement)?.getAttribute?.('gs-id')
          ?? (el as HTMLElement)?.getAttribute?.('data-gs-id')
        if (!id) return
        pendingGs.set(String(id), {
          id: String(id),
          x: Number(node?.x ?? (el as HTMLElement)?.getAttribute?.('gs-x') ?? 0),
          y: Number(node?.y ?? (el as HTMLElement)?.getAttribute?.('gs-y') ?? 0),
          w: Number(node?.w ?? (el as HTMLElement)?.getAttribute?.('gs-w') ?? 1),
          h: Number(node?.h ?? (el as HTMLElement)?.getAttribute?.('gs-h') ?? 1),
        })
      } catch { /* noop */ }
    }
    const scheduleGsEmit = () => {
      if (gsChangeTimer) clearTimeout(gsChangeTimer)
      gsChangeTimer = setTimeout(() => {
        gsChangeTimer = null
        if (pendingGs.size === 0) return
        emitGsLayout([...pendingGs.values()])
        pendingGs.clear()
      }, 250)
    }
    gs.on('dragstop', (_e: any, el: any) => {
      queueGsNode(el)
      scheduleGsEmit()
    })
    gs.on('resizestop', (_e: any, el: any) => {
      queueGsNode(el)
      scheduleGsEmit()
    })
  } catch (e) {
    console.error('[gridstack] init failed:', e)
    gs = null
    gsReady.value = false
    if (retries > 0) setTimeout(() => void initGs(retries - 1), 300)
    else gsFailed.value = true
  }
}

/** Adoptar en GridStack los widgets que Vue acaba de renderizar
 *  (p. ej. tecla recién creada 1×1) sin destruir la instancia.
 *  Sin compact(): debe respetar la posición libre del usuario. */
const adoptGsWidgets = () => {
  if (!gs || !gsContainer.value || !isGsMode.value) return
  try {
    if (typeof gs.makeWidget === 'function') {
      for (const item of gsContainer.value.querySelectorAll<HTMLElement>(':scope > .grid-stack-item')) {
        if (!(item as any).gridstackNode) gs.makeWidget(item)
      }
    }
    refreshGsHandles()
  } catch { /* noop */ }
}

/** Re-atar los handles de arrastre tras un patch de Vue.
 *  GridStack resuelve `draggable.handle` ('.bd-key') UNA vez al crear cada
 *  draggable; cuando Vue sustituye ese nodo (p. ej. al soltar la acción HA
 *  "entidad" la tecla pasa de <button> a <div class="vol-key"> de superficie
 *  de control, o al revés al vaciarla) el listener `mousedown` queda atado al
 *  nodo destruido y el widget deja de moverse hasta recargar la página.
 *  `refreshDragHandles` es la API pública de GridStack para contenido
 *  renderizado por frameworks (mismo caso que portales de React). */
const refreshGsHandles = () => {
  if (!gs || !gsContainer.value || !isGsMode.value) return
  try {
    if (typeof gs.refreshDragHandles !== 'function') return
    for (const item of gsContainer.value.querySelectorAll<HTMLElement>(':scope > .grid-stack-item')) {
      if ((item as any).gridstackNode) gs.refreshDragHandles(item)
    }
  } catch { /* noop */ }
}

watch([() => props.layoutMode, () => props.mode], () => {
  if (!isGsMode.value) {
    destroyGs()
    // La instancia de Swapy quedó atada al DOM clásico anterior (o a nada
    // tras pasar por Libre): hay que re-vincularla a la placa recién montada
    // o el drag & drop clásico queda muerto tras volver de Libre.
    try { swapy.value?.destroy() } catch { /* noop */ }
    swapy.value = null
    if (props.mode === 'edit') void nextTick().then(() => initializeSwapy())
    return
  }
  // Al entrar en Libre el DOM clásico se desmonta: soltar Swapy para no
  // dejar una instancia atada a nodos muertos.
  try { swapy.value?.destroy() } catch { /* noop */ }
  swapy.value = null
  if (gs) {
    try { gs.setStatic(props.mode !== 'edit' || isLayoutLocked.value) } catch { /* noop */ }
    return
  }
  void nextTick().then(initGs)
})
/** Al bloquear/desbloquear la página, GridStack congela o libera el
 *  drag/resize sin re-crearse (el clic sigue seleccionando la tecla). */
watch(isLayoutLocked, (locked) => {
  if (!isGsMode.value || !gs) return
  try { gs.setStatic(props.mode !== 'edit' || locked) } catch { /* noop */ }
})
watch(gsCols, (cols) => {
  if (!isGsMode.value) return
  if (gs && typeof gs.column === 'function') {
    try {
      gs.column(Math.max(1, cols))
      void nextTick().then(adoptGsWidgets)
      return
    } catch { /* noop */ }
  }
  void nextTick().then(initGs)
})
watch(gsRowsLayout, () => {
  if (!isGsMode.value || !gs) return
  try {
    if (typeof gs.updateOptions === 'function') gs.updateOptions({ minRow: Math.max(1, gsRowsLayout.value), maxRow: gsMaxRow.value } as any)
  } catch { /* noop */ }
})
watch(() => props.keySize, () => {
  if (!isGsMode.value || !gs) return
  // En kiosco + libre la unidad la manda kioskFit (ver watcher junto a
  // startKioskFit); aquí solo el caso escritorio para no pisarla.
  if (props.kiosk && kioskFit.value != null) return
  try {
    if (typeof gs.cellHeight === 'function') gs.cellHeight(gsCellSize.value)
    else void nextTick().then(initGs)
  } catch { /* noop */ }
})
// Los items los renderiza Vue; GridStack solo adopta nodos nuevos.
// No re-crear la instancia aquí: eso era lo que dejaba el primer widget
// a ancho completo y tapaba los "+" de abajo.
watch(gsItems, () => {
  if (!isGsMode.value || !gs) return
  // El tope de arrastre sigue al contenido (ver gsMaxRow): sin esto, tras
  // mover un widget el límite vivo quedaba obsoleto.
  try {
    if (typeof gs.updateOptions === 'function') gs.updateOptions({ maxRow: gsMaxRow.value } as any)
  } catch { /* noop */ }
  void nextTick().then(adoptGsWidgets)
})
// Swapy mueve nodos DOM imperativamente y el patch de Vue sobre esos nodos
// movidos restaura el orden viejo (probado: ni con :key por item se evita).
// Por eso al terminar un drag se destruye Swapy, se remonta el plate desde
// el estado optimista (Vue reconstruye el DOM correcto) y se crea una
// instancia nueva sobre el DOM ya reconciliado.
const domVersion = ref(0)
const renamingPageId = ref<string | null>(null)
const menuPageId = ref<string | null>(null)

const openRename = (pageId: string) => {
  menuPageId.value = null
  renamingPageId.value = pageId
}

// Cerrar el menú de página y el popover de dispositivos al pulsar fuera o con Escape
const onDocClick = (e: MouseEvent) => {
  if (!(e.target as HTMLElement).closest?.('.bd-page')) menuPageId.value = null
  if (!(e.target as HTMLElement).closest?.('.bd-dvwrap')) devOpen.value = false
}

const caption = computed(() => {
  if (isGsMode.value) {
    return t('bd.captionFree', {
      profile: props.profileName,
      n: gsItems.value.length,
    })
  }
  return t('bd.caption', {
    profile: props.profileName,
    r: props.gridRows,
    c: props.gridCols,
    used: props.currentPages.length ? countUsed.value : 0,
    total: props.gridCols * props.gridRows
  })
})

const countUsed = computed(() => {
  let n = 0
  for (let i = 0; i < props.gridCols * props.gridRows; i++) {
    if (props.getButton(i)) n++
  }
  return n
})

const getLucideIcon = (iconName: string) => dynamicIcon(iconName)

/** ¿Cabe el contenido actual en cols×rows? (clásico: por position; libre:
 *  por geometría x/y/w/h, derivando de position si falta, como el render). */
const contentFits = (cols: number, rows: number): boolean => {
  const positions: number[] = []
  if ((props.layoutMode ?? 'classic') === 'classic') {
    const total = Math.max(0, props.gridCols * props.gridRows)
    for (let i = 0; i < total; i++) {
      if (props.getButton(i)) positions.push(i)
    }
  }
  return gridResizeFits(
    (props.layoutMode ?? 'classic') as 'classic' | 'gridstack' | 'cells',
    positions,
    (props.allButtons ?? []) as any[],
    cols,
    rows,
  )
}

/** Reducir filas/columnas no puede dejar teclas fuera del grid: en libre el
 *  stepper antes no hacía nada visible (GridStack manda sobre los botones)
 *  y la config quedaba inconsistente con la placa. */
/** Límites de los steppers de tamaño: en celdas mandan los del daemon
 *  (1..24 cols / 1..64 filas, su rejilla declarada); en el resto, los
 *  límites históricos de deck (3..8 / 2..6). */
const stepperLimits = computed(() => isCellsMode.value
  ? { colsMin: 1, colsMax: 24, rowsMin: 1, rowsMax: 64 }
  : { colsMin: GRID_COLS_MIN, colsMax: GRID_COLS_MAX, rowsMin: GRID_ROWS_MIN, rowsMax: GRID_ROWS_MAX })
const canDecRow = computed(() => props.gridRows > stepperLimits.value.rowsMin && contentFits(props.gridCols, props.gridRows - 1))
const canDecCol = computed(() => props.gridCols > stepperLimits.value.colsMin && contentFits(props.gridCols - 1, props.gridRows))
/** Motivo del bloqueo (para el tooltip): mínimo alcanzado vs contenido. */
const decRowBlocked = computed(() => props.gridRows > stepperLimits.value.rowsMin && !canDecRow.value)
const decColBlocked = computed(() => props.gridCols > stepperLimits.value.colsMin && !canDecCol.value)

/** Tope de filas para GridStack: arrastrar no puede extender la placa más
 *  allá de lo configurado… salvo el desbordamiento ya existente (no se
 *  recoloca nada a la fuerza; el usuario lo recoge creciendo el grid o
 *  subiendo widgets, y ya no puede encoger debajo del contenido). */
const gsMaxRow = computed(() => {
  // Celdas (sin estar editando un layout): filas DECLARADAS fijas — el motor
  // no deja arrastrar/crear más allá y los huecos quedan vacíos sin
  // compactar (float:true ya lo garantiza). Editando un layout manda su
  // declaración; en libre/clásico, el fondo real como hasta ahora.
  if (editingLayoutDef.value) {
    let bottom = Math.max(1, editingLayoutDef.value.rows)
    for (const item of gsItems.value) bottom = Math.max(bottom, item.y + item.h)
    return bottom
  }
  if (isCellsMode.value) return Math.max(1, props.gridRows)
  let bottom = Math.max(1, props.gridRows)
  for (const item of gsItems.value) bottom = Math.max(bottom, item.y + item.h)
  return bottom
})

// ---- Kiosco: encajar el grid a lo ancho Y a lo alto sin deformar ----
// La tecla es cuadrada (aspect-ratio 1/1 en CSS): el tamaño que encaja es
//   S = min((anchoDisp - gaps - pads) / cols, (altoDisp - gaps - pads) / rows)
// Se mide contra el viewport (visualViewport en móvil: la barra URL cambia
// el alto) menos los paddings reales del floor/plate, más la altura de los
// hermanos del plate (caption, breadcrumb). El plate se centra con width:auto,
// así que si el alto manda, el grid no llega al borde ancho (letterbox).
const floorRef = ref<HTMLElement | null>(null)
const kioskFit = ref<number | null>(null)

const plateStyle = computed<Record<string, string | number>>(() => {
  const base: Record<string, string | number> = { '--bd-c': props.gridCols }
  if (props.kiosk && kioskFit.value != null && !isGsMode.value) {
    const s = Math.max(1, Math.floor(kioskFit.value))
    base['grid-template-columns'] = `repeat(${Math.max(1, props.gridCols)}, ${s}px)`
    base['width'] = 'auto'
    base['max-width'] = '100%'
  }
  return base
})

let kioskRO: ResizeObserver | null = null

function updateKioskFit() {
  if (!props.kiosk) {
    if (kioskFit.value !== null) kioskFit.value = null
    return
  }
  if (isGsMode.value) {
    updateKioskGsFit()
    return
  }
  const plate = container.value
  if (!plate || typeof window === 'undefined') return
  const floor = floorRef.value ?? (plate.closest?.('.bd-floor') as HTMLElement | null)
  if (!floor) return
  const vv = window.visualViewport
  const vpW = Math.max(1, vv?.width ?? document.documentElement.clientWidth ?? window.innerWidth)
  const vpH = Math.max(1, vv?.height ?? window.innerHeight)
  const fcs = getComputedStyle(floor)
  const fPadX = (parseFloat(fcs.paddingLeft) || 0) + (parseFloat(fcs.paddingRight) || 0)
  const fPadY = (parseFloat(fcs.paddingTop) || 0) + (parseFloat(fcs.paddingBottom) || 0)
  const pcs = getComputedStyle(plate)
  const padL = parseFloat(pcs.paddingLeft) || 0
  const padR = parseFloat(pcs.paddingRight) || 0
  const padT = parseFloat(pcs.paddingTop) || 0
  const padB = parseFloat(pcs.paddingBottom) || 0
  const colGap = parseFloat(pcs.columnGap || (pcs as any).gap) || 0
  const rowGap = parseFloat(pcs.rowGap || (pcs as any).gap) || 0
  const cols = Math.max(1, props.gridCols)
  const rows = Math.max(1, props.gridRows)
  // Hermanos del plate dentro del stack (caption, breadcrumb…): restan alto.
  let extraH = 0
  const stack = plate.parentElement
  if (stack) {
    const scs = getComputedStyle(stack)
    const stackGap = parseFloat(scs.rowGap || scs.columnGap || (scs as any).gap) || 0
    let n = 0
    for (const child of Array.from(stack.children)) {
      if (child === plate) continue
      const h = (child as HTMLElement).getBoundingClientRect?.().height ?? 0
      if (h > 0) {
        extraH += h
        n++
      }
    }
    if (n > 0) extraH += stackGap * n
  }
  const availW = vpW - fPadX - padL - padR
  const availH = vpH - fPadY - padT - padB - extraH
  const sW = (availW - colGap * (cols - 1)) / cols
  const sH = (availH - rowGap * (rows - 1)) / rows
  let s = Math.floor(Math.min(sW, sH))
  if (!Number.isFinite(s)) return
  // Cota inferior de seguridad: con los máximos (8×6) nunca se baja de ~25px
  // en un móvil pequeño; evita teclas de 0px si algo se mide a 0 en un tick.
  s = Math.max(12, s)
  if (kioskFit.value !== s) kioskFit.value = s
}

/** Kiosco + página libre (GridStack): la unidad --bd-gs-unit debe encajar en
 *  el viewport a lo ancho Y a lo alto para que las celdas sigan cuadradas.
 *  unit = min((availW - wrapPadX) / cols, (availH - wrapPadY - extraH) / total)
 *  con total = gsMaxRow (filas configuradas o fondo real de widgets, lo que
 *  ya limita el arrastre). extraH incluye los hermanos del viewport en el
 *  stack más la kiosk-bar fija (overlay que no reserva espacio). */
function updateKioskGsFit() {
  if (typeof window === 'undefined') return
  const floor = floorRef.value
  if (!floor) return
  const vv = window.visualViewport
  const vpW = Math.max(1, vv?.width ?? document.documentElement.clientWidth ?? window.innerWidth)
  const vpH = Math.max(1, vv?.height ?? window.innerHeight)
  const fcs = getComputedStyle(floor)
  const fPadX = (parseFloat(fcs.paddingLeft) || 0) + (parseFloat(fcs.paddingRight) || 0)
  const fPadY = (parseFloat(fcs.paddingTop) || 0) + (parseFloat(fcs.paddingBottom) || 0)
  // Paddings reales del wrap libre; fallback 48 (24+24 de escritorio).
  let padX = 48
  let padY = 48
  try {
    const wrapEl = (gsContainer.value?.closest?.('.bd-gs-wrap') as HTMLElement | null)
      ?? floor.querySelector?.('.bd-gs-wrap') as HTMLElement | null
    if (wrapEl) {
      const wcs = getComputedStyle(wrapEl)
      padX = (parseFloat(wcs.paddingLeft) || 0) + (parseFloat(wcs.paddingRight) || 0) || 48
      padY = (parseFloat(wcs.paddingTop) || 0) + (parseFloat(wcs.paddingBottom) || 0) || 48
    }
  } catch { /* fallback 48 */ }
  // Hermanos del viewport dentro del stack (breadcrumb, free-note…).
  let extraH = 0
  try {
    const viewport = (gsContainer.value?.closest?.('.bd-gs-viewport') as HTMLElement | null)
      ?? floor.querySelector?.('.bd-gs-viewport') as HTMLElement | null
    const stack = viewport?.parentElement ?? floor.querySelector?.('.bd-stack') as HTMLElement | null
    if (stack) {
      const scs = getComputedStyle(stack)
      const stackGap = parseFloat(scs.rowGap || scs.columnGap || (scs as any).gap) || 0
      let n = 0
      for (const child of Array.from(stack.children)) {
        if (child === viewport) continue
        const h = (child as HTMLElement).getBoundingClientRect?.().height ?? 0
        if (h > 0) {
          extraH += h
          n++
        }
      }
      if (n > 0) extraH += stackGap * n
    }
    // Las kiosk-bar son overlay (fixed en desktop, absolute en móvil):
    // el floor ya reserva aire por CSS, pero el fit debe restarlas del
    // alto disponible o la última fila queda detrás y parece "cortada".
    // Hay dos (navegación arriba + estado abajo): se suman las visibles.
    const bars = document.querySelectorAll?.('.kiosk-bar:not(.is-collapsed)') ?? []
    if (bars.length) {
      let barsH = 0
      bars.forEach?.((b) => {
        barsH += (b as HTMLElement).getBoundingClientRect?.().height ?? 0
      })
      if (barsH > 0) extraH += barsH + 24 * bars.length
      else extraH += 76 * bars.length
    }
  } catch { /* sin extra medible */ }
  const cols = gsCols.value
  const total = Math.max(1, gsMaxRow.value, gsRowsLayout.value)
  const availW = vpW - fPadX - padX
  const availH = vpH - fPadY - padY - extraH
  let u = Math.floor(Math.min(availW / cols, availH / total))
  if (!Number.isFinite(u)) return
  u = Math.max(12, u)
  if (kioskFit.value !== u) kioskFit.value = u
}

function startKioskFit() {
  stopKioskFit()
  void nextTick().then(() => {
    updateKioskFit()
    // El wrap/contenedor libre se montan en el patch siguiente al cambio de
    // layoutMode: observarlos aquí o el RO nunca los vería en kiosco+libre.
    try {
      if (kioskRO) {
        if (gsContainer.value) kioskRO.observe(gsContainer.value)
        const wrapEl = gsContainer.value?.closest?.('.bd-gs-wrap') as HTMLElement | null
        if (wrapEl) kioskRO.observe(wrapEl)
      }
    } catch { /* noop */ }
  })
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return
  try {
    kioskRO = new ResizeObserver(() => updateKioskFit())
    if (floorRef.value) kioskRO.observe(floorRef.value)
    if (container.value) kioskRO.observe(container.value)
    if (gsContainer.value) kioskRO.observe(gsContainer.value)
    const wrapEl = gsContainer.value?.closest?.('.bd-gs-wrap') as HTMLElement | null
    if (wrapEl) kioskRO.observe(wrapEl)
  } catch { /* sin ResizeObserver: tiran los listeners de ventana */ }
  window.addEventListener('resize', updateKioskFit)
  window.addEventListener('orientationchange', updateKioskFit)
  try {
    window.visualViewport?.addEventListener('resize', updateKioskFit)
  } catch { /* Safari antiguo */ }
}

function stopKioskFit() {
  try {
    kioskRO?.disconnect()
  } catch { /* noop */ }
  kioskRO = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', updateKioskFit)
    window.removeEventListener('orientationchange', updateKioskFit)
    try {
      window.visualViewport?.removeEventListener('resize', updateKioskFit)
    } catch { /* noop */ }
  }
}

watch(
  [() => props.kiosk, () => props.gridCols, () => props.gridRows, () => props.layoutMode, () => props.mode, () => props.navTrail?.length, () => props.profileName],
  ([isKiosk]) => {
    if (isKiosk) startKioskFit()
    else {
      stopKioskFit()
      kioskFit.value = null
    }
  }
)

// Kiosco + libre: cuando el fit recalcula la unidad, propagarla a la
// instancia viva de GridStack sin re-crearla (re-crear dejaba el primer
// widget a ancho completo). Misma llamada que el watcher de keySize.
// (Aquí abajo porque kioskFit/gsMaxRow se declaran justo encima.)
watch(kioskFit, (unit) => {
  if (!props.kiosk || !isGsMode.value || !gs || unit == null) return
  try {
    if (typeof gs.cellHeight === 'function') gs.cellHeight(unit)
    else void nextTick().then(initGs)
  } catch { /* noop */ }
})
// El fondo real (gsMaxRow) cambia con los widgets: el fit de kiosco debe
// reencajar la unidad o una tecla 2×2 nueva quedaría cortada.
watch(gsMaxRow, () => {
  if (props.kiosk && isGsMode.value) updateKioskFit()
})

/**
 * Resolver la apariencia es relativamente caro (entorno + expresiones + texto).
 * El template consulta varias propiedades por tecla; cachear por posición evita
 * reevaluar las mismas reglas repetidamente en un único render. La computed
 * conserva la reactividad de displayData/getButtonData (incluido displayTick).
 * Garantía: displayData se llama como máximo 1 vez por posición ocupada por
 * evaluación del computed; los helpers (disp/bdata) solo leen los Maps.
 */
const displayDataByPosition = computed(() => {
  const positions = new Set<number>()
  const total = Math.max(0, props.gridCols * props.gridRows)
  for (let position = 0; position < total; position++) {
    if (props.getButton(position)) positions.add(position)
  }
  for (const button of props.allButtons ?? []) {
    if (Number.isInteger(button.position) && button.position >= 0) positions.add(button.position)
  }

  const result = new Map<number, any>()
  for (const position of positions) {
    result.set(
      position,
      props.displayData ? props.displayData(position) : props.getButtonData(position)
    )
  }
  return result
})
const disp = (position: number) => {
  // Solo lectura del Map: displayData se evalúa una vez por posición en el
  // computed de arriba. Nunca llamar a props.displayData aquí (cada helper
  // del template pasaría por displayData -> getEnv + ev/intp de nuevo).
  const hit = displayDataByPosition.value.get(position)
  if (hit !== undefined) return hit
  return buttonDataByPosition.value.get(position) ?? props.getButtonData(position) ?? undefined
}

/** getButtonData también se lee ~3 veces por tecla: cachearlo por posición. */
const buttonDataByPosition = computed(() => {
  const positions = new Set<number>()
  const total = Math.max(0, props.gridCols * props.gridRows)
  for (let position = 0; position < total; position++) {
    if (props.getButton(position)) positions.add(position)
  }
  for (const button of props.allButtons ?? []) {
    if (Number.isInteger(button.position) && button.position >= 0) positions.add(button.position)
  }

  const result = new Map<number, any>()
  for (const position of positions) {
    result.set(position, props.getButtonData(position))
  }
  return result
})
const bdata = (position: number) =>
  buttonDataByPosition.value.get(position) ?? props.getButtonData(position) ?? undefined

const keyIcon = (position: number) => {
  const icon = disp(position)?.icon
  return typeof icon === 'string' && icon ? getLucideIcon(icon) : null
}
/** Imagen personalizada (`/assets/…` → absoluta contra la API). Los GIF animan solos en <img>. */
const keyImage = (position: number) => {
  const rel = disp(position)?.iconImage
  return isAssetRef(rel) ? assetUrl(props.apiBase ?? '', rel) : ''
}
const keyEmoji = (position: number) => disp(position)?.emoji ?? ''
const keyTop = (position: number) => disp(position)?.textTop ?? ''
const keyBottom = (position: number) => disp(position)?.textBottom ?? ''
const keyDyn = (position: number) => disp(position)?.dynamicValue ?? bdata(position)?.dynamicValue ?? ''
/** Contador/insignia de modo fijo (aspecto → `badge`): sobre el icono, sin reemplazarlo. */
const keyBadge = (position: number) => {
  const b = disp(position)?.badge ?? bdata(position)?.badge ?? ''
  const s = String(b ?? '').trim()
  return s === '' ? '' : (s.length > 4 ? `${s.slice(0, 3)}…` : s)
}
const keyFont = (position: number) => {
  return keyTextStyle(position)
}
/** Valores de fábrica: con ellos se respeta el CSS clásico
 *  (superior 12px, inferior y título 11px en color de tema). Solo se
 *  inyecta estilo inline cuando el usuario personaliza. */
const FACTORY_FONT_SIZE = 14
const FACTORY_FONT_COLOR = '#e8e9eb'
/** Estilo de texto de la tecla: tamaño + color de fuente + relieve opcional. */
const keyTextStyle = (position: number) => {
  const d = disp(position) as any
  const style: Record<string, string> = {}
  const fs = Number(d?.fontSize)
  if (Number.isFinite(fs) && fs > 0 && Math.round(fs) !== FACTORY_FONT_SIZE) {
    style.fontSize = `${Math.min(48, Math.max(8, Math.round(fs)))}px`
  }
  const fg = typeof d?.textColor === 'string' ? d.textColor : ''
  if (fg && fg.toLowerCase() !== FACTORY_FONT_COLOR) style.color = fg
  if (d?.textRelief === true) style.textShadow = '0 1px 0 rgba(0,0,0,0.65), 0 -1px 1px rgba(255,255,255,0.18)'
  return Object.keys(style).length ? style : undefined
}
/** Velocidad del marquee de la tecla (segundos por vuelta). Sin valor = defecto. */
const marqueeSpeedOf = (position: number): number => {
  const d = disp(position) as any
  const raw = d?.marqueeSpeed ?? (bdata(position) as any)?.marqueeSpeed
  // `marqueeSpeedFrom` ya sanea 2–30 y cae al defecto (8 s).
  return marqueeSpeedFrom({ marqueeSpeed: raw })
}
const showTitleOf = (position: number) => disp(position)?.showTitle !== false
const keyLabel = (position: number) => {
  const d = disp(position)
  return d?.label || d?.textTop || d?.textBottom || ''
}
const keyColorVar = (position: number) => {
  const btn = props.getButton(position)
  if (!btn) return undefined
  const d = disp(position)
  const style: any = { '--bd-g': d?.textColor || '#e8e9eb' }
  // Color de fondo propio del botón (como en la UI clásica)
  if (d?.backgroundColor) style.background = d.backgroundColor
  return style
}
const keyAriaLabel = (position: number) => {
  const btn = props.getButton(position)
  if (!btn) {
    const r = Math.floor(position / props.gridCols)
    const c = position % props.gridCols
    return `Tecla vacía, fila ${r + 1}, columna ${c + 1}`
  }
  return keyLabel(position) || 'Tecla'
}

const onKeyClick = (event: MouseEvent | KeyboardEvent, position: number) => {
  if (props.mode !== 'use') {
    emit('button-click', position)
    return
  }
  // (El suppress del long se consume siempre, incluso bloqueado, para no
  // dejar estado rancio.)
  if (suppressClickPos === position) {
    suppressClickPos = null
    return
  }
  // Tecla bloqueada (ejecución en curso): se ignora la re-pulsación.
  if (props.executingButtons.includes(position)) return
  // Modo uso: el tap táctil/ratón ya salió por pointerup; el clic posterior
  // se ignora. Solo el teclado (Enter/Espacio, sin pointer previo) llega aquí.
  if (lastPointer.pos === position && Date.now() - lastPointer.t < 700) return
  if (isControlSurface(position) || !props.getButton(position)) return
  const el = event.currentTarget as HTMLElement | null
  playPressFx(el, 'click', { animations: animOn() })
  pressFeedback('click')
  emit('button-tap', position)
}

// Pulsación: FX + hold configurable + multi-tap (Fase A+B).
// - pointerdown arma el hold solo si la tecla tiene contenido `long`
//   (lista o regla); al cumplirse emite button-long-press y el clic/tap
//   posterior se consume (suppressClickPos + holdFired).
// - pointerup cuenta el tap (ventana 340 ms, máx 3, por tecla) para el FX
//   inmediato y emite button-tap; el ENGINE decide click/double/triple.
// - Sin contenido long no hay timer: tap directo, como antes.
const fx = createPressFx()
const animOn = () => bdAnimations.value !== false
const effLongMs = () =>
  Number.isFinite(+(props.longPressMs ?? NaN))
    ? Math.min(1200, Math.max(200, Math.round(+(props.longPressMs as number))))
    : (bdLongPressMs.value ?? 500)
let holdTimer: ReturnType<typeof setTimeout> | null = null
let holdFired = false
let holdPos = -1
let downPos = -1
let suppressClickPos: number | null = null
const lastPointer = { pos: -1, t: 0 }
const clearHoldTimer = () => {
  if (holdTimer) {
    clearTimeout(holdTimer)
    holdTimer = null
  }
}
const onPressStart = (event: PointerEvent, position: number) => {
  // Solo botón principal: se ignoran medio/secundario (button > 0). El
  // táctil/lápiz puede reportar button 0 o -1 según navegador; ambos valen.
  if (props.mode !== 'use' || (event.button !== undefined && event.button > 0)) return
  // Tecla bloqueada (ejecución en curso): se ignora la re-pulsación.
  if (props.executingButtons.includes(position)) return
  lastPointer.pos = position
  lastPointer.t = Date.now()
  if (suppressClickPos !== null && suppressClickPos !== position) suppressClickPos = null
  if (isControlSurface(position) || !props.getButton(position)) return
  downPos = position
  // Gesto físico press (hold-to-mute): se emite siempre en modo uso; el
  // engine lo ignora si la tecla no tiene contenido press/touch-start.
  emit('button-press', position)
  if (!hasLongContent(bdata(position))) return
  const el = event.currentTarget as HTMLElement | null
  fx.onPressDown(el, position, effLongMs(), animOn())
  holdFired = false
  holdPos = position
  clearHoldTimer()
  const pt = { x: event.clientX, y: event.clientY }
  holdTimer = setTimeout(() => {
    holdTimer = null
    holdFired = true
    suppressClickPos = position
    if (el) {
      clearHoldFx(el)
      playPressFx(el, 'long', { animations: animOn(), point: pt })
    }
    pressFeedback('long')
    emit('button-long-press', position)
  }, effLongMs())
}
const onPressUp = (event: PointerEvent, position: number) => {
  clearHoldTimer()
  const el = event.currentTarget as HTMLElement | null
  if (el) clearHoldFx(el)
  if (props.mode !== 'use') {
    downPos = -1
    return
  }
  // Sin guarda de bloqueo aquí a propósito: el pointerdown ya filtró las
  // re-pulsaciones (downPos queda en -1 y cae en el chequeo de abajo). Si el
  // bloqueo lo puso ESTA pulsación (el long acaba de arrancar el engine), el
  // up debe completar su limpieza (holdFired) con normalidad.
  if (downPos !== position) {
    // Se soltó fuera de la tecla (ya pasó por pointerleave/cancel).
    holdFired = false
    return
  }
  downPos = -1
  if (holdFired && holdPos === position) {
    holdFired = false
    return // el long consume el tap posterior
  }
  holdFired = false
  if (isControlSurface(position) || !props.getButton(position)) return
  // Gesto físico release (hold-to-mute): el engine lo ignora si la tecla
  // no tiene contenido release/touch-end.
  emit('button-release', position)
  // Solo cuenta si hubo pointerdown previo (evita doble tap con el click).
  lastPointer.pos = position
  lastPointer.t = Date.now()
  const kind = fx.onPressUp(position)
  playPressFx(el, kind, {
    animations: animOn(),
    point: { x: event.clientX, y: event.clientY },
  })
  pressFeedback(kind === 'double' ? 'double' : kind === 'triple' ? 'triple' : 'click')
  emit('button-tap', position)
}
const onPressCancel = (event?: Event) => {
  clearHoldTimer()
  const el = (event?.currentTarget ?? null) as HTMLElement | null
  if (el) clearHoldFx(el)
  holdFired = false
  downPos = -1
  fx.cancel()
}

const actionCount = (position: number) => {
  const d = bdata(position)
  const pa = (d?.pressActions ?? {}) as Record<string, unknown>
  let extra = 0
  for (const k of ['click', 'double', 'triple', 'long', 'press', 'release']) {
    if (Array.isArray(pa[k])) extra += (pa[k] as unknown[]).length
  }
  return (d?.actions?.length ?? 0) + extra + (d?.rules?.length ?? 0)
}

/** Control interactivo de la tecla. La presencia de una acción de superficie
 *  decide el render, no un tipo de botón aparte. Se conserva el legado
 *  `widget_type: 'volume'` (sin acción) por compatibilidad. */
const controlActionOf = (position: number): any | undefined => {
  const btn = props.getButton(position) as any
  if (!btn) return undefined
  const found = findControlAction((bdata(position) as any)?.actions)
  if (found) return found
  if (btn.widget_type === 'volume') return { type: 'audio-mixer.volume-control', parameters: {} }
  return undefined
}
const isControlSurface = (position: number) => isGsMode.value && !!controlActionOf(position)
/** Firma plain↔control por widget: cambiar la superficie sustituye el NODO
 *  handle '.bd-key' (<button> ↔ <div>), así que hay que re-atar el drag de
 *  GridStack aunque la geometría (gsItems) no cambie (p. ej. el borrador ya
 *  muestra la superficie antes de resolverse el guardado). */
const gsSurfaceSig = computed(() =>
  gsItems.value.map((b) => `${b.id}:${isControlSurface(b.position) ? 1 : 0}`).join('|')
)
watch(gsSurfaceSig, () => {
  if (!isGsMode.value || !gs) return
  void nextTick().then(adoptGsWidgets)
})
/** App objetivo del control de volumen (vacío = maestro). */
const volumeAppOf = (position: number): string | null => {
  const params = controlActionOf(position)?.parameters as any
  const app = params?.app
  if (typeof app === 'string' && app.trim()) return app.trim()
  const d = bdata(position) as any
  const legacy = d?.volumeApp ?? d?.app
  return typeof legacy === 'string' && legacy.trim() ? legacy.trim() : null
}

// Arrastrar acción de la biblioteca sobre una tecla
const onDragOver = (event: DragEvent, position: number) => {
  if (!event.dataTransfer?.types.includes('application/json')) return
  if (props.mode !== 'edit') return
  ;(event.currentTarget as HTMLElement).classList.add('bd-over')
}
const onDragLeave = (event: DragEvent) => {
  ;(event.currentTarget as HTMLElement).classList.remove('bd-over')
}
const onDrop = (event: DragEvent, position: number) => {
  event.stopPropagation()
  ;(event.currentTarget as HTMLElement).classList.remove('bd-over')
  if (props.mode !== 'edit') return
  try {
    const raw = event.dataTransfer?.getData('application/json')
    if (!raw) return
    const data = JSON.parse(raw)
    if (data?.type) emit('action-drop', position, data.type)
  } catch {
    /* noop */
  }
}

const onGsDragOver = (event: DragEvent) => {
  if (props.mode === 'edit' && event.dataTransfer?.types.includes('application/json')) {
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }
}

const onGsDrop = (event: DragEvent) => {
  if (props.mode !== 'edit') return
  // Editando un layout: soltar acciones crearía teclas base en coordenadas
  // del layout; no tiene destino claro ahí (salir para añadir).
  if (isEditingLayout.value) return
  // Los drops sobre teclas existentes los procesa onDrop; no crear una segunda.
  if ((event.target as HTMLElement).closest?.('.grid-stack-item')) return
  try {
    const raw = event.dataTransfer?.getData('application/json')
    if (!raw) return
    const data = JSON.parse(raw)
    if (!data?.type) return

    // GridStack convierte el punto del puntero a coordenadas de celda,
    // incluyendo márgenes y scroll del área.
    const cell = gs?.getCellFromPixel?.(
      { left: event.clientX, top: event.clientY },
      true
    )
    const rect = gsContainer.value?.getBoundingClientRect()
    const x = cell?.x ?? (
      rect?.width
        ? Math.floor((event.clientX - rect.left) / (rect.width / Math.max(1, props.gridCols)))
        : 0
    )
    const y = cell?.y ?? (
      rect?.height
        ? Math.floor((event.clientY - rect.top) / gsCellSize.value)
        : 0
    )
    emit(
      'action-drop-empty',
      Math.max(0, Math.floor(Number(x) || 0)),
      Math.max(0, Math.floor(Number(y) || 0)),
      data.type
    )
  } catch {
    /* noop */
  }
}

// Navegación con flechas entre teclas
const onKeyNav = (event: KeyboardEvent) => {
  const map: Record<string, [number, number]> = {
    ArrowRight: [0, 1],
    ArrowLeft: [0, -1],
    ArrowDown: [1, 0],
    ArrowUp: [-1, 0]
  }
  const d = map[event.key]
  const el = (event.target as HTMLElement).closest?.('.bd-key')
  if (!d || !el?.dataset.id) return
  const [r, c] = el.dataset.id.split(':').map(Number)
  const next = container.value?.querySelector(`[data-id="${r + d[0]}:${c + d[1]}"]`) as HTMLElement | null
  if (next) {
    event.preventDefault()
    next.focus()
  }
}

// Menú contextual (clic derecho) — también en modo Usar: exportar/importar.
// En kiosco no hay menú: solo ejecución directa.
const contextMenu = ref({ show: false, x: 0, y: 0, position: -1 })
const contextMenuItems = computed(() => {
  if (props.kiosk) {
    const button = props.getButton(contextMenu.value.position)
    return button
      ? [{ id: 'execute', label: t('bd.pressKey'), icon: Play, danger: false }]
      : []
  }
  const button = props.getButton(contextMenu.value.position)
  // t('bd.*') no se puede usar fuera del setup traducido aquí, pero el
  // componente ya importa `t` de useI18nStore: lo usamos para etiquetas.
  if (button) {
    const items = [
      { id: 'execute', label: t('bd.pressKey'), icon: Play, danger: false },
      { id: 'logs', label: t('bd.viewLogs'), icon: ScrollText, danger: false },
      { id: 'export', label: t('bd.exportKey'), icon: FileUp, danger: false },
      { id: 'import', label: t('bd.importKey'), icon: FileDown, danger: false }
    ]
    if (props.mode === 'edit') {
      items.push({ id: 'duplicate', label: t('bd.keyDuplicate'), icon: CopyPlus, danger: false })
      items.push({ id: 'delete', label: t('bd.delete'), icon: Trash2, danger: false })
    }
    return items
  }
  return [
    { id: 'create', label: t('bd.emptyKey'), icon: Plus, danger: false },
    { id: 'import', label: t('bd.importKey'), icon: FileDown, danger: false }
  ]
})
const showContextMenu = (event: MouseEvent, position: number) => {
  event.preventDefault()
  // En kiosco no hay menús: el clic derecho no hace nada.
  if (props.kiosk) return
  contextMenu.value = { show: true, x: event.clientX, y: event.clientY, position }
}
const hideContextMenu = () => {
  contextMenu.value.show = false
}
const handleContextMenuItem = (item: any) => {
  if (item.id === 'execute') emit('button-execute', contextMenu.value.position)
  else if (item.id === 'logs') emit('button-logs', contextMenu.value.position)
  else if (item.id === 'delete') emit('button-delete', contextMenu.value.position)
  else if (item.id === 'duplicate') emit('button-duplicate', contextMenu.value.position)
  else if (item.id === 'export') emit('button-export', contextMenu.value.position)
  else if (item.id === 'import') emit('button-import', contextMenu.value.position)
  else emit('button-click', contextMenu.value.position)
  hideContextMenu()
}

// Swapy — solo rejilla clásica; GridStack gestiona el modo redimensionable.
// Import dinámico: fuera del chunk inicial; el mock `vi.mock('swapy')`
// de los tests sigue interceptando este import.
const initializeSwapy = async () => {
  if ((props.layoutMode ?? 'classic') !== 'classic') return
  if (container.value && !swapy.value && props.mode === 'edit') {
    try {
      const { createSwapy } = await import('swapy')
      // El modo o el contenedor pueden haber cambiado mientras se cargaba.
      if (!container.value || swapy.value || props.mode !== 'edit') return
      if ((props.layoutMode ?? 'classic') !== 'classic') return
      swapy.value = createSwapy(container.value, { animation: 'dynamic' })
      swapy.value.onSwapEnd((event) => emit('swap', event))
    } catch (e) {
      console.error('[swapy] createSwapy failed:', e)
      swapy.value = null
    }
  }
}

// Tras un swap (estado ya sincronizado + re-render), re-vincular Swapy al DOM
const resyncSwapy = () => {
  if (props.mode !== 'edit') return
  swapy.value?.destroy()
  swapy.value = null
  // Remontar el plate: el DOM que dejó Swapy (nodos movidos a mano) se
  // descarta y Vue lo reconstruye desde el estado optimista.
  domVersion.value += 1
  // El ref apunta al nodo nuevo solo tras el patch: si aún no está,
  // reintentar en el siguiente tick en vez de dejar el grid sin Swapy.
  // (initializeSwapy es async por el import dinámico: se espera antes
  // de decidir si reintentar.)
  const bind = async (retries: number) => {
    await initializeSwapy()
    if (!swapy.value && retries > 0 && props.mode === 'edit') {
      await nextTick()
      await bind(retries - 1)
    }
  }
  void nextTick().then(() => bind(3))
}
watch(
  () => props.mode,
  (mode) => {
    menuPageId.value = null
    if (mode === 'edit') void initializeSwapy()
    else {
      swapy.value?.destroy()
      swapy.value = null
    }
  }
)

// Firma del contenido del grid: Swapy se crea con el grid vacío (los botones
// llegan por API después del mount) y su mapa interno quedaría con todo
// `empty` para siempre: el primer drag operaría sobre ese mapa rancio y la
// tecla "volvería" a su sitio. Al cambiar botones/tamaño se re-vincula Swapy
// al DOM reconciliado. Es el único resync automático: handleSwap ya no
// fuerza ninguno en la ruta feliz (lo dispararía dos veces).
const gridSignature = computed(() => {
  const parts: string[] = [`${props.gridCols}x${props.gridRows}`]
  const total = props.gridCols * props.gridRows
  for (let i = 0; i < total; i++) {
    parts.push(props.getButton(i)?.id ?? '')
  }
  return parts.join('|')
})
watch(gridSignature, () => {
  if (props.mode !== 'edit') return
  resyncSwapy()
})

onMounted(() => {
  void initializeSwapy()
  void nextTick().then(initGs)
  void loadLiveKeyboards()
  if (typeof window !== 'undefined') {
    window.addEventListener('bundeck:input-devices', onLiveKeyboards)
    window.addEventListener('bundeck:devices-changed', onLiveKeyboards)
  }
  if (props.kiosk) startKioskFit()
  document.addEventListener('keydown', onEsc)
  document.addEventListener('click', onDocClick)
  window.addEventListener('bundeck:swapy-resync', resyncSwapy)
})
const destroyFxNodes = () => {
  try {
    for (const root of [container.value, gsContainer.value]) {
      root?.querySelectorAll('.bd-kfx').forEach((n) => n.remove())
    }
  } catch { /* noop */ }
}
onUnmounted(() => {
  swapy.value?.destroy()
  stopKioskFit()
  clearHoldTimer()
  fx.destroy()
  destroyFxNodes()
  destroyGs()
  document.removeEventListener('keydown', onEsc)
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('bundeck:swapy-resync', resyncSwapy)
  window.removeEventListener('bundeck:input-devices', onLiveKeyboards)
  window.removeEventListener('bundeck:devices-changed', onLiveKeyboards)
})
const onEsc = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    hideContextMenu()
    menuPageId.value = null
    devOpen.value = false
  }
}

const commitRename = (name: string) => {
  if (renamingPageId.value && name.trim()) {
    emit('page-rename', renamingPageId.value, name.trim())
  }
  renamingPageId.value = null
}
</script>

<style scoped>
/* Guess optimista (2.6): anillo transitorio solo en modo uso; sin spinner
   ni cambios aria (nunca se afirma una acción no confirmada). */
.bd-key.bd-guess {
  box-shadow: inset 0 0 0 2px var(--bd-ac, #e0a84a);
}
/* Layout por dispositivo con scroll+view (uso): el viewport recorta a las
   filas visibles (max-height inline desde el tamaño de celda) y el resto
   desplaza. Sin view el viewport sigue visible como siempre. */
/* Distintivo "Avanzado" del modo libre en el selector Fija/Libre/Celdas. */
.bd-segbadge {
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 999px;
  border: 1px solid var(--bd-ln);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--bd-mu);
  vertical-align: 1px;
}
.bd-gs-viewport.bd-gs-view-scroll {
  overflow-y: auto;
  overscroll-behavior: contain;
}
/* Banner de edición de layout por dispositivo: como .bd-locknote (global)
   pero scoped para no tocar bundeck.css; borde punteado = modo especial. */
.bd-lnote {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 99px;
  background: var(--bd-as);
  border: 1px dashed var(--bd-ac);
  font-size: 12px;
  color: var(--bd-ink);
  align-self: flex-start;
}
.bd-lnote svg {
  color: var(--bd-ac);
  flex: none;
}
</style>
