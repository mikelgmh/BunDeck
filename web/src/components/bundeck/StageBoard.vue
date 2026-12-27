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
          <button :aria-pressed="(layoutMode ?? 'classic') === 'classic'" data-cy="bd-layout-classic" :disabled="!currentPage || isLayoutLocked" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (!currentPage ? t('bd.layoutLoadingPage') : '')" @click="$emit('layout-mode-change', 'classic')">
            {{ t('bd.layoutClassic') }}
          </button>
          <button :aria-pressed="(layoutMode ?? 'classic') === 'gridstack'" data-cy="bd-layout-gridstack" :disabled="!currentPage || isLayoutLocked" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (!currentPage ? t('bd.layoutLoadingPage') : '')" @click="$emit('layout-mode-change', 'gridstack')">
            {{ t('bd.layoutGridstack') }}
          </button>
        </div>

        <div class="bd-step" v-if="mode === 'edit'" data-cy="bd-grid-rows">
          <span>{{ t('bd.rows') }}</span>
          <button data-d="r-1" :aria-label="t('bd.decreaseRow')" :disabled="!canDecRow || isLayoutLocked" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (decRowBlocked ? t('bd.gridShrinkBlocked') : undefined)" @click="$emit('grid-size-change', 0, -1)">−</button>
          <output>{{ gridRows }}</output>
          <button data-d="r1" :aria-label="t('bd.increaseRow')" :disabled="gridRows >= GRID_ROWS_MAX || isLayoutLocked" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : undefined" @click="$emit('grid-size-change', 0, 1)">+</button>
        </div>
        <div class="bd-step" v-if="mode === 'edit'" data-cy="bd-grid-cols">
          <span>{{ t('bd.columns') }}</span>
          <button data-d="c-1" :aria-label="t('bd.decreaseCol')" :disabled="!canDecCol || isLayoutLocked" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (decColBlocked ? t('bd.gridShrinkBlocked') : undefined)" @click="$emit('grid-size-change', -1, 0)">−</button>
          <output>{{ gridCols }}</output>
          <button data-d="c1" :aria-label="t('bd.increaseCol')" :disabled="gridCols >= GRID_COLS_MAX || isLayoutLocked" :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : undefined" @click="$emit('grid-size-change', 1, 0)">+</button>
        </div>
        <button
          v-if="isGsMode && mode === 'edit'"
          type="button"
          class="bd-btn bd-pri bd-gs-add-tool"
          data-cy="bd-gs-add-tool"
          :disabled="!currentPage || busy || isLayoutLocked"
          :title="isLayoutLocked ? t('bd.hardwareLockedNote', { device: lockedDeviceName }) : (!currentPage ? t('bd.layoutLoadingPage') : t('bd.gsAddHint'))"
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

    <div class="bd-floor" ref="floorRef">
     <div class="bd-stack">
      <div v-if="showNoScreen" class="bd-gs-empty-state" data-cy="bd-no-screen">
        <p><b>{{ t('bd.deviceNoScreen') }}</b></p>
        <p class="bd-hint">{{ t('bd.deviceNoScreenHint', { name: previewDevice ? displayName(previewDevice) : '', profile: profileName }) }}</p>
      </div>
      <template v-else>
      <div v-if="showFreeNote" class="bd-freenote" data-cy="bd-free-note"><Smartphone :size="15" stroke-width="1.75" aria-hidden="true" /><span><b>{{ t('bd.freeNote') }}</b></span></div>
      <div v-if="showLockedNote" class="bd-locknote" data-cy="bd-locked-note"><Lock :size="15" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.hardwareLockedNote', { device: lockedDeviceName }) }}</span></div>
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
                'bd-hit': executingButtons.includes(index - 1)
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
      <!-- Model dials (item 232): classic mode only and only if the model
           has encoders. The strip (item 233) draws as clickable
           segments: each segment selects ITS encoder (same
           selection/inspector as the dial, not a ghost control). -->
      <div
        v-if="(layoutMode ?? 'classic') === 'classic' && encoderCount > 0"
        class="bd-dials"
        data-cy="bd-dials"
      >
        <div v-if="hasTouchStrip" class="bd-touchstrip" data-cy="bd-touch-strip">
          <button
            v-for="i in encoderCount"
            :key="`strip-${i - 1}`"
            type="button"
            class="bd-strip-seg"
            :class="{ 'bd-sel': selectedEncoder === i - 1 }"
            :aria-pressed="selectedEncoder === i - 1"
            :aria-label="`${t('bd.encoderStripSegment')} ${i}`"
            :data-cy="`bd-strip-segment-${i - 1}`"
            @click="onDialClick(i - 1)"
          >
            <span v-if="encoderLabel(i - 1)" class="bd-strip-label">{{ encoderLabel(i - 1) }}</span>
          </button>
        </div>
        <div class="bd-dials-row" :style="{ '--bd-enc': encoderCount }">
          <button
            v-for="i in encoderCount"
            :key="`dial-${i - 1}`"
            type="button"
            class="bd-dial"
            :class="{ 'bd-sel': selectedEncoder === i - 1 }"
            :aria-pressed="selectedEncoder === i - 1"
            :aria-label="encoderLabel(i - 1) ? `${encoderLabel(i - 1)} — ${t('bd.encoderDial')} ${i}` : `${t('bd.encoderDial')} ${i}`"
            :data-cy="`bd-dial-${i - 1}`"
            @click="onDialClick(i - 1)"
            @pointerdown="onDialPointerDown($event, i - 1)"
            @pointermove="onDialPointerMove($event, i - 1)"
            @pointerup="onDialPointerUp($event, i - 1)"
            @pointercancel="onDialPointerUp($event, i - 1)"
          >
            <!-- Knurled wheel per the owner's dial example
                 (deck-con-dials.html): names/values live on the
                 strip segments above, the dial itself is the wheel.
                 Horizontal drags shift the ridge layer 1:1 (item 250). -->
            <span class="bd-wheel" :style="{ backgroundPosition: `0 0, ${dialTurn[i - 1] ?? 0}px 0` }" aria-hidden="true"></span>
          </button>
        </div>
      </div>
      <div
        v-if="(layoutMode ?? 'classic') !== 'classic'"
        class="bd-gs-viewport"
      >
        <div
          class="bd-gs-wrap"
          :style="{ '--bd-c': gridCols, '--bd-r': gridRows, '--bd-gs-unit': `${gsCellSize}px`, '--bd-total-r': gsTotalRows }"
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
                  :class="{ 'bd-hit': executingButtons.includes(b.position) }"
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
      <div v-if="!kiosk" class="bd-pages">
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
              <Folder v-if="page.is_folder === 1" :size="14" stroke-width="1.75" aria-hidden="true" /><Move v-else-if="pageLayoutOf(page) === 'gridstack'" :size="14" stroke-width="1.75" aria-hidden="true" />{{ page.name }}<span v-if="pageDevices(page).length" class="bd-dvs" :title="t('bd.shownOn', { devices: pageDevices(page).map((d) => displayName(d)).join(', ') })"><component v-for="d in pageDevices(page).slice(0, 1)" :key="d.id" :is="deviceIcon(d.kind)" :size="12" stroke-width="1.75" aria-hidden="true" /></span>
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
// GridStack and Swapy import dynamically (initGs/initializeSwapy): static
// imports fatten the initial chunk and gridstack breaks Astro SSR
// (gridstack-engine with no extension).
import {
  Plus, Pencil, Trash2, Folder, ArrowLeft, RefreshCw, Ellipsis, Play, FileUp, FileDown, Move, Monitor, Smartphone, Tablet, MonitorSmartphone, ScrollText, Keyboard, Lock, CopyPlus
} from 'lucide-vue-next'
import ControlSurface from './ControlSurface.vue'
import Marquee from './widgets/shared/Marquee.vue'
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
import { fetchKeyboards, groupKeyboards, baseHwPath, hasHwBinding, liveNameForKeypad, type InputKeyboard } from '../../composables/useKeypads'
import { assetUrl, isAssetRef } from '../../composables/useKeyShare'
import type { ButtonEntity, PageData } from '../../types/streamdeck'

