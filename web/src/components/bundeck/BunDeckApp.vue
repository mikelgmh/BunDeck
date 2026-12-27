<template>
  <div
    class="bundeck"
    :data-bd-pal="bdResolvedPalette"
    :data-anim="bdAnimations ? 1 : 0"
    :class="{ 'bd-dragging': false, 'bd-kiosk': kiosk }"
    :style="{
      '--bd-ks': (kiosk ? Math.max(bdKeySize, 96) : bdKeySize) + 'px',
      '--bd-rk': bdRadius + 'px',
      '--bd-br': (0.5 + 0.5 * bdBrightness / 100).toFixed(2),
      '--bd-lw': bdShowLeft ? '320px' : '52px',
      '--bd-rw': bdShowRight ? '400px' : '52px'
    }"
  >
    <!-- Sin permiso (direct LAN without invitation): covers the app so nothing
      is shown or operated; the host on localhost never sees it. -->
    <div v-if="lanApprovalPending" class="bd-noperm" role="alert" data-cy="lan-approval-pending">
      <div class="bd-noperm__card">
        <h1>⏳ {{ t('bd.lanApprovalPendingTitle') }}</h1>
        <p>{{ t('bd.lanApprovalPendingMsg') }}</p>
      </div>
    </div>
    <div v-else-if="lanApprovalDenied" class="bd-noperm" role="alert" data-cy="lan-approval-denied">
      <div class="bd-noperm__card">
        <h1>🔒 {{ t('bd.lanApprovalDeniedTitle') }}</h1>
        <p>{{ t('bd.lanApprovalDeniedMsg') }}</p>
      </div>
    </div>
    <div v-else-if="lanDenied" class="bd-noperm" role="alert" data-cy="lan-denied">
      <div class="bd-noperm__card">
        <h1>🔒 {{ t('bd.lanDeniedTitle') }}</h1>
        <p>{{ t('bd.lanDeniedMsg') }}</p>
        <p class="bd-hint">{{ t('bd.lanDeniedHint') }}</p>
        <!-- Escape to the relay (LAN fast-path with expired/used invitation):
          only SHOWS the code + copy; never redirects on its own (anti-loop).
          No invented domain: the LAN does not know the relay domain. -->
        <div v-if="lanRelayFallback" class="bd-noperm__fallback" data-cy="lan-relay-fallback">
          <p class="bd-hint">{{ t('bd.lanDeniedRelayFallback', { code: lanRelayFallback }) }}</p>
          <p class="bd-lan-link-row">
            <code class="bd-mono" data-cy="lan-relay-fallback-code">{{ lanRelayFallback }}</code>
            <button class="bd-btn" type="button" data-cy="lan-relay-fallback-copy" @click="copyRelayFallback">{{ relayFallbackCopied ? t('bd.lanDeniedRelayCopied') : t('bd.copy') }}</button>
          </p>
        </div>
      </div>
    </div>
    <!-- Relay tunnel with a dead session (restart, 24h expiry or daemon
      down): covers the app instead of leaving an empty grid; reloading retries
      (the session restores itself when the daemon reconnects). -->
    <div v-else-if="isTunnelRoute && tunnelSessionInvalid" class="bd-noperm" role="alert" data-cy="tunnel-gone">
      <div class="bd-noperm__card">
        <h1>{{ tunnelSessionInvalid === 'daemon-offline' ? '📡' : '🔒' }} {{ t('bd.tunnelGoneTitle') }}</h1>
        <p>{{ t('bd.tunnelGoneMsg') }}</p>
        <p class="bd-hint">{{ t('bd.tunnelGoneHint') }}</p>
        <p v-if="tunnelSessionInvalid === 'daemon-offline' && tunnelRetrying" class="bd-hint" data-cy="tunnel-retrying">
          {{ t('bd.tunnelGoneRetrying', { n: tunnelRetryAttempts }) }}
        </p>
        <button class="bd-btn bd-pri" type="button" @click="() => location.reload()">{{ t('bd.reload') }}</button>
      </div>
    </div>
    <template v-if="!lanDenied && !(isTunnelRoute && tunnelSessionInvalid)">
    <TitleBar v-if="!kiosk" />
    <header v-if="!kiosk" class="bd-top">
      <div class="bd-brand">
        <svg class="bd-mark" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="bdg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4d9a8"/><stop offset=".6" stop-color="#e3b77a"/><stop offset="1" stop-color="#c98f52"/></linearGradient></defs><ellipse cx="32" cy="55" rx="21" ry="4" opacity=".2"/><path d="M7 40c0-18 10-29 25-29s25 11 25 29c0 9-7 14-25 14S7 49 7 40" fill="url(#bdg)"/><path d="M14 27c3-8 9-12 16-13" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="3" stroke-linecap="round"/><ellipse cx="19" cy="42" rx="3.5" ry="2.5" fill="#e0806a" opacity=".5"/><ellipse cx="45" cy="42" rx="3.5" ry="2.5" fill="#e0806a" opacity=".5"/><circle cx="24" cy="37" r="2.6" fill="#33200f"/><circle cx="40" cy="37" r="2.6" fill="#33200f"/><path d="M28 42c2 3 6 3 8 0" fill="none" stroke="#33200f" stroke-width="2" stroke-linecap="round"/></svg>
        <span>{{ t('bd.brand') }}</span>
      </div>
      <span
        class="bd-status"
        :class="{ 'bd-on': isConnected }"
        role="status"
        :title="isConnected ? t('bd.connected') : t('bd.disconnected')"
        :aria-label="isConnected ? t('bd.connected') : t('bd.disconnected')"
        data-cy="bd-connection-status"
      ><i aria-hidden="true"></i></span>
      <span
        v-if="isTunnelRoute"
        class="bd-status"
        :class="{ 'bd-on': rtcStatus === 'connected' }"
        role="status"
        :title="rtcStatus === 'connected' ? 'WebRTC P2P conectado' : rtcStatus === 'signaling' ? 'WebRTC conectando…' : 'Relay (fallback)'"
        data-cy="bd-rtc-status"
      >{{ rtcStatus === 'connected' ? 'P2P' : rtcStatus === 'signaling' ? '…' : 'Relay' }}</span>
      <div class="bd-tabs" role="tablist" :aria-label="t('bd.secProfiles')">
        <div
          v-for="profile in profiles"
          :key="profile.id"
          class="bd-tabwrap"
          :class="{ 'bd-active': profile.id === selectedProfile }"
        >
          <button
            role="tab"
            class="bd-tab"
            :aria-selected="profile.id === selectedProfile"
            @click="handleProfileChange(profile.id)"
            data-cy="bd-profile-tab"
          >
            {{ profile.name }}
          </button>
          <button
            class="bd-tabmenu-btn"
            :title="t('bd.profileMenu')"
            :aria-label="`${t('bd.profileMenu')}: ${profile.name}`"
            :aria-expanded="profileMenuOpen === profile.id"
            aria-haspopup="menu"
            @click.stop="toggleProfileMenu($event, profile.id)"
            :data-cy="`bd-profile-menu-${profile.id}`"
          >
            <Ellipsis :size="14" stroke-width="2" aria-hidden="true" />
          </button>
        </div>
        <button
          role="tab"
          class="bd-tab"
          :aria-selected="false"
          :title="t('bd.newProfile')"
          :aria-label="t('bd.newProfile')"
          @click="openProfileCreate()"
          data-cy="bd-profile-add"
        >
          <Plus :size="16" stroke-width="1.75" aria-hidden="true" />
        </button>
      </div>
      <!-- The menu lives in the header, OUTSIDE .bd-tabs (overflow-x:auto):
        inside, the absolute positioning was clipped and the click seemed to do
        nothing. By staying under .bundeck it inherits the theme variables. -->
      <div
        v-if="profileMenuOpen && profileMenuProfile && profileMenuPos"
        class="bd-menu bd-profile-menu-portal"
        role="menu"
        data-cy="bd-profile-menu"
        :style="{ position: 'fixed', left: profileMenuPos.left + 'px', top: profileMenuPos.top + 'px', zIndex: 200 }"
        @keydown="onProfileMenuKey"
      >
        <button role="menuitem" data-cy="bd-profile-rename" @click="openProfileRename(profileMenuProfile)">
          <Pencil :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.rename') }}</span>
        </button>
        <button role="menuitem" data-cy="bd-profile-duplicate" @click="onProfileDuplicateMenu(profileMenuProfile.id)">
          <Copy :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.duplicate') }}</span>
        </button>
        <button
          role="menuitem"
          data-cy="bd-profile-export"
          :disabled="profileBackupBusy"
          @click="onProfileExportMenu(profileMenuProfile)"
        >
          <Download :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.exportProfile') }}</span>
        </button>
        <button
          role="menuitem"
          data-cy="bd-profile-import"
          :disabled="profileBackupBusy"
          @click="onProfileImportMenu()"
        >
          <Upload :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.importProfile') }}</span>
        </button>
        <button
          role="menuitem"
          class="bd-dng"
          data-cy="bd-profile-delete"
          :disabled="profiles.length < 2"
          @click="onProfileDeleteMenu(profileMenuProfile)"
        >
          <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.delete') }}</span>
        </button>
      </div>
      <input
        ref="profileImportInput"
        type="file"
        accept=".json,application/json"
        class="bd-hidden-file"
        data-cy="bd-profile-import-input"
        aria-hidden="true"
        tabindex="-1"
        @change="onProfileImportFile"
      />
      <button class="bd-ibtn" :title="t('bd.plugins')" :aria-label="t('bd.plugins')" @click="settingsDialog?.show('plugins')" data-cy="bd-open-plugins">
        <Puzzle :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
      <button class="bd-ibtn" :title="t('bd.secWebhooks')" :aria-label="t('bd.secWebhooks')" @click="settingsDialog?.show('webhooks')" data-cy="bd-open-webhooks">
        <Webhook :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
      <button
        class="bd-ibtn"
        :title="t('bd.secDevices')"
        :aria-label="t('bd.secDevices')"
        @click="settingsDialog?.show('devices')"
        data-cy="bd-open-device"
        style="position: relative"
      >
        <Monitor :size="20" stroke-width="1.75" aria-hidden="true" />
        <i class="bd-dot" :class="{ 'bd-ok': deviceConnected }" style="position: absolute; top: 4px; right: 4px" aria-hidden="true"></i>
      </button>
      <button
        v-if="!isIPhone"
        class="bd-ibtn"
        :title="isFullscreen ? t('bd.exitFullscreen') : t('bd.fullscreen')"
        :aria-label="isFullscreen ? t('bd.exitFullscreen') : t('bd.fullscreen')"
        @click="toggleFullscreen"
        data-cy="bd-fullscreen"
      >
        <Minimize2 v-if="isFullscreen" :size="20" stroke-width="1.75" aria-hidden="true" />
        <Maximize2 v-else :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
      <button class="bd-ibtn" :title="t('bd.openOnMobile')" :aria-label="t('bd.openOnMobile')" @click="qrDialog?.show()" data-cy="bd-open-qr">
        <QrCode :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
      <div style="position: relative">
        <button
          ref="headerMenuBtn"
          class="bd-ibtn"
          :title="t('bd.moreOptions')"
          :aria-label="t('bd.moreOptions')"
          aria-haspopup="menu"
          :aria-expanded="headerMenuOpen"
          @click="headerMenuOpen = !headerMenuOpen"
          @keydown="onHeaderMenuBtnKey"
          data-cy="bd-open-key-menu"
        >
          <Ellipsis :size="20" stroke-width="1.75" aria-hidden="true" />
        </button>
        <div v-if="headerMenuOpen" class="bd-menu" role="menu" style="right: 0; left: auto; top: calc(100% + 4px)" @keydown="onHeaderMenuKey">
          <button role="menuitem" :disabled="!canExportSelected" @click="onHeaderMenuAction('export')">
            <FileUp :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.exportKey') }}</span>
          </button>
          <button role="menuitem" @click="onHeaderMenuAction('import')">
            <FileDown :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.importKey') }}</span>
          </button>
        </div>
      </div>
      <button
        v-if="updatePendingVersion || updateAvailableVersion || updateDownloading"
        class="bd-ibtn bd-update-badge"
        :class="{ 'bd-downloading': updateDownloading }"
        style="position: relative"
        :title="updateBadgeTitle"
        :aria-label="updateBadgeTitle"
        @click="openSystemUpdateFromNav"
        data-cy="bd-update-badge"
      >
        <svg v-if="updateDownloading && updateDownloadPct !== null" class="bd-ring" viewBox="0 0 28 28" width="26" height="26" aria-hidden="true">
          <circle cx="14" cy="14" r="11" fill="none" stroke="var(--bd-ln)" stroke-width="3.5" />
          <circle
            cx="14" cy="14" r="11" fill="none" stroke="var(--bd-ac)" stroke-width="3.5"
            stroke-linecap="round" :stroke-dasharray="RING_C" :stroke-dashoffset="ringOffset(updateDownloadPct)"
            transform="rotate(-90 14 14)"
          />
          <text x="14" y="14.5" text-anchor="middle" dominant-baseline="central" class="bd-ring-pct">{{ updateDownloadPct }}%</text>
        </svg>
        <LoaderCircle v-else-if="updateDownloading" :size="16" class="bd-spin" aria-hidden="true" />
        <Download v-else :size="20" stroke-width="1.75" aria-hidden="true" />
        <i v-if="!updateDownloading" class="bd-dot bd-warn" style="position: absolute; top: 4px; right: 4px" aria-hidden="true"></i>
      </button>
      <button class="bd-ibtn" :title="t('bd.settings')" :aria-label="t('bd.settings')" @click="settingsDialog?.show()" data-cy="bd-open-settings">
        <Settings :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
    </header>

    <TunnelTransportBanner
      v-if="isTunnelRoute && !kiosk && showTransportBanner && !showTransportModal && (rtcStatus === 'connected' || rtcStatus === 'fallback')"
      :status="rtcStatus"
      @dismiss="showTransportBanner = false"
    />

    <TunnelConnectDialog
      v-if="showTransportModal"
      :status="rtcStatus"
      @dismiss="transportModalDismissed = true"
    />

    <main class="bd-main">
      <aside v-if="!kiosk" id="bd-drw" class="bd-side" :class="{ 'bd-collapsed': !bdShowLeft }" :aria-label="t('bd.libraryLabel')">
        <div v-if="bdShowLeft">
          <ActionsPanel
            ref="actionsPanel"
            :plugins="plugins"
            :detailed="pluginsDetailed"
            @action-pick="onActionPick"
            @action-logs="(p) => onActionTypeLogs(p)"
            @open-plugin-settings="(id) => openPluginSettings(id, 'settings')"
            @open-plugin-instructions="(id) => openPluginSettings(id, 'instructions')"
            @enable-plugin="onEnablePlugin"
          />
        </div>
        <div v-else class="bd-collapsed-hit" aria-hidden="true"></div>
        <button
          class="bd-edge bd-edge-r"
          @click="bdSetPanels(!bdShowLeft, bdShowRight)"
          :title="bdShowLeft ? t('bd.collapseRight') : t('bd.expandRight')"
          :aria-label="bdShowLeft ? t('bd.collapseRight') : t('bd.expandRight')"
          :aria-expanded="bdShowLeft"
          :data-cy="bdShowLeft ? 'bd-collapse-left' : 'bd-expand-left'"
        >
          <PanelLeftClose v-if="bdShowLeft" :size="20" stroke-width="1.75" aria-hidden="true" />
          <PanelLeftOpen v-else :size="20" stroke-width="1.75" aria-hidden="true" />
        </button>
      </aside>

      <StageBoard
        :grid-cols="gridCols"
        :grid-rows="gridRows"
        :key-size="kiosk ? Math.max(bdKeySize, 96) : bdKeySize"
        :layout-mode="pageLayoutMode"
        :selected-button="selectedButton"
        :executing-buttons="busyUnion"
        :button-config="buttonConfig"
        :get-button="getButton"
        :all-buttons="currentButtons"
        :get-button-data="getButtonData"
        :display-data="(pos: number) => engine.resolveDisplay(pos)"
        :mode="mode"
        :kiosk="kiosk"
        :api-base="API_BASE"
        :label-mode="bdLabelMode"
        :current-pages="currentPages"
        :current-page="currentPage"
        :nav-trail="navTrail"
        :profile-name="currentProfile?.name ?? ''"
        :profile-data="(currentProfile as any)?.data"
        :devices="devStore.devices.value"
        :assignments="devStore.assignments.value"
        :hw-connected="devStore.hwStatus.value.connected"
        :preview-device-id="previewDeviceId"
        :busy="pageBusy"
        :long-press-ms="bdLongPressMs"
        :encoder-count="encoderCount"
        :selected-encoder="selectedEncoder"
        :has-touch-strip="hasTouchStrip"
        :encoder-labels="encoderLabels"
        @encoder-click="selectEncoder"
        @encoder-rotate="onEncoderRotate"
        @button-click="(pos) => selectButton(pos)"
        @button-execute="(pos) => onExecute(pos)"
        @button-long-press="(pos) => engine.execKey(pos, 'long')"
        @button-tap="(pos) => engine.tapKey(pos)"
        @button-press="(pos) => engine.execKey(pos, 'touch-start')"
        @button-release="(pos) => engine.execKey(pos, 'touch-end')"
        @button-delete="(pos) => onDeleteButton(pos)"
        @button-duplicate="(pos) => onDuplicateKeyAt(pos)"
        @swap="handleSwap"
        @grid-size-change="onGridSizeChange"
        @mode-change="(m) => setMode(m)"
        @kiosk-enter="enterKiosk"
        @layout-mode-change="onLayoutModeChange"
        @layout-change="onGsLayoutChange"
        @gs-add="onGsAdd"
        @action-drop-empty="onGsActionDrop"
        @page-select="onPageSelectGuard"
        @page-create="onPageCreate"
        @page-delete="onPageDelete"
        @page-rename="onPageRename"
        @nav-back="onNavBack"
        @action-drop="onActionDrop"
        @button-export="(pos) => openExport(pos)"
        @button-import="(pos) => openImport(pos)"
        @button-logs="(pos) => onButtonLogs(pos)"
        @device-assign="onDeviceAssign"
        @device-add-screen="onDeviceAddScreen"
        @device-add-page="onDeviceAddPage"
        @preview-device-change="onPreviewDeviceChange"
        @manage-devices="() => settingsDialog?.show('devices')"
      />

      <aside v-if="!kiosk" id="bd-ins" class="bd-side" :class="{ 'bd-collapsed': !bdShowRight }" :aria-label="t('bd.inspectorLabel')">
        <div v-if="bdShowRight">
          <EncoderInspector
            v-if="selectedEncoder !== null"
            :encoder-index="selectedEncoder"
            :data="encoderData"
            :plugins="plugins"
            :available-pages="availablePages"
            :api-base="API_BASE"
            :has-touch-strip="hasTouchStrip"
            :test-result="encoderTestResult"
            @update="onEncoderUpdate"
            @open-palette="(path) => openPalette(path)"
            @test="onTestEncoder"
            @test-action="(key, idx) => onTestEncoderAction(key, idx)"
            @open-plugin-settings="(id) => openPluginSettings(id, 'settings')"
          />
          <KeyInspector
            v-else
            :mode="mode"
            :selected-position="selectedButton"
            :has-button="!!(selectedButton !== null && getButton(selectedButton))"
            :row="selectedButton !== null ? Math.floor(selectedButton / gridCols) : 0"
            :col="selectedButton !== null ? selectedButton % gridCols : 0"
            :button-config="buttonConfig"
            :button-id="selectedButton !== null ? (getButton(selectedButton)?.id ?? null) : null"
            :can-undo="keyCanUndo"
            :can-redo="keyCanRedo"
            :plugins="plugins"
            :available-pages="availablePages"
            :profile-name="currentProfile?.name ?? ''"
            :page-name="currentPage?.name ?? ''"
             :api-base="API_BASE"
            @update-field="onUpdateField"
            @update-action-param="(i, k, v) => updateActionParameter(i, k, v)"
            @remove-action="removeAction"
            @reorder-actions="(actions) => reorderActions(actions)"
            @focus-library="focusLibrary"
            @open-palette="(path) => openPalette(path)"
            @test="onTest"
            @test-action="(kind, idx) => onTestAction(kind, idx)"
            @toggle-disabled="onToggleDisabled"
            @copy-key="onCopyKey"
            @paste-key="onPasteKey"
            @duplicate-key="onDuplicateKey"
            @undo="onUndoKey"
            @redo="onRedoKey"
            @clear="onClearKey"
            @export-key="openExport(selectedButton ?? undefined)"
            @import-key="openImport(selectedButton ?? undefined)"
            @view-logs="onKeyViewLogs"
            @action-logs="(p) => onKeyActionLogs(p)"
            @open-icon-picker="openIconPicker"
            @open-look-icon="(i) => openLookIconPicker(i)"
            @open-plugin-settings="(id) => openPluginSettings(id, 'settings')"
            @clear-image="onClearImage"
            @action-drop-selected="onActionDropSelected"
          />
        </div>
        <div v-else class="bd-collapsed-hit" aria-hidden="true"></div>
        <button
          class="bd-edge bd-edge-l"
          @click="bdSetPanels(bdShowLeft, !bdShowRight)"
          :title="bdShowRight ? t('bd.collapseLeft') : t('bd.expandLeft')"
          :aria-label="bdShowRight ? t('bd.collapseLeft') : t('bd.expandLeft')"
          :aria-expanded="bdShowRight"
          :data-cy="bdShowRight ? 'bd-collapse-right' : 'bd-expand-right'"
        >
          <PanelRightClose v-if="bdShowRight" :size="20" stroke-width="1.75" aria-hidden="true" />
          <PanelRightOpen v-else :size="20" stroke-width="1.75" aria-hidden="true" />
        </button>
      </aside>
    </main>

    <!-- Kiosk mode: grid + bottom bar only (replaces the caption and the
      top controls). Discreet exit (bar buttons +
      triple-tap on the top-right corner + Escape), with
      confirmation. The connection LED is single (kconn/kled). -->
    <template v-if="kiosk">
      <div
        class="bd-kiosk-corner"
        data-cy="bd-kiosk-corner"
        :title="t('bd.kioskHint')"
        aria-hidden="true"
        @click="onKioskCornerTap"
      ></div>
      <KioskBarShell
        bar-id="kbartop"
        position="top-left"
        :collapsed="kioskTopCollapsed"
        collapse-cy="bd-kiosk-topcollapse"
        :collapse-label="t('bd.kioskBarCollapse')"
        :expand-label="t('bd.kioskBarExpand')"
        :aria-label="t('bd.kioskNavBar')"
        @toggle="kioskTopCollapsed = !kioskTopCollapsed"
      >
        <KioskNavBar
          :profiles="profiles"
          :pages="availablePages"
          :selected-profile-id="selectedProfile"
          :selected-page-id="currentPage?.id ?? null"
          :profiles-label="t('bd.kioskProfiles')"
          :pages-label="t('bd.kioskPages')"
          :no-profiles-label="t('bd.kioskNoProfiles')"
          :no-pages-label="t('bd.kioskNoPages')"
          @select-profile="(id) => selectProfile(id)"
          @select-page="(id) => selectPage(id)"
        />
      </KioskBarShell>
      <KioskBarShell
        bar-id="kbar"
        position="bottom"
        :collapsed="kioskBarCollapsed"
        collapse-cy="bd-kiosk-barcollapse"
        :collapse-label="t('bd.kioskBarCollapse')"
        :expand-label="t('bd.kioskBarExpand')"
        :aria-label="t('bd.kioskExit')"
        @toggle="kioskBarCollapsed = !kioskBarCollapsed"
      >
        <button
          type="button"
          class="kconn"
          :data-cy="isTunnelRoute ? 'bd-kiosk-rtc' : 'bd-kiosk-conn'"
          :data-transport="kioskTransport"
          :title="kioskConnTitle"
          :aria-label="kioskConnTitle"
          aria-haspopup="dialog"
          @click="openKioskConn"
        >
          <span class="kled" :class="kioskTransport" aria-hidden="true"></span>
          <span>{{ kioskConnLabel }}</span>
        </button>
        <span class="kiosk-sep" aria-hidden="true"></span>
        <div
          id="kmarq"
          ref="kmarqRef"
          class="kmarquee"
          :class="{ 'is-static': !kioskMarqueeScroll }"
          role="marquee"
          :aria-label="kioskMarquee"
        >
          <div class="kmarquee-group"><span>{{ kioskMarquee }}</span></div>
          <div class="kmarquee-group" aria-hidden="true"><span>{{ kioskMarquee }}</span></div>
        </div>
        <span class="kiosk-sep" aria-hidden="true"></span>
        <span
          class="bd-kiosk-wake"
          data-cy="bd-kiosk-wake"
          :data-wake="wakeStatus"
          :title="wakeTitle"
          aria-hidden="true"
        ><i aria-hidden="true"></i></span>
        <button
          class="kiosk-btn"
          data-kfs=""
          data-cy="bd-kiosk-fullscreen"
          :title="t('bd.kioskFullscreen')"
          :aria-label="t('bd.kioskFullscreen')"
          @click="onKioskFullscreen"
        >
          <Minimize2 v-if="isFullscreen" :size="16" stroke-width="1.75" aria-hidden="true" />
          <Maximize2 v-else :size="16" stroke-width="1.75" aria-hidden="true" />
          <span>{{ t('bd.kioskFullscreen') }}</span>
        </button>
        <button
          class="kiosk-btn exit"
          data-kexit=""
          data-cy="bd-kiosk-exit"
          :title="t('bd.kioskExit')"
          :aria-label="t('bd.kioskExit')"
          @click="() => requestKioskExit('button')"
        >
          <LogOut :size="16" stroke-width="1.75" aria-hidden="true" />
          <span>{{ t('bd.kioskExit') }}</span>
        </button>
      </KioskBarShell>
      <KioskConnDialog
        v-if="kioskConnOpen"
        :entries="kioskConnEntries"
        :transport-label="kioskConnLabel"
        :tone="kioskTransport"
        :ws-ok="isConnected"
        @dismiss="kioskConnOpen = false"
      />
    </template>

    <SettingsDialog
      ref="settingsDialog"
      :current-locale="currentLocale"
      :show-updates="hasElectrobunUpdater"
      :profiles="profiles"
      :plugins="plugins"
      :detailed="pluginsDetailed"
      :busy-id="pluginBusyId"
      :uploading="pluginUploading"
      :mcp-url="mcpServerUrl"
      :mcp-tokens="mcpTokens"
      :mcp-secret="mcpNewSecret"
      :mcp-scopes="mcpScopes"
      :install-progress="installProgress"
      :ws-connected="isConnected"
      :ws-url="WS_URL"
      :active-profile-id="selectedProfile"
      :plugin-updates="pluginUpdates"
      :plugin-updates-loading="pluginUpdatesLoading"
      :plugin-updates-checked-at="pluginUpdatesCheckedAt"
      @language-changed="switchLanguage"
      @streamdeck-connected="onSdConnected"
      @streamdeck-disconnected="onSdDisconnected"
      @check-updates="showUpdateModal"
      @check-plugin-updates="onCheckPluginUpdates"
      @profile-updated="(id, updates) => handleProfileUpdate(id, updates)"
      @profile-deleted="(id) => handleProfileDeleted(id)"
      @profile-created="() => handleProfileCreate()"
      @profile-duplicated="(id) => handleProfileDuplicate(id)"
      @activate-profile="(id) => handleAutoActivate(id)"
      @update-status-changed="refreshUpdateBadge"
      @open-plugin-settings="(id) => openPluginSettings(id, 'settings')"
      @streamdeck-imported="() => loadProfiles().catch(() => {})"
      @backup-restored="() => loadProfiles().catch(() => {})"
      @gallery-installed="() => loadProfiles().catch(() => {})"
      @toggle-plugin="onTogglePlugin"
      @remove-plugin="(id, name) => onRemovePlugin(id, name)"
      @install-file="onInstallFile"
      @install-url="onInstallUrl"
      @update-plugin="onUpdatePlugin"
      @rollback-plugin="onRollbackPlugin"
      @reload-plugin="onReloadPlugin"
      @create-mcp-token="onCreateMcpToken"
      @update-mcp-token="onUpdateMcpToken"
      @revoke-mcp-token="onRevokeMcpToken"
      @dismiss-install-progress="clearInstallProgress"
      @notify="(msg, undo) => bdShowToast(msg, undo)"
      @open-welcome="openWelcome"
    />

    <PluginSettingsDialog
      ref="pluginSettingsDialog"
      :api-base="`${API_BASE}`"
      :plugins="plugins"
      :detailed="pluginsDetailed"
      @saved="loadPlugins"
      @notify="(msg) => bdShowToast(msg)"
    />

    <IconPickerDialog
      ref="iconPickerDialog"
      :current="buttonConfig.icon ?? ''"
      :current-image="buttonConfig.iconImage ?? ''"
      :api-base="API_BASE"
      :action-type="iconSuggestActionType"
      @pick="(name) => onIconPick(name)"
      @pick-image="(url) => onPickImage(url)"
      @clear-image="onClearImage"
    />

    <QrDialog ref="qrDialog" @notify="(msg) => bdShowToast(msg)" />

    <PressLogsDialog ref="pressLogsDialog" :api-base="API_BASE" />

    <ActionCommandPalette
      ref="palette"
      :plugins="plugins"
      :detailed="pluginsDetailed"
      :encoder-mode="palettePath.startsWith('encoder:')"
      @pick="onPalettePick"
      @open-plugin-settings="(id) => openPluginSettings(id, 'settings')"
      @enable-plugin="onEnablePlugin"
      @close="palettePath = 'acts'"
    />

    <KeyIoDialog
      ref="ioDialog"
      :mode="ioMode"
      :export-text="ioExportText"
      :export-intro="ioExportIntro"
      :needs-plugins="ioExportNeeds"
      :import-text="ioImportText"
      :import-intro="ioImportIntro"
      :parse-error="ioParseError"
      :summary="ioParsed"
      :plugin-rows="ioPluginRows"
      :vars-info="ioVarsInfo"
      :missing-count="ioMissing.length"
      :can-place="ioTargetPos !== null"
      :will-replace="ioWillReplace"
      :can-import="ioCanImport"
      :target-label="ioTargetLabel"
      @copy="onIoCopy"
      @update:text="(txt) => onIoText(txt)"
      @file="(f) => onIoFile(f)"
      @install-plugin="(id) => onIoInstallPlugin(id)"
      @install-all="onIoInstallAll"
      @confirm="onIoConfirm"
    />

    <UpdateModal
      v-if="hasElectrobunUpdater"
      ref="updateModal"
      :currentVersion="currentVersion"
      :latestVersion="latestVersion"
      :updateInfo="updateInfo"
      :isChecking="isCheckingUpdate"
      :isUpdating="isUpdating"
      :updateResult="updateResult"
      @check-for-updates="checkForUpdates"
      @start-update="startUpdate"
    />

    <IosWarningDialog />

    <StreamDeckConflictDialog ref="sdConflictDialog" />

    <WelcomeDialog ref="welcomeDialog" @imported="loadProfiles().catch(() => {})" />

    <dialog ref="confirmDialog" class="bd-confirm" :aria-label="confirmTitle">
      <h2>{{ confirmTitle }}</h2>
      <p>{{ confirmMsg }}</p>
      <div class="bd-confirm-actions">
        <button class="bd-btn" @click="resolveConfirm(false)">{{ t('bd.cancel') }}</button>
        <button class="bd-btn bd-pri" @click="resolveConfirm(true)">{{ confirmOk }}</button>
      </div>
    </dialog>

    <dialog ref="presetDialog" class="bd-confirm" :aria-label="t('bd.presetDlgTitle')" @close="onPresetDialogClosed">
      <h2>{{ t('bd.presetDlgTitle') }}</h2>
      <p>{{ presetDlgMsg }}</p>
      <div class="bd-confirm-actions">
        <button class="bd-btn" data-cy="bd-preset-dlg-ignore" @click="resolvePreset('ignore')">{{ t('bd.presetIgnore') }}</button>
        <button v-if="presetDlgHasLooks" class="bd-btn bd-dng" data-cy="bd-preset-dlg-replace" @click="resolvePreset('replace')">{{ t('bd.presetReplace') }}</button>
        <button class="bd-btn bd-pri" data-cy="bd-preset-dlg-add" @click="resolvePreset('add')">{{ t('bd.presetAdd') }}</button>
      </div>
    </dialog>

    <dialog ref="profileNameDialog" class="bd-confirm" :aria-label="profileDialogTitle" @close="onProfileDialogClosed">
      <h2>{{ profileDialogTitle }}</h2>
      <div class="bd-confirm-body">
        <label class="bd-fld">
          <span class="bd-lb">{{ t('bd.profileName') }}</span>
          <input
            ref="profileNameInput"
            class="bd-inp"
            type="text"
            :value="profileDialogName"
            :placeholder="t('bd.profileNamePh')"
            data-cy="bd-profile-name-input"
            maxlength="80"
            @input="profileDialogName = ($event.target as HTMLInputElement).value"
            @keydown.enter.prevent="confirmProfileDialog()"
            @keydown.escape.prevent="closeProfileDialog()"
          />
        </label>
        <p v-if="profileDialogError" class="bd-err" role="alert">{{ profileDialogError }}</p>
      </div>
      <div class="bd-confirm-actions">
        <button class="bd-btn" @click="closeProfileDialog()">{{ t('bd.cancel') }}</button>
        <button class="bd-btn bd-pri" :disabled="!profileDialogName.trim()" data-cy="bd-profile-name-confirm" @click="confirmProfileDialog()">{{ profileDialogMode === 'create' ? t('bd.create') : t('bd.save') }}</button>
      </div>
    </dialog>

    <div v-if="bdToast" class="bd-toast bd-on" role="status" aria-live="polite">
      <span>{{ bdToast.message }}</span>
      <button v-if="bdToast.undo" @click="doUndo">{{ t('bd.undo') }}</button>
    </div>
    <div v-if="sdDropActive" class="bd-drop-veil" data-cy="bd-sd-drop-overlay" aria-hidden="true">
      <div class="bd-drop-veil__card">
        <h2>{{ t('bd.sdDropTitle') }}</h2>
        <p>{{ t('bd.sdDropHint') }}</p>
      </div>
    </div>
    <!-- Idle veil (web/remote): opacity based on idle minutes. -->
    <BdIdleVeil />
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick, defineAsyncComponent } from 'vue'
import { Plus, Puzzle, Webhook, Maximize2, Minimize2, ChevronLeft, ChevronRight, QrCode, Settings, Monitor, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Ellipsis, FileUp, FileDown, Pencil, Copy, Trash2, Download, Upload, LogOut, LoaderCircle } from 'lucide-vue-next'
import { useStreamDeck, ensureDefaultIcon } from '../../composables/useStreamDeck'
import { useI18nStore } from '../../composables/useI18n'
import {
  bdResolvedPalette, bdLabelMode, bdKeySize, bdRadius, bdBrightness, bdAnimations, bdLongPressMs,
  bdShowLeft, bdShowRight, bdSetPanels, bdToast, bdShowToast, bdHideToast, initAppearanceSync,
  refreshAppearanceFromServer
} from '../../composables/useBunDeckUi'
import { cleanKey, collectPageIds, parseSharedDoc, firstFreePosition, type SharedDoc } from '../../composables/useKeyShare'
import {
  fetchProfileBackup, triggerJsonDownload, safeProfileFilename, isProfileBackup,
  cloneBackupAsCopy, validateProfileBackup, restoreProfileBackup,
} from '../../composables/useProfileBackup'
import { planFreeCell, clampDropCell, gridResizeFits } from '../../composables/useDeckLayouts'
import {
  actionTypeSurfaceKind, findActionAdata, findControlAction, isControlAction, controlComponentOf
} from '../../composables/useActionPresentation'
import {
  importStreamDeckFile, extractProfileFiles, hasFileDrag, summarizeImportPlan,
} from '../../composables/useStreamDeckImport'
import { createKeyEngine, keyUsedVars } from '../../composables/useKeyEngine'
import { loadUnassignedToastPref, shouldShowUnassignedToast, keypadPageKeys } from '../../composables/useKeypads'
import {
  parseKioskFromLocation,
  withKioskParam,
  withoutKioskParam,
  guardModeChange,
  isTripleTap,
  marqueeOverflows,
  requestFullscreen,
  type KioskExitReason,
} from '../../composables/useKiosk'
import { useKioskWakeLock } from '../../composables/useKioskWakeLock'
import { getTunnelToken } from '../../composables/useTunnel'
import { kioskTransportLabelKey } from '../../utils/kioskTransport'
import { readLanProbe, type ConnEntry } from '../../utils/kioskConnLog'
import { getRtcSingleton } from '../../composables/useRemoteRtc'
import {
  getActionsForKind,
  setActionsForKind,
  type PressKind,
} from '../../composables/usePressActions'
import { applySingleActionDefaults } from '../../composables/useActionDefaults'
import { isButtonDisabled } from '../../utils/buttonState'
import {
  ButtonHistory,
  cloneButtonData,
  copyButtonToClipboard,
  hasClipboard,
  takeClipboardCopy,
} from '../../composables/useButtonHistory'
import { OPEN_ACTION_SETTINGS_EVENT } from '../../composables/useOpenActionSettings'
import { vars, onVarChange, getVar, importVar, removeVar } from '../../composables/useVars'
import { presetOfferFor, mergePresetLooks, cleanLooksList, resolvePresetLooks, upgradeHaLooksForEntity, keyActionsOf } from '../../composables/useExposedVariables'
import {
  useDevices, checkPageCompatibility, resolvePageSize, resolveDeckSize, resolveKeypadSize, pageLockedBy,
  buildDeviceScreenPage, resolveDeckEncoders, resolveDeckTouchStrip,
  type LogicalDevice,
} from '../../composables/useDevices'
import {
  emptyEncoderData, normalizeEncoderData, encoderListFor, setEncoderList,
  parseEncoderPalettePath, encoderTestContext,
  type EncoderDataShape, type EncoderTabKey,
} from '../../composables/useEncoders'
import EncoderInspector from './EncoderInspector.vue'
import StageBoard from './StageBoard.vue'
import TitleBar from './TitleBar.vue'
import TunnelTransportBanner from './TunnelTransportBanner.vue'
import TunnelConnectDialog from './TunnelConnectDialog.vue'
import KioskConnDialog from './KioskConnDialog.vue'
import KioskBarShell from './KioskBarShell.vue'
import KioskNavBar from './KioskNavBar.vue'
import KeyInspector from './KeyInspector.vue'
import ActionsPanel from './ActionsPanel.vue'
import IosWarningDialog from './IosWarningDialog.vue'
import StreamDeckConflictDialog from './StreamDeckConflictDialog.vue'
// Heavy dialogs: deferred chunks (client only; BunDeckApp is
// client:load, so there is no SSR to break). Loaded when opened.
const ActionCommandPalette = defineAsyncComponent(() => import('./ActionCommandPalette.vue'))
const KeyIoDialog = defineAsyncComponent(() => import('./KeyIoDialog.vue'))
const PluginSettingsDialog = defineAsyncComponent(() => import('./PluginSettingsDialog.vue'))
const SettingsDialog = defineAsyncComponent(() => import('./SettingsDialog.vue'))
const IconPickerDialog = defineAsyncComponent(() => import('./IconPickerDialog.vue'))
const QrDialog = defineAsyncComponent(() => import('./QrDialog.vue'))
const PressLogsDialog = defineAsyncComponent(() => import('./PressLogsDialog.vue'))
const BdIdleVeil = defineAsyncComponent(() => import('./BdIdleVeil.vue'))
const WelcomeDialog = defineAsyncComponent(() => import('./WelcomeDialog.vue'))
const UpdateModal = defineAsyncComponent(() => import('../UpdateModal.vue'))
import type { PageData } from '../../types/streamdeck'