const { t } = useI18nStore()

interface Props {
  gridCols: number
  gridRows: number
  /** Real key size; in free mode one cell measures keySize + 12px. */
  keySize?: number
  /** 'classic' = fixed grid by position; 'gridstack' = resizable by x/y/w/h. */
  layoutMode?: 'classic' | 'gridstack'
  selectedButton: number | null
  executingButtons: number[]
  buttonConfig: any
  getButton: (position: number) => ButtonEntity | undefined
  /** All page buttons (for gridstack mode). */
  allButtons?: ButtonEntity[]
  getButtonData: (position: number) => any
  /** Data with conditional appearance already applied (optional). */
  displayData?: (position: number) => any
  mode: 'edit' | 'use'
  /** Kiosk mode: grid only, no toolbar, no page navigation, no menus. */
  kiosk?: boolean
  labelMode: 'a' | 'h' | 'n'
  currentPages: PageData[]
  currentPage: PageData | null
  navTrail: string[]
  profileName: string
  busy: boolean
  /** API base (port 3001): `/assets/...` images hang from there. */
  apiBase?: string
  /** Logical devices + which screen each shows in this profile. */
  devices?: LogicalDevice[]
  assignments?: Record<string, string>
  /** Detected physical HW (GET /devices/streamdeck/status -> isConnected).
   *  Passed from BunDeckApp alongside `devices`: covers the case where the
   *  HW is connected but its logical row does not exist yet in the list. */
  hwConnected?: boolean
  /** Simulated device in use mode ("Probar en"). */
  previewDeviceId?: string | null
  /** `profiles.data` of the current profile (page-size inheritance). */
  profileData?: any
  /** Hold threshold in ms (adjustment `bdLongPressMs` by default). */
  longPressMs?: number | null
  /** Number of dials of the shown model (0 = keys-only board, intact). */
  encoderCount?: number
  /** Dial selected in the inspector (null = none/key). */
  selectedEncoder?: number | null
  /** The model has a touch strip: drawn as a visual element (item 233). */
  hasTouchStrip?: boolean
  /** Dial labels by index (persisted data.label). */
  encoderLabels?: Record<number, string>
}

interface Emits {
  (e: 'button-click', position: number): void
  (e: 'button-execute', position: number): void
  (e: 'button-long-press', position: number): void
  /** Short tap in use mode (the engine decides click/double/triple). */
  (e: 'button-tap', position: number): void
  /** Physical press in use mode (hold-to-mute): the engine runs the `press` list + touch-start rules. */
  (e: 'button-press', position: number): void
  /** Physical release in use mode (hold-to-mute): the engine runs the `release` list + touch-end rules. */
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
  (e: 'layout-mode-change', mode: 'classic' | 'gridstack'): void
  /** GridStack: moved/resized widgets [{id,x,y,w,h}]. */
  (e: 'layout-change', items: Array<{ id: string; x: number; y: number; w: number; h: number }>): void
  /** GridStack: ask for a new 1x1 key in the first free cell. */
  (e: 'gs-add'): void
  /** GridStack: dropping an action on an empty cell creates a key there. */
  (e: 'action-drop-empty', x: number, y: number, actionType: string): void
  (e: 'page-select', pageId: string): void
  (e: 'page-create'): void
  (e: 'page-delete', page: PageData | null): void
  (e: 'page-rename', pageId: string, name: string): void
  (e: 'nav-back'): void
  (e: 'action-drop', position: number, actionType: string): void
  (e: 'device-assign', deviceId: string, pageId: string | null): void
  /** Create a new screen for an unassigned device ("add screen"). */
  (e: 'device-add-screen', deviceId: string): void
  /** Create ANOTHER page for an already-assigned device (same size) and assign it. */
  (e: 'device-add-page', deviceId: string): void
  (e: 'preview-device-change', deviceId: string | null): void
  (e: 'manage-devices'): void
  /** Select a dial in edit mode (the inspector switches to dial mode). */
  (e: 'encoder-click', index: number): void
  /** Horizontal dial drag rotation, signed ticks (item 250). */
  (e: 'encoder-rotate', index: number, ticks: number): void
}

const props = withDefaults(defineProps<Props>(), {
  keySize: 76,
  kiosk: false,
  devices: () => [],
  assignments: () => ({}),
  hwConnected: false,
  previewDeviceId: null,
  profileData: undefined,
  encoderCount: 0,
  selectedEncoder: null,
  hasTouchStrip: false,
  encoderLabels: () => ({}),
})
const emit = defineEmits<Emits>()

/** The mode <select> (narrow viewport) reuses the same events as
 *  the tabs: 'mode-change' for edit/use and 'kiosk-enter' for kiosk (the
 *  guards and exit confirmation live in the parent, no duplication). */
const onModeSelect = (value: string) => {
  if (value === 'kiosk') emit('kiosk-enter')
  else emit('mode-change', value === 'use' ? 'use' : 'edit')
}

const container = ref<HTMLElement | null>(null)
const swapy = ref<Swapy | null>(null)
const gsContainer = ref<HTMLElement | null>(null)
let gs: any = null
const gsReady = ref(false)
// GridStack imports dynamically: until it positions the widgets, the
// nodes stack unstyled (flash of "huge buttons" when switching to Free).
// The board stays hidden (but with its slot reserved) until
// GridStack adopts it; if init fails outright it shows anyway so as not to
// leave the page empty.
const gsFailed = ref(false)

/** GridStack items: same keys/drawers, daemon x/y/w/h geometry. */
const gsItems = computed(() => {
  const list = (props.allButtons ?? []).slice()
  const cols = Math.max(1, props.gridCols)
  const rows = Math.max(1, props.gridRows)
  return list.map((b) => {
    // The classic width can change after saving free geometry.
    // GridStack does not paint widgets starting outside the current columns.
    const w = Math.min(cols, Math.max(1, Math.round(Number(b.w) || 1)))
    const h = Math.max(1, Math.round(Number(b.h) || 1))
    // No geometry (classic key with NULL x/y): derive from position, but
    // WRAPPED to the configured rows. Before, a position beyond the grid
    // (e.g. 99 on 5x3 -> y=19) stretched free mode to dozens of rows
    // with the stepper showing 3 ("a ton of rows").
    const pos = Number.isInteger(b.position) ? (b.position as number) : 0
    const rawX = Number.isFinite(b.x) ? Number(b.x) : pos % cols
    const rawY = Number.isFinite(b.y) ? Number(b.y) : Math.floor(pos / cols) % rows
    const x = Math.min(Math.max(0, Math.floor(rawX)), cols - w)
    const y = Math.max(0, Math.floor(rawY))
    return { id: b.id, position: b.position, x, y, w, h }
  })
})

const gsTotalRows = computed(() =>
  Math.max(props.gridRows, 1, ...gsItems.value.map((item) => item.y + item.h))
)

const isGsMode = computed(() => (props.layoutMode ?? 'classic') === 'gridstack')

/** "free mode" notice: only with a detected Stream Deck. OR criterion:
 *  - some logical device with kind === 'deck' (HW with a logical row), OR
 *  - `hwConnected` (HW connected per GET /devices/streamdeck/status,
 *    even if its logical row does not exist yet). No deck, no notice. */
const hasDeckDetected = computed(
  () => (props.devices ?? []).some((d) => d?.kind === 'deck') || !!props.hwConnected
)
const showFreeNote = computed(
  () => isGsMode.value && props.mode === 'edit' && hasDeckDetected.value
)

/** Hardware-locked free page ("add screen" on a keypad): the
 *  layout is dictated by its settings design, no drag or resize (actions
 *  only). `lockedByDevice` lives in `page.data`. */
const lockedDeviceId = computed(() =>
  pageLockedBy((props.currentPage as any)?.data)
)
const isLayoutLocked = computed(() => isGsMode.value && !!lockedDeviceId.value)
const lockedDeviceName = computed(() => {
  const d = deviceList.value.find((x) => x.id === lockedDeviceId.value)
  return d ? displayName(d) : (lockedDeviceId.value ?? '')
})
/** Warning visible in the panel itself (also in use mode). */
const showLockedNote = computed(() => !props.kiosk && isLayoutLocked.value)