const { t, currentLocale, setLocale, loadSavedLocale, syncLocaleFromDaemon } = useI18nStore()
loadSavedLocale()

const switchLanguage = (newLocale: string) => setLocale(newLocale, API_BASE.value)

const mode = ref<'edit' | 'use'>('edit')
// Kiosk mode: entered via URL (?kiosk=1 / ?mode=kiosk / #kiosk). While it lasts,
// `edit` mode stays blocked and header/drawers/toolbars are not rendered.
const kiosk = ref(false)
let kioskCornerTaps: number[] = []
// Always-on screen in kiosk: Wake Lock + video fallback
// for old iPads / local HTTP. Only acts with kiosk active.
const { wakeStatus, ensureKioskWake, releaseKioskWake } = useKioskWakeLock(kiosk)
const wakeTitle = computed(() =>
  wakeStatus.value === 'wake-lock'
    ? t('bd.kioskKeepAwake')
    : wakeStatus.value === 'video'
      ? t('bd.kioskKeepAwakeFallback')
      : t('bd.kioskKeepAwakeOff')
)
const setMode = (m: 'edit' | 'use') => {
  mode.value = guardModeChange(kiosk.value, m)
  selectedButton.value = null
}

/** Manual kiosk entry (Kiosk button in Edit/Use): no reload,
 *  propagates ?kiosk=1 to the URL so reloading/linking keeps the mode. */
const enterKiosk = () => {
  if (kiosk.value) return
  kiosk.value = true
  mode.value = 'use'
  selectedButton.value = null
  kioskCornerTaps = []
  try {
    window.history.replaceState(null, '', withKioskParam(window.location.href))
  } catch {
    /* no history: internal state already entered kiosk */
  }
  // Inside the click gesture: on iOS the video fallback requires it.
  void ensureKioskWake()
}

/** Asks to leave kiosk (with confirmation) and clears the URL param. */
const exitKiosk = () => {
  releaseKioskWake()
  kiosk.value = false
  kioskCornerTaps = []
  try {
    const clean = withoutKioskParam(window.location.href)
    window.history.replaceState(null, '', clean)
  } catch {
    /* no history: internal state already left kiosk */
  }
  if (mode.value !== 'use') mode.value = 'use'
  // Back to the full UI, move focus to the first profile tab.
  nextTick(() => {
    try {
      ;(document.querySelector('header.bd-top .bd-tab') as HTMLElement | null)?.focus()
    } catch {
      /* no visible header: nothing to focus */
    }
  })
}
const requestKioskExit = async (_reason: KioskExitReason) => {
  if (!kiosk.value) return
  const ok = await askConfirm(t('bd.kioskExitTitle'), t('bd.kioskExitMsg'), t('bd.kioskExit'))
  if (ok) exitKiosk()
}
/** Triple-tap on the top-right corner = ask to leave kiosk. */
const onKioskCornerTap = () => {
  const now = Date.now()
  kioskCornerTaps = [...kioskCornerTaps, now].slice(-5)
  if (isTripleTap(kioskCornerTaps, now)) {
    kioskCornerTaps = []
    void requestKioskExit('corner')
  }
}
// Global shortcuts (Settings -> Shortcuts, or `shortcut.triggered` broadcast from the
// daemon when the launcher captures the hotkey): direct exit with no
// confirmation, the press itself is an explicit user gesture.
if (typeof window !== 'undefined') {
  window.addEventListener('bundeck:toggle-kiosk', () => {
    if (kiosk.value) exitKiosk()
    else enterKiosk()
  })
}
/** Fullscreen on demand (user gesture; if it fails, continue without it). */
const onKioskFullscreen = () => {
  void requestFullscreen()
}