// ---- Devices and screens per profile ----
const devOpen = ref(false)
const deviceList = computed(() => props.devices ?? [])
/** Live helper keyboards (GET /input/keyboards): only to show the
 *  real name on keypads adopted with fallback (`Teclado HID (vid:pid)`).
 *  Reuses `liveNameForKeypad`, same as Settings > Hardware. */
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
  } catch { /* no helper: show the saved name */ }
}
const onLiveKeyboards = (): void => {
  void loadLiveKeyboards()
}
watch(() => props.apiBase, () => {
  void loadLiveKeyboards()
})
/** Number of HID interfaces in the physical group (for the subtitle). Same criterion
 *  as `linkedKeypadIdFor` in Settings > Hardware: serial, VID:PID and -for
 *  rows linked only by path- the `hw_path` base (no `#handle:`). */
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
/** Name to show: fallback keypads use the live product. */
const displayName = (d: LogicalDevice): string =>
  d.kind === 'keypad' ? liveNameForKeypad(d as any, liveKeyboards.value) : d.name
/** Keypads with an HW link (same criterion as Settings > Hardware: an orphan
 *  row after unlink does not count as linked). */
const boundKeypads = computed(() =>
  deviceList.value.filter((d) => d.kind === 'keypad' && hasHwBinding(d as any))
)
/** Is any group interface already linked? Serial -> VID:PID -> path
 *  base. Identical to `linkedKeypadIdFor` in KeypadsPane. */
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
/** Detected physical groups with no linked keypad ("Not linked" in
 *  Settings > Hardware). No helper or none free -> empty (no section). */
const externalGroups = computed(() => {
  if (!liveKeyboards.value.length) return []
  try {
    return groupKeyboards(liveKeyboards.value).filter((g) => !linkedKeypadIdForGroups(g.members))
  } catch { return [] }
})
/** The dropdown only manages screens: online things only.
 *  Disconnected ones (other origin, gone guests, powered-off hardware) are
 *  managed in Remote access and do not dirty assignment. */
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
/** Readable incompatibility reason (or null if compatible). */
const reasonText = (p: PageData, d: LogicalDevice): string | null => {
  const c = compatOf(p, d)
  if (c.ok) return null
  if (c.why === 'free-mode') return t('bd.deviceCompatFree')
  const size = resolvePageSize(pageViewOf(p), props.profileData)
  const want = resolveDeckSize(d)
  return t('bd.deviceCompatSize', {
    size: `${size.cols}×${size.rows}`,
    want: want ? `${want.cols}×${want.rows}` : '',
  })
}
const pageViewLabel = (p: PageData): string => {
  if (pageLayoutOf(p) === 'gridstack') return t('bd.layoutGridstack')
  const size = resolvePageSize(pageViewOf(p), props.profileData)
  return `${size.cols}×${size.rows}`
}
const pageOptionLabel = (p: PageData, d: LogicalDevice): string => {
  const base = `${p.name} · ${pageViewLabel(p)}`
  const reason = reasonText(p, d)
  return reason ? `${base} (${reason})` : base
}
/** In use mode, the simulated device cannot open incompatible pages. */
const pageBlocked = (p: PageData): boolean => {
  if (props.mode !== 'use' || !previewDevice.value) return false
  return !compatOf(p, previewDevice.value).ok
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
/** Per-row "+" button: online keypad/deck only (the popover lists online
 *  only). Not shown in use mode (the parent filters by mode). */
const canAddPage = (d: LogicalDevice): boolean =>
  (d.kind === 'keypad' || d.kind === 'deck') && !!d.online
const noCompatibleTitle = (d: LogicalDevice): string | undefined => {
  if (d.kind !== 'deck' && d.kind !== 'keypad') return undefined
  const anyOk = props.currentPages.some((p) => compatOf(p, d).ok)
  return anyOk ? undefined : t('bd.deviceNoCompatible', { size: deckSizeOf(d) })
}

/** Same as the example: unit = key + 12px; 6px margin per side leaves
 *  each cell's content square and the same size as the fixed key.
 *  In kiosk + free the unit is dictated by the fit (kioskFit): square cells
 *  fitting the viewport; GridStack receives that value via cellHeight. */
const GS_GUTTER = 12
const GS_MARGIN = 6
const gsCellSize = computed(() => {
  if (props.kiosk && isGsMode.value && kioskFit.value != null) {
    return Math.max(12, Math.floor(kioskFit.value))
  }
  return Math.max(1, Math.round(props.keySize)) + GS_GUTTER
})
let gsChangeTimer: ReturnType<typeof setTimeout> | null = null
/** Nodes pending persistence (by id): user gestures only. */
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
        column: Math.max(1, props.gridCols),
        cellHeight: gsCellSize.value,
        margin: GS_MARGIN,
        // float:true = free positioning: widgets stay where dropped
        // even leaving gaps (e.g. one in each corner). With
        // float:false GridStack applies "gravity" and pulls them together.
        float: true,
        disableOneColumnMode: true,
        minRow: Math.max(1, props.gridRows),
        // Dragging does not extend the board beyond existing content:
        // without maxRow, dropping below grew the rows with the stepper untouched.
        // (column already bounds the width; out-of-range inherited columns
        // are relocated by GridStack itself on adoption.)
        maxRow: gsMaxRow.value,
        staticGrid: props.mode !== 'edit' || isLayoutLocked.value,
        resizable: { handles: 'se' },
        // The grip is the key itself (.bd-key): GridStack skips mousedown
        // on <button>, unless the button IS the handle (the handle is part
        // of dragEls, see DDDraggable #2703). So the whole button drags
        // in editing and a click without moving still selects/runs.
        draggable: { handle: '.bd-key' },
      } as any,
      gsContainer.value
    )
    if (!instance) throw new Error('GridStack no pudo inicializar la cuadrícula')
    gs = instance
    // Some versions do not adopt children Vue already rendered.
    // Registering them explicitly prevents Free mode from looking visually empty
    // or with full-width widgets ("huge button").
    // NOTE: do not call gs.compact(): it compacts with gravity and pulls the
    // widgets together even if the user separated them.
    if (typeof gs.makeWidget === 'function') {
      for (const item of gsContainer.value.querySelectorAll<HTMLElement>(':scope > .grid-stack-item')) {
        if (!(item as any).gridstackNode) gs.makeWidget(item)
      }
    }
    gsReady.value = true
    // Persist ONLY at the end of a user gesture (dragstop/resizestop).
    // The 'change' event is also emitted by GridStack on adopting/mounting the
    // widgets Vue already rendered (init, makeWidget, column(),
    // updateOptions...) and on resolving inherited collisions: persisting it
    // rewrote the saved geometry on every page visit (historical widgets
    // out of range teleported by the clamp, overlaps
    // "resolved" by GridStack, duplicated ghost nodes with `_1` suffix
    // whose PUTs returned 500 "Botón no encontrado").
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

/** Adopt in GridStack the widgets Vue just rendered
 *  (e.g. a just-created 1x1 key) without destroying the instance.
 *  No compact(): it must respect the user's free position. */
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

/** Rebind drag handles after a Vue patch.
 *  GridStack resolves `draggable.handle` ('.bd-key') ONCE when creating each
 *  draggable; when Vue replaces that node (e.g. dropping the HA "entity" action
 *  turns the key from <button> into a control-surface <div class="vol-key">,
 *  or the other way round when emptying it) the `mousedown` listener stays bound to the
 *  destroyed node and the widget stops moving until the page reloads.
 *  `refreshDragHandles` is GridStack's public API for framework-rendered content
 *  (same case as React portals). */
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
    // The Swapy instance stayed bound to the previous classic DOM (or to nothing
    // after passing through Free): it must rebind to the just-mounted board
    // or classic drag & drop dies after returning from Free.
    try { swapy.value?.destroy() } catch { /* noop */ }
    swapy.value = null
    if (props.mode === 'edit') void nextTick().then(() => initializeSwapy())
    return
  }
  // Entering Free unmounts the classic DOM: release Swapy so as not to
  // leave an instance bound to dead nodes.
  try { swapy.value?.destroy() } catch { /* noop */ }
  swapy.value = null
  if (gs) {
    try { gs.setStatic(props.mode !== 'edit' || isLayoutLocked.value) } catch { /* noop */ }
    return
  }
  void nextTick().then(initGs)
})
/** On page lock/unlock, GridStack freezes or frees the
 *  drag/resize without recreating itself (the click still selects the key). */