const settingsDialog = ref<InstanceType<typeof SettingsDialog> | null>(null)
const iconPickerDialog = ref<InstanceType<typeof IconPickerDialog> | null>(null)
const qrDialog = ref<InstanceType<typeof QrDialog> | null>(null)
const pressLogsDialog = ref<InstanceType<typeof PressLogsDialog> | null>(null)
const actionsPanel = ref<InstanceType<typeof ActionsPanel> | null>(null)
const updateModal = ref<InstanceType<typeof UpdateModal> | null>(null)
const pluginSettingsDialog = ref<InstanceType<typeof PluginSettingsDialog> | null>(null)
const welcomeDialog = ref<{ show: (at?: number) => void; shouldAutoShow: () => boolean } | null>(null)

const openWelcome = (at = 0) => {
  welcomeDialog.value?.show(at)
}

const openPluginSettings = (pluginId: string, tab: 'settings' | 'instructions') => {
  pluginSettingsDialog.value?.show(pluginId, tab)
}

const {
  connectionStatus, connectionText, profiles, selectedProfile, currentProfile,
  currentPage, currentPages, currentButtons, plugins, gridCols, gridRows,
  selectedButton, executingButtons, buttonConfig, buttonConfigVersion, bumpConfigVersion, API_BASE, WS_URL,
  deviceId,
  getButtonData, getButton, selectProfile, loadProfiles, loadProfile,
  selectButton, executeButton, deleteButton, saveButtonConfig, addAction, createAction, executeSingleAction,
  removeAction, reorderActions, updateActionParameter, createProfile, updateProfile, deleteProfile,
  selectPage, createPage, deletePage, updatePage, changeGridSize, handleSwap,
  debouncedSave, cleanup, updateStreamDeckButtons, connectWebSocket,
  apiRequest,
  isChangingButton, isSaving, loadPlugins,
  pluginsDetailed, marketplace, pluginsLoading, loadMarketplace,
  setPluginEnabled, removePlugin, reloadPlugin, rollbackPlugin, updatePlugin,
  uploadPluginFile, installPluginFromUrl,
  pluginUpdates, pluginUpdatesCheckedAt, pluginUpdatesLoading, checkPluginUpdates,
  mcpTokens, mcpScopes, loadMcpTokens, loadMcpScopes, createMcpToken, updateMcpToken, revokeMcpToken,
  lanDenied, lanApprovalPending, lanApprovalDenied, redeemLanInviteFromUrl,
  lanRelayFallback,
  tunnelSessionInvalid,
  tunnelRetrying,
  tunnelRetryAttempts,
  installProgress, clearInstallProgress,
  remoteBusyPositions, isRemoteBusy
} = useStreamDeck()

// WebRTC P2P in tunnel mode: badge + background auto-connect (fallback intact).
const rtc = getRtcSingleton()
const rtcStatus = rtc.status
const rtcDetail = rtc.detail
const isTunnelRoute = computed(() => getTunnelToken() !== null)
// Transport banner when entering via tunnel: visible until the user
// closes it or 8 s pass from a terminal state (connected/fallback).
const showTransportBanner = ref(false)
// Centered connection modal: once per attempt (reset when starting a
// connection; manual close does not reopen until the next attempt).
const transportModalDismissed = ref(false)
const showTransportModal = computed(() =>
  isTunnelRoute.value &&
  !transportModalDismissed.value &&
  (rtcStatus.value === 'idle' || rtcStatus.value === 'signaling')
)
let transportBannerTimer: ReturnType<typeof setTimeout> | null = null
let transportConnectTimer: ReturnType<typeof setTimeout> | null = null
// Appearance re-sync on regaining focus/visibility/network (see onMounted):
// at setup level so onUnmounted can remove the listeners.
const resyncAppearance = () => {
  refreshAppearanceFromServer().catch(() => {})
}
const onAppearanceVisibility = () => {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') resyncAppearance()
}
watch(rtcStatus, (s) => {
  if (s === 'signaling') transportModalDismissed.value = false
  if (transportBannerTimer !== null) {
    clearTimeout(transportBannerTimer)
    transportBannerTimer = null
  }
  if (!isTunnelRoute.value || !showTransportBanner.value) return
  if (s === 'connected' || s === 'fallback') {
    transportBannerTimer = setTimeout(() => {
      showTransportBanner.value = false
      transportBannerTimer = null
    }, 8000)
  }
})

const pluginBusyId = ref<string | null>(null)
const pluginUploading = ref(false)

const palette = ref<InstanceType<typeof ActionCommandPalette> | null>(null)
const ioDialog = ref<InstanceType<typeof KeyIoDialog> | null>(null)
const palettePath = ref('acts')
const lookIconTarget = ref<number | null>(null)
const headerMenuBtn = ref<HTMLElement | null>(null)
const headerMenuOpen = ref(false)
let ruleTimer: ReturnType<typeof setInterval> | null = null
let unsubVar: (() => void) | null = null

// ---- Logical devices + per-profile screens ----
const devStore = useDevices(() => API_BASE.value)
const previewDeviceId = ref<string | null>(null)
const previewDevice = computed(() =>
  previewDeviceId.value
    ? (devStore.devices.value.find((d) => d.id === previewDeviceId.value) ?? null)
    : null
)

// ---- Dials/encoders per page (item 232, Phase 2) ----
// Selection separate from keys: with a dial selected the
// inspector shows EncoderInspector instead of KeyInspector. The data
// loads from GET /encoders?pageId= and saves with POST /encoders
// (upsert by page+index from Phase 4); Test uses POST
// /api/v1/encoders/press, the same path as the HW driver.
const selectedEncoder = ref<number | null>(null)
const encoderData = ref<EncoderDataShape>(emptyEncoderData())
const encodersByPage = ref<any[]>([])
const encoderTestResult = ref<{ key: string; ok: boolean; text: string } | null>(null)
let encoderSaveTimer: ReturnType<typeof setTimeout> | null = null

const encoderLabels = computed(() => {
  const m: Record<number, string> = {}
  for (const e of encodersByPage.value) {
    const l = e?.data?.label
    if (typeof e?.encoder_index === 'number' && typeof l === 'string' && l) m[e.encoder_index] = l
  }
  return m
})
/** Logical deck whose model rules the board: preview > assigned to the page. */
const encoderDevice = computed<LogicalDevice | null>(() =>
  previewDevice.value
  ?? devStore.devices.value.find(
    (d) => !!currentPage.value && devStore.assignments.value[d.id] === currentPage.value?.id,
  )
  ?? null,
)
const encoderCount = computed(() => {
  const hw = devStore.hwStatus.value
  if (hw.connected && typeof hw.numEncoders === 'number' && hw.numEncoders > 0) return hw.numEncoders
  return resolveDeckEncoders(encoderDevice.value)
})
const hasTouchStrip = computed(() => {
  // Item 233: strip segment-per-encoder only on + / + XL (the Galleon screen
  // or the Neo infobar do not count as a strip).
  const hw = devStore.hwStatus.value
  if (hw.connected) {
    if (typeof hw.modelId === 'string' && hw.modelId) return hw.modelId === 'plus' || hw.modelId === 'plus-xl'
    if (typeof hw.modelGuess === 'string' && hw.modelGuess) return hw.modelGuess === 'plus' || hw.modelGuess === 'plus-xl'
    // No model identity: keep the previous reading only if
    // there are encoders AND segments (the + meets both; Studio does not).
    return (hw.numEncoders ?? 0) > 0 && (hw.numLcdSegments ?? 0) > 0
  }
  return resolveDeckTouchStrip(encoderDevice.value)
})

const refreshEncoderDraft = () => {
  if (selectedEncoder.value === null) return
  const row = encodersByPage.value.find((e) => e.encoder_index === selectedEncoder.value)
  encoderData.value = normalizeEncoderData(row?.data)
}
const loadEncodersForPage = async (pageId: string | null) => {
  encodersByPage.value = []
  if (!pageId) {
    encoderData.value = emptyEncoderData()
    return
  }
  try {
    const rows: any = await apiRequest(`/encoders?pageId=${encodeURIComponent(pageId)}`)
    encodersByPage.value = Array.isArray(rows) ? rows : []
  } catch {
    encodersByPage.value = []
  }
  refreshEncoderDraft()
}
watch(() => currentPage.value?.id, (id) => {
  encoderTestResult.value = null
  // Without this, a pending save from the previous page would land
  // on the new one (same dial index, data from another page).
  if (encoderSaveTimer) {
    clearTimeout(encoderSaveTimer)
    encoderSaveTimer = null
  }
  void loadEncodersForPage(id ?? null)
})
/** Selecting a key closes dial mode (and vice versa in selectEncoder). */
watch(selectedButton, (v) => {
  if (v !== null) selectedEncoder.value = null
})
/** In use/kiosk mode there is no dial inspector. */
watch(mode, (m) => {
  if (m !== 'edit') selectedEncoder.value = null
})
const selectEncoder = (index: number) => {
  selectedEncoder.value = index
  selectedButton.value = null
  encoderTestResult.value = null
  refreshEncoderDraft()
}
const saveEncoderData = async () => {
  const pageId = currentPage.value?.id
  const idx = selectedEncoder.value
  if (!pageId || idx === null) return null
  const res: any = await apiRequest('/encoders', {
    method: 'POST',
    body: JSON.stringify({ page_id: pageId, encoder_index: idx, data: encoderData.value }),
  })
  const i = encodersByPage.value.findIndex((e) => e.encoder_index === idx)
  if (i >= 0) encodersByPage.value[i] = res
  else encodersByPage.value = [...encodersByPage.value, res]
  return res
}
const flushSaveEncoder = async () => {
  if (encoderSaveTimer) {
    clearTimeout(encoderSaveTimer)
    encoderSaveTimer = null
  }
  await saveEncoderData()
}
const onEncoderUpdate = (data: EncoderDataShape) => {
  encoderData.value = data
  if (encoderSaveTimer) clearTimeout(encoderSaveTimer)
  encoderSaveTimer = setTimeout(() => {
    encoderSaveTimer = null
    void saveEncoderData().catch((e) => bdShowToast(String((e as Error)?.message ?? e)))
  }, 400)
}
/** Plate dial drag rotation (item 250): same POST /encoders/press
 *  path as the HW driver and the encoder Test button, signed
 *  tick batches from the drag accumulator. Best-effort (a failed
 *  rotation never blocks the board). */
const onEncoderRotate = (index: number, ticks: number) => {
  if (!currentPage.value || ticks === 0) return
  void apiRequest('/encoders/press', {
    method: 'POST',
    body: JSON.stringify({
      pageId: currentPage.value.id,
      encoderIndex: index,
      trigger: ticks > 0 ? 'cw' : 'ccw',
      context: {
        ticks,
        pressed: false,
        source: 'web',
        deviceId: deviceId.value,
        profileId: currentProfile.value?.id,
      },
    }),
  }).catch(() => {})
}

/** Test a dial gesture ONCE, via the driver path (after saving). */
const onTestEncoder = async (key: EncoderTabKey) => {
  if (selectedEncoder.value === null || !currentPage.value) return
  const ctx = encoderTestContext(key)
  try {
    await flushSaveEncoder()
    const res: any = await apiRequest('/encoders/press', {
      method: 'POST',
      body: JSON.stringify({
        pageId: currentPage.value.id,
        encoderIndex: selectedEncoder.value,
        trigger: ctx.trigger,
        ...(ctx.pressType ? { pressType: ctx.pressType } : {}),
        context: {
          ticks: ctx.ticks,
          pressed: ctx.pressed,
          ...(ctx.position ? { position: ctx.position } : {}),
          ...(ctx.from ? { from: ctx.from } : {}),
          ...(ctx.to ? { to: ctx.to } : {}),
          source: 'web',
          deviceId: deviceId.value,
          profileId: currentProfile.value?.id,
        },
      }),
    })
    const ok = res?.success !== false
    const text = res?.empty
      ? t('bd.encoderTestEmpty')
      : ok
        ? `${t('bd.encoderTestOk')}${typeof res?.duration === 'number' ? ` (${res.duration} ms)` : ''}`
        : `${t('bd.pressKey')}: ${res?.error ?? 'error'}`
    encoderTestResult.value = { key, ok, text }
  } catch (e) {
    encoderTestResult.value = { key, ok: false, text: `${t('bd.pressKey')}: ${String((e as Error)?.message ?? e)}` }
  }
}
/** Test a single dial row (like onTestAction for keys). */
const onTestEncoderAction = async (key: EncoderTabKey, index: number) => {
  if (selectedEncoder.value === null) return
  const action = encoderListFor(encoderData.value, key)[index] ?? null
  if (!action) return
  const ctx = encoderTestContext(key)
  try {
    const res: any = await executeSingleAction(action, {
      pageId: currentPage.value?.id ?? null,
      profileId: currentProfile.value?.id ?? null,
      encoderIndex: selectedEncoder.value,
      ticks: ctx.ticks,
      pressed: ctx.pressed,
      trigger: ctx.trigger,
      ...(ctx.position ? { position: ctx.position } : {}),
      ...(ctx.from ? { from: ctx.from } : {}),
      ...(ctx.to ? { to: ctx.to } : {}),
      ...(ctx.pressType ? { pressType: ctx.pressType } : {}),
      source: 'web',
    })
    if (res?.success === false) bdShowToast(`${t('bd.testAction')}: ${res?.error ?? 'error'}`)
  } catch (e) {
    bdShowToast(`${t('bd.testAction')}: ${String((e as Error)?.message ?? e)}`)
  }
}

// Promise-based confirmation (destructive guards: free / resize on decks).
const confirmDialog = ref<HTMLDialogElement | null>(null)
const confirmTitle = ref('')
const confirmMsg = ref('')
const confirmOk = ref('')
let confirmResolve: ((v: boolean) => void) | null = null
const askConfirm = (title: string, msg: string, ok: string): Promise<boolean> =>
  new Promise((resolve) => {
    confirmTitle.value = title
    confirmMsg.value = msg
    confirmOk.value = ok
    confirmResolve = resolve
    confirmDialog.value?.showModal()
  })
const resolveConfirm = (v: boolean) => {
  confirmDialog.value?.close()
  confirmResolve?.(v)
  confirmResolve = null
}

// Preset dialog when adding an action with states: if it is the only
// action on the key and there are no conditions, they add themselves; if there were already
// actions or conditions, ask ignore / add / replace.
const presetDialog = ref<HTMLDialogElement | null>(null)
const presetDlgMsg = ref('')
const presetDlgHasLooks = ref(false)
let presetResolve: ((v: 'ignore' | 'add' | 'replace') => void) | null = null
const askPreset = (msg: string, hasLooks: boolean): Promise<'ignore' | 'add' | 'replace'> =>
  new Promise((resolve) => {
    presetDlgMsg.value = msg
    presetDlgHasLooks.value = hasLooks
    presetResolve = resolve
    presetDialog.value?.showModal()
  })
const resolvePreset = (v: 'ignore' | 'add' | 'replace') => {
  presetDialog.value?.close()
  presetResolve?.(v)
  presetResolve = null
}
const onPresetDialogClosed = () => {
  // Closing with Escape/X equals ignore (nothing is touched).
  if (presetResolve) {
    presetResolve('ignore')
    presetResolve = null
  }
}
/** Number of direct actions across all press types (no rules). */
const countPressActions = (cfg: any): number => {
  let n = 0
  for (const k of ['click', 'double', 'triple', 'long'] as const) n += getActionsForKind(cfg, k).length
  return n
}
/** After adding the action: auto-presets when it is the only one and there
 *  are no conditions yet; otherwise ask (ignore/add/replace).
 *  `params` refine the preset (e.g. `entityId` domain for HA, or the
 *  operation for multimedia). Seeding happens only on ADD: changing the
 *  operation afterwards never rewrites looks (the user keeps everything and
 *  can add presets from the Aspect tab). Auto-seeded looks carry the `auto`
 *  mark; manual ones survive every merge (see mergePresetLooks). */
const afterActionAdded = async (type: string, priorActions: number, params?: Record<string, any> | null) => {
  const current = cleanLooksList(buttonConfig.value.looks)
  const offer = presetOfferFor(current, type, params)
  if (!offer) return
  const resolved = resolvePresetLooks(offer.groups, buttonConfig.value, t)
  const missing = resolved.filter((r) => !current.some((l) => String(l?.cond ?? '').trim() === r.cond))
  if (!missing.length) return
  if (priorActions === 0 && current.length === 0) {
    buttonConfig.value = { ...buttonConfig.value, looks: [...current, ...missing] }
    bumpConfigVersion()
    await saveButtonConfig()
    return
  }
  const varNames = [...new Set(offer.groups.map((g) => g.varName))].join(', ')
  const key = current.length ? 'bd.presetDlgMsg' : 'bd.presetDlgMsgNoLooks'
  const choice = await askPreset(t(key, { n: current.length, vars: varNames, m: missing.length }), current.length > 0)
  if (choice === 'ignore') return
  buttonConfig.value = { ...buttonConfig.value, looks: mergePresetLooks(current, resolved, choice) }
  bumpConfigVersion()
  await saveButtonConfig()
}

/** Minimal page view for the compatibility rule. */
const compatPageOf = (p: any) => ({
  id: p.id,
  name: p.name,
  is_folder: p.is_folder,
  parent_id: p.parent_id ?? null,
  grid_cols: p.grid_cols ?? null,
  grid_rows: p.grid_rows ?? null,
  data: p.data,
})
const profileDataOf = computed(() => (currentProfile.value as any)?.data)
const compatOf = (p: any, d: LogicalDevice) =>
  checkPageCompatibility(compatPageOf(p), d, profileDataOf.value, devStore.hwStatus.value.grid)
/** Hardware name blocking a page (for the visible warning). */
const lockedDeviceNameOf = (page: any): string => {
  const id = pageLockedBy((page as any)?.data)
  if (!id) return ''
  return devStore.devices.value.find((d) => d.id === id)?.name ?? id
}
/** Decks showing the current page (or its parent folders). */
const decksOfCurrentChain = computed(() => {
  const chain = new Set<string>()
  let cur: any = currentPage.value
  const byId = new Map((currentPages.value ?? []).map((p: any) => [p.id, p]))
  while (cur && !chain.has(cur.id)) {
    chain.add(cur.id)
    cur = cur.parent_id ? byId.get(cur.parent_id) : null
  }
  return devStore.devices.value.filter(
    (d) => (d.kind === 'deck' || d.kind === 'keypad') && chain.has(devStore.assignments.value[d.id])
  )
})
/** Pages no deck in the current chain can show (folder selector). */
const folderBlockedReasons = computed(() => {
  const decks = decksOfCurrentChain.value
  const out = new Map<string, string>()
  if (!decks.length) return out
  for (const p of currentPages.value ?? []) {
    const bad = decks.find((d) => !compatOf(p as any, d).ok)
    if (!bad) continue
    const c = checkPageCompatibility(compatPageOf(p as any), bad, profileDataOf.value, devStore.hwStatus.value.grid)
    out.set((p as any).id, c.why === 'free-mode'
      ? t('bd.deviceCompatFree')
      : (() => {
        const size = resolvePageSize(compatPageOf(p as any), profileDataOf.value)
        const want = resolveDeckSize(bad) ?? devStore.hwStatus.value.grid
        return t('bd.deviceCompatSize', {
          size: `${size.cols}×${size.rows}`,
          want: want ? `${want.cols}×${want.rows}` : '',
        })
      })())
  }
  return out
})

const canExportSelected = computed(() => {
  if (selectedButton.value === null) return false
  const b = getButton(selectedButton.value)
  return !!(b?.data?.actions?.length)
})

const openPalette = (path = 'acts') => {
  // In kiosk there is no palette or editing: silently ignore.
  if (kiosk.value) return
  if (mode.value === 'use') {
    bdShowToast(t('bd.switchToEdit'))
    return
  }
  // In free mode the palette can open with no selection: on choosing an action
  // a new key is created (see ensureFreeKeyForAction). With a dial
  // selected (or dial path) no key is needed either.
  const wantsEncoder = typeof path === 'string' && path.startsWith('encoder:')
  if (selectedButton.value === null && selectedEncoder.value === null && !wantsEncoder && pageLayoutMode.value !== 'gridstack') {
    bdShowToast(t('bd.selectKeyFirst'))
    return
  }
  palettePath.value = path
  palette.value?.show()
}