watch(isLayoutLocked, (locked) => {
  if (!isGsMode.value || !gs) return
  try { gs.setStatic(props.mode !== 'edit' || locked) } catch { /* noop */ }
})
watch(() => props.gridCols, (cols) => {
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
watch(() => props.gridRows, () => {
  if (!isGsMode.value || !gs) return
  try {
    if (typeof gs.updateOptions === 'function') gs.updateOptions({ minRow: Math.max(1, props.gridRows), maxRow: gsMaxRow.value } as any)
  } catch { /* noop */ }
})
watch(() => props.keySize, () => {
  if (!isGsMode.value || !gs) return
  // In kiosk + free the unit is dictated by kioskFit (see watcher near
  // startKioskFit); here only the desktop case, so as not to clobber it.
  if (props.kiosk && kioskFit.value != null) return
  try {
    if (typeof gs.cellHeight === 'function') gs.cellHeight(gsCellSize.value)
    else void nextTick().then(initGs)
  } catch { /* noop */ }
})
// Items are rendered by Vue; GridStack only adopts new nodes.
// Do not recreate the instance here: that left the first widget
// full-width covering the "+" buttons below.
watch(gsItems, () => {
  if (!isGsMode.value || !gs) return
  // The drag cap follows the content (see gsMaxRow): without this, after
  // moving a widget the live limit went stale.
  try {
    if (typeof gs.updateOptions === 'function') gs.updateOptions({ maxRow: gsMaxRow.value } as any)
  } catch { /* noop */ }
  void nextTick().then(adoptGsWidgets)
})
// Swapy moves DOM nodes imperatively and the Vue patch over those nodes
// moved restores the old order (tested: not even per-item :key avoids it).
// So on drag end Swapy is destroyed, the plate remounts from the
// optimistic state (Vue rebuilds the correct DOM) and a new instance is
// created over the already-reconciled DOM.
const domVersion = ref(0)
const renamingPageId = ref<string | null>(null)
const menuPageId = ref<string | null>(null)

const openRename = (pageId: string) => {
  menuPageId.value = null
  renamingPageId.value = pageId
}

// Close the page menu and the devices popover on outside click or Escape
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

/** Does the current content fit in colsxrows? (classic: by position; free:
 *  by x/y/w/h geometry, deriving from position if missing, as the render does). */
const contentFits = (cols: number, rows: number): boolean => {
  const positions: number[] = []
  if ((props.layoutMode ?? 'classic') === 'classic') {
    const total = Math.max(0, props.gridCols * props.gridRows)
    for (let i = 0; i < total; i++) {
      if (props.getButton(i)) positions.push(i)
    }
  }
  return gridResizeFits(
    (props.layoutMode ?? 'classic') === 'gridstack' ? 'gridstack' : 'classic',
    positions,
    (props.allButtons ?? []) as any[],
    cols,
    rows,
  )
}

/** Shrinking rows/columns cannot leave keys outside the grid: in free mode the
 *  stepper before did nothing visible (GridStack rules over the buttons)
 *  and the config stayed inconsistent with the board. */
const canDecRow = computed(() => props.gridRows > GRID_ROWS_MIN && contentFits(props.gridCols, props.gridRows - 1))
const canDecCol = computed(() => props.gridCols > GRID_COLS_MIN && contentFits(props.gridCols - 1, props.gridRows))
/** Lock reason (for the tooltip): minimum reached vs content. */
const decRowBlocked = computed(() => props.gridRows > GRID_ROWS_MIN && !canDecRow.value)
const decColBlocked = computed(() => props.gridCols > GRID_COLS_MIN && !canDecCol.value)

/** Row cap for GridStack: dragging cannot extend the board beyond
 *  what is configured... except pre-existing overflow (nothing is
 *  relocated by force; the user reclaims it by growing the grid or
 *  moving widgets up, and can no longer shrink below the content). */
const gsMaxRow = computed(() => {
  let bottom = Math.max(1, props.gridRows)
  for (const item of gsItems.value) bottom = Math.max(bottom, item.y + item.h)
  return bottom
})

// ---- Kiosk: fit the grid to width AND height without distorting ----
// The key is square (aspect-ratio 1/1 in CSS): the fitting size is
//   S = min((availW - gaps - pads) / cols, (availH - gaps - pads) / rows)
// Measured against the viewport (visualViewport on mobile: the URL bar changes
// the height) minus the floor/plate real paddings, plus the height of the
// plate's siblings (caption, breadcrumb). The plate centers with width:auto,
// so if height rules, the grid does not reach the wide edge (letterbox).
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
  // Plate siblings inside the stack (caption, breadcrumb...): they subtract height.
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
  // Safety floor: at the maximums (8x6) it never drops below ~25px
  // on a small phone; prevents 0px keys if something measures 0 on a tick.
  s = Math.max(12, s)
  if (kioskFit.value !== s) kioskFit.value = s
}

/** Kiosk + free page (GridStack): the --bd-gs-unit unit must fit the
 *  viewport in width AND height so cells stay square.
 *  unit = min((availW - wrapPadX) / cols, (availH - wrapPadY - extraH) / total)
 *  with total = gsMaxRow (configured rows or real widget bottom, whichever
 *  already bounds dragging). extraH includes the viewport siblings in the
 *  stack plus the fixed kiosk-bar (an overlay reserving no space). */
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
  // Real free-wrap paddings; fallback 48 (24+24 desktop).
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
  // Viewport siblings inside the stack (breadcrumb, free-note...).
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
    // The kiosk bars are overlays (fixed on desktop, absolute on mobile):
    // the floor already reserves air by CSS, but the fit must subtract them from
    // the available height or the last row hides behind and looks "cut off".
    // There are two (navigation up + state down): the visible ones are summed.
    const bars = document.querySelectorAll?.('.kiosk-bar:not(.is-collapsed)') ?? []
    if (bars.length) {
      let barsH = 0
      bars.forEach?.((b) => {
        barsH += (b as HTMLElement).getBoundingClientRect?.().height ?? 0
      })
      if (barsH > 0) extraH += barsH + 24 * bars.length
      else extraH += 76 * bars.length
    }
  } catch { /* no measurable extra */ }
  const cols = Math.max(1, props.gridCols)
  const total = Math.max(1, gsMaxRow.value, props.gridRows)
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
    // The free wrap/container mount in the patch after the layoutMode change:
    // observe them here or the RO would never see them in kiosk+free.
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
  } catch { /* no ResizeObserver: window listeners take over */ }
  window.addEventListener('resize', updateKioskFit)
  window.addEventListener('orientationchange', updateKioskFit)
  try {
    window.visualViewport?.addEventListener('resize', updateKioskFit)
  } catch { /* old Safari */ }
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

// Kiosk + free: when the fit recomputes the unit, propagate it to the
// live GridStack instance without recreating it (recreating left the first
// widget full-width). Same call as the keySize watcher.
// (Down here because kioskFit/gsMaxRow are declared just above.)
watch(kioskFit, (unit) => {
  if (!props.kiosk || !isGsMode.value || !gs || unit == null) return
  try {
    if (typeof gs.cellHeight === 'function') gs.cellHeight(unit)
    else void nextTick().then(initGs)
  } catch { /* noop */ }
})
// The real bottom (gsMaxRow) changes with the widgets: the kiosk fit must
// refit the unit or a new 2x2 key would end up cut off.
watch(gsMaxRow, () => {
  if (props.kiosk && isGsMode.value) updateKioskFit()
})