const onPalettePick = async (type: string) => {
  // Palette from the dial inspector (item 232): the action goes to the
  // selected dial's gesture list (cw/ccw/push:*) and saves
  // via the encoders CRUD. Before any key logic.
  const encKey = parseEncoderPalettePath(palettePath.value)
  if (encKey) {
    if (selectedEncoder.value === null || !currentPage.value) {
      palettePath.value = 'acts'
      return
    }
    try {
      palettePath.value = 'acts'
      const list = [...encoderListFor(encoderData.value, encKey), createAction(type)]
      encoderData.value = setEncoderList(encoderData.value, encKey, list)
      await flushSaveEncoder()
    } catch (e) {
      bdShowToast(String((e as Error)?.message ?? e))
    }
    return
  }
  // Palette on the main click in free mode with no selection = new key.
  // (double/triple/long and rule branches need a target key.)
  const path = palettePath.value
  const mPress = /^(?:press:)?(click|double|triple|long)$/.exec(path)
  const isPlainClick = (mPress?.[1] ?? (!path || path === 'acts' ? 'click' : '')) === 'click'
  if (isPlainClick && (await ensureFreeKeyForAction(type))) {
    palettePath.value = 'acts'
    return
  }
  if (!ensureEditableTarget()) return
  try {
    palettePath.value = 'acts'
    if (mPress || !path || path === 'acts') {
      await addActionToKind(type, (mPress?.[1] ?? 'click') as PressKind)
    } else {
      const m = /^r(\d+)\.(then|else)$/.exec(path)
      const rules = [...(buttonConfig.value.rules ?? [])]
      const ri = m ? +m[1] : -1
      if (!m || !rules[ri]) {
        await addActionToKind(type, 'click')
      } else {
        const side = m[2] as 'then' | 'else'
        rules[ri] = { ...rules[ri], [side]: [...(rules[ri][side] ?? []), createAction(type)] }
        buttonConfig.value = { ...buttonConfig.value, rules }
        bumpConfigVersion()
      }
    }
    await saveButtonConfig()
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}

const openIconPicker = () => {
  lookIconTarget.value = null
  iconPickerDialog.value?.show()
}
/** Type of the key's first action: the dialog suggests icons. */
const iconSuggestActionType = computed(() => {
  const acts = (buttonConfig.value as any)?.actions
  const first = Array.isArray(acts) ? acts[0] : null
  return typeof first?.type === 'string' && first.type ? first.type : null
})
const openLookIconPicker = (i: number) => {
  lookIconTarget.value = i
  iconPickerDialog.value?.show()
}
const onIconPick = async (name: string) => {
  try {
    if (lookIconTarget.value !== null) {
      const looks = [...(buttonConfig.value.looks ?? [])]
      const li = lookIconTarget.value
      lookIconTarget.value = null
      if (looks[li]) {
        looks[li] = { ...looks[li], i: name }
        buttonConfig.value = { ...buttonConfig.value, looks }
        bumpConfigVersion()
        await saveButtonConfig()
        return
      }
    }
    // The Lucide icon replaces the custom image (the image wins
    // when painting, so coexisting would confuse). Single mutation + bump +
    // immediate save: without this the icon depended on autosave
    // (800 ms) and re-clicking the key/changing it first lost the icon (stale).
    buttonConfig.value = {
      ...buttonConfig.value,
      ...(buttonConfig.value.iconImage ? { iconImage: '' } : {}),
      icon: name,
    }
    bumpConfigVersion()
    await saveButtonConfig()
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
/** Image uploaded from the dialog: immediate save (like actions). */
const onPickImage = async (url: string) => {
  try {
    if (!url) return
    onUpdateField('iconImage', url)
    await saveButtonConfig()
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
/** Remove the custom image (deletes the file on the daemon, best-effort). */
const onClearImage = async () => {
  try {
    const cur = typeof buttonConfig.value.iconImage === 'string' ? buttonConfig.value.iconImage : ''
    onUpdateField('iconImage', '')
    await saveButtonConfig()
    if (cur.startsWith('/assets/')) {
      fetch(`${API_BASE.value}/assets`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: cur })
      }).catch(() => {})
    }
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}

const onHeaderMenuAction = (a: 'export' | 'import') => {
  headerMenuOpen.value = false
  if (a === 'export') openExport(selectedButton.value ?? undefined)
  else openImport(selectedButton.value ?? undefined)
}
const onHeaderMenuBtnKey = (e: KeyboardEvent) => {
  if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    headerMenuOpen.value = true
    nextTick(() => document.querySelector<HTMLElement>('header .bd-menu button')?.focus())
  }
}
const onHeaderMenuKey = (e: KeyboardEvent) => {
  const items = [...document.querySelectorAll<HTMLElement>('header .bd-menu button')]
  const i = items.indexOf(document.activeElement as HTMLElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    items[(i + 1) % items.length]?.focus()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    items[(i - 1 + items.length) % items.length]?.focus()
  } else if (e.key === 'Escape') {
    headerMenuOpen.value = false
    headerMenuBtn.value?.focus()
  }
}
const onDocClickHeader = (e: MouseEvent) => {
  if (headerMenuOpen.value && !(e.target as HTMLElement).closest?.('header .bd-menu') && !(e.target as HTMLElement).closest?.('[data-cy="bd-open-key-menu"]')) {
    headerMenuOpen.value = false
  }
  if (profileMenuOpen.value && !(e.target as HTMLElement).closest?.('.bd-tabwrap') && !(e.target as HTMLElement).closest?.('.bd-profile-menu-portal')) {
    closeProfileMenu()
  }
}
const onDocKeyProfile = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && profileMenuOpen.value) closeProfileMenu()
}
// The menu no longer recomputes its position on scroll/resize: it closes so as not to
// hang detached from the ... button that opened it.
const onViewportChangeCloseProfile = () => {
  if (profileMenuOpen.value) closeProfileMenu()
}

const availablePages = computed(() =>
  currentPages.value
    .filter((page) => page.is_folder === 0)
    .map((page) => {
      const reason = folderBlockedReasons.value.get(page.id)
      return {
        id: page.id,
        name: page.name,
        disabled: reason !== undefined,
        disabledReason: reason,
      }
    })
)

// Navigation trail for the breadcrumb: only folders (is_folder === 1)
// stack levels; normal pages (is_folder === 0) reset to [page].
// This also covers remote websocket changes (tablet), which enter
// via selectPage() without going through onPageSelect.
const navTrail = ref<string[]>([])
const syncNavTrail = (page: { name?: string; is_folder?: number } | null | undefined) => {
  if (!page?.name) {
    if (!page) navTrail.value = []
    return
  }
  if (page.is_folder === 1) {
    const last = navTrail.value[navTrail.value.length - 1]
    if (last !== page.name) navTrail.value.push(page.name)
  } else if (navTrail.value.length !== 1 || navTrail.value[0] !== page.name) {
    navTrail.value = [page.name]
  }
}
watch(
  () => currentPage.value?.id,
  () => {
    if (!currentPage.value) {
      navTrail.value = []
      return
    }
    syncNavTrail(currentPage.value)
  }
)
const onNavBack = async () => {
  if (navTrail.value.length < 2) return
  navTrail.value.pop()
  const name = navTrail.value[navTrail.value.length - 1]
  const page = currentPages.value.find((p) => p.name === name)
  if (page) {
    await selectPage(page.id)
    engine.runLoad(allPositions)
  }
}

// Fullscreen (hidden on iPhone, as before)
const isFullscreen = ref(false)
const isIPhone = ref(false)
const isConnected = computed(() => connectionStatus.value === 'bg-success')
const toggleFullscreen = async () => {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen()
    else await document.exitFullscreen()
  } catch (error) {
    console.error('Error al cambiar pantalla completa:', error)
  }
}

// Kiosk bottom bar: single connection LED + marquee. In tunnel it
// replicates the old TunnelKioskDot map; on direct LAN, P2P if the WS
// is alive and Disconnected otherwise.
const kioskTransport = computed(() => {
  if (isTunnelRoute.value) {
    if (rtcStatus.value === 'connected') return 'p2p'
    if (rtcStatus.value === 'fallback') return isConnected.value ? 'relay' : 'disconnected'
    return rtcStatus.value === 'signaling' ? 'probing' : 'connecting'
  }
  return isConnected.value ? 'p2p' : 'disconnected'
})
const kioskConnLabel = computed(() => t(kioskTransportLabelKey(kioskTransport.value)))
const kioskConnTitle = computed(() => {
  if (!isTunnelRoute.value) return isConnected.value ? t('bd.connected') : t('bd.disconnected')
  switch (kioskTransport.value) {
    case 'p2p': return t('bd.tunnelTransportP2p')
    case 'relay': return t('bd.tunnelTransportRelay')
    case 'disconnected': return t('bd.tunnelTransportDisconnected')
    case 'probing': return t('bd.tunnelTransportProbing')
    default: return t('bd.tunnelTransportConnecting')
  }
})
// Kiosk connection history: the LED is a button opening a
// read-only dialog (display only, no navigation or copy). The LAN goes
// first (it happened before P2P); on LAN without redirect, honest empty.
const kioskConnOpen = ref(false)
const lanEntries = ref<ConnEntry[]>([])
const kioskConnEntries = computed<ConnEntry[]>(() => [...lanEntries.value, ...rtc.log.value])
const openKioskConn = () => {
  try {
    lanEntries.value = readLanProbe()
  } catch {
    lanEntries.value = []
  }
  kioskConnOpen.value = true
}
// Bar marquee: current page - grid - visible device
// (preview or own device; omitted if there is none).
const kioskDeviceName = computed(() => {
  const prev = previewDevice.value?.name?.trim()
  if (prev) return prev
  const own = devStore.devices.value.find((d) => d.id === deviceId.value)?.name?.trim()
  return own ?? ''
})
const kioskMarquee = computed(() => {
  const parts = [currentPage.value?.name?.trim() || '', `${gridCols.value} × ${gridRows.value}`]
  if (kioskDeviceName.value) parts.push(kioskDeviceName.value)
  return parts.filter(Boolean).join(' · ')
})
// Two-group infinite marquee: only animates when the text
// overflows; with short text it stays fixed and centered (no pointless motion).
const kmarqRef = ref<HTMLElement | null>(null)
const kioskMarqueeScroll = ref(false)
// Collapsible bar on all viewports: collapsed shows just the icon.
// On mobile it also floats over the grid (see CSS) to save space.
const kioskBarCollapsed = ref(false)
const kioskTopCollapsed = ref(false)
let marqueeRO: ResizeObserver | null = null
const measureMarquee = () => {
  const el = kmarqRef.value
  // The text, not the group: its padding-right separator would inflate scrollWidth.
  const t = el?.querySelector('.kmarquee-group > span') as HTMLElement | null
  if (!el || !t) return
  kioskMarqueeScroll.value = marqueeOverflows(t.scrollWidth, el.clientWidth)
}
watch(kmarqRef, (el) => {
  marqueeRO?.disconnect()
  marqueeRO = null
  if (el && typeof ResizeObserver !== 'undefined') {
    try {
      marqueeRO = new ResizeObserver(() => measureMarquee())
      marqueeRO.observe(el)
    } catch { /* no RO: one-off measure */ }
  }
  nextTick(measureMarquee)
})
watch(kioskMarquee, () => nextTick(measureMarquee))