/**
 * Resolving appearance is relatively expensive (environment + expressions + text).
 * The template queries several properties per key; caching by position avoids
 * re-evaluating the same rules repeatedly in a single render. The computed
 * keeps displayData/getButtonData reactivity (including displayTick).
 * Guarantee: displayData is called at most once per occupied position per
 * computed evaluation; the helpers (disp/bdata) only read the Maps.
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
  // Map read only: displayData is evaluated once per position in the
  // computed above. Never call props.displayData here (each template helper
  // would go through displayData -> getEnv + ev/intp again).
  const hit = displayDataByPosition.value.get(position)
  if (hit !== undefined) return hit
  return buttonDataByPosition.value.get(position) ?? props.getButtonData(position) ?? undefined
}

/** getButtonData is also read ~3 times per key: cache it by position. */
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
/** Custom image (`/assets/...` -> absolute against the API). GIFs animate on their own in <img>. */
const keyImage = (position: number) => {
  const rel = disp(position)?.iconImage
  return isAssetRef(rel) ? assetUrl(props.apiBase ?? '', rel) : ''
}
const keyEmoji = (position: number) => disp(position)?.emoji ?? ''
const keyTop = (position: number) => disp(position)?.textTop ?? ''
const keyBottom = (position: number) => disp(position)?.textBottom ?? ''
const keyDyn = (position: number) => disp(position)?.dynamicValue ?? bdata(position)?.dynamicValue ?? ''
/** Fixed-mode counter/badge (appearance -> `badge`): over the icon, without replacing it. */
const keyBadge = (position: number) => {
  const b = disp(position)?.badge ?? bdata(position)?.badge ?? ''
  const s = String(b ?? '').trim()
  return s === '' ? '' : (s.length > 4 ? `${s.slice(0, 3)}…` : s)
}
const keyFont = (position: number) => {
  return keyTextStyle(position)
}
/** Factory values: with them the classic CSS is respected
 *  (12px top, 11px bottom and title in theme color). Inline style is only
 *  injected when the user customizes. */