// Profiles
const profileMenuOpen = ref<string | null>(null)
const profileMenuPos = ref<{ left: number; top: number } | null>(null)
const profileMenuProfile = computed(() =>
  profiles.value.find((p) => p.id === profileMenuOpen.value) ?? null
)
const closeProfileMenu = () => {
  profileMenuOpen.value = null
  profileMenuPos.value = null
}
const toggleProfileMenu = (e: MouseEvent, profileId: string) => {
  if (profileMenuOpen.value === profileId) {
    closeProfileMenu()
    return
  }
  const rect = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect()
  // Anchor below the ... button, clamped to the viewport so it does not overflow.
  const menuW = 200
  const menuH = 220
  const left = rect
    ? Math.max(8, Math.min(rect.left, window.innerWidth - menuW - 8))
    : 8
  const top = rect
    ? Math.min(rect.bottom + 4, window.innerHeight - menuH - 8)
    : 8
  profileMenuOpen.value = profileId
  profileMenuPos.value = { left, top }
  nextTick(() =>
    document.querySelector<HTMLElement>('.bd-profile-menu-portal button')?.focus()
  )
}
const onProfileMenuKey = (e: KeyboardEvent) => {
  const items = [...document.querySelectorAll<HTMLElement>('.bd-profile-menu-portal button:not(:disabled)')]
  const i = items.indexOf(document.activeElement as HTMLElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    items[(i + 1) % items.length]?.focus()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    items[(i - 1 + items.length) % items.length]?.focus()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closeProfileMenu()
  }
}
const profileNameDialog = ref<HTMLDialogElement | null>(null)
const profileNameInput = ref<HTMLInputElement | null>(null)
const profileDialogMode = ref<'create' | 'rename'>('create')
const profileDialogName = ref('')
const profileDialogTarget = ref<string | null>(null)
const profileDialogError = ref('')
const profileDialogTitle = computed(() =>
  profileDialogMode.value === 'create' ? t('bd.createProfileTitle') : t('bd.renameProfileTitle')
)
const uniqueProfileName = (base: string, skipId?: string) => {
  const taken = new Set(profiles.value.filter((p) => p.id !== skipId).map((p) => p.name.trim().toLowerCase()))
  const clean = base.trim()
  if (!taken.has(clean.toLowerCase())) return clean
  let i = 2
  while (taken.has(`${clean} ${i}`.toLowerCase())) i++
  return `${clean} ${i}`
}
const openProfileCreate = () => {
  closeProfileMenu()
  profileDialogMode.value = 'create'
  profileDialogTarget.value = null
  profileDialogName.value = ''
  profileDialogError.value = ''
  profileNameDialog.value?.showModal()
  nextTick(() => profileNameInput.value?.focus())
}
const openProfileRename = (profile: { id: string; name: string }) => {
  closeProfileMenu()
  profileDialogMode.value = 'rename'
  profileDialogTarget.value = profile.id
  profileDialogName.value = profile.name
  profileDialogError.value = ''
  profileNameDialog.value?.showModal()
  nextTick(() => {
    profileNameInput.value?.focus()
    profileNameInput.value?.select()
  })
}
const closeProfileDialog = () => {
  profileNameDialog.value?.close()
}
const onProfileDialogClosed = () => {
  profileDialogName.value = ''
  profileDialogError.value = ''
  profileDialogTarget.value = null
}
const confirmProfileDialog = async () => {
  const name = profileDialogName.value.trim()
  if (!name) return
  try {
    if (profileDialogMode.value === 'create') {
      const finalName = uniqueProfileName(name)
      const created = await createProfile(finalName)
      bdShowToast(t('bd.profileCreated', { name: finalName }))
      await selectProfile(created.id)
      try { await devStore.loadAssignments(created.id) } catch { /* noop */ }
      navTrail.value = currentPage.value ? [currentPage.value.name] : []
    } else {
      const targetId = profileDialogTarget.value
      if (!targetId) return
      const finalName = uniqueProfileName(name, targetId)
      await updateProfile(targetId, { name: finalName })
      bdShowToast(t('bd.profileRenamed', { name: finalName }))
    }
    closeProfileDialog()
  } catch (e: any) {
    profileDialogError.value = String(e?.message ?? e)
  }
}
const handleProfileChange = async (profileId: string) => {
  closeProfileMenu()
  await selectProfile(profileId)
  // Profile assignments (the GET already repairs incompatible ones on the daemon).
  try {
    await devStore.loadAssignments(profileId)
  } catch { /* no daemon: continue without devices */ }
  // If a device is simulated, open its assigned screen.
  if (previewDevice.value) {
    const target = devStore.assignments.value[previewDevice.value.id]
    if (target && target !== currentPage.value?.id && (currentPages.value ?? []).some((p) => p.id === target)) {
      await selectPage(target)
    }
  }
  navTrail.value = currentPage.value ? [currentPage.value.name] : []
  engine.runLoad(allPositions)
}
const handleProfileCreate = async () => {
  openProfileCreate()
}
const handleProfileUpdate = async (profileId: string, updates: any) => {
  await updateProfile(profileId, updates)
}
const handleProfileDeleted = async (profileId: string) => {
  const target = profiles.value.find((p) => p.id === profileId)
  await deleteProfile(profileId)
  bdShowToast(t('bd.profileDeleted', { name: target?.name ?? '' }))
}
const onProfileDeleteMenu = async (profile: { id: string; name: string }) => {
  closeProfileMenu()
  if (profiles.value.length < 2) return
  const ok = await askConfirm(
    t('bd.deleteProfileTitle'),
    t('bd.deleteProfileMsg', { name: profile.name }),
    t('bd.delete')
  )
  if (!ok) return
  try {
    await deleteProfile(profile.id)
    bdShowToast(t('bd.profileDeleted', { name: profile.name }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
const onProfileDuplicateMenu = async (profileId: string) => {
  closeProfileMenu()
  await handleProfileDuplicate(profileId)
}
// ---- Export / import profiles (... menu on each tab) ----
const profileBackupBusy = ref(false)
const profileImportInput = ref<HTMLInputElement | null>(null)
const onProfileExportMenu = async (profile: { id: string; name: string }) => {
  closeProfileMenu()
  if (profileBackupBusy.value) return
  profileBackupBusy.value = true
  try {
    const backup = await fetchProfileBackup(API_BASE.value, profile.id)
    triggerJsonDownload(backup, `bundeck-perfil-${safeProfileFilename(profile.name)}.json`)
    bdShowToast(t('bd.profileExported', { name: profile.name }))
  } catch (e) {
    bdShowToast(`${t('bd.backupExportFailed')}: ${String((e as Error)?.message ?? e)}`)
  } finally {
    profileBackupBusy.value = false
  }
}
const onProfileImportMenu = () => {
  closeProfileMenu()
  if (profileBackupBusy.value) return
  // Reset so choosing the same file twice fires `change`.
  if (profileImportInput.value) profileImportInput.value.value = ''
  profileImportInput.value?.click()
}
const onProfileImportFile = async (e: Event) => {
  const file = (e.target as HTMLInputElement | null)?.files?.[0]
  if (!file) return
  if (profileBackupBusy.value) return
  profileBackupBusy.value = true
  try {
    const text = await file.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error(t('bd.invalidBackup'))
    }
    if (!isProfileBackup(parsed)) throw new Error(t('bd.invalidBackup'))
    // Unique name + new ids: never overwrite the original (merge by id).
    const wanted = uniqueProfileName(String(parsed.data.profiles[0]?.name ?? file.name))
    const copy = cloneBackupAsCopy(parsed, { newName: wanted })
    const checked = await validateProfileBackup(API_BASE.value, copy)
    if (!checked.valid) {
      const errs = Array.isArray(checked.errors) ? checked.errors.join('; ') : ''
      throw new Error(errs || t('bd.invalidBackup'))
    }
    await restoreProfileBackup(API_BASE.value, copy)
    await loadProfiles()
    const created = profiles.value.find((p) => p.id === copy.data.profiles[0]?.id)
    if (created) {
      try {
        await selectProfile(created.id)
        try { await devStore.loadAssignments(created.id) } catch { /* noop */ }
        navTrail.value = currentPage.value ? [currentPage.value.name] : []
      } catch { /* the profile already exists even if selection fails */ }
    }
    bdShowToast(t('bd.profileImported', { name: wanted }))
  } catch (err) {
    bdShowToast(`${t('bd.profileImportFailed')}: ${String((err as Error)?.message ?? err)}`)
  } finally {
    profileBackupBusy.value = false
    if (profileImportInput.value) profileImportInput.value.value = ''
  }
}
const handleProfileDuplicate = async (profileId: string) => {
  const orig = profiles.value.find((p) => p.id === profileId)
  if (!orig) return
  try {
    let data: any = (orig as any).data
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data)
      } catch {
        data = {}
      }
    }
    // Anti-corruption: if after parsing it is not a plain object (double-encoded string),
    // the spread would create numeric keys and the payload would blow up
    // (118 MB incident). Same for pg.data on pages (API string).
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {}
    const cleanData = { ...data, isDefault: false }
    const baseCopy = t('bd.profileCopyName', { name: orig.name })
    const copyName = uniqueProfileName(baseCopy)
    const created = await apiPost('/profiles', { name: copyName, data: cleanData })
    // Copies pages and buttons in TWO passes: first all pages
    // (complete old id -> new id map) and then the buttons, so that
    // forward `pageId` references are rewritten too. With a
    // single pass, references to not-yet-created pages hung from
    // the original profile.
    const pages = await apiGet(`/pages?profileId=${encodeURIComponent(profileId)}`)
    const pageIdMap = new Map<string, string>()
    const asPageData = (d: unknown): Record<string, unknown> => {
      let v: any = d
      if (typeof v === 'string') {
        try { v = JSON.parse(v) } catch { return {} }
      }
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
    }
    const createdPages: Array<{ orig: any; copy: any }> = []
    for (const pg of pages ?? []) {
      const np = await apiPost('/pages', {
        profile_id: created.id,
        name: pg.name,
        order_idx: pg.order_idx,
        is_folder: pg.is_folder,
        grid_cols: (pg as any).grid_cols ?? null,
        grid_rows: (pg as any).grid_rows ?? null,
        data: asPageData(pg.data)
      })
      pageIdMap.set(pg.id, np.id)
      createdPages.push({ orig: pg, copy: np })
    }
    const remapRefs = (obj: any) => {
      if (!obj || typeof obj !== 'object') return
      for (const a of obj.actions ?? []) {
        const pid = a?.parameters?.pageId
        if (typeof pid === 'string' && pageIdMap.has(pid)) a.parameters.pageId = pageIdMap.get(pid)
      }
      for (const r of obj.rules ?? []) {
        remapRefs({ actions: r?.then })
        remapRefs({ actions: r?.else })
      }
    }
    for (const { orig, copy } of createdPages) {
      let buttons: any[] = []
      try {
        buttons = await apiGet(`/buttons?pageId=${encodeURIComponent(orig.id)}`)
      } catch {
        buttons = []
      }
      for (const b of buttons ?? []) {
        // Rewrites references to internal pages (folders) to the new id
        const bdata = JSON.parse(JSON.stringify(b.data ?? {}))
        remapRefs(bdata)
        await apiPost('/buttons', { page_id: copy.id, position: b.position, data: bdata })
      }
    }
    // Reload to show the duplicate and select it.
    await loadProfiles()
    bdShowToast(t('bd.profileDuplicated', { name: copyName }))
    try {
      await selectProfile(created.id)
      try { await devStore.loadAssignments(created.id) } catch { /* noop */ }
      navTrail.value = currentPage.value ? [currentPage.value.name] : []
    } catch { /* the duplicate already exists even if selection fails */ }
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
const handleAutoActivate = async (profileId: string) => {
  const target = profiles.value.find((p) => p.id === profileId)
  if (!target) return
  await selectProfile(profileId)
  navTrail.value = currentPage.value ? [currentPage.value.name] : []
  bdShowToast(t('bd.autoSwitched', { name: target.name }))
}

// Pages (with loading state: disables buttons + spinner while operating.
// The timeout prevents a hung await from leaving the buttons blocked.)
const pageBusy = ref(false)
const PAGE_OP_TIMEOUT_MS = 15000

const withPageOp = async (fn: () => Promise<void>) => {
  if (pageBusy.value) return false
  pageBusy.value = true
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('__timeout__')), PAGE_OP_TIMEOUT_MS)
      )
    ])
    return true
  } catch (error: any) {
    if (error?.message === '__timeout__') {
      // Do not wait for the reload: if the fetch is hung, loadProfile
      // could hang too. Reload in the background and free the UI.
      loadProfile().catch(() => {})
      bdShowToast(t('bd.slowOperation'))
    } else {
      bdShowToast(error?.message ?? 'Error')
    }
    return false
  } finally {
    pageBusy.value = false
  }
}
const uniquePageName = (base: string) => {
  const taken = new Set(currentPages.value.map((p) => p.name))
  if (!taken.has(base)) return base
  let i = 2
  while (taken.has(`${base} ${i}`)) i++
  return `${base} ${i}`
}
const onPageSelect = async (pageId: string) => {
  if (pageId === currentPage.value?.id) return
  await withPageOp(async () => {
    await selectPage(pageId)
    const page = currentPages.value.find((p) => p.id === pageId)
    syncNavTrail(page)
    engine.runLoad(allPositions)
  })
}
/** Save in use mode: the simulated device does not open incompatible pages. */
const onPageSelectGuard = async (pageId: string) => {
  if (mode.value === 'use' && previewDevice.value && previewDevice.value.kind === 'deck') {
    const page = (currentPages.value ?? []).find((p) => p.id === pageId)
    if (page) {
      const c = compatOf(page, previewDevice.value)
      if (!c.ok) {
        const reason = c.why === 'free-mode'
          ? t('bd.deviceCompatFree')
          : (() => {
            const size = resolvePageSize(compatPageOf(page), profileDataOf.value)
            const want = resolveDeckSize(previewDevice.value!) ?? devStore.hwStatus.value.grid
            return t('bd.deviceCompatSize', {
              size: `${size.cols}×${size.rows}`,
              want: want ? `${want.cols}×${want.rows}` : '',
            })
          })()
        bdShowToast(t('bd.blockedNav', { page: page.name, device: previewDevice.value.name, reason }))
        return
      }
    }
  }
  await onPageSelect(pageId)
}
const onPageCreate = async () => {
  await withPageOp(async () => {
    const created = await createPage(uniquePageName(`Página ${currentPages.value.length + 1}`), false)
    await selectPage(created.id)
    const page = currentPages.value.find((p) => p.id === created.id)
    navTrail.value = page ? [page.name] : []
  })
}
const onPageRename = async (pageId: string, name: string) => {
  const oldName = currentPages.value.find((p) => p.id === pageId)?.name
  await withPageOp(async () => {
    await updatePage(pageId, { name })
    const page = currentPages.value.find((p) => p.id === pageId)
    if (page && oldName) {
      navTrail.value = navTrail.value.map((n) => (n === oldName ? page.name : n))
      if (navTrail.value.length === 0) navTrail.value = [page.name]
    }
  })
}
// ---- Devices: assign screen, simulate, sync ----
const onDeviceAssign = async (deviceId: string, pageId: string | null) => {
  if (!selectedProfile.value) return
  try {
    // Delta: only the touched device. The PUT validates each sent entry,
    // so dragging the full map turned any stale assignment
    // of ANOTHER device (deleted page, from another profile or incompatible after
    // a resize) into a 422 that seemed to blame the chosen page.
    const body = await devStore.saveAssignments(selectedProfile.value, { [deviceId]: pageId })
    if (body.repaired) {
      const dropped = (body.repaired.dropped ?? []) as Array<{ deviceName: string; pageName: string; reason: string }>
      for (const d of dropped) {
        bdShowToast(t('bd.pageUnassignedFrom', { page: d.pageName, devices: d.deviceName }))
      }
    }
    const device = devStore.devices.value.find((d) => d.id === deviceId)
    if (pageId) {
      const page = (currentPages.value ?? []).find((p) => p.id === pageId)
      bdShowToast(t('bd.deviceAssigned', { page: page?.name ?? pageId, device: device?.name ?? deviceId }))
    } else {
      bdShowToast(t('bd.deviceUnassigned', { device: device?.name ?? deviceId }))
    }
    // If this device is simulated in use mode, open its screen (or empty).
    if (deviceId === previewDeviceId.value && mode.value === 'use' && pageId) {
      await onPageSelect(pageId)
    }
  } catch (e: any) {
    if (e?.status === 422 && Array.isArray(e?.details) && e.details.length > 0) {
      const first = e.details[0]
      const pageName = (currentPages.value ?? []).find((p) => p.id === first.pageId)?.name ?? first.pageId
      const reason = first.reason === 'free-mode'
        ? t('bd.deviceCompatFree')
        : first.reason
      bdShowToast(t('bd.blockedNav', {
        page: pageName,
        device: devStore.devices.value.find((d) => d.id === first.deviceId)?.name ?? first.deviceId,
        reason,
      }))
    } else {
      bdShowToast(String(e?.message ?? e))
    }
  }
}
const onPreviewDeviceChange = async (deviceId: string | null) => {
  previewDeviceId.value = deviceId
  selectedButton.value = null
  if (mode.value === 'use' && deviceId) {
    const target = devStore.assignments.value[deviceId]
    if (target && target !== currentPage.value?.id && (currentPages.value ?? []).some((p) => p.id === target)) {
      await onPageSelect(target)
    }
  }
}
// "Add screen" in the Devices dropdown: creates a new screen for an
// unassigned device and assigns it in this profile.
// - HW keypad: free-mode page LOCKED to that device
//   (`data.lockedByDevice`): no drag or resize, actions only. Its initial
//   layout (size + keys) 1:1 clones its settings/wizard design
//   via `keypadPageKeys` (same number of buttons, same position and
//   size, e.g. 4x5 with wide ones): with an empty map, full grid.
// - Rest: classic page of its size (deck) or default, then assign.
// The POST body comes from `buildDeviceScreenPage` (same size as the
// per-row "+" button reuses); here only the key clone branches.
const onDeviceAddScreen = async (deviceId: string) => {
  const pid = selectedProfile.value
  if (!pid) return
  const device = devStore.devices.value.find((d) => d.id === deviceId)
  if (!device || devStore.assignments.value[deviceId]) return
  await createAndAssignScreen(pid, device as any)
}
// Per-row "+" button (keypad/deck already assigned): creates ANOTHER page for that
// device (same size, unique name) and assigns it in this profile via delta
// PUT assignments. The previous one stays available in the select; the
// device list is not touched (no duplicate rows).
const onDeviceAddPage = async (deviceId: string) => {
  const pid = selectedProfile.value
  if (!pid) return
  const device = devStore.devices.value.find((d) => d.id === deviceId)
  if (!device) return
  await createAndAssignScreen(pid, device as any)
}
const createAndAssignScreen = async (pid: string, device: LogicalDevice) => {
  await withPageOp(async () => {
    const order = (currentPages.value ?? []).length
    const payload = buildDeviceScreenPage(
      device as any,
      (currentPages.value ?? []).map((p) => p.name),
      order,
      device.kind === 'deck' ? (devStore.hwStatus.value.grid ?? null) : null,
    )
    if (device.kind === 'keypad') {
      const size = resolveKeypadSize(device as any)
      const created = await apiPost('/pages', { profile_id: pid, ...payload })
      const cells = size.cols * size.rows
      // 1:1 clone of the device layout (position + size of each key).
      // No recorded map: dense full grid as fallback.
      const keys = keypadPageKeys(
        (device as any)?.layout_map, size.cols, size.rows,
        (device as any)?.layout_model ?? null,
      )
      const specs = keys.length ? keys : Array.from({ length: cells }, (_, pos) => ({
        position: pos, x: pos % size.cols, y: Math.floor(pos / size.cols), w: 1, h: 1,
      }))
      for (const k of specs) {
        try {
          // With geometry: created as a GridStack widget (x/y/w/h), not as a
          // classic key with no coords (all collapsed to 1x1 and lost
          // the device layout's wide ones).
          await apiPost('/buttons', { page_id: created.id, position: k.position, x: k.x, y: k.y, w: k.w, h: k.h, data: {} })
        } catch { /* one failed key does not sink the screen */ }
      }
      await devStore.saveAssignments(pid, { [device.id]: created.id })
      await loadProfile()
      await selectPage(created.id)
      navTrail.value = currentPage.value ? [currentPage.value.name] : []
      bdShowToast(t('bd.deviceAssigned', { page: created.name ?? device.name, device: device.name }))
    } else {
      const created = await apiPost('/pages', { profile_id: pid, ...payload })
      await devStore.saveAssignments(pid, { [device.id]: created.id })
      await loadProfile()
      await selectPage(created.id)
      navTrail.value = currentPage.value ? [currentPage.value.name] : []
      bdShowToast(t('bd.deviceAssigned', { page: created.name ?? device.name, device: device.name }))
    }
  })
}
const onDevicesChanged = async () => {
  try {
    await devStore.loadDevices()
    if (selectedProfile.value) await devStore.loadAssignments(selectedProfile.value)
  } catch { /* noop */ }
  try {
    await refreshDeviceStatus()
  } catch { /* noop */ }
  // The conflict dialog is autonomous (5 s poll), but on a device change it
  // re-polls right away to show/hide without waiting for the tick.
  try {
    await sdConflictDialog.value?.refresh()
  } catch { /* noop */ }
}
const onPageBlockedMsg = (e: Event) => {
  const d = (e as CustomEvent).detail
  if (d?.pageId) {
    const page = (currentPages.value ?? []).find((p) => p.id === d.pageId)
    bdShowToast(t('bd.blockedNav', { page: page?.name ?? d.pageId, device: 'Stream Deck', reason: d.reason ?? '' }))
  }
}
// Daemon run errors (via WS `action.error` or a 200 response with
// success:false): visible toast. Dedupes the direct+WS-echo burst.
let lastActionErrorMsg = ''
let lastActionErrorAt = 0
const onActionErrorMsg = (e: Event) => {
  const d = (e as CustomEvent).detail
  const msg = typeof d?.message === 'string' && d.message
    ? d.message
    : (typeof d?.error === 'string' ? d.error : 'Error al ejecutar la acción')
  const now = Date.now()
  if (msg === lastActionErrorMsg && now - lastActionErrorAt < 2000) return
  lastActionErrorMsg = msg
  lastActionErrorAt = now
  bdShowToast(msg)
}
// System notification with the panel open (the OS already warned on its
// own): in-app echo with the same 2 s dedupe as errors.
let lastNotificationMsg = ''
let lastNotificationAt = 0
const onNotificationMsg = (e: Event) => {
  const d = (e as CustomEvent).detail
  const message = typeof d?.message === 'string' ? d.message : ''
  if (!message) return
  const title = typeof d?.title === 'string' ? d.title : ''
  const msg = title ? `${title}: ${message}` : message
  const now = Date.now()
  if (msg === lastNotificationMsg && now - lastNotificationAt < 2000) return
  lastNotificationMsg = msg
  lastNotificationAt = now
  bdShowToast(msg)
}

// Unassigned key on a DEDICATED keypad: configurable toast opening the
// recording wizard with that usage preselected. `primary:true`
// (only carried by old helper payloads, which no longer auto-mark) never
// triggers this notice. Reuses the existing toast (its action acts as
// "Assign now") and respects the preference
// `bundeck:keypad-unassigned-toast` (see KeypadsPane + useKeypads.ts).
// Without `primary` it counts as non-primary (as always).
let lastUnassignedAt = 0
const onInputKeyMsg = (e: Event) => {
  const d = (e as CustomEvent).detail ?? {}
  if (!shouldShowUnassignedToast(d)) return
  // Preference defaulting OFF (see loadUnassignedToastPref): respects what
  // is already saved; whoever never touched it gets no notice.
  if (!loadUnassignedToastPref()) return
  const now = Date.now()
  if (now - lastUnassignedAt < 4000) return
  lastUnassignedAt = now
  const raw = (d as any).code ?? (d as any).usage
  const code = typeof raw === 'number'
    ? `0x${raw.toString(16).toUpperCase().padStart(2, '0')}`
    : String(raw ?? '?')
  const usage = Number((d as any).usage ?? (d as any).code)
  const deviceId = typeof (d as any).dev === 'string' ? (d as any).dev : null
  bdShowToast(t('keypad.unassignedFound', { code }), () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('bundeck:open-keylearn', {
        detail: { deviceId, usage: Number.isFinite(usage) ? usage : null },
      }))
    }
  })
}

const onPageDelete = async (page: PageData | null) => {
  if (!page || currentPages.value.length < 2) return
  // Snapshot from the API (not just local state): if deleted right
  // after creating keys and the WS refetch has not arrived yet, Undo would
  // lose buttons.
  const toSnap = (b: any) => ({
    position: b.position,
    x: b.x ?? null,
    y: b.y ?? null,
    w: b.w ?? 1,
    h: b.h ?? 1,
    parent_widget_id: b.parent_widget_id ?? null,
    widget_type: b.widget_type ?? null,
    data: JSON.parse(JSON.stringify(b.data ?? {})),
  })
  let snapButtons: ReturnType<typeof toSnap>[]
  try {
    const fresh = await apiGet(`/buttons?pageId=${encodeURIComponent(page.id)}`)
    snapButtons = (fresh ?? []).map(toSnap)
  } catch {
    snapButtons = currentButtons.value.filter((b) => b.page_id === page.id).map(toSnap)
  }
  const snapshot = {
    name: page.name,
    isFolder: page.is_folder === 1,
    buttons: snapButtons,
  }
  const ok = await withPageOp(async () => {
    await deletePage(page.id)
  })
  if (!ok) return
  bdShowToast(t('bd.pageDeleted', { name: snapshot.name }), async () => {
    pageBusy.value = true
    try {
      const restored = await createPage(uniquePageName(snapshot.name), snapshot.isFolder)
      for (const btn of snapshot.buttons) {
        // apiPost (not raw fetch): before, `${API_BASE}/buttons` was used with an
        // unwrapped ComputedRef -> "[object Object]/buttons" URL, the POST
        // failed silently and Undo restored the EMPTY page.
        // Free geometry (x/y/w/h) is preserved too: without it restored
        // keys collapsed to legacy positions.
        await apiPost('/buttons', {
          page_id: restored.id,
          position: btn.position,
          ...(btn.x !== undefined && btn.x !== null ? { x: btn.x } : {}),
          ...(btn.y !== undefined && btn.y !== null ? { y: btn.y } : {}),
          w: btn.w ?? 1,
          h: btn.h ?? 1,
          ...(btn.parent_widget_id ? { parent_widget_id: btn.parent_widget_id } : {}),
          ...(btn.widget_type ? { widget_type: btn.widget_type } : {}),
          data: btn.data,
        })
      }
      await loadProfile()
      await selectPage(restored.id)
    } catch (error: any) {
      bdShowToast(error?.message ?? 'Error al restaurar la página')
    } finally {
      pageBusy.value = false
    }
  })
}

// Keys: run with the rules engine (actions + rules + {{vars}})
const allPositions = () => Array.from({ length: gridCols.value * gridRows.value }, (_, i) => i)
// Local + remote union (cross-device spinner): StageBoard
// shows the spinner and blocks re-pressing on both.
const busyUnion = computed(() => [...new Set([...executingButtons.value, ...remoteBusyPositions.value])])
const engine = createKeyEngine({
  getButton,
  getExecData: (pos: number) =>
    selectedButton.value === pos ? { ...buttonConfig.value } : (getButton(pos)?.data ?? null),
  execRemote: (action: any, ctx: Record<string, any>) =>
    executeSingleAction(action, {
      deviceId: deviceId.value,
      pressType: 'short',
      source: 'web',
      ...ctx,
      profileId: currentProfile.value?.id,
    }),
  toast: (msg: string) => bdShowToast(msg),
  noActionsToast: () => bdShowToast(t('bd.noActionsToast')),
  // `local.*` actions run on the client: reported to the daemon
  // (POST /press-logs, best-effort) so Logs also shows them.
  reportPress: (info) => {
    void apiPost('/press-logs', {
      buttonId: info.ctx?.buttonId ?? null,
      pageId: info.ctx?.pageId ?? currentPage.value?.id ?? null,
      profileId: currentProfile.value?.id ?? null,
      position: Number.isInteger(info.ctx?.position) ? info.ctx.position : null,
      pressType: info.ctx?.pressType ?? 'short',
      deviceId: deviceId.value ?? info.ctx?.deviceId ?? null,
      deviceName: null,
      source: 'web',
      actionType: info.actionType,
      actionIndex: 0,
      actionId: null,
      success: info.success,
      error: info.error ?? null,
      durationMs: info.durationMs ?? null,
    }).catch(() => {})
  },
  profileName: () => currentProfile.value?.name ?? '',
  pageName: () => currentPage.value?.name ?? '',
  pageId: () => currentPage.value?.id ?? '',
  executing: executingButtons,
  // Cross-lock: if another device runs the key, the local one is ignored.
  isExternallyExecuting: (pos: number) => isRemoteBusy(pos),
})
const onExecute = (position: number) => {
  void engine.execKey(position, 'press')
}
const onDeleteButton = async (position: number) => {
  const btn = getButton(position)
  if (!btn) return
  const snapshot = JSON.parse(JSON.stringify(btn.data))
  await deleteButton(position)
  bdShowToast(t('bd.keyCleared'), async () => {
    buttonConfig.value = { ...snapshot }
    await saveButtonConfig()
  })
}
const onUpdateField = (key: string, value: any) => {
  buttonConfig.value = { ...buttonConfig.value, [key]: value }
  // When choosing the HA entity (switch, cover, weather...): if the looks are the
  // auto-added generic pair (light bulb, uncustomized), switch them by themselves to
  // the domain icons. Best-effort: never breaks editing.
  if (key === 'actions' || key === 'pressActions' || key === 'rules') maybeUpgradeHaLooks()
  bumpConfigVersion()
}

/** Switches the generic HA pair (light bulb) to the chosen domain icons. */
const maybeUpgradeHaLooks = () => {
  try {
    const cfg: any = buttonConfig.value
    if (!cfg || !Array.isArray(cfg.looks)) return
    const ha = keyActionsOf(cfg).find(
      (a: any) => String(a?.type ?? '') === 'homeassistant.entity' && String(a?.parameters?.entityId ?? '').includes('.'),
    ) as any
    if (!ha) return
    const upgraded = upgradeHaLooksForEntity(cfg.looks, ha?.parameters?.entityId, t)
    if (!upgraded) return
    buttonConfig.value = { ...cfg, looks: upgraded }
  } catch { /* best effort */ }
}
const onTest = () => {
  if (selectedButton.value === null) return
  void engine.execKey(selectedButton.value, 'press')
}
/**
 * Test ONE inspector row (explicit gesture: runs even if the row
 * is off; on/off only affects real presses). Resolves the
 * action in the current draft (pressTab or `r{i}.then|else` rule).
 */
const onTestAction = async (kind: string, index: number) => {
  if (selectedButton.value === null) return
  const cfg: any = buttonConfig.value
  let action: any = null
  const m = /^r(\d+)\.(then|else)$/.exec(kind)
  if (m) {
    const r = (cfg?.rules ?? [])[+m[1]]
    action = (r?.[m[2] as 'then' | 'else'] ?? [])[index] ?? null
  } else {
    action = getActionsForKind(cfg, kind as PressKind)[index] ?? null
  }
  if (!action) return
  try {
    const btn = getButton(selectedButton.value)
    const res: any = await executeSingleAction(action, {
      buttonId: btn?.id ?? null,
      pageId: currentPage.value?.id ?? null,
      profileId: currentProfile.value?.id ?? null,
      position: selectedButton.value,
      pressType: 'short',
      source: 'web',
    })
    if (res?.success === false) {
      bdShowToast(`${t('bd.testAction')}: ${res?.error ?? 'error'}`)
    }
  } catch (e) {
    bdShowToast(`${t('bd.testAction')}: ${String((e as Error)?.message ?? e)}`)
  }
}
/** Maintenance: disables the key without deleting it (reversible dry-run). */
const onToggleDisabled = async () => {
  if (selectedButton.value === null || !getButton(selectedButton.value)) return
  onUpdateField('disabled', !isButtonDisabled(buttonConfig.value))
  await saveButtonConfig()
}

// ---- Key history + clipboard (undo/redo/copy/paste/duplicate) ----
const keyHistory = new ButtonHistory()
const historyEpoch = ref(0)
const keyCanUndo = computed(() => (historyEpoch.value, keyHistory.canUndo()))
const keyCanRedo = computed(() => (historyEpoch.value, keyHistory.canRedo()))
const refreshHistoryFlags = () => {
  historyEpoch.value++
}
// Clean point when changing key or page: the just-loaded draft.
watch([selectedButton, currentPage], () => {
  keyHistory.reset(buttonConfig.value)
  refreshHistoryFlags()
})
// Each confirmed edit (bumpConfigVersion) pushes a snapshot.
watch(buttonConfigVersion, () => {
  keyHistory.push(buttonConfig.value)
  refreshHistoryFlags()
})
const onUndoKey = async () => {
  const prev = keyHistory.undo(buttonConfig.value)
  if (prev === null) return
  buttonConfig.value = prev
  refreshHistoryFlags()
  await saveButtonConfig()
  bdShowToast(t('bd.keyUndone'))
}
const onRedoKey = async () => {
  const next = keyHistory.redo(buttonConfig.value)
  if (next === null) return
  buttonConfig.value = next
  refreshHistoryFlags()
  await saveButtonConfig()
  bdShowToast(t('bd.keyRedone'))
}
const onCopyKey = () => {
  if (selectedButton.value === null) {
    bdShowToast(t('bd.selectKeyFirst'))
    return
  }
  copyButtonToClipboard(buttonConfig.value, String(buttonConfig.value?.label ?? ''))
  bdShowToast(t('bd.keyCopied'))
}
const onPasteKey = async () => {
  if (!hasClipboard()) {
    bdShowToast(t('bd.keyPasteEmpty'))
    return
  }
  if (mode.value !== 'edit') {
    bdShowToast(t('bd.switchToEdit'))
    return
  }
  if (selectedButton.value === null || !currentPage.value) {
    bdShowToast(t('bd.selectKeyFirst'))
    return
  }
  const snapshot = cloneButtonData(buttonConfig.value)
  buttonConfig.value = takeClipboardCopy()
  keyHistory.push(buttonConfig.value)
  refreshHistoryFlags()
  await saveButtonConfig()
  bdShowToast(t('bd.keyPasted'), async () => {
    // Pasting over an empty slot created the button: restoring the
    // empty draft deletes it (saveButtonConfig deletes with no content).
    buttonConfig.value = snapshot
    keyHistory.push(buttonConfig.value)
    refreshHistoryFlags()
    await saveButtonConfig()
  })
}
const onDuplicateKey = async () => {
  if (mode.value !== 'edit') {
    bdShowToast(t('bd.switchToEdit'))
    return
  }
  if (!currentPage.value) return
  const source = selectedButton.value !== null ? cloneButtonData(buttonConfig.value) : takeClipboardCopy()
  if (!source) {
    bdShowToast(t('bd.keyPasteEmpty'))
    return
  }
  await duplicateDataToFreeSlot(source)
}
/** Duplicate the context-menu key (right click): same path as Ctrl+D. */
const onDuplicateKeyAt = async (position: number) => {
  if (mode.value !== 'edit') {
    bdShowToast(t('bd.switchToEdit'))
    return
  }
  if (!currentPage.value) return
  const target = getButton(position)
  if (!target) return
  // The selected key provides the draft (with unsaved edits,
  // like Ctrl+D); the rest copy their saved `data`.
  const source = position === selectedButton.value
    ? cloneButtonData(buttonConfig.value)
    : cloneButtonData(target.data)
  if (!source) {
    bdShowToast(t('bd.keyPasteEmpty'))
    return
  }
  await duplicateDataToFreeSlot(source)
}
/** Shared Ctrl+D / context-menu core: first free cell + toast with undo. */
const duplicateDataToFreeSlot = async (source: any) => {
  if (!currentPage.value) return
  const total = Math.max(1, (gridCols.value || 0) * (gridRows.value || 0))
  const occupied = new Set(currentButtons.value.map((b) => b.position))
  let free = -1
  for (let i = 0; i < total; i++) {
    if (!occupied.has(i)) {
      free = i
      break
    }
  }
  if (free < 0) {
    bdShowToast(t('bd.noFreeSlot'))
    return
  }
  try {
    const created = await apiRequest('/buttons', {
      method: 'POST',
      body: JSON.stringify({ page_id: currentPage.value.id, position: free, data: source }),
    })
    currentButtons.value.push(created)
    bdShowToast(t('bd.keyDuplicated'), async () => {
      try {
        await apiRequest(`/buttons/${created.id}`, { method: 'DELETE', body: JSON.stringify({}) })
        const idx = currentButtons.value.findIndex((b) => b.id === created.id)
        if (idx > -1) currentButtons.value.splice(idx, 1)
      } catch { /* best effort */ }
    })
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
/** Drag of .streamDeckProfile over the app: drop to import (new profile). */
const sdDropActive = ref(false)
let sdDropDepth = 0
const onSdDragEnter = (e: DragEvent) => {
  if (kiosk.value || !hasFileDrag(e)) return
  e.preventDefault()
  sdDropDepth++
  sdDropActive.value = true
}
const onSdDragOver = (e: DragEvent) => {
  if (sdDropActive.value) e.preventDefault()
}
const onSdDragLeave = (e: DragEvent) => {
  if (!sdDropActive.value) return
  sdDropDepth = Math.max(0, sdDropDepth - 1)
  if (sdDropDepth === 0) sdDropActive.value = false
}
const onSdDrop = async (e: DragEvent) => {
  sdDropDepth = 0
  sdDropActive.value = false
  if (kiosk.value) return
  const files = extractProfileFiles(e.dataTransfer?.files)
  if (!files.length) return
  e.preventDefault()
  for (const f of files) {
    try {
      const r = await importStreamDeckFile(API_BASE.value, f)
      const sum = summarizeImportPlan(r)
      bdShowToast(`${t('bd.sdImported', { name: r.profileName ?? r.name })} (${sum.native + sum.bridge}/${sum.total})`)
    } catch (err) {
      bdShowToast(`${t('bd.sdImportFailed')}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  await loadProfiles().catch(() => {})
}
/** Editing shortcuts (outside text fields only): Ctrl+Z/Y/C/V/D. */
const onEditKeys = (e: KeyboardEvent): boolean => {
  if (mode.value !== 'edit' || !e.ctrlKey || e.metaKey || e.altKey) return false
  const el = e.target as HTMLElement | null
  if (el && typeof (el as any).closest === 'function' && el.closest('input, textarea, select, [contenteditable="true"]')) return false
  if (selectedButton.value === null) return false
  const k = (e.key || '').toLowerCase()
  if (k === 'z' && !e.shiftKey) {
    e.preventDefault()
    void onUndoKey()
    return true
  }
  if (k === 'y' || (k === 'z' && e.shiftKey)) {
    e.preventDefault()
    void onRedoKey()
    return true
  }
  if (k === 'c') {
    e.preventDefault()
    onCopyKey()
    return true
  }
  if (k === 'v') {
    e.preventDefault()
    void onPasteKey()
    return true
  }
  if (k === 'd') {
    e.preventDefault()
    void onDuplicateKey()
    return true
  }
  return false
}
const onClearKey = async () => {
  if (selectedButton.value === null || !getButton(selectedButton.value)) return
  const snapshot = JSON.parse(JSON.stringify(buttonConfig.value))
  // setActionsForKind also empties the `pressActions.click` mirror: without that,
  // the stale mirror resurrected the actions on save and the key did not
  // empty (same mechanism as the failure when adding the 2nd action).
  buttonConfig.value = setActionsForKind({
    ...buttonConfig.value,
    label: '',
    textTop: '',
    textBottom: '',
    icon: '',
    iconImage: '',
    emoji: '',
    actions: [],
    rules: [],
    looks: [],
    stateVar: ''
  }, 'click', [])
  // Immediate save: without this, emptying depended on autosave
  // (800 ms) and two mutations in a row could cancel the timeout and leave
  // isSaving hanging - the key looked "stuck" without emptying.
  await saveButtonConfig()
  bdShowToast(t('bd.keyCleared'), async () => {
    buttonConfig.value = { ...snapshot }
    await saveButtonConfig()
  })
}

// Actions: library -> key
const ensureEditableTarget = (): boolean => {
  if (mode.value !== 'edit') {
    bdShowToast(t('bd.switchToEdit'))
    return false
  }
  if (selectedButton.value === null) {
    bdShowToast(t('bd.selectKeyFirst'))
    return false
  }
  return true
}
/** Readable name of a control (for the replacement dialog). */
const controlLabelOf = (type: string): string => {
  const ad = findActionAdata(plugins.value as any, type)
  return (typeof ad?.name === 'string' && ad.name) || type
}
/**
 * Surface guard: the key shows ONE single interactive control.
 * - Another control from a DIFFERENT widget -> ask to replace it (remove it from the draft).
 * - The same control or same family (e.g. two `tuya.device` with
 *   different deviceId, or Tuya + HA sharing the `smart-home` widget) ->
 *   stacking allowed: the first is represented and ALL run on press.
 *   So one button can control several lights at once.
 * Also, a control added in Fixed mode warns it is only represented
 * in Free mode (still added: in Fixed the key looks normal).
 * Returns false only if the user cancels the replacement.
 * A `kind` other than click does not compete for the surface (run only).
 */
const ensureControlSlot = async (type: string, kind: PressKind = 'click'): Promise<boolean> => {
  if (actionTypeSurfaceKind(plugins.value as any, type) !== 'control') return true
  if (kind !== 'click') return true
  // Effective click list (not raw `actions[]`): after the first save
  // `actions[]` and `pressActions.click` are mirrors and only this reading
  // unifies them. The draft is rewritten with setActionsForKind so the
  // mirror does not resurrect the removed control (see note in addAction).
  const draft = getActionsForKind(buttonConfig.value, 'click')
  const existing = findControlAction(draft)
  if (!existing) {
    if (pageLayoutMode.value !== 'gridstack') {
      bdShowToast(t('bd.controlNeedsFree'))
    }
    return true
  }
  if (existing.type === type) return true
  try {
    const prevComp = controlComponentOf(existing.type)
    const nextComp = controlComponentOf(type)
    if (prevComp && prevComp === nextComp) return true
  } catch { /* when in doubt, ask to replace */ }
  const ok = await askConfirm(
    t('bd.controlReplaceTitle'),
    t('bd.controlReplaceMsg', { old: controlLabelOf(existing.type), new: controlLabelOf(type) }),
    t('bd.controlReplaceOk')
  )
  if (!ok) return false
  buttonConfig.value = setActionsForKind(
    buttonConfig.value,
    'click',
    draft.filter((a: any) => !isControlAction(a))
  )
  bumpConfigVersion()
  return true
}
/** Inherits label and icon from the action when the key ends up with it as
 *  ONLY direct action and had no own text/visual (see
 *  useActionDefaults). Generic: comes from the manifest via plugins + locale. */
const inheritSingleActionDefaults = (type: string) => {
  const next = applySingleActionDefaults(buttonConfig.value, {
    type,
    plugins: plugins.value,
    locale: currentLocale.value,
    t: (k: string) => t(k),
  })
  if (next !== buttonConfig.value) {
    buttonConfig.value = next
    bumpConfigVersion()
  }
}
/** Adds an action to the indicated press type's list. */
const addActionToKind = async (type: string, kind: PressKind): Promise<boolean> => {
  if (kind === 'click') return addActionGuarded(type)
  const priorActions = countPressActions(buttonConfig.value)
  if (!(await ensureControlSlot(type, kind))) return false
  const created = createAction(type)
  const next = setActionsForKind(buttonConfig.value, kind, [
    ...getActionsForKind(buttonConfig.value, kind),
    created,
  ])
  buttonConfig.value = next
  bumpConfigVersion()
  inheritSingleActionDefaults(type)
  await saveButtonConfig()
  await afterActionAdded(type, priorActions, (created as any)?.parameters)
  return true
}
/** Adds an action to the draft with surface guard and immediate save. */
const addActionGuarded = async (type: string): Promise<boolean> => {
  const priorActions = countPressActions(buttonConfig.value)
  if (!(await ensureControlSlot(type))) return false
  addAction(type)
  inheritSingleActionDefaults(type)
  // Immediate save: without this the empty key depends on autosave
  // (800 ms) and the user sees nothing on press.
  await saveButtonConfig()
  const createdList = (buttonConfig.value as any)?.actions
  const createdParams = Array.isArray(createdList) && createdList.length
    ? (createdList[createdList.length - 1] as any)?.parameters
    : null
  await afterActionAdded(type, priorActions, createdParams)
  return true
}
/** In free mode, pressing a library action with no key selected
 *  creates a new key with that action (no selectable "free slots" as
 *  in Fixed: before, only the "select a key" toast appeared). In Fixed or with
 *  valid selection returns false to follow the normal flow.
 *  `createFreeKey` already leaves the key created and selected. */
const ensureFreeKeyForAction = async (type: string): Promise<boolean> => {
  if (mode.value !== 'edit') return false
  if (pageLayoutMode.value !== 'gridstack') return false
  if (selectedButton.value !== null && getButton(selectedButton.value)) return false
  try {
    await createFreeKey({ actionType: type })
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
  return true
}
const onActionPick = async (type: string) => {
  // Free mode: pressing an action with no key selected creates a key
  // new with that action (no "free slots" to select as in Fixed).
  if (await ensureFreeKeyForAction(type)) return
  if (!ensureEditableTarget()) return
  try {
    await addActionGuarded(type)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
const onActionDrop = async (position: number, type: string) => {
  if (mode.value !== 'edit') return
  try {
    await selectButton(position)
    await addActionGuarded(type)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
const onActionDropSelected = async (type: string, kind?: PressKind) => {
  // Same as pressing in the library: in free mode with no selection a key is created.
  // Main click only; double/triple/long/rules need a target.
  if ((kind ?? 'click') === 'click' && await ensureFreeKeyForAction(type)) return
  if (!ensureEditableTarget()) return
  try {
    await addActionToKind(type, kind ?? 'click')
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
const focusLibrary = () => {
  if (!bdShowLeft.value) bdSetPanels(true, bdShowRight.value)
  nextTick(() => actionsPanel.value?.focusSearch())
}

// ---- Export / import keys (JSON as data, never code) ----
const ioMode = ref<'export' | 'import'>('export')
const ioExportText = ref('')
const ioExportIntro = ref('')
const ioExportNeeds = ref<string[]>([])
const ioImportText = ref('')
const ioImportPos = ref<number | null>(null)
const ioParsed = ref<SharedDoc | null>(null)
const ioParseErrorKey = ref('')
const ioBusy = ref(false)

const apiBase = API_BASE
// No fetch hangs forever: without a timeout, a busy daemon left
// pageBusy active and the whole UI "stuck" (failed to fetch when the browser aborted).
// Through the tunnel (internet) heavy responses exceed 15 s: bigger budget.
const FETCH_TIMEOUT_MS = getTunnelToken() ? 45000 : 15000
const apiGet = async (path: string) => {
  const res = await fetch(`${apiBase.value}${path}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`)
  return res.json()
}
const apiPost = async (path: string, body: any, timeoutMs: number = FETCH_TIMEOUT_MS) => {
  const res = await fetch(`${apiBase.value}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error(txt || `POST ${path}: ${res.status}`)
  }
  return res.json().catch(() => ({}))
}
const apiDel = async (path: string) => {
  const res = await fetch(`${apiBase.value}${path}`, { method: 'DELETE', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error(txt || `DELETE ${path}: ${res.status}`)
  }
  return res.json().catch(() => ({}))
}
const apiPut = async (path: string, body: any) => {
  const res = await fetch(`${apiBase.value}${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  })
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error(txt || `PUT ${path}: ${res.status}`)
  }
  return res.json().catch(() => ({}))
}
/** Per-page layout mode: 'classic' (fixed grid) or 'gridstack' (resizable). */
const parsePageData = (d: any): Record<string, any> => {
  let cur: any = d
  // Tolerates historical double/triple encoding (see db.normalizeJsonData).
  for (let i = 0; i < 5 && typeof cur === 'string'; i++) {
    const t = cur.trim()
    if (!t) return {}
    try { cur = JSON.parse(t) } catch { return {} }
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}
}
/** Optimistic override: the UI changes instantly when pressing Fixed/Free,
 *  even if the PUT to the daemon is slow or fails (then it reverts). */
const layoutModeOverride = ref<Record<string, 'classic' | 'gridstack'>>({})
const pageLayoutMode = computed<'classic' | 'gridstack'>(() => {
  const pid = (currentPage.value as any)?.id
  if (pid && layoutModeOverride.value[pid]) return layoutModeOverride.value[pid]
  const m = parsePageData((currentPage.value as any)?.data)?.layoutMode
  return m === 'gridstack' ? 'gridstack' : 'classic'
})
const onLayoutModeChange = async (mode: 'classic' | 'gridstack') => {
  if (!currentPage.value || pageLayoutMode.value === mode) return
  // Page locked by hardware: the layout is dictated by its settings design,
  // it cannot switch to fixed (the visible warning is in the panel).
  if (pageLockedBy((currentPage.value as any)?.data)) {
    bdShowToast(t('bd.hardwareLockedNote', { device: lockedDeviceNameOf(currentPage.value) }))
    return
  }
  // Switching an assigned page to free asks for confirmation and unassigns it.
  if (mode === 'gridstack') {
    const hw = decksOfCurrentChain.value.filter((d) =>
      (devStore.assignments.value[d.id] === (currentPage.value as any).id)
    )
    if (hw.length) {
      const ok = await askConfirm(
        t('bd.confirmFreeTitle'),
        t('bd.confirmFreeMsg', {
          page: (currentPage.value as any).name,
          devices: hw.map((d) => d.name).join(', '),
        }),
        t('bd.confirmFreeOk'),
      )
      if (!ok) return
      try {
        const map: Record<string, string | null> = {}
        for (const d of hw) map[d.id] = null
        await devStore.saveAssignments(selectedProfile.value, map)
        bdShowToast(t('bd.pageUnassignedFrom', {
          page: (currentPage.value as any).name,
          devices: hw.map((d) => d.name).join(', '),
        }))
      } catch (e) {
        bdShowToast(String((e as Error)?.message ?? e))
        return
      }
    }
  }
  const pid = (currentPage.value as any).id
  const prev = pageLayoutMode.value
  layoutModeOverride.value[pid] = mode
  try {
    const data = { ...parsePageData((currentPage.value as any)?.data), layoutMode: mode }
    await updatePage(pid, { data } as any)
    // Synced: release the override so the server rules.
    if (layoutModeOverride.value[pid] === mode) delete layoutModeOverride.value[pid]
  } catch (e) {
    if (layoutModeOverride.value[pid] === mode) layoutModeOverride.value[pid] = prev
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
/** Row/column change with guard: if a deck shows this page and the
 *  new size does not fit, ask for confirmation and unassign it. */
const onGridSizeChange = async (dx: number, dy: number) => {
  // Page locked by hardware: the size is dictated by its settings design,
  // it is not resized (the visible warning is in the panel).
  if (currentPage.value && pageLockedBy((currentPage.value as any)?.data)) {
    bdShowToast(t('bd.hardwareLockedNote', { device: lockedDeviceNameOf(currentPage.value) }))
    return
  }
  const nextCols = gridCols.value + dx
  const nextRows = gridRows.value + dy
  // Content guard (the steppers already apply it in the UI): shrinking must not
  // leave keys outside the grid. In free mode the stepper before did
  // nothing visible (GridStack rules) and the config stayed inconsistent.
  if ((dx < 0 || dy < 0) && currentPage.value) {
    const positions = (currentButtons.value ?? []).map((b: any) => b.position)
    const fits = gridResizeFits(
      pageLayoutMode.value,
      positions,
      (currentButtons.value ?? []) as any[],
      nextCols,
      nextRows,
    )
    if (!fits) {
      bdShowToast(t('bd.gridShrinkBlocked'))
      return
    }
  }
  const hw = (currentPage.value ? decksOfCurrentChain.value.filter((d) =>
    devStore.assignments.value[d.id] === (currentPage.value as any).id
  ) : []).filter((d) => {
    const want = resolveDeckSize(d) ?? devStore.hwStatus.value.grid
    return !want || want.cols !== nextCols || want.rows !== nextRows
  })
  if (hw.length && currentPage.value) {
    const ok = await askConfirm(
      t('bd.confirmResizeTitle'),
      t('bd.confirmResizeMsg', {
        page: (currentPage.value as any).name,
        size: `${nextCols}×${nextRows}`,
        devices: hw.map((d) => {
          const want = resolveDeckSize(d) ?? devStore.hwStatus.value.grid
          return want ? `${d.name} (${want.cols}×${want.rows})` : d.name
        }).join(', '),
      }),
      t('bd.confirmResizeOk'),
    )
    if (!ok) return
  }
  await changeGridSize(dx, dy)
  if (hw.length && currentPage.value && selectedProfile.value) {
    try {
      const map: Record<string, string | null> = {}
      for (const d of hw) map[d.id] = null
      await devStore.saveAssignments(selectedProfile.value, map)
      bdShowToast(t('bd.pageUnassignedFrom', {
        page: (currentPage.value as any).name,
        devices: hw.map((d) => d.name).join(', '),
      }))
    } catch (e) {
      bdShowToast(String((e as Error)?.message ?? e))
    }
  }
}
/** Persist GridStack geometry on move/resize (same keys, same drawers).
 *  PUTs go in parallel and local state merges with the rows the
 *  daemon returns: before it was N serial PUTs + a full GET, and in
 *  free mode with several keys the UI got "stuck".
 *  Geometry is clamped to the configured grid: a wild resize
 *  (e.g. h=25) can no longer stretch the board with the stepper untouched.
 *  Ids that no longer exist in the DB (GridStack ghost nodes after
 *  duplicates/optimistic writes, late echoes after deletion) are ignored instead of
 *  peppering the daemon with PUTs that only return 404. */
const onGsLayoutChange = async (items: Array<{ id: string; x: number; y: number; w: number; h: number }>) => {
  // Page locked by hardware: GridStack already runs static, but if a
  // late echo arrives nothing is persisted (the layout is dictated by its settings).
  if (currentPage.value && pageLockedBy((currentPage.value as any)?.data)) return
  const known = new Set((currentButtons.value ?? []).map((b: any) => b?.id).filter((id) => typeof id === 'string'))
  const targets = (items ?? []).filter((it) => it?.id && known.has(String(it.id)))
  if (!targets.length) {
    // Nothing to persist (all ghosts): reconcile with the DB in the background
    // to expel the duplicated grid nodes.
    if ((items ?? []).some((it) => it?.id && !known.has(String(it.id)))) {
      loadProfile().catch(() => {})
    }
    return
  }
  const cols = Math.max(1, gridCols.value)
  const rows = Math.max(1, gridRows.value)
  try {
    const updated = (await Promise.all(targets.map((it) => {
      const w = Math.min(cols, Math.max(1, Math.round(Number(it.w) || 1)))
      const h0 = Math.max(1, Math.round(Number(it.h) || 1))
      const x = Math.min(Math.max(0, Math.floor(Number(it.x) || 0)), Math.max(0, cols - w))
      // Inside the grid: y <= rows-1 and h not overflowing (the historical
      // overflow is kept until the user moves it).
      const y = Math.min(Math.max(0, Math.floor(Number(it.y) || 0)), Math.max(0, rows - 1))
      const h = Math.min(h0, Math.max(1, rows - y))
      return apiPut(`/buttons/${encodeURIComponent(it.id)}`, { x, y, w, h }).catch((e) => {
        // The key may have been deleted between drag and PUT: do not sink the rest.
        if (/404|no encontrado/i.test(String((e as Error)?.message ?? e))) return null
        throw e
      })
    })) ?? []).filter((b) => b && typeof b.id === 'string')
    const byId = new Map<string, any>()
    for (const b of updated ?? []) {
      if (b && typeof b.id === 'string') byId.set(b.id, b)
    }
    if (byId.size > 0) {
      currentButtons.value = currentButtons.value.map((b: any) => byId.get(b?.id) ?? b)
    }
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
    // Reconcile in the background without blocking: the DB rules.
    loadProfile().catch(() => {})
  }
}

/** Create a free key. A bounded request + finally avoids leaving Add
 *  disabled indefinitely if the daemon does not respond. */
const createFreeKey = async (opts: { x?: number; y?: number; actionType?: string } = {}) => {
  if (!currentPage.value || pageBusy.value) {
    if (pageBusy.value) bdShowToast(t('bd.pageBusyRetry'))
    return
  }
  // Page locked by hardware: no new keys are created (the layout is
  // dictated by its settings design); actions go to the existing ones.
  if (pageLockedBy((currentPage.value as any)?.data)) {
    bdShowToast(t('bd.hardwareLockedNote', { device: lockedDeviceNameOf(currentPage.value) }))
    return
  }
  try {
    pageBusy.value = true
    const cols = Math.max(1, gridCols.value)
    const rows = Math.max(1, gridRows.value)
    const buttons = (currentButtons.value ?? []) as any[]
    // A drop on a free cell keeps the point where it was dropped. If it is
    // occupied (or there are no coordinates), use the same first free slot as Add.
    // The drop is clamped to the visible grid: before, a drop below the
    // board persisted huge (e.g. y=50) and the grid grew to dozens of
    // rows with the stepper showing 3.
    const drop = opts.x !== undefined && opts.y !== undefined
      ? clampDropCell(opts.x, opts.y, cols, rows)
      : { x: -1, y: -1 }
    const wantedX = drop.x
    const wantedY = drop.y
    const overlaps = (x: number, y: number) => buttons.some((b) => {
      const w = Math.min(cols, Math.max(1, Math.round(Number(b.w) || 1)))
      const h = Math.max(1, Math.round(Number(b.h) || 1))
      const rawX = Number.isFinite(b.x) ? Number(b.x) : (Number(b.position) || 0) % cols
      const rawY = Number.isFinite(b.y) ? Number(b.y) : Math.floor((Number(b.position) || 0) / cols)
      const bx = Math.min(Math.max(0, Math.floor(rawX)), cols - w)
      const by = Math.max(0, Math.floor(rawY))
      return x < bx + w && bx < x + 1 && y < by + h && by < y + 1
    })
    let spot: { x: number; y: number; position: number } | null = null
    if (wantedX >= 0 && wantedY >= 0 && !overlaps(wantedX, wantedY)) {
      const cell = wantedY * cols + wantedX
      const taken = new Set(buttons.map((b) => b.position))
      const maxPosition = buttons.reduce(
        (max, b) => Number.isInteger(b.position) ? Math.max(max, b.position) : max,
        -1
      )
      spot = { x: wantedX, y: wantedY, position: taken.has(cell) ? maxPosition + 1 : cell }
    } else {
      // planFreeCell only looks at geometric occupancy: `position` can go
      // stale when moving widgets in free mode, but its returned value is unique.
      spot = planFreeCell(buttons, cols, rows)
    }
    if (!spot) throw new Error(t('bd.gsNoRoom'))
    // Key created with an action (drop on empty / press with no selection): inherits
    // label and icon from that action; `ensureDefaultIcon` only fills the
    // Zap when the action declares no valid icon.
    const data = ensureDefaultIcon(opts.actionType
      ? applySingleActionDefaults({ actions: [createAction(opts.actionType)] }, {
        type: opts.actionType,
        plugins: plugins.value,
        locale: currentLocale.value,
        t: (k: string) => t(k),
      })
      : {})
    const created = await apiPost('/buttons', {
      page_id: currentPage.value.id,
      position: spot.position,
      x: spot.x,
      y: spot.y,
      w: 1,
      h: 1,
      data,
    }, 15000)
    // POST returns the created row; no second GET needed that could also
    // stay pending and keep the control blocked.
    // Upsert (not a blind push): the WS `button.created` echo can arrive
    // BEFORE the POST responds and already added the key -> the push
    // duplicated the id, GridStack saw two nodes with the same gs-id,
    // relocated one (e.g. y=1) and emitted a ghost `<id>_1` whose PUTs
    // returned 500 "Botón no encontrado".
    if (created && typeof created.id === 'string') {
      const idx = currentButtons.value.findIndex((b: any) => b?.id === created.id)
      if (idx > -1) currentButtons.value[idx] = created
      else currentButtons.value.push(created)
    }
    const pos = created?.position ?? spot.position
    await selectButton(pos)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pageBusy.value = false
  }
}
/** Add an empty key in the first free slot. */
const onGsAdd = async () => createFreeKey()
/** Dropping an action on empty grid space creates and configures the key in one POST. */
const onGsActionDrop = async (x: number, y: number, type: string) => {
  if (mode.value !== 'edit' || pageLayoutMode.value !== 'gridstack') return
  await createFreeKey({ x, y, actionType: type })
}

const manifestOf = (pid: string) => {
  const det = (pluginsDetailed.value ?? []).find((p: any) => p.id === pid)
  if (det?.manifest) return det.manifest
  const entry = (plugins.value ?? []).find(([id]: any[]) => id === pid)
  return entry?.[1]?.manifest ?? null
}
const marketOf = (pid: string) => (marketplace.value ?? []).find((m: any) => m.id === pid)

const ioTargetPos = computed<number | null>(() => {
  if (ioMode.value !== 'import') return null
  if (ioImportPos.value !== null) return ioImportPos.value
  if (selectedButton.value !== null) return selectedButton.value
  const total = gridCols.value * gridRows.value
  const taken = new Set((currentButtons.value ?? []).map((b: any) => b.position))
  return firstFreePosition(total, taken)
})
const ioTargetLabel = computed(() => {
  if (ioTargetPos.value === null) return ''
  const r = Math.floor(ioTargetPos.value / gridCols.value)
  const c = ioTargetPos.value % gridCols.value
  return `F${r + 1} · C${c + 1}`
})
const ioImportIntro = computed(() => {
  const base = t('bd.importIntro')
  return ioTargetPos.value !== null ? `${base} ${t('bd.importTarget', { pos: ioTargetLabel.value })}` : base
})
const ioParseError = computed(() => (ioParseErrorKey.value ? t(`bd.${ioParseErrorKey.value}`) : ''))
const ioPluginRows = computed(() => {
  if (!ioParsed.value) return []
  return ioParsed.value.plugins.map((p) => {
    const entry = (plugins.value ?? []).find(([id]: any[]) => id === p.id)
    const det = (pluginsDetailed.value ?? []).find((d: any) => d.id === p.id)
    const enabled = det ? det.enabled !== false : !!entry
    const m = marketOf(p.id)
    return {
      id: p.id,
      name: p.name,
      version: p.version,
      by: p.by ?? '',
      icon: p.icon,
      marketplaceUrl: p.marketplaceUrl ?? m?.zipUrl ?? m?.url ?? m?.repository ?? null,
      ok: !!entry && enabled,
      exists: !!entry
    }
  })
})
const ioMissing = computed(() => ioPluginRows.value.filter((r) => !r.ok))
const ioWillReplace = computed(() => {
  if (ioTargetPos.value === null) return false
  return !!getButton(ioTargetPos.value)
})
const ioCanImport = computed(() => !!ioParsed.value && ioMissing.value.length === 0 && ioTargetPos.value !== null && !ioBusy.value)

const buildExportDoc = async (position: number) => {
  const btn = getButton(position)
  const raw = btn?.data ?? (position === selectedButton.value ? { ...buttonConfig.value } : null)
  if (!raw) return null
  const key = cleanKey(raw)
  const pageIds = collectPageIds(key)
  const pages: SharedDoc['pages'] = []
  for (const pid of pageIds.slice(0, 16)) {
    const page = (currentPages.value ?? []).find((p) => p.id === pid)
    if (!page) continue
    let buttons: any[] = []
    try {
      buttons = await apiGet(`/buttons?pageId=${encodeURIComponent(pid)}`)
    } catch {
      buttons = (currentButtons.value ?? []).filter((b: any) => b.page_id === pid)
    }
    pages.push({
      id: page.id,
      name: page.name,
      is_folder: page.is_folder === 1 ? 1 : 0,
      buttons: (buttons ?? []).filter((b: any) => Number.isInteger(b.position)).slice(0, 64).map((b: any) => ({
        position: b.position,
        data: cleanKey(b.data)
      }))
    })
  }
  const usedPids = new Set<string>()
  const pushPid = (a: any) => {
    const pid = String(a?.type ?? '').split('.')[0]
    if (pid && pid !== 'local') usedPids.add(pid)
  }
  key.actions.forEach(pushPid)
  ;(key.rules ?? []).forEach((r) => {
    ;(r.then ?? []).forEach(pushPid)
    ;(r.else ?? []).forEach(pushPid)
  })
  pages.forEach((pg) => pg.buttons.forEach((b) => {
    b.data.actions.forEach(pushPid)
    ;(b.data.rules ?? []).forEach((r) => {
      ;(r.then ?? []).forEach(pushPid)
      ;(r.else ?? []).forEach(pushPid)
    })
  }))
  const plugList: SharedDoc['plugins'] = []
  for (const pid of usedPids) {
    const entry = (plugins.value ?? []).find(([id]: any[]) => id === pid)
    const m = manifestOf(pid)
    if (!entry && !m) continue
    const mk = marketOf(pid)
    plugList.push({
      id: pid,
      name: m?.name ?? entry?.[1]?.manifest?.name ?? pid,
      version: m?.version ?? entry?.[1]?.manifest?.version ?? '0.0.0',
      by: m?.author ?? m?.by ?? undefined,
      icon: m?.icon ?? undefined,
      manifest: m ?? undefined,
      marketplaceUrl: mk?.zipUrl ?? mk?.url ?? mk?.repository ?? null
    })
    if (plugList.length >= 16) break
  }
  const allNames = vars.value.map((v) => v.n)
  const used = keyUsedVars(key, pages, allNames)
  const varList: SharedDoc['vars'] = vars.value
    .filter((v) => used.includes(v.n))
    .map((v) => ({ n: v.n, t: v.t, v: v.v }))
  return { bundeck: 1 as const, type: 'key' as const, app: 'BunDeck', key, pages, plugins: plugList, vars: varList }
}

const openExport = async (position?: number) => {
  const pos = position ?? selectedButton.value
  if (pos === null || pos === undefined) {
    bdShowToast(t('bd.selectKeyFirst'))
    return
  }
  if (!getButton(pos) && pos !== selectedButton.value) {
    bdShowToast(t('bd.selectKeyFirst'))
    return
  }
  ioMode.value = 'export'
  ioExportText.value = ''
  ioExportNeeds.value = []
  ioExportIntro.value = ''
  try {
    const doc = await buildExportDoc(pos)
    if (!doc) {
      bdShowToast(t('bd.selectKeyFirst'))
      return
    }
    ioExportText.value = JSON.stringify(doc, null, 2)
    const n = doc.key.actions.length
    const nr = (doc.key.rules ?? []).length
    const detail = `${n} ${n === 1 ? 'acción' : 'acciones'}${nr ? ` · ${nr} ${nr === 1 ? 'regla' : 'reglas'}` : ''}${doc.pages.length ? `, ${doc.pages.length} ${doc.pages.length === 1 ? 'carpeta' : 'carpetas'}` : ''}${doc.vars.length ? `, ${doc.vars.length} ${doc.vars.length === 1 ? 'variable' : 'variables'}` : ''}`
    ioExportIntro.value = t('bd.exportSummary', { name: doc.key.label || t('bd.emptyKey'), detail })
    ioExportNeeds.value = doc.plugins.map((p) => `${p.name} v${p.version}`)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
    return
  }
  ioDialog.value?.show()
}

const openImport = (position?: number) => {
  ioMode.value = 'import'
  ioImportText.value = ''
  ioParsed.value = null
  ioParseErrorKey.value = ''
  ioImportPos.value = position ?? selectedButton.value ?? null
  ioDialog.value?.show()
}

// Press logs: StageBoard emits the position; here the
// buttonId resolves and the dialog opens (which requests GET /buttons/:id/logs).
const onButtonLogs = (position: number) => {
  const btn = getButton(position)
  if (!btn) return
  // getButtonData is a computed in useStreamDeck: plain data comes from the button.
  const data = (btn as any)?.data ?? null
  const label = String(data?.label ?? data?.textTop ?? data?.textBottom ?? '')
  void pressLogsDialog.value?.show({ buttonId: btn.id, buttonLabel: label || null })
}
// «Ver registros» in the inspector: the key being edited.
const onKeyViewLogs = () => {
  if (selectedButton.value === null || selectedButton.value === undefined) return
  onButtonLogs(selectedButton.value)
}
// Context menu on an inspector action: filters by button + type.
const onKeyActionLogs = (p: { kind: string; index: number; actionType: string }) => {
  const pos = selectedButton.value
  const btn = pos !== null && pos !== undefined ? getButton(pos) : undefined
  void pressLogsDialog.value?.show({
    buttonId: btn?.id ?? null,
    actionType: p?.actionType || null,
  })
}
// Context menu in the library: action type only (button column visible).
const onActionTypeLogs = (p: { actionType: string }) => {
  if (!p?.actionType) return
  void pressLogsDialog.value?.show({ actionType: p.actionType })
}
// Settings drawer requested by a widget (NeedsConfig ->
// `bundeck:open-action-settings`): equals clicking the key (selection) and
// ensures the right drawer is open. In kiosk there is no drawer: the event is not cancelled
// and the widget counts as unhandled.
const onOpenActionSettings = (e: Event) => {
  if (kiosk.value) return
  const pos = Number((e as CustomEvent<{ position?: unknown }>)?.detail?.position)
  try {
    e.preventDefault()
  } catch {
    /* uncancellable event: still try to open the drawer */
  }
  if (Number.isInteger(pos) && pos >= 0) {
    void selectButton(pos).catch(() => {})
  }
  if (!bdShowRight.value) bdSetPanels(bdShowLeft.value, true)
}

const onIoText = (txt: string) => {
  ioImportText.value = txt
  if (!txt.trim()) {
    ioParsed.value = null
    ioParseErrorKey.value = ''
    return
  }
  const r = parseSharedDoc(txt)
  if (r.error) {
    ioParsed.value = null
    ioParseErrorKey.value = r.error
  } else {
    ioParsed.value = r.doc ?? null
    ioParseErrorKey.value = ''
  }
}

const onIoFile = (file: File) => {
  if (file.size > 200000) {
    ioParsed.value = null
    ioParseErrorKey.value = 'fileTooBig'
    return
  }
  file.text().then((txt) => onIoText(txt)).catch(() => {
    ioParseErrorKey.value = 'notValidJson'
  })
}

const onIoCopy = async () => {
  const txt = ioExportText.value
  if (!txt) return
  try {
    await navigator.clipboard.writeText(txt)
    bdShowToast(t('bd.codeCopied'))
  } catch {
    bdShowToast(t('bd.codeCopyHint'))
  }
}

// Copy the escape code to the relay ("Sin permiso" screen with
// ?relayFallback=): the code stays manually selected if there is no clipboard.
const relayFallbackCopied = ref(false)
const copyRelayFallback = async () => {
  const code = String(lanRelayFallback.value ?? '').trim()
  if (!code) return
  try {
    await navigator.clipboard.writeText(code)
    relayFallbackCopied.value = true
  } catch {
    relayFallbackCopied.value = false
  }
}

const installRowPlugin = async (row: { id: string; marketplaceUrl?: string | null }) => {
  const det = (pluginsDetailed.value ?? []).find((d: any) => d.id === row.id)
  if (det || (plugins.value ?? []).some(([id]: any[]) => id === row.id)) {
    await setPluginEnabled(row.id, true)
    await loadPlugins()
    return
  }
  if (!row.marketplaceUrl) throw new Error(t('bd.codeOnlyTag'))
  pluginBusyId.value = row.id
  try {
    await installPluginFromUrl(row.marketplaceUrl, { sourceType: 'marketplace' })
  } finally {
    pluginBusyId.value = null
  }
}

const onIoInstallPlugin = async (id: string) => {
  const row = ioPluginRows.value.find((r) => r.id === id)
  if (!row) return
  try {
    await installRowPlugin(row)
    await loadPlugins()
    bdShowToast(t('bd.pluginReady', { name: row.name }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}

const onIoInstallAll = async () => {
  try {
    for (const row of ioMissing.value) await installRowPlugin(row)
    await loadPlugins()
    bdShowToast(t('bd.pluginsInstalled'))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}

const uniqueImportPageName = (base: string, taken: Set<string>) => {
  if (!taken.has(base)) return base
  let i = 2
  while (taken.has(`${base} ${i}`)) i++
  return `${base} ${i}`
}

const ioVarsInfo = computed(() =>
  (ioParsed.value?.vars ?? []).map((v) => ({ n: v.n, exists: !!getVar(v.n) }))
)

const onIoConfirm = async () => {
  const doc = ioParsed.value
  const target = ioTargetPos.value
  if (!doc || target === null || ioBusy.value) return
  if (ioMissing.value.length > 0) return
  ioBusy.value = true
  try {
    const profileId = selectedProfile.value
    // Variables it uses (missing ones are created; undo removes them).
    const addedVars: string[] = []
    for (const v of doc.vars ?? []) {
      if (!getVar(v.n) && importVar(v)) addedVars.push(v.n)
    }
    const takenNames = new Set((currentPages.value ?? []).map((p) => p.name))
    const idMap = new Map<string, string>()
    const createdPageIds: string[] = []
    const remapActions = (list: any[]) => {
      for (const a of list ?? []) {
        const pid = a?.parameters?.pageId
        if (typeof pid === 'string' && idMap.has(pid)) a.parameters.pageId = idMap.get(pid)
      }
    }
    const remapRules = (rules: any[]) => {
      for (const r of rules ?? []) {
        remapActions(r?.then)
        remapActions(r?.else)
      }
    }
    for (const pg of doc.pages) {
      const created = await apiPost('/pages', {
        profile_id: profileId,
        name: uniqueImportPageName(pg.name, takenNames),
        order_idx: (currentPages.value ?? []).length + createdPageIds.length,
        is_folder: pg.is_folder,
        data: {}
      })
      takenNames.add(created.name ?? pg.name)
      idMap.set(pg.id, created.id)
      createdPageIds.push(created.id)
      for (const b of pg.buttons) {
        const data = JSON.parse(JSON.stringify(b.data))
        remapActions(data.actions)
        remapRules(data.rules)
        await apiPost('/buttons', { page_id: created.id, position: b.position, data })
      }
    }
    const remapped = JSON.parse(JSON.stringify(doc.key))
    remapActions(remapped.actions)
    remapRules(remapped.rules)
    const prevBtn = getButton(target)
    const prevData = prevBtn ? JSON.parse(JSON.stringify(prevBtn.data)) : null
    await selectButton(target)
    buttonConfig.value = { ...remapped }
    await saveButtonConfig()
    try {
      const fresh = await apiGet(`/buttons?pageId=${encodeURIComponent(currentPage.value?.id ?? '')}`)
      void fresh
    } catch { /* noop */ }
    ioDialog.value?.close()
    bdShowToast(t('bd.importedOk', { name: remapped.label || t('bd.emptyKey') }), async () => {
      for (const pid of createdPageIds) {
        try { await apiDel(`/pages/${encodeURIComponent(pid)}`) } catch { /* noop */ }
      }
      for (const n of addedVars) removeVar(n)
      await selectButton(target)
      if (prevData) {
        buttonConfig.value = { ...prevData }
        await saveButtonConfig()
      } else if (getButton(target)) {
        await deleteButton(target)
      }
    })
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    ioBusy.value = false
  }
}

// Plugins: real lifecycle against the daemon
const onTogglePlugin = async (pluginId: string, on: boolean) => {
  pluginBusyId.value = pluginId
  try {
    await setPluginEnabled(pluginId, on)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginBusyId.value = null
  }
}
/** One-click enable from the library (drawer or Ctrl+K): the disabled
 *  plugin already lists dimmed for discoverability; the 1st click
 *  enables it, the 2nd adds the action. */
const onEnablePlugin = async (pluginId: string) => {
  pluginBusyId.value = pluginId
  try {
    await setPluginEnabled(pluginId, true)
    const det = (pluginsDetailed.value ?? []).find((d: any) => d.id === pluginId)
    const entry = (plugins.value ?? []).find(([id]: any[]) => id === pluginId)
    const name = det?.name ?? entry?.[1]?.manifest?.name ?? pluginId
    bdShowToast(t('bd.pluginEnabled', { name }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginBusyId.value = null
  }
}
const onRemovePlugin = async (pluginId: string, name: string) => {
  pluginBusyId.value = pluginId
  try {
    await removePlugin(pluginId)
    bdShowToast(t('bd.pluginRemoved', { name }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginBusyId.value = null
  }
}
const onInstallFile = async (file: File) => {
  pluginUploading.value = true
  try {
    await uploadPluginFile(file)
    bdShowToast(t('bd.pluginInstalled', { name: file.name }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginUploading.value = false
  }
}
const onInstallUrl = async (url: string) => {
  pluginBusyId.value = url
  try {
    const res: any = await installPluginFromUrl(url)
    if (res?.elgato) bdShowToast(res.note ?? t('bd.pluginInstalled', { name: url }))
    else bdShowToast(t('bd.pluginInstalled', { name: url }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginBusyId.value = null
  }
}
const onUpdatePlugin = async (pluginId: string) => {
  pluginBusyId.value = pluginId
  try {
    await updatePlugin(pluginId)
    bdShowToast(t('bd.pluginUpdated', { name: pluginId }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginBusyId.value = null
  }
}
const onCheckPluginUpdates = async () => {
  try {
    const res: any = await checkPluginUpdates()
    const n = (res?.updates ?? []).length
    bdShowToast(n > 0 ? t('bd.updatesAvailable', { n }) : t('bd.updatesNone'))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
const onRollbackPlugin = async (pluginId: string) => {
  pluginBusyId.value = pluginId
  try {
    await rollbackPlugin(pluginId)
    bdShowToast(t('bd.pluginRolledBack', { name: pluginId }))
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginBusyId.value = null
  }
}
const onReloadPlugin = async (pluginId: string) => {
  pluginBusyId.value = pluginId
  try {
    await reloadPlugin(pluginId)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  } finally {
    pluginBusyId.value = null
  }
}

// ---- Own MCP server (URL + tokens) ----
const mcpServerUrl = computed(() => `${API_BASE.value}/mcp`)
const mcpNewSecret = ref<string | null>(null)
const onCreateMcpToken = async (name: string, scopes: string[]) => {
  mcpNewSecret.value = null
  try {
    const { secret } = await createMcpToken(name, scopes)
    mcpNewSecret.value = secret
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
    mcpNewSecret.value = null
  }
}
const onUpdateMcpToken = async (id: string, patch: { scopes: string[] }) => {
  try {
    await updateMcpToken(id, patch)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
const onRevokeMcpToken = async (id: string) => {
  try {
    await revokeMcpToken(id)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}

// Physical StreamDeck state (selector + repaint live in Settings -> Device)
const deviceConnected = ref(false)
// Conflict dialog with the official app: polls itself and shows as
// soon as the daemon sees the process (or the busy HID); here the ref is kept
// to re-poll after mount and on `bundeck:devices-changed`.
const sdConflictDialog = ref<{ refresh: () => Promise<void> } | null>(null)
const refreshDeviceStatus = async () => {
  try {
    const st = await apiRequest('/devices/streamdeck/status')
    deviceConnected.value = !!st.isConnected
  } catch {
    deviceConnected.value = false
  }
}
const onSdConnected = async () => {
  await updateStreamDeckButtons()
  await refreshDeviceStatus()
}
const onSdDisconnected = async () => {
  await updateStreamDeckButtons()
  await refreshDeviceStatus()
}

// Toast undo
const doUndo = async () => {
  const undo = bdToast.value?.undo
  bdHideToast()
  if (undo) await undo()
}

// Updater: in production the owner is the launcher (UPDATE_SYSTEM.md);
// here only the installed version is queried and, under Electrobun dev,
// the legacy modal (the daemon returns 501 on version/check and update).
const hasElectrobunUpdater = typeof window !== 'undefined' && !!(window as any).electrobun
const currentVersion = ref('')
const latestVersion = ref('')
const updateInfo = ref<any>(null)
const isCheckingUpdate = ref(false)
const isUpdating = ref(false)
const updateCheckInterval = ref<ReturnType<typeof setInterval> | null>(null)
const updateResult = ref<{ success: boolean; message: string } | null>(null)
const showUpdateModal = async () => {
  if (!hasElectrobunUpdater) return
  await checkForUpdates()
  updateModal.value?.showModal()
}
const checkForUpdates = async () => {
  if (!hasElectrobunUpdater) return
  isCheckingUpdate.value = true
  try {
    const url = `${API_BASE.value}/version/check`
    const res = await fetch(url)
    if (res.ok) {
      const data = await res.json()
      latestVersion.value = data.latestVersion
      updateInfo.value = data
    }
  } catch (e) {
    console.error(e)
  } finally {
    isCheckingUpdate.value = false
  }
}
const startUpdate = async () => {
  if (!hasElectrobunUpdater) return
  isUpdating.value = true
  updateResult.value = null
  try {
    const url = `${API_BASE.value}/update`
    const res = await fetch(url, { method: 'POST' })
    if (!res.ok) throw new Error('Failed to start update')
  } catch (error) {
    console.error(error)
    updateResult.value = { success: false, message: 'Error al iniciar la actualización. Inténtalo de nuevo.' }
  } finally {
    isUpdating.value = false
  }
}

import { useUpdateState, RING_C, ringOffset } from '../../composables/useUpdateState'

// Update badge in the top nav. Policy: the download stays
// staged and is ONLY applied on app restart or when the user forces it
// (Updates -> Restart to update); never auto-applies. The badge
// opens the system dialog. It warns about two things: staged pending
// restart (update/status, 60 s poll) and a detected new version
// (update/check, 30 min poll + whatever the dialog detects). State
// shared with SystemUpdateDialog (persisted in localStorage).
const {
  availableVersion: sharedAvailableVersion,
  downloading: sharedDownloading,
  downloadPct: sharedDownloadPct,
  setFromUpdateStatus,
  setFromUpdateCheck,
  setUpdateAvailable
} = useUpdateState()
const updatePendingVersion = ref<string | null>(null)
const updateAvailableVersion = ref<string | null>(null)
const updateDownloading = ref<boolean>(false)
const updateDownloadPct = ref<number | null>(null)
const updateBadgeTitle = computed(() => {
  if (updateDownloading.value) {
    return updateDownloadPct.value !== null
      ? t('bd.sysUpdateDownloading', { p: updateDownloadPct.value })
      : t('bd.sysUpdateDownload')
  }
  return updatePendingVersion.value
    ? `${t('bd.sysUpdateApply')}: v${updatePendingVersion.value}`
    : t('bd.sysUpdateAvailable', { v: `v${updateAvailableVersion.value ?? ''}` })
})
const updateBadgeTimer = ref<ReturnType<typeof setInterval> | null>(null)
// Fast poll while downloading (2 s) so the badge % moves;
// at rest the 60 s poll suffices.
const downloadPollTimer = ref<ReturnType<typeof setInterval> | null>(null)
const armDownloadPolling = (active: boolean) => {
  if (active && !downloadPollTimer.value) {
    downloadPollTimer.value = setInterval(() => void refreshUpdateBadge(), 2000)
  } else if (!active && downloadPollTimer.value) {
    clearInterval(downloadPollTimer.value)
    downloadPollTimer.value = null
  }
}
const refreshUpdateBadge = async () => {
  try {
    const res = await fetch(`${API_BASE.value}/update/status`)
    if (!res.ok) return
    const st = await res.json()
    updatePendingVersion.value =
      st?.managed && st?.pending && st?.stagedComplete ? String(st.pending) : null
    setFromUpdateStatus(st)
    updateAvailableVersion.value = sharedAvailableVersion.value
    updateDownloading.value = sharedDownloading.value
    updateDownloadPct.value = sharedDownloadPct.value
    armDownloadPolling(sharedDownloading.value)
  } catch { /* no daemon: no badge */ }
}
// New-version detection without opening the dialog. Only with the tab
// visible (in tests/jsdom document.hidden skips it) and with try/catch so as never to
// dirty the UI if there is no network or daemon.
const updateAvailableTimer = ref<ReturnType<typeof setInterval> | null>(null)
const refreshUpdateAvailable = async () => {
  try {
    if (typeof document !== 'undefined' && document.hidden) return
    const res = await fetch(`${API_BASE.value}/update/check`, { method: 'POST' })
    if (!res.ok) return
    const data = await res.json()
    if (data && data.hasUpdate) setFromUpdateCheck(data)
    else setUpdateAvailable(null)
    updateAvailableVersion.value = sharedAvailableVersion.value
  } catch { /* no network/daemon: keep the last known */ }
}
const openSystemUpdateFromNav = () => {
  settingsDialog.value?.openSystemUpdate()
}
// Reactive sync with the dialog: SystemUpdateDialog writes the shared
// state (useUpdateState) on its own 2 s poll. Without these watchers
// the nav only learned on its 60 s poll (or never armed the fast
// poll because the first GET after queueing still returns download:null).
watch(sharedDownloading, (v) => {
  updateDownloading.value = v
  armDownloadPolling(v)
})
watch(sharedDownloadPct, (v) => {
  updateDownloadPct.value = v
})
watch(sharedAvailableVersion, (v) => {
  updateAvailableVersion.value = v
})

// Screen on in kiosk: see `useKioskWakeLock` (Wake Lock API with
// video fallback for old iPads / local HTTP). No own block here.

// Autosave (as before)
watch(selectedButton, (newVal, oldVal) => {
  isChangingButton.value = true
  if (newVal === null) {
    buttonConfig.value = {
      label: '',
      textTop: '',
      textBottom: '',
      fontSize: 14,
      textRelief: false,
      icon: '',
      iconImage: '',
      emoji: '',
      backgroundColor: '',
      textColor: '#e8e9eb',
      showTitle: true,
      mode: 'seq',
      actions: [],
      rules: [],
      looks: [],
      stateVar: ''
    }
  }
  nextTick(() => {
    isChangingButton.value = false
  })
  void oldVal
})
// Autosave (as before): the watcher observes the edit counter
// instead of comparing JSON.stringify of the config on each keystroke.
// Each local mutation (onUpdateField/onUpdateAction,
// add/remove/reorder/param in the composable) increments the counter; programmatic
// sets (selectButton/selectPage) do not touch it and therefore do not
// trigger saves. The 800 ms debounce stays in debouncedSave.
watch(
  buttonConfigVersion,
  () => {
    // Do not block on isSaving: if saving, saveButtonConfig
    // reschedules the change instead of losing it (see debouncedSave).
    if (isChangingButton.value) return
    if (selectedButton.value === null) return
    debouncedSave()
  },
  { flush: 'post' }
)

const onKeyDown = (event: KeyboardEvent) => {
  if (onEditKeys(event)) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    const anyDialog = document.querySelector('dialog[open]')
    if (!anyDialog) openPalette()
    return
  }
  if (event.key === 'Delete' && selectedButton.value !== null && mode.value === 'edit') {
    const tag = (event.target as HTMLElement)?.tagName
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      event.preventDefault()
      onDeleteButton(selectedButton.value)
    }
  }
  if (event.key === 'Escape' && mode.value === 'use') {
    // In kiosk, Escape asks to leave kiosk (with confirmation); outside
    // it, returns to edit mode as before.
    if (kiosk.value) void requestKioskExit('escape')
    else setMode('edit')
  }
}

onMounted(async () => {
  // LAN invitation entry (?invite= from the QR/link): redeem BEFORE
  // loading anything; with no valid invitation the daemon answers 401/403 and the
  // "Sin permiso" screen shows.
  try {
    await redeemLanInviteFromUrl()
  } catch {
    /* failed redemption leaves lanDenied per the probe */
  }
  // QR entry: ?kiosk=1/?mode=kiosk/#kiosk -> direct kiosk in use mode.
  // Relay tunnel entry (/t/<token>/) with no param -> use mode (never edit);
  // full kiosk is requested by the param (QR codes/links propagate it).
  try {
    if (parseKioskFromLocation()) {
      kiosk.value = true
      mode.value = 'use'
      selectedButton.value = null
    } else if (getTunnelToken()) {
      mode.value = 'use'
      selectedButton.value = null
    }
  } catch {
    /* no location (SSR/tests): stay in editing as before */
  }
  // Shared appearance host <-> remotes: adopt the server theme
  // (the remote follows the host, including host-resolved `auto`).
  initAppearanceSync().catch(() => {})
  // Language saved on the daemon (ui.language): completes the priority
  // saved > detected > English when this browser saved nothing.
  // (never rejects; the `?.` covers tests mocking the store).
  void syncLocaleFromDaemon?.(API_BASE.value)
  // Pending update badge: initial state + poll every 60 s.
  void refreshUpdateBadge()
  updateBadgeTimer.value = setInterval(() => void refreshUpdateBadge(), 60000)
  // Background new-version detection: first check + every 30 min
  // (refreshUpdateAvailable skips itself if the tab is hidden or there is no network).
  void refreshUpdateAvailable()
  updateAvailableTimer.value = setInterval(() => void refreshUpdateAvailable(), 30 * 60 * 1000)
  // Appearance re-sync on regaining focus/visibility/network: covers the case
  // where the WS never dropped but broadcasts were missed (suspension,
  // frozen tab). Internal throttle (2 s) and forward-only by
  // updatedAt avoid loops and clobbering.
  document.addEventListener('visibilitychange', onAppearanceVisibility)
  window.addEventListener('focus', resyncAppearance)
  window.addEventListener('online', resyncAppearance)
  loadProfiles().then(async () => {    // Initial-page «load» rules.
    try { engine.runLoad(allPositions) } catch { /* noop */ }
    // Initial profile assignments (the GET repairs incompatibles).
    try {
      if (selectedProfile.value) await devStore.loadAssignments(selectedProfile.value)
    } catch { /* no daemon */ }
  }).catch(() => {})
  devStore.loadDevices().catch(() => {})
  devStore.loadHwStatus().catch(() => {})
  window.addEventListener('bundeck:devices-changed', onDevicesChanged)
  window.addEventListener('bundeck:page-blocked', onPageBlockedMsg as EventListener)
  window.addEventListener('bundeck:action-error', onActionErrorMsg as EventListener)
  window.addEventListener('bundeck:notification', onNotificationMsg as EventListener)
  window.addEventListener('bundeck:input-key', onInputKeyMsg as EventListener)
  // Surface widgets (NeedsConfig via useOpenActionSettings): in use mode
  // clicks inside the widget do not select the key (ControlSurface
  // stops them), so they ask here for selection + right drawer with the action
  // settings. In editing, clicks already bubble and select; the event
  // also ensures the drawer is open.
  // preventDefault() marks the event as handled (see the composable).
  window.addEventListener(OPEN_ACTION_SETTINGS_EVENT, onOpenActionSettings as EventListener)
  loadMarketplace().catch(() => {})
  loadMcpTokens().catch(() => {})
  loadMcpScopes().catch(() => {})
  refreshDeviceStatus().catch(() => {})
  // The conflict dialog auto-shows on mount (polls the status);
  // this explicit re-poll covers the case where the startup status already
  // carried a conflict and the dialog had not painted its first tick yet.
  try {
    await sdConflictDialog.value?.refresh()
  } catch { /* the dialog retries on its next tick */ }
  connectWebSocket()
  // WebRTC P2P in tunnel: tries in the background without blocking load (the
  // relay transport keeps working even if P2P fails through NAT).
  try {
    const tunTok = getTunnelToken()
    if (tunTok) {
      // Tunnel entry: new deterministic attempt. The RTC singleton
      // survives HMR/remounts with a terminal state (fallback) or a
      // stale `pc` that would make connect() return false without transitioning:
      // it resets to idle so the modal shows from the first paint
      // (once per attempt; manual close still does not reopen and the modal
      // closes itself on resolution).
      console.debug('[tunnel] ruta túnel detectada, token…', tunTok.slice(0, 8))
      rtc.disconnect()
      showTransportBanner.value = true
      transportModalDismissed.value = false
      transportConnectTimer = setTimeout(() => {
        transportConnectTimer = null
        rtc.connect().catch(() => {})
      }, 1500)
    } else if (
      typeof window !== 'undefined' &&
      (/^\/ui\//.test(window.location.pathname) || /(?:[?&](?:token|sessionToken|session|t)=)/.test(window.location.search))
    ) {
      // Route that looks like a relay one but with no extractable token: noted down
      // to diagnose why the connection modal does not show.
      console.debug('[tunnel] posible ruta relay sin token extraíble:', window.location.pathname)
    }
  } catch {
    /* optional RTC */
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('dragenter', onSdDragEnter)
  window.addEventListener('dragover', onSdDragOver)
  window.addEventListener('dragleave', onSdDragLeave)
  window.addEventListener('drop', onSdDrop)
  document.addEventListener('click', onDocClickHeader)
  document.addEventListener('keydown', onDocKeyProfile)
  window.addEventListener('resize', onViewportChangeCloseProfile)
  // Capture to also catch .bd-tabs internal scrolling.
  window.addEventListener('scroll', onViewportChangeCloseProfile, true)
  // Rules engine: 1 s tick (timers + appearance re-evaluation).
  ruleTimer = setInterval(() => {
    try { engine.onTick(allPositions) } catch { /* noop */ }
  }, 1000)
  // On variable change: «var» rules observing it.
  unsubVar = onVarChange((name) => {
    try { engine.onVarChange(name, allPositions) } catch { /* noop */ }
  })
  document.addEventListener('fullscreenchange', () => {
    isFullscreen.value = !!document.fullscreenElement
  })
  isIPhone.value = /iphone/.test(window.navigator.userAgent.toLowerCase())
  // Welcome guide: only until Skip is pressed or the end is reached.
  // If reloaded midway, show() resumes the saved step (not marked seen).
  // Deferred one tick so the async dialog chunk is mounted.
  nextTick(() => {
    try {
      if (welcomeDialog.value?.shouldAutoShow()) welcomeDialog.value.show()
    } catch { /* noop */ }
  })
  if (hasElectrobunUpdater) {
    try {
      const res = await fetch(`${API_BASE.value}/version`)
      if (res.ok) {
        const data = await res.json()
        currentVersion.value = data.version
      }
    } catch { /* noop */ }
    await checkForUpdates()
    updateCheckInterval.value = setInterval(checkForUpdates, 4 * 60 * 60 * 1000)
    window.addEventListener('update-completed', (event: any) => {
      updateResult.value = event.detail
      isUpdating.value = false
    })
  }
  // Kiosk marquee: first measure after paint + re-measure on font load
  // (text width can change).
  nextTick(measureMarquee)
  try {
    void document.fonts?.ready.then(() => measureMarquee())
  } catch { /* noop */ }
})

onUnmounted(() => {
  cleanup()
  marqueeRO?.disconnect()
  marqueeRO = null
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('dragenter', onSdDragEnter)
  window.removeEventListener('dragover', onSdDragOver)
  window.removeEventListener('dragleave', onSdDragLeave)
  window.removeEventListener('drop', onSdDrop)
  document.removeEventListener('click', onDocClickHeader)
  document.removeEventListener('keydown', onDocKeyProfile)
  window.removeEventListener('resize', onViewportChangeCloseProfile)
  window.removeEventListener('scroll', onViewportChangeCloseProfile, true)
  window.removeEventListener('bundeck:devices-changed', onDevicesChanged)
  window.removeEventListener('bundeck:page-blocked', onPageBlockedMsg as EventListener)
  window.removeEventListener('bundeck:action-error', onActionErrorMsg as EventListener)
  window.removeEventListener('bundeck:notification', onNotificationMsg as EventListener)
  window.removeEventListener('bundeck:input-key', onInputKeyMsg as EventListener)
  window.removeEventListener(OPEN_ACTION_SETTINGS_EVENT, onOpenActionSettings as EventListener)
  document.removeEventListener('visibilitychange', onAppearanceVisibility)
  window.removeEventListener('focus', resyncAppearance)
  window.removeEventListener('online', resyncAppearance)
  if (ruleTimer) {
    clearInterval(ruleTimer)
    ruleTimer = null
  }
  if (transportBannerTimer !== null) {
    clearTimeout(transportBannerTimer)
    transportBannerTimer = null
  }
  if (transportConnectTimer !== null) {
    clearTimeout(transportConnectTimer)
    transportConnectTimer = null
  }
  if (unsubVar) {
    unsubVar()
    unsubVar = null
  }
  if (updateCheckInterval.value) clearInterval(updateCheckInterval.value)
  if (updateBadgeTimer.value) {
    clearInterval(updateBadgeTimer.value)
    updateBadgeTimer.value = null
  }
  if (downloadPollTimer.value) {
    clearInterval(downloadPollTimer.value)
    downloadPollTimer.value = null
  }
  if (updateAvailableTimer.value) {
    clearInterval(updateAvailableTimer.value)
    updateAvailableTimer.value = null
  }
})
</script>