const FACTORY_FONT_SIZE = 14
const FACTORY_FONT_COLOR = '#e8e9eb'
/** Key text style: font size + color + optional emboss. */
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
/** Key marquee speed (seconds per lap). No value = default. */
const marqueeSpeedOf = (position: number): number => {
  const d = disp(position) as any
  const raw = d?.marqueeSpeed ?? (bdata(position) as any)?.marqueeSpeed
  // `marqueeSpeedFrom` already sanitizes 2-30 and falls back to the default (8 s).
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
  // Button's own background color (as in the classic UI)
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

/** Click on a dial: select only in edit mode (in use the dial is visual). */
const onDialClick = (index: number) => {
  // A drag that converted this press already rotated the dial:
  // the trailing click must not also select (item 250).
  if (dialDragMoved.value) {
    dialDragMoved.value = false
    return
  }
  if (props.mode !== 'edit' || props.kiosk) return
  emit('encoder-click', index)
}

/**
 * Horizontal dial drag (item 250, owner example model): pointer
 * capture on the whole card, texture follows the pointer 1:1
 * while dragging, ticks emit per 16px accumulated with the
 * fractional carry kept per dial across gestures. A press that
 * never passes the 6px threshold stays a plain click (select).
 * The plate previously had no dial drag handler at all.
 */
const DIAL_DRAG_PX_PER_TICK = 16
const DIAL_DRAG_THRESHOLD_PX = 6
const dialDrag = ref<null | { idx: number; startX: number; lastX: number; moved: boolean }>(null)
const dialTurn = ref<Record<number, number>>({})
const dialCarry = ref<Record<number, number>>({})
const dialDragMoved = ref(false)

const onDialPointerDown = (e: PointerEvent, idx: number) => {
  dialDrag.value = { idx, startX: e.clientX, lastX: e.clientX, moved: false }
  try {
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  } catch { /* capture is best-effort (jsdom/tests) */ }
}
const onDialPointerMove = (e: PointerEvent, idx: number) => {
  const d = dialDrag.value
  if (!d || d.idx !== idx) return
  if (!d.moved && Math.abs(e.clientX - d.startX) <= DIAL_DRAG_THRESHOLD_PX) return
  d.moved = true
  dialDragMoved.value = true
  const dx = e.clientX - d.lastX
  d.lastX = e.clientX
  dialTurn.value[idx] = (dialTurn.value[idx] ?? 0) + dx
  let carry = (dialCarry.value[idx] ?? 0) + dx
  const ticks = Math.trunc(carry / DIAL_DRAG_PX_PER_TICK)
  if (ticks !== 0) {
    carry -= ticks * DIAL_DRAG_PX_PER_TICK
    emit('encoder-rotate', idx, ticks)
  }
  dialCarry.value[idx] = carry
}
const onDialPointerUp = (_e: PointerEvent, idx: number) => {
  if (dialDrag.value?.idx === idx) dialDrag.value = null
}
const encoderLabel = (index: number): string => props.encoderLabels?.[index] ?? ''

const onKeyClick = (event: MouseEvent | KeyboardEvent, position: number) => {
  if (props.mode !== 'use') {
    emit('button-click', position)
    return
  }
  // (The long suppress is always consumed, even locked, so as not to
  // leave stale state.)
  if (suppressClickPos === position) {
    suppressClickPos = null
    return
  }
  // Locked key (run in progress): re-pressing is ignored.
  if (props.executingButtons.includes(position)) return
  // Use mode: the touch/mouse tap already went out via pointerup; the later click
  // is ignored. Only the keyboard (Enter/Space, no prior pointer) gets here.
  if (lastPointer.pos === position && Date.now() - lastPointer.t < 700) return
  if (isControlSurface(position) || !props.getButton(position)) return
  const el = event.currentTarget as HTMLElement | null
  playPressFx(el, 'click', { animations: animOn() })
  pressFeedback('click')
  emit('button-tap', position)
}

// Press: FX + configurable hold + multi-tap (Phase A+B).
// - pointerdown arms the hold only if the key has `long` content
//   (list or rule); when fulfilled it emits button-long-press and the click/tap
//   afterwards is consumed (suppressClickPos + holdFired).
// - pointerup counts the tap (340 ms window, max 3, per key) for immediate FX
//   and emits button-tap; the ENGINE decides click/double/triple.
// - With no long content there is no timer: direct tap, as before.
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
  // Primary button only: middle/secondary ignored (button > 0). Touch/stylus
  // can report button 0 or -1 per browser; both count.
  if (props.mode !== 'use' || (event.button !== undefined && event.button > 0)) return
  // Locked key (run in progress): re-pressing is ignored.
  if (props.executingButtons.includes(position)) return
  lastPointer.pos = position
  lastPointer.t = Date.now()
  if (suppressClickPos !== null && suppressClickPos !== position) suppressClickPos = null
  if (isControlSurface(position) || !props.getButton(position)) return
  downPos = position
  // Physical press gesture (hold-to-mute): always emitted in use mode; the
  // engine ignores it if the key has no press/touch-start content.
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
  // No lock guard here on purpose: pointerdown already filtered the
  // re-presses (downPos stays -1 and falls into the check below). If the
  // lock was set by THIS press (long just started the engine), the
  // up must complete its cleanup (holdFired) normally.
  if (downPos !== position) {
    // Released outside the key (already went through pointerleave/cancel).
    holdFired = false
    return
  }
  downPos = -1
  if (holdFired && holdPos === position) {
    holdFired = false
    return // the long press consumes the following tap
  }
  holdFired = false
  if (isControlSurface(position) || !props.getButton(position)) return
  // Physical release gesture (hold-to-mute): the engine ignores it if the key
  // has no release/touch-end content.
  emit('button-release', position)
  // Only counts with a prior pointerdown (avoids a double tap with the click).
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

/** Interactive control of the key. A surface action's presence
 *  decides the render, not a separate button type. The legacy
 *  `widget_type: 'volume'` (no action) is kept for compat. */
const controlActionOf = (position: number): any | undefined => {
  const btn = props.getButton(position) as any
  if (!btn) return undefined
  const found = findControlAction((bdata(position) as any)?.actions)
  if (found) return found
  if (btn.widget_type === 'volume') return { type: 'audio-mixer.volume-control', parameters: {} }
  return undefined
}
const isControlSurface = (position: number) => isGsMode.value && !!controlActionOf(position)
/** Plain<->control signature per widget: changing the surface replaces the handle NODE
 *  '.bd-key' (<button> <-> <div>), so GridStack drag must rebind
 *  even if the geometry (gsItems) does not change (e.g. the draft already
 *  shows the surface before the save resolves). */
const gsSurfaceSig = computed(() =>
  gsItems.value.map((b) => `${b.id}:${isControlSurface(b.position) ? 1 : 0}`).join('|')
)
watch(gsSurfaceSig, () => {
  if (!isGsMode.value || !gs) return
  void nextTick().then(adoptGsWidgets)
})
/** Target app of the volume control (empty = master). */
const volumeAppOf = (position: number): string | null => {
  const params = controlActionOf(position)?.parameters as any
  const app = params?.app
  if (typeof app === 'string' && app.trim()) return app.trim()
  const d = bdata(position) as any
  const legacy = d?.volumeApp ?? d?.app
  return typeof legacy === 'string' && legacy.trim() ? legacy.trim() : null
}

// Dragging a library action over a key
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
  // Drops over existing keys are handled by onDrop; do not create a second one.
  if ((event.target as HTMLElement).closest?.('.grid-stack-item')) return
  try {
    const raw = event.dataTransfer?.getData('application/json')
    if (!raw) return
    const data = JSON.parse(raw)
    if (!data?.type) return

    // GridStack converts the pointer point to cell coordinates,
    // including margins and area scroll.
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

// Arrow-key navigation between keys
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

// Context menu (right click) - also in Use mode: export/import.
// In kiosk there is no menu: direct run only.
const contextMenu = ref({ show: false, x: 0, y: 0, position: -1 })
const contextMenuItems = computed(() => {
  if (props.kiosk) {
    const button = props.getButton(contextMenu.value.position)
    return button
      ? [{ id: 'execute', label: t('bd.pressKey'), icon: Play, danger: false }]
      : []
  }
  const button = props.getButton(contextMenu.value.position)
  // t('bd.*') cannot be used outside the translated setup here, but the
  // component already imports `t` from useI18nStore: use it for labels.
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
  // In kiosk there are no menus: right click does nothing.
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

// Swapy - classic grid only; GridStack manages the resizable mode.
// Dynamic import: out of the initial chunk; the `vi.mock('swapy')` mock
// of the tests still intercepts this import.
const initializeSwapy = async () => {
  if ((props.layoutMode ?? 'classic') !== 'classic') return
  if (container.value && !swapy.value && props.mode === 'edit') {
    try {
      const { createSwapy } = await import('swapy')
      // The mode or container may have changed while loading.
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

// After a swap (state already synced + re-render), rebind Swapy to the DOM
const resyncSwapy = () => {
  if (props.mode !== 'edit') return
  swapy.value?.destroy()
  swapy.value = null
  // Remount the plate: the DOM Swapy left (hand-moved nodes) is
  // discarded and Vue rebuilds it from the optimistic state.
  domVersion.value += 1
  // The ref points at the new node only after the patch: if not there yet,
  // retry on the next tick instead of leaving the grid without Swapy.
  // (initializeSwapy is async due to the dynamic import: await it before
  // deciding whether to retry.)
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

// Grid content signature: Swapy is created with the grid empty (buttons
// arrive via API after mount) and its internal map would stay all
// `empty` forever: the first drag would operate on that stale map and the
// key would "snap back" to its place. On button/size change, rebind Swapy
// to the reconciled DOM. It is the only automatic resync: handleSwap no longer
// forces any on the happy path (it would fire twice).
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
