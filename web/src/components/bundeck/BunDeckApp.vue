<template>
  <div
    class="bundeck"
    :data-bd-pal="bdResolvedPalette"
    :data-bd-variant="bdResolvedVariant"
    :data-anim="bdAnimations ? 1 : 0"
    :class="{ 'bd-dragging': false, 'bd-kiosk': kiosk }"
    :style="{
      '--bd-ks': (kiosk ? Math.max(bdKeySize, 96) : bdKeySize) + 'px',
      '--bd-rk': bdRadius + 'px',
      '--bd-br': (0.5 + 0.5 * bdBrightness / 100).toFixed(2),
      '--bd-lw': bdShowLeft ? '320px' : '52px',
      '--bd-rw': bdShowRight ? '400px' : '52px',
      ...bdVariantTokenStyle,
    }"
  >
    <!-- Sin permiso (LAN directa sin invitación): tapa la app para no
      mostrar ni operar nada; el anfitrión en localhost nunca la ve. -->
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
        <!-- Escape al relay (fast-path LAN con invitación caducada/usada):
          solo MUESTRA el código + copiar; nunca redirige solo (anti-bucle).
          Sin dominio inventado: la LAN no conoce el dominio del relay. -->
        <div v-if="lanRelayFallback" class="bd-noperm__fallback" data-cy="lan-relay-fallback">
          <p class="bd-hint">{{ t('bd.lanDeniedRelayFallback', { code: lanRelayFallback }) }}</p>
          <p class="bd-lan-link-row">
            <code class="bd-mono" data-cy="lan-relay-fallback-code">{{ lanRelayFallback }}</code>
            <button class="bd-btn" type="button" data-cy="lan-relay-fallback-copy" @click="copyRelayFallback">{{ relayFallbackCopied ? t('bd.lanDeniedRelayCopied') : t('bd.copy') }}</button>
          </p>
        </div>
      </div>
    </div>
    <!-- Túnel del relay con sesión muerta (reinicio, caducidad 24 h o daemon
      caído): tapa la app en vez de dejar un grid vacío; recargar reintenta
      (la sesión se restaura sola al reconectar el daemon). -->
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
    <!-- Guard de primera ejecución (Fase 0): mientras se decide el flag
      `onboarded` del servidor no se muestra ni el dashboard ni el wizard
      (solo en la superficie local de edición; kiosco/túnel nunca esperan). -->
    <div v-else-if="onboardingGatePending" class="bd-noperm" data-cy="bd-onboarding-loading">
      <div class="bd-noperm__card" role="status" aria-live="polite">
        <p>{{ t('bd.onboardingLoading') }}</p>
      </div>
    </div>
    <OnboardingWizard
      v-else-if="showOnboardingWizard"
      :busy="onboardingBusy"
      :error="onboardingError"
      :api-base="API_BASE"
      :plugin-names="onboardingPluginNames"
      @complete="onOnboardingComplete"
      @skip-all="onOnboardingSkipAll"
    />
    <template v-else>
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
      <!-- El menú vive en el header, FUERA de .bd-tabs (overflow-x:auto):
        dentro, el absolute quedaba recortado y el clic parecía no hacer
        nada. Al seguir bajo .bundeck hereda las variables del tema. -->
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
      <button class="bd-ibtn" :title="t('bd.studioTitle')" :aria-label="t('bd.studioTitle')" @click="openStudio()" data-cy="bd-open-studio">
        <Zap :size="20" stroke-width="1.75" aria-hidden="true" />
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
            :layout-mode="pageLayoutMode"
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
        :guessed-buttons="guessedPositions"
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
        :screen-name="kioskDeviceName || undefined"
        :editing-layout-key="mode === 'edit' ? editingLayoutKey : null"
        :busy="pageBusy"
        :long-press-ms="bdLongPressMs"
        @button-click="(pos) => selectButton(pos)"
        @button-execute="(pos) => onExecute(pos)"
        @button-long-press="onUseLongPress"
        @button-tap="onUseTap"
        @button-press="onUsePressStart"
        @button-release="(pos) => engine.execKey(pos, 'touch-end')"
        @button-delete="(pos) => onDeleteButton(pos)"
        @button-duplicate="(pos) => onDuplicateKeyAt(pos)"
        @swap="handleSwap"
        @grid-size-change="onGridSizeChange"
        @mode-change="(m) => setMode(m)"
        @kiosk-enter="enterKiosk"
        @layout-mode-change="onLayoutModeChange"
        @layout-change="onGsLayoutChange"
        @layout-edit-start="onLayoutEditStart"
        @layout-delete="onLayoutDelete"
        @layout-edit-exit="onLayoutEditExit"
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
          <KeyInspector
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

    <!-- Modo kiosco: solo grid + barra inferior (sustituye al caption y a
      los controles superiores). Salida discreta (botones de la barra +
      triple-tap en la esquina superior derecha + Escape), con
      confirmación. El pilotito de conexión es único (kconn/kled). -->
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

    <AutomationStudio
      ref="studioDialog"
      :api-base="API_BASE"
      :plugins="plugins"
      :detailed="pluginsDetailed"
      :available-pages="availablePages"
      @notify="(msg) => bdShowToast(msg)"
      @open-button="onStudioOpenButton"
      @open-plugin-settings="(id) => openPluginSettings(id, 'settings')"
    />

    <PressLogsDialog ref="pressLogsDialog" :api-base="API_BASE" />

    <ActionCommandPalette
      ref="palette"
      :plugins="plugins"
      :detailed="pluginsDetailed"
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

    <OnboardingTour v-if="showTour" @done="onTourDone" />

    <WhatsNewDialog v-if="showWhatsNew" :entries="whatsNewEntriesToShow" @done="onWhatsNewDone" />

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
    <!-- Velo de inactividad (web/remotos): opacidad según minutos de reposo. -->
    <BdIdleVeil />
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick, defineAsyncComponent } from 'vue'
import { Plus, Puzzle, Webhook, Zap, Maximize2, Minimize2, ChevronLeft, ChevronRight, QrCode, Settings, Monitor, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Ellipsis, FileUp, FileDown, Pencil, Copy, Trash2, Download, Upload, LogOut, LoaderCircle } from 'lucide-vue-next'
import { useStreamDeck, ensureDefaultIcon } from '../../composables/useStreamDeck'
import { useI18nStore } from '../../composables/useI18n'
import {
  bdResolvedPalette, bdResolvedVariant, bdVariantTokenStyle, bdLabelMode, bdKeySize, bdRadius, bdBrightness, bdAnimations, bdLongPressMs,
  bdShowLeft, bdShowRight, bdSetPanels, bdToast, bdShowToast, bdHideToast, initAppearanceSync,
  refreshAppearanceFromServer, isHostClient
} from '../../composables/useBunDeckUi'
import {
  decideOnboardingWizard, hasLegacyWelcomeSeen, isOnboardingSurface, LEGACY_WELCOME_SEEN_KEY,
  ONBOARDED_SETTING_KEY, ONBOARDING_V1_SETTING_KEY, ONBOARDING_V1_VALUE, WIZARD_COMPLETED_SETTING_KEY,
  parseOnboardedSetting, clearWizardState,
  type OnboardingCompletePayload
} from '../../composables/useOnboarding'
import { cleanKey, collectPageIds, parseSharedDoc, firstFreePosition, type SharedDoc } from '../../composables/useKeyShare'
import {
  fetchProfileBackup, triggerJsonDownload, safeProfileFilename, isProfileBackup,
  cloneBackupAsCopy, validateProfileBackup, restoreProfileBackup,
} from '../../composables/useProfileBackup'
import { planFreeWidget, planCellsWidget, cellsDeclaredRows, gridResizeFits } from '../../composables/useDeckLayouts'
import { resolveActionSize } from '../../utils/actionSize'
import { pageLayoutsOf, snapshotLayout, applyItemsToLayout, withoutLayoutKey, type PageLayoutsMap } from '../../utils/pageLayouts'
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
  buildDeviceScreenPage,
  type LogicalDevice,
} from '../../composables/useDevices'
import OnboardingWizard from './OnboardingWizard.vue'
import OnboardingTour from './OnboardingTour.vue'
import WhatsNewDialog from './WhatsNewDialog.vue'
import { fetchAppVersion } from '../../utils/appVersion'
import { selectWhatsNewEntries, type WhatsNewEntry } from '../../utils/whatsnew'
import { usePressGuess } from '../../composables/usePressGuess'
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
// Diálogos pesados: chunks diferidos (solo cliente; BunDeckApp es
// client:load, así que no hay SSR que romper). Se cargan al abrirse.
const ActionCommandPalette = defineAsyncComponent(() => import('./ActionCommandPalette.vue'))
const KeyIoDialog = defineAsyncComponent(() => import('./KeyIoDialog.vue'))
const PluginSettingsDialog = defineAsyncComponent(() => import('./PluginSettingsDialog.vue'))
const SettingsDialog = defineAsyncComponent(() => import('./SettingsDialog.vue'))
const IconPickerDialog = defineAsyncComponent(() => import('./IconPickerDialog.vue'))
const QrDialog = defineAsyncComponent(() => import('./QrDialog.vue'))
const PressLogsDialog = defineAsyncComponent(() => import('./PressLogsDialog.vue'))
const AutomationStudio = defineAsyncComponent(() => import('./AutomationStudio.vue'))
const BdIdleVeil = defineAsyncComponent(() => import('./BdIdleVeil.vue'))
const WelcomeDialog = defineAsyncComponent(() => import('./WelcomeDialog.vue'))
const UpdateModal = defineAsyncComponent(() => import('../UpdateModal.vue'))
import type { PageData } from '../../types/streamdeck'

const { t, currentLocale, setLocale, loadSavedLocale, syncLocaleFromDaemon } = useI18nStore()
loadSavedLocale()

const switchLanguage = (newLocale: string) => setLocale(newLocale, API_BASE.value)

const mode = ref<'edit' | 'use'>('edit')
// Modo kiosco: entra por URL (?kiosk=1 / ?mode=kiosk / #kiosk). Mientras dura,
// el modo `edit` queda bloqueado y no se renderizan header/drawers/toolbars.
const kiosk = ref(false)
let kioskCornerTaps: number[] = []
// Pantalla siempre encendida en kiosco: Wake Lock + fallback de vídeo
// para iPads antiguos / HTTP local. Solo actúa con kiosco activo.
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

/** Entrada manual al kiosco (botón Kiosco en Editar/Usar): sin recargar,
 *  propaga ?kiosk=1 a la URL para que recargar/enlazar conserve el modo. */
const enterKiosk = () => {
  if (kiosk.value) return
  kiosk.value = true
  mode.value = 'use'
  selectedButton.value = null
  kioskCornerTaps = []
  try {
    window.history.replaceState(null, '', withKioskParam(window.location.href))
  } catch {
    /* sin history: el estado interno ya entró en kiosco */
  }
  // Dentro del gesto del clic: en iOS el fallback de vídeo lo exige.
  void ensureKioskWake()
}

/** Pide salir del kiosco (con confirmación) y limpia el param de la URL. */
const exitKiosk = () => {
  releaseKioskWake()
  kiosk.value = false
  kioskCornerTaps = []
  try {
    const clean = withoutKioskParam(window.location.href)
    window.history.replaceState(null, '', clean)
  } catch {
    /* sin history: el estado interno ya salió del kiosco */
  }
  if (mode.value !== 'use') mode.value = 'use'
  // Al volver a la UI completa, llevar el foco al primer tab de perfil.
  nextTick(() => {
    try {
      ;(document.querySelector('header.bd-top .bd-tab') as HTMLElement | null)?.focus()
    } catch {
      /* sin header visible: nada que enfocar */
    }
  })
}
const requestKioskExit = async (_reason: KioskExitReason) => {
  if (!kiosk.value) return
  const ok = await askConfirm(t('bd.kioskExitTitle'), t('bd.kioskExitMsg'), t('bd.kioskExit'))
  if (ok) exitKiosk()
}
/** Triple-tap en la esquina superior derecha = pedir salida del kiosco. */
const onKioskCornerTap = () => {
  const now = Date.now()
  kioskCornerTaps = [...kioskCornerTaps, now].slice(-5)
  if (isTripleTap(kioskCornerTaps, now)) {
    kioskCornerTaps = []
    void requestKioskExit('corner')
  }
}
// Atajos globales (Ajustes → Atajos, o broadcast `shortcut.triggered` del
// daemon cuando el launcher captura la hotkey): salida directa sin
// confirmación, la pulsación ya es un gesto explícito del usuario.
if (typeof window !== 'undefined') {
  window.addEventListener('bundeck:toggle-kiosk', () => {
    if (kiosk.value) exitKiosk()
    else enterKiosk()
  })
}
/** Pantalla completa bajo demanda (gesto del usuario; si falla, se sigue sin ella). */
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
const studioDialog = ref<{ show: (jump?: any) => void; close: () => void } | null>(null)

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

// WebRTC P2P en modo túnel: badge + autoconexión en background (fallback intacto).
const rtc = getRtcSingleton()
const rtcStatus = rtc.status
const rtcDetail = rtc.detail
const isTunnelRoute = computed(() => getTunnelToken() !== null)
// Banner de transporte al entrar por túnel: visible hasta que el usuario lo
// cierre o pasen 8 s desde un estado terminal (connected/fallback).
const showTransportBanner = ref(false)
// Modal centrada de conexión: una vez por intento (se resetea al iniciar una
// conexión; el cierre manual no reabre hasta el próximo intento).
const transportModalDismissed = ref(false)
const showTransportModal = computed(() =>
  isTunnelRoute.value &&
  !transportModalDismissed.value &&
  (rtcStatus.value === 'idle' || rtcStatus.value === 'signaling')
)

// Guard de primera ejecución (Fase 0, ver useOnboarding): el servidor
// (`settings.onboarded`) manda; el legacy local solo migra el flag una vez.
// Cableado mínimo aquí: estado + persistencia vía settings existente.
const onboardingResolved = ref(false)
const showOnboardingWizard = ref(false)
const onboardingBusy = ref(false)
const onboardingError = ref('')
const onboardingSurfaceNow = () => ({
  isHost: isHostClient(),
  kiosk: kiosk.value || parseKioskFromLocation(),
  tunnel: isTunnelRoute.value,
})
const onboardingSurface = computed(() => isOnboardingSurface(onboardingSurfaceNow()))
// Solo la superficie local de edición espera la decisión (sin flash del
// dashboard ni del wizard); kiosco/túnel/remoto siguen como siempre.
const onboardingGatePending = computed(() => onboardingSurface.value && !onboardingResolved.value)
// Nombres para el paso settings (mismo detalle que usa PluginsPane).
const onboardingPluginNames = computed(() => {
  const list: any[] = (pluginsDetailed as any)?.value ?? pluginsDetailed ?? []
  return Object.fromEntries((Array.isArray(list) ? list : []).map((p: any) => [String(p.id), String(p.name ?? p.id)]))
})

const persistWizardCompletedToServer = async () => {
  await apiRequest('/settings', {
    method: 'POST',
    body: JSON.stringify({ key: WIZARD_COMPLETED_SETTING_KEY, value: 'true' }),
  })
}

const persistOnboardedToServer = async () => {
  await apiRequest('/settings', {
    method: 'POST',
    body: JSON.stringify({ key: ONBOARDED_SETTING_KEY, value: 'true' }),
  })
  await apiRequest('/settings', {
    method: 'POST',
    body: JSON.stringify({ key: ONBOARDING_V1_SETTING_KEY, value: ONBOARDING_V1_VALUE }),
  })
}

const fetchOnboardedFromServer = async (): Promise<unknown> => {
  const data: any = await apiRequest(`/settings?key=${encodeURIComponent(ONBOARDED_SETTING_KEY)}`)
  return data?.value ?? null
}

/** Gate anti-doble-bienvenida (Fase 1, 1.4): quien termina o salta el
 *  wizard ya vio un onboarding; el WelcomeDialog legacy no debe
 *  auto-mostrarse ni en esta sesión ni en las siguientes de este
 *  navegador. Se marca con la MISMA clave que usa el propio
 *  WelcomeDialog (`bundeck:welcome-seen`, y se limpia su progreso
 *  `bundeck:welcome-step`): cualquier shouldAutoShow() futuro —aquí o
 *  tras recargar— devuelve false. Corrrea adicional en sesión por si el
 *  storage fallara. El acceso MANUAL (Ajustes → guía) no pasa por
 *  shouldAutoShow y sigue funcionando igual. */
const wizardFinishedThisSession = ref(false)
const markWelcomeSeenAfterWizard = () => {
  wizardFinishedThisSession.value = true
  try {
    localStorage.setItem(LEGACY_WELCOME_SEEN_KEY, '1')
    localStorage.removeItem('bundeck:welcome-step')
  } catch { /* storage bloqueado: manda el flag de sesión */ }
}

/** Auto-show del WelcomeDialog legacy (intacta su lógica): solo cuando el
 *  guard ya decidió que NO hay wizard. Reintenta unos ticks si el chunk
 *  async aún no montó el ref (p. ej. justo tras resolverse el guard). */
const maybeAutoShowWelcome = () => {
  if (showOnboardingWizard.value || wizardFinishedThisSession.value) return
  let attempts = 0
  const tryShow = () => {
    const dlg = welcomeDialog.value
    if (!dlg) {
      // El chunk async del diálogo puede tardar (túnel/red lenta): reintentos
      // acotados por ticks, no un único intento como en el arranque original.
      if (attempts++ < 120) nextTick(tryShow)
      return
    }
    try {
      if (dlg.shouldAutoShow()) dlg.show()
    } catch { /* noop */ }
  }
  nextTick(tryShow)
}

const resolveOnboardingGuard = async () => {
  try {
    const decision = await decideOnboardingWizard({
      fetchOnboarded: fetchOnboardedFromServer,
      persistOnboarded: persistOnboardedToServer,
      hasLegacySeen: hasLegacyWelcomeSeen(),
      surface: onboardingSurfaceNow(),
    })
    showOnboardingWizard.value = decision.showWizard
  } catch {
    // Sin servidor/settings legibles: no atrapar al usuario en el wizard;
    // se degrada al comportamiento actual (dashboard + welcome legacy).
    showOnboardingWizard.value = false
  } finally {
    onboardingResolved.value = true
    // Higiene 2.5: sin wizard que mostrar, cualquier estado residual de una
    // sesión anterior se limpia (nunca se borra al recargar a mitad: ahí
    // showWizard es true y el estado se conserva para reanudar).
    if (!showOnboardingWizard.value) clearWizardState()
    // Supresión cross-browser del welcome legacy (2.0): si el wizard nuevo
    // ya se completó en OTRO navegador (setting de servidor) y este nunca
    // vio el welcome, se marca visto una vez y el auto-show no dispara.
    // Sin la clave/valor o sin lectura: comportamiento legacy intacto.
    if (!showOnboardingWizard.value && !wizardFinishedThisSession.value) {
      try {
        const wc: any = await apiRequest(`/settings?key=${encodeURIComponent(WIZARD_COMPLETED_SETTING_KEY)}`)
        if (parseOnboardedSetting(wc?.value) && !hasLegacyWelcomeSeen()) {
          markWelcomeSeenAfterWizard()
        }
      } catch { /* sin lectura: legacy intacto */ }
    }
    if (!showOnboardingWizard.value) maybeAutoShowWelcome()
    // Cola post-guard (Fase 4): primero el tour (si procede), después
    // What's new; si no hay tour, whats-new se evalúa ya.
    if (!showOnboardingWizard.value && !maybeStartTour()) {
      void maybeShowWhatsNew()
    }
  }
}

/** Cierre común del wizard: solo tras aplicar todo sin error se persiste
 *  `onboarded` y se cierra. Si algo falla, el wizard se queda visible con
 *  el error (onboarded sigue false) y reintentar es idempotente. */
const closeOnboardingWizard = async (apply: () => Promise<void>) => {
  if (onboardingBusy.value) return
  onboardingBusy.value = true
  onboardingError.value = ''
  try {
    await apply()
    // wizardCompleted ANTES que onboarded: si este POST fallara, al recargar
    // el wizard reaparece y el reintento lo completa; onboarded es el gate.
    await persistWizardCompletedToServer()
    // Instalación fresca (4.2a): seenVersion = actual SIN diálogo (el tour
    // cubre el primer uso). Si la versión no se puede leer no bloquea finish.
    const currentVersion = await fetchAppVersion(API_BASE.value)
    if (currentVersion) await persistWhatsNewSeenSilent(currentVersion)
    await persistOnboardedToServer()
    showOnboardingWizard.value = false
    // Estado de sesión del wizard fuera (2.5): nada que reanudar tras terminar.
    clearWizardState()
    // Sin doble bienvenida: terminar/saltar el wizard marca el welcome
    // legacy como visto (sesión + siguientes en este navegador).
    markWelcomeSeenAfterWizard()
    // Tour post-wizard (4.1): flag de sesión para el dashboard recién montado.
    try { sessionStorage.setItem(TOUR_PENDING_KEY, '1') } catch { /* noop */ }
    nextTick(() => {
      maybeStartTour()
    })
  } catch {
    onboardingError.value = t('bd.onboardingSaveError')
  } finally {
    onboardingBusy.value = false
  }
}

/** Finish (1.5 + 2A): aplica en orden estilo → toggles de apps → packs/
 *  páginas (endpoint idempotente) y solo entonces persiste onboarded.
 *  Complete no manda nada al daemon. */
const onOnboardingComplete = (payload: OnboardingCompletePayload) =>
  closeOnboardingWizard(async () => {
    if (payload.style === 'minimal') {
      await apiRequest('/onboarding/style', {
        method: 'POST',
        body: JSON.stringify({ style: 'minimal' }),
      })
    }
    for (const toggle of payload.pluginToggles) {
      await setPluginEnabled(toggle.id, toggle.enabled)
    }
    if (payload.packIds?.length || payload.pageSpecIds?.length) {
      await apiRequest('/onboarding/packs/apply', {
        method: 'POST',
        body: JSON.stringify({
          packIds: payload.packIds ?? [],
          pageSpecIds: payload.pageSpecIds ?? [],
        }),
      })
    }
  })

/** Skip setup: salta al final SIN aplicar elecciones pendientes (estilo/
 *  toggles); el idioma ya era inmediato. Persiste onboarded y cierra. */
const onOnboardingSkipAll = () => closeOnboardingWizard(async () => {})

// --- Tour post-wizard + What's new (Fase 4.1/4.2), cola tour→whatsnew ---
// Solo superficie host local de edición (misma condición que el guard).
// Tour: flag de sesión al terminar/saltar el wizard o ?tour=start (se
// retira el parámetro); seen persistente en localStorage. Whats-new:
// seenVersion en servidor (whatsnew.seenVersion); en finish fresco se
// iguala a la actual sin diálogo (el tour ya cubre el primer uso).
const TOUR_SEEN_KEY = 'bd-tour-seen-v1'
const TOUR_PENDING_KEY = 'bd-tour-pending'
const WHATSNEW_SEEN_KEY = 'whatsnew.seenVersion'
const showTour = ref(false)
const showWhatsNew = ref(false)
const whatsNewEntriesToShow = ref<WhatsNewEntry[]>([])
const whatsNewCurrentVersion = ref<string | null>(null)

function tourSeen(): boolean {
  try { return localStorage.getItem(TOUR_SEEN_KEY) === '1' } catch { return false }
}
function clearTourPending() {
  try { sessionStorage.removeItem(TOUR_PENDING_KEY) } catch { /* noop */ }
}
function stripTourParam() {
  try {
    const u = new URL(window.location.href)
    if (u.searchParams.get('tour') === 'start') {
      u.searchParams.delete('tour')
      window.history.replaceState(null, '', u.toString())
    }
  } catch { /* noop */ }
}

/** Devuelve true si el tour quedó visible (o ya estaba en curso). */
function maybeStartTour(): boolean {
  if (showOnboardingWizard.value) return false
  if (!isOnboardingSurface(onboardingSurfaceNow())) return false
  let pending = false
  try { pending = sessionStorage.getItem(TOUR_PENDING_KEY) === '1' } catch { /* noop */ }
  let urlTour = false
  try { urlTour = new URLSearchParams(window.location.search).get('tour') === 'start' } catch { /* noop */ }
  if (urlTour) stripTourParam()
  if (!pending && !urlTour) return false
  if (tourSeen()) {
    clearTourPending()
    return false
  }
  clearTourPending()
  showTour.value = true
  return true
}

function onTourDone() {
  showTour.value = false
  try { localStorage.setItem(TOUR_SEEN_KEY, '1') } catch { /* noop */ }
  clearTourPending()
  void maybeShowWhatsNew()
}

async function persistWhatsNewSeen(version: string) {
  await apiRequest('/settings', {
    method: 'POST',
    body: JSON.stringify({ key: WHATSNEW_SEEN_KEY, value: version }),
  })
}

async function persistWhatsNewSeenSilent(version: string) {
  try { await persistWhatsNewSeen(version) } catch { /* se re-evalúa en el próximo arranque */ }
}

async function maybeShowWhatsNew() {
  if (showTour.value || showWhatsNew.value || showOnboardingWizard.value) return
  if (!isOnboardingSurface(onboardingSurfaceNow())) return
  let seen: string | null = null
  try {
    const data: any = await apiRequest(`/settings?key=${encodeURIComponent(WHATSNEW_SEEN_KEY)}`)
    seen = typeof data?.value === 'string' && data.value ? data.value : null
  } catch { /* sin lectura: se trata como ausente */ }
  const current = await fetchAppVersion(API_BASE.value)
  if (!current) return
  const entries = selectWhatsNewEntries(current, seen)
  if (!entries.length) {
    if (seen !== current) {
      try { await persistWhatsNewSeen(current) } catch { /* best-effort */ }
    }
    return
  }
  whatsNewCurrentVersion.value = current
  whatsNewEntriesToShow.value = entries
  showWhatsNew.value = true
}

async function onWhatsNewDone() {
  showWhatsNew.value = false
  const current = whatsNewCurrentVersion.value
  if (current) {
    try { await persistWhatsNewSeen(current) } catch { /* se re-evaluará al recargar */ }
  }
}
let transportBannerTimer: ReturnType<typeof setTimeout> | null = null
let transportConnectTimer: ReturnType<typeof setTimeout> | null = null
// Re-sync de apariencia al recuperar foco/visibilidad/red (ver onMounted):
// a nivel de setup para que onUnmounted pueda retirar los listeners.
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

// ---- Dispositivos lógicos + pantallas por perfil ----
const devStore = useDevices(() => API_BASE.value)
const previewDeviceId = ref<string | null>(null)
const previewDevice = computed(() =>
  previewDeviceId.value
    ? (devStore.devices.value.find((d) => d.id === previewDeviceId.value) ?? null)
    : null
)

// Confirmación con promesa (guardas destructivas: libre / resize en decks).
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

// Diálogo de presets al añadir una acción con estados: si es la única
// acción de la tecla y no hay condiciones, se añaden solas; si ya había
// acciones o condiciones, se pregunta ignorar / añadir / reemplazar.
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
  // Cerrar con Escape/X equivale a ignorar (no se toca nada).
  if (presetResolve) {
    presetResolve('ignore')
    presetResolve = null
  }
}
/** Nº de acciones directas en todos los tipos de pulsación (sin reglas). */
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

/** Vista mínima de página para la regla de compatibilidad. */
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
/** Nombre del hardware que bloquea una página (para el aviso visible). */
const lockedDeviceNameOf = (page: any): string => {
  const id = pageLockedBy((page as any)?.data)
  if (!id) return ''
  return devStore.devices.value.find((d) => d.id === id)?.name ?? id
}
/** Decks que muestran la página actual (o sus carpetas padre). */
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
/** Páginas que ningún deck de la cadena actual puede mostrar (selector de carpeta). */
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
  // En kiosco no hay paleta ni edición: se ignora en silencio.
  if (kiosk.value) return
  if (mode.value === 'use') {
    bdShowToast(t('bd.switchToEdit'))
    return
  }
  // En modo libre la paleta puede abrirse sin selección: al elegir acción
  // se crea una tecla nueva (ver ensureFreeKeyForAction).
  if (selectedButton.value === null && pageLayoutMode.value === 'classic') {
    bdShowToast(t('bd.selectKeyFirst'))
    return
  }
  palettePath.value = path
  palette.value?.show()
}

const onPalettePick = async (type: string) => {
  // Paleta sobre el clic principal en libre sin selección = tecla nueva.
  // (double/triple/long y ramas de reglas necesitan una tecla destino.)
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

/**
 * Studio (Fase B) → "Abrir en el editor" de una fuente API (B7): navega al
 * perfil/página/tecla dueña y abre su inspector. El Studio ya se cerró al
 * emitir. Nota: la paleta Ctrl+K es solo de acciones (su motor asume una
 * tecla destino), así que sin entrada ahí: botón de topbar + hash.
 */
const onStudioOpenButton = async (hit: any) => {
  try {
    if (mode.value === 'use') setMode('edit')
    if (hit?.profileId && hit.profileId !== selectedProfile.value) await selectProfile(hit.profileId)
    if (hit?.pageId && hit.pageId !== currentPage.value?.id) await selectPage(hit.pageId)
    if (!bdShowRight.value) bdSetPanels(bdShowLeft.value, true)
    if (typeof hit?.position === 'number') selectButton(hit.position)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}

// Apertura del Studio (botón o deep link #automations): si el chunk async
// aún no montó, queda pendiente y el watch lo abre al cargar. El propio
// Studio limpia el hash al cerrar.
const studioShowPending = ref((() => { try { return location.hash === '#automations' } catch { return false } })())
watch(studioDialog, (comp) => {
  if (comp && studioShowPending.value) {
    studioShowPending.value = false
    comp.show()
  }
})
const openStudio = () => {
  if (studioDialog.value) studioDialog.value.show()
  else studioShowPending.value = true
}

const openIconPicker = () => {
  lookIconTarget.value = null
  iconPickerDialog.value?.show()
}
/** Tipo de la primera acción de la tecla: el diálogo sugiere iconos. */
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
    // El icono Lucide sustituye a la imagen personalizada (la imagen manda
    // en el pintado, así que convivir confundiría). Mutación única + bump +
    // guardado inmediato: sin esto el icono dependía del autoguardado
    // (800 ms) y re-clicar la tecla/cambiar antes perdía el icono (stale).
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
/** Imagen subida desde el diálogo: guardado inmediato (como las acciones). */
const onPickImage = async (url: string) => {
  try {
    if (!url) return
    onUpdateField('iconImage', url)
    await saveButtonConfig()
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
/** Quitar la imagen personalizada (borra el fichero en el daemon, best-effort). */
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
// El menú ya no recalcula su posición al hacer scroll/resize: se cierra para
// no quedar descolgado del botón ··· que lo abrió.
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

// Rastro de navegación para el breadcrumb: solo carpetas (is_folder === 1)
// apilan niveles; las páginas normales (is_folder === 0) resetean a [página].
// Esto cubre también los cambios remotos por websocket (tablet), que entran
// vía selectPage() sin pasar por onPageSelect.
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

// Pantalla completa (oculta en iPhone, como antes)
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

// Barra inferior del kiosco: pilotito único de conexión + marquee. En túnel
// replica el mapa del antiguo TunnelKioskDot; en LAN directa, P2P si el WS
// vive y Desconectado en caso contrario.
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
// Historial de conexión del kiosco: el pilotito es un botón que abre un
// diálogo de solo lectura (display, sin navegación ni copia). La LAN va
// primero (ocurrió antes que el P2P); en LAN sin redirect, vacío honesto.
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
// Marquee de la barra: página actual · cuadrícula · dispositivo visible
// (vista previa o el propio; se omite si no hay ninguno).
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
// Marquee infinito de dos grupos idénticos: solo se anima cuando el texto
// desborda; con texto corto queda fijo y centrado (sin movimiento inútil).
const kmarqRef = ref<HTMLElement | null>(null)
const kioskMarqueeScroll = ref(false)
// Barra colapsable en todos los viewports: contraída queda el icono.
// En móvil además flota sobre el grid (ver CSS) para no restar espacio.
const kioskBarCollapsed = ref(false)
const kioskTopCollapsed = ref(false)
let marqueeRO: ResizeObserver | null = null
const measureMarquee = () => {
  const el = kmarqRef.value
  // El texto, no el grupo: su padding-right de separación inflaría scrollWidth.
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
    } catch { /* sin RO: medida puntual */ }
  }
  nextTick(measureMarquee)
})
watch(kioskMarquee, () => nextTick(measureMarquee))

// Perfiles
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
  // Ancla bajo el botón ···, acotado al viewport para que no se salga.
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
  // Asignaciones del perfil (el GET ya repara incompatibles en el daemon).
  try {
    await devStore.loadAssignments(profileId)
  } catch { /* sin daemon: se sigue sin dispositivos */ }
  // Si se simula un dispositivo, se abre su pantalla asignada.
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
// ---- Exportar / importar perfiles (menú ··· de cada tab) ----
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
  // Reset para que elegir el mismo archivo dos veces dispare `change`.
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
    // Nombre único + ids nuevos: nunca se sobrescribe el original (merge por id).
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
      } catch { /* el perfil ya existe aunque falle la selección */ }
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
    // Anti-corrupción: si tras parsear no es objeto plano (string doblemente
    // codificado), el spread crearía claves numéricas y el payload explotaría
    // (incidente 118 MB). Igual para pg.data de páginas (string de la API).
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {}
    const cleanData = { ...data, isDefault: false }
    const baseCopy = t('bd.profileCopyName', { name: orig.name })
    const copyName = uniqueProfileName(baseCopy)
    const created = await apiPost('/profiles', { name: copyName, data: cleanData })
    // Copia páginas y botones en DOS pasadas: primero todas las páginas
    // (mapa id viejo → nuevo completo) y después los botones, para que las
    // referencias `pageId` "hacia adelante" también se reescriban. Con una
    // sola pasada las referencias a páginas aún no creadas quedaban colgadas
    // al perfil original.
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
        // Reescribe referencias a páginas internas (carpetas) al nuevo id
        const bdata = JSON.parse(JSON.stringify(b.data ?? {}))
        remapRefs(bdata)
        await apiPost('/buttons', { page_id: copy.id, position: b.position, data: bdata })
      }
    }
    // Recargar para mostrar el duplicado y seleccionarlo.
    await loadProfiles()
    bdShowToast(t('bd.profileDuplicated', { name: copyName }))
    try {
      await selectProfile(created.id)
      try { await devStore.loadAssignments(created.id) } catch { /* noop */ }
      navTrail.value = currentPage.value ? [currentPage.value.name] : []
    } catch { /* el duplicado ya existe aunque falle la selección */ }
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

// Páginas (con estado de carga: deshabilita botones + spinner mientras opera.
// El timeout evita que un await colgado deje los botones bloqueados.)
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
      // No esperar a la recarga: si el fetch está colgado, loadProfile
      // también podría colgarse. Recarga en segundo plano y libera la UI.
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
/** Guarda en modo uso: el dispositivo simulado no abre páginas incompatibles. */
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
// ---- Dispositivos: asignar pantalla, simular, sincronizar ----
const onDeviceAssign = async (deviceId: string, pageId: string | null) => {
  if (!selectedProfile.value) return
  try {
    // Delta: solo el dispositivo tocado. El PUT valida cada entrada enviada,
    // así que arrastrar el mapa completo convertía cualquier asignación rancia
    // de OTRO dispositivo (página borrada, de otro perfil o vuelta incompatible
    // tras un resize) en un 422 que parecía culpar a la página elegida.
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
    // Si se simula este dispositivo en modo uso, abrir su pantalla (o vacío).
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
// "Add screen" del desplegable Devices: crea una pantalla nueva para un
// dispositivo sin asignar y se la asigna en este perfil.
// - Keypad hardware: página en modo libre BLOQUEADA a ese device
//   (`data.lockedByDevice`): sin drag ni resize, solo asignar acciones. El
//   layout inicial (tamaño + teclas) clona 1:1 el diseño de sus ajustes/
//   wizard vía `keypadPageKeys` (mismo nº de botones, misma posición y
//   tamaño, p. ej. 4×5 con anchas): con mapa vacío, rejilla completa.
// - Resto: página clásica de su tamaño (deck) o por defecto, y asignar.
// El cuerpo POST sale de `buildDeviceScreenPage` (mismo tamaño que el
// botón "+" por fila reutiliza); aquí solo se ramifica el clon de teclas.
const onDeviceAddScreen = async (deviceId: string) => {
  const pid = selectedProfile.value
  if (!pid) return
  const device = devStore.devices.value.find((d) => d.id === deviceId)
  if (!device || devStore.assignments.value[deviceId]) return
  await createAndAssignScreen(pid, device as any)
}
// Botón "+" por fila (keypad/deck ya asignado): crea OTRA página para ese
// device (mismo tamaño, nombre único) y la asigna en este perfil vía delta
// PUT assignments. La anterior sigue disponible en el select; no se toca
// la lista de devices (sin filas duplicadas).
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
      // Clon 1:1 del layout del device (posición + tamaño de cada tecla).
      // Sin mapa grabado: rejilla completa densa como fallback.
      const keys = keypadPageKeys(
        (device as any)?.layout_map, size.cols, size.rows,
        (device as any)?.layout_model ?? null,
      )
      const specs = keys.length ? keys : Array.from({ length: cells }, (_, pos) => ({
        position: pos, x: pos % size.cols, y: Math.floor(pos / size.cols), w: 1, h: 1,
      }))
      for (const k of specs) {
        try {
          // Con geometría: se crea como widget GridStack (x/y/w/h), no como
          // tecla clásica sin coords (todas colapsaban a 1×1 y se perdían
          // las anchas del layout del device).
          await apiPost('/buttons', { page_id: created.id, position: k.position, x: k.x, y: k.y, w: k.w, h: k.h, data: {} })
        } catch { /* una tecla fallida no tumba la pantalla */ }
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
  // El diálogo de conflicto es autónomo (sondeo 5 s), pero ante un cambio de
  // dispositivos se re-sondea ya para mostrar/ocultar sin esperar al tick.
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
// Errores de ejecución del daemon (vía WS `action.error` o respuesta 200 con
// success:false): toast visible. Dedupe de la ráfaga directo+eco WS.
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
// Notificación del sistema con el panel abierto (el SO ya avisó por su
// cuenta): eco in-app con el mismo dedupe de 2 s que los errores.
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

// Tecla sin asignar en un keypad DEDICADO: toast configurable que abre el
// asistente de grabación con ese usage preseleccionado. `primary:true`
// (solo lo traen payloads viejos del helper, que ya no auto-marca) nunca
// dispara este aviso. Reutiliza el toast existente (su acción hace de
// "Asignar ahora") y respeta la preferencia
// `bundeck:keypad-unassigned-toast` (ver KeypadsPane + useKeypads.ts).
// Sin `primary` se trata como no-primario (comportamiento de siempre).
let lastUnassignedAt = 0
const onInputKeyMsg = (e: Event) => {
  const d = (e as CustomEvent).detail ?? {}
  if (!shouldShowUnassignedToast(d)) return
  // Preferencia con default OFF (ver loadUnassignedToastPref): respeta lo
  // ya guardado; quien no la tocó no recibe el aviso.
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
  // Snapshot desde la API (no solo del estado local): si se borra justo
  // después de crear teclas y el refetch por WS aún no llegó, el Deshacer
  // perdería botones.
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
    // Restaurar conserva modo y tamaño declarados de la página borrada
    // (la creación genérica nacería celdas; una libre/clásica restaurada
    // no debe convertirse por accidente).
    layoutMode: parsePageData((page as any)?.data)?.layoutMode as string | undefined,
    gridCols: (page as any).grid_cols ?? null,
    gridRows: (page as any).grid_rows ?? null,
    buttons: snapButtons,
  }
  const ok = await withPageOp(async () => {
    await deletePage(page.id)
  })
  if (!ok) return
  bdShowToast(t('bd.pageDeleted', { name: snapshot.name }), async () => {
    pageBusy.value = true
    try {
      const restored = await createPage(uniquePageName(snapshot.name), snapshot.isFolder, {
        data: snapshot.layoutMode ? { layoutMode: snapshot.layoutMode } : {},
        gridCols: snapshot.gridCols,
        gridRows: snapshot.gridRows,
      })
      for (const btn of snapshot.buttons) {
        // apiPost (no fetch crudo): antes se usaba `${API_BASE}/buttons` con el
        // ComputedRef sin desenvolver → URL "[object Object]/buttons", el POST
        // fallaba en silencio y el Deshacer restauraba la página VACÍA.
        // Se conserva también la geometría libre (x/y/w/h): sin ella las
        // teclas restauradas colapsaban a positions legacy.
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

// Teclas: ejecución con motor de reglas (acciones + reglas + {{vars}})
const allPositions = () => Array.from({ length: gridCols.value * gridRows.value }, (_, i) => i)
// Unión local + remota (spinner cruzado entre dispositivos): StageBoard
// muestra el spinner y bloquea la re-pulsación en ambas.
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
  // Las acciones `local.*` se ejecutan en el cliente: se reportan al daemon
  // (POST /press-logs, best-effort) para que Registros también las muestre.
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
  // Bloqueo cruzado: si otro dispositivo ejecuta la tecla, la local se ignora.
  isExternallyExecuting: (pos: number) => isRemoteBusy(pos),
})
const onExecute = (position: number) => {
  void engine.execKey(position, 'press')
}

// Guess optimista en la vista de uso (2.6): StageBoard solo emite tap/long
// en modo use (o kiosco), así que el editor no se ve afectado. Se pinta al
// instante y se retira al llegar la confirmación autoritativa
// (button.pressed/action.finished), al fallar la acción (action-error,
// cuyo toast sigue como hasta ahora) o a los 5s.
const pressGuess = usePressGuess()
const guessedPositions = computed(() =>
  pressGuess.guessed.value.map((k) => Number(k)).filter((n) => Number.isInteger(n)),
)
const guessPosition = (position: number) => {
  const btn: any = getButton(position)
  pressGuess.guess(String(position), btn?.id != null ? String(btn.id) : undefined)
}
const onUseTap = (position: number) => {
  guessPosition(position)
  engine.tapKey(position)
}
const onUseLongPress = (position: number) => {
  guessPosition(position)
  void engine.execKey(position, 'long')
}
// develop añadió touch-start/touch-end (hold táctil): el guess nace en el
// touch-start igual que en tap/long; touch-end no confirma por sí solo.
const onUsePressStart = (position: number) => {
  guessPosition(position)
  void engine.execKey(position, 'touch-start')
}
const clearGuessFromEvent = (e: Event) => {
  const detail: any = (e as CustomEvent).detail ?? {}
  const ctx = detail?.context ?? {}
  if (detail?.buttonId != null) pressGuess.clearByButtonId(String(detail.buttonId))
  else if (ctx?.buttonId != null) pressGuess.clearByButtonId(String(ctx.buttonId))
  const pos = Number.isInteger(detail?.position) ? detail.position : ctx?.position
  if (Number.isInteger(pos)) pressGuess.clear(String(pos))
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
  // Al elegir la entidad HA (switch, cover, clima…): si los looks son el par
  // genérico auto-añadido (bombilla, sin personalizar), se cambian solos a
  // los iconos del dominio. Best-effort: nunca rompe la edición.
  if (key === 'actions' || key === 'pressActions' || key === 'rules') maybeUpgradeHaLooks()
  bumpConfigVersion()
}

/** Cambia el par genérico HA (bombilla) a los iconos del dominio elegido. */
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
  } catch { /* mejor esfuerzo */ }
}
const onTest = () => {
  if (selectedButton.value === null) return
  void engine.execKey(selectedButton.value, 'press')
}
/**
 * Probar UNA fila del inspector (gesto explícito: se ejecuta aunque la fila
 * esté apagada; el on/off solo afecta a la pulsación real). Resuelve la
 * acción en el borrador actual (pressTab o regla `r{i}.then|else`).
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
/** Mantenimiento: desactiva la tecla sin borrarla (dry-run reversible). */
const onToggleDisabled = async () => {
  if (selectedButton.value === null || !getButton(selectedButton.value)) return
  onUpdateField('disabled', !isButtonDisabled(buttonConfig.value))
  await saveButtonConfig()
}

// ---- Historial + portapapeles de teclas (deshacer/rehacer/copiar/pegar/duplicar) ----
const keyHistory = new ButtonHistory()
const historyEpoch = ref(0)
const keyCanUndo = computed(() => (historyEpoch.value, keyHistory.canUndo()))
const keyCanRedo = computed(() => (historyEpoch.value, keyHistory.canRedo()))
const refreshHistoryFlags = () => {
  historyEpoch.value++
}
// Punto limpio al cambiar de tecla o de página: el draft recién cargado.
watch([selectedButton, currentPage], () => {
  keyHistory.reset(buttonConfig.value)
  refreshHistoryFlags()
})
// Cada edición confirmada (bumpConfigVersion) empuja un snapshot.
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
    // El pegado sobre un hueco vacío creó el botón: restaurar el borrador
    // vacío lo borra (saveButtonConfig elimina sin contenido).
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
/** Duplicar la tecla del menú contextual (clic derecho): misma vía que Ctrl+D. */
const onDuplicateKeyAt = async (position: number) => {
  if (mode.value !== 'edit') {
    bdShowToast(t('bd.switchToEdit'))
    return
  }
  if (!currentPage.value) return
  const target = getButton(position)
  if (!target) return
  // La tecla seleccionada aporta el borrador (con ediciones sin guardar,
  // igual que Ctrl+D); el resto copia su `data` guardado.
  const source = position === selectedButton.value
    ? cloneButtonData(buttonConfig.value)
    : cloneButtonData(target.data)
  if (!source) {
    bdShowToast(t('bd.keyPasteEmpty'))
    return
  }
  await duplicateDataToFreeSlot(source)
}
/** Núcleo compartido Ctrl+D / menú contextual: primera celda libre + toast con deshacer. */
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
      } catch { /* mejor esfuerzo */ }
    })
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
/** Arrastre de .streamDeckProfile sobre la app: suelta para importar (perfil nuevo). */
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
/** Atajos de edición (solo fuera de campos de texto): Ctrl+Z/Y/C/V/D. */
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
  // setActionsForKind vacía también el espejo `pressActions.click`: sin eso,
  // el espejo rancio resucitaba las acciones al guardar y la tecla no se
  // vaciaba (mismo mecanismo que el fallo al añadir la 2ª acción).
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
  // Guardado inmediato: sin esto el vaciado dependía del autoguardado
  // (800 ms) y dos mutaciones seguidas podían cancelar el timeout y dejar
  // isSaving colgado — la tecla parecía "pillada" sin vaciarse.
  await saveButtonConfig()
  bdShowToast(t('bd.keyCleared'), async () => {
    buttonConfig.value = { ...snapshot }
    await saveButtonConfig()
  })
}

// Acciones: biblioteca → tecla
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
/** Nombre legible de un control (para el diálogo de reemplazo). */
const controlLabelOf = (type: string): string => {
  const ad = findActionAdata(plugins.value as any, type)
  return (typeof ad?.name === 'string' && ad.name) || type
}
/**
 * Guarda de superficie: la tecla muestra UN solo control interactivo.
 * - Otro control de DISTINTO widget → pide reemplazarlo (lo quita del borrador).
 * - El mismo control o la misma familia (p. ej. dos `tuya.device` con
 *   distinto deviceId, o Tuya + HA que comparten widget `smart-home`) →
 *   se permite apilar: el primero se representa y TODOS se ejecutan al pulsar.
 *   Así un botón puede controlar varias luces a la vez.
 * Además, un control añadido en modo Fija avisa de que solo se representa
 * en modo Libre (se añade igual: en Fija la tecla se ve normal).
 * Devuelve false solo si el usuario cancela el reemplazo.
 * `kind` distinto de click no compite por la superficie (solo se ejecuta).
 */
const ensureControlSlot = async (type: string, kind: PressKind = 'click'): Promise<boolean> => {
  if (actionTypeSurfaceKind(plugins.value as any, type) !== 'control') return true
  if (kind !== 'click') return true
  // Lista efectiva de clic (no `actions[]` en bruto): tras el primer guardado
  // `actions[]` y `pressActions.click` son espejos y solo esta lectura los
  // unifica. El borrador se reescribe con setActionsForKind para que el
  // espejo no resucite el control eliminado (ver nota en addAction).
  const draft = getActionsForKind(buttonConfig.value, 'click')
  const existing = findControlAction(draft)
  if (!existing) {
    if (pageLayoutMode.value === 'classic') {
      bdShowToast(t('bd.controlNeedsFree'))
    }
    return true
  }
  if (existing.type === type) return true
  try {
    const prevComp = controlComponentOf(existing.type)
    const nextComp = controlComponentOf(type)
    if (prevComp && prevComp === nextComp) return true
  } catch { /* ante la duda se pide reemplazar */ }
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
/** Hereda etiqueta e icono de la acción cuando la tecla queda con esa como
 *  ÚNICA acción directa y no tenía texto/visual propios (ver
 *  useActionDefaults). Genérico: sale del manifiesto vía plugins + locale. */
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
/** Añade una acción a la lista del tipo de pulsación indicado. */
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
/** Añade una acción al borrador con guarda de superficie y guardado inmediato. */
const addActionGuarded = async (type: string): Promise<boolean> => {
  const priorActions = countPressActions(buttonConfig.value)
  if (!(await ensureControlSlot(type))) return false
  addAction(type)
  inheritSingleActionDefaults(type)
  // Guardado inmediato: sin esto la tecla vacía depende del autoguardado
  // (800 ms) y el usuario no ve nada al pulsar.
  await saveButtonConfig()
  const createdList = (buttonConfig.value as any)?.actions
  const createdParams = Array.isArray(createdList) && createdList.length
    ? (createdList[createdList.length - 1] as any)?.parameters
    : null
  await afterActionAdded(type, priorActions, createdParams)
  return true
}
/** En modo libre, pulsar una acción de la biblioteca sin tecla seleccionada
 *  crea una tecla nueva con esa acción (no hay "huecos" seleccionables como
 *  en Fija: antes solo salía el toast "selecciona tecla"). En Fija o con
 *  selección válida devuelve false para seguir el flujo normal.
 *  `createFreeKey` ya deja la tecla creada y seleccionada. */
const ensureFreeKeyForAction = async (type: string): Promise<boolean> => {
  if (mode.value !== 'edit') return false
  if (pageLayoutMode.value === 'classic') return false
  if (selectedButton.value !== null && getButton(selectedButton.value)) return false
  try {
    await createFreeKey({ actionType: type })
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
  }
  return true
}
const onActionPick = async (type: string) => {
  // Modo libre: pulsar una acción sin tecla seleccionada crea una tecla
  // nueva con esa acción (no hay "huecos" que seleccionar como en Fija).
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
  // Igual que pulsar en la biblioteca: en libre sin selección se crea tecla.
  // Solo para el clic principal; double/triple/long/reglas necesitan destino.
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

// ---- Exportar / importar teclas (JSON como datos, nunca código) ----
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
// Ningún fetch cuelga para siempre: sin timeout, un daemon ocupado dejaba
// pageBusy activo y toda la UI "pillada" (failed to fetch al abortar el navegador).
// Por el túnel (internet) las respuestas pesadas superan 15 s: presupuesto mayor.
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
/** Modo de layout por página: 'classic' (rejilla fija) o 'gridstack' (redimensionable). */
const parsePageData = (d: any): Record<string, any> => {
  let cur: any = d
  // Tolera doble/triple codificación histórica (ver db.normalizeJsonData).
  for (let i = 0; i < 5 && typeof cur === 'string'; i++) {
    const t = cur.trim()
    if (!t) return {}
    try { cur = JSON.parse(t) } catch { return {} }
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}
}
/** Override optimista: la UI cambia al instante al pulsar Fija/Libre,
 *  aunque el PUT al daemon tarde o falle (entonces se revierte). */
const layoutModeOverride = ref<Record<string, 'classic' | 'gridstack' | 'cells'>>({})
const pageLayoutMode = computed<'classic' | 'gridstack' | 'cells'>(() => {
  const pid = (currentPage.value as any)?.id
  if (pid && layoutModeOverride.value[pid]) return layoutModeOverride.value[pid]
  const m = parsePageData((currentPage.value as any)?.data)?.layoutMode
  if (m === 'gridstack') return 'gridstack'
  if (m === 'cells') return 'cells'
  return 'classic'
})
const onLayoutModeChange = async (mode: 'classic' | 'gridstack' | 'cells') => {
  if (!currentPage.value || pageLayoutMode.value === mode) return
  // Página bloqueada por hardware: la disposición la manda el diseño de sus
  // ajustes, no se puede pasar a fija (el aviso visible está en el panel).
  if (pageLockedBy((currentPage.value as any)?.data)) {
    bdShowToast(t('bd.hardwareLockedNote', { device: lockedDeviceNameOf(currentPage.value) }))
    return
  }
  // Pasar a libre/celdas una página asignada a un deck pide confirmación y
  // la desasigna (ninguno de los dos modos es classic compatible con HW).
  if (mode !== 'classic') {
    const hw = decksOfCurrentChain.value.filter((d) =>
      (devStore.assignments.value[d.id] === (currentPage.value as any).id)
    )
    if (hw.length) {
      const ok = await askConfirm(
        mode === 'cells' ? t('bd.confirmCellsTitle') : t('bd.confirmFreeTitle'),
        mode === 'cells'
          ? t('bd.confirmCellsMsg', {
            page: (currentPage.value as any).name,
            devices: hw.map((d) => d.name).join(', '),
          })
          : t('bd.confirmFreeMsg', {
            page: (currentPage.value as any).name,
            devices: hw.map((d) => d.name).join(', '),
          }),
        mode === 'cells' ? t('bd.confirmCellsOk') : t('bd.confirmFreeOk'),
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
    const updates: Record<string, any> = { data }
    // Libre -> celdas: cols se conserva; las rows declaradas cubren todo lo
    // ocupado hoy (ningún widget se pierde por la conversión). El resto de
    // conversiones reusan la derivación clásica-por-position existente.
    if (mode === 'cells' && prev === 'gridstack') {
      updates.grid_rows = cellsDeclaredRows((currentButtons.value ?? []) as any[], gridCols.value, gridRows.value)
    }
    await updatePage(pid, updates as any)
    // Sincronizado: soltar el override para que mande el servidor.
    if (layoutModeOverride.value[pid] === mode) delete layoutModeOverride.value[pid]
  } catch (e) {
    if (layoutModeOverride.value[pid] === mode) layoutModeOverride.value[pid] = prev
    bdShowToast(String((e as Error)?.message ?? e))
  }
}
/** Cambio de filas/columnas con guarda: si un deck muestra esta página y el
 *  nuevo tamaño no le cabe, pide confirmación y la desasigna. */
const onGridSizeChange = async (dx: number, dy: number) => {
  // Página bloqueada por hardware: el tamaño lo manda el diseño de sus
  // ajustes, no se redimensiona (el aviso visible está en el panel).
  if (currentPage.value && pageLockedBy((currentPage.value as any)?.data)) {
    bdShowToast(t('bd.hardwareLockedNote', { device: lockedDeviceNameOf(currentPage.value) }))
    return
  }
  const nextCols = gridCols.value + dx
  const nextRows = gridRows.value + dy
  // Guarda de contenido (los steppers ya la aplican en la UI): reducir no
  // puede dejar teclas fuera del grid. En libre el stepper antes no hacía
  // nada visible (GridStack manda) y la config quedaba inconsistente.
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
/** Persistir geometría GridStack al mover/redimensionar (misma tecla, mismos drawers).
 *  Los PUT van en paralelo y el estado local se fusiona con las filas que
 *  devuelve el daemon: antes eran N PUTs en serie + un GET completo, y en
 *  modo libre con varias teclas la UI se quedaba "pillada".
 *  La geometría se acota a la cuadrícula configurada: un resize salvaje
 *  (p. ej. h=25) ya no puede estirar la placa con el stepper sin tocar.
 *  Los ids que ya no existen en la BD (nodos fantasma de GridStack tras
 *  duplicados/optimistas, ecos tardíos tras borrar) se ignoran en vez de
 *  acribillar al daemon con PUTs que solo devuelven 404. */
const onGsLayoutChange = async (items: Array<{ id: string; x: number; y: number; w: number; h: number }>) => {
  // Página bloqueada por hardware: GridStack ya va en estático, pero si llega
  // un eco tardío no se persiste nada (el layout lo mandan sus ajustes).
  if (currentPage.value && pageLockedBy((currentPage.value as any)?.data)) return
  // Editando un layout por dispositivo: los gestos escriben en
  // `layouts[clave].at` vía el guardado de página, NUNCA en los widgets base.
  if (editingLayoutKey.value && currentPage.value && mode.value === 'edit' && pageLayoutMode.value !== 'classic') {
    const editKey = editingLayoutKey.value
    const pid = (currentPage.value as any).id as string
    const knownIds = new Set((currentButtons.value ?? []).map((b: any) => b?.id).filter((id) => typeof id === 'string'))
    const targets = (items ?? []).filter((it) => it?.id && knownIds.has(String(it.id)))
    if (!targets.length) return
    const curLayouts = pageLayoutsOf((currentPage.value as any)?.data)
    const curLayout = curLayouts[editKey]
    if (!curLayout) { editingLayoutKey.value = null; return }
    const nextLayouts: PageLayoutsMap = { ...curLayouts, [editKey]: applyItemsToLayout(curLayout, targets) }
    // Optimista local (StageBoard re-pinta desde page.data.layouts al
    // instante, sin esperar al PUT): misma referencia en lista y actual.
    const optimistic = { ...(currentPage.value as any), data: { ...parsePageData((currentPage.value as any)?.data), layouts: nextLayouts } }
    const idx = currentPages.value.findIndex((p: any) => p.id === pid)
    if (idx > -1) currentPages.value[idx] = optimistic as any
    if ((currentPage.value as any)?.id === pid) currentPage.value = optimistic as any
    scheduleLayoutSave(pid, nextLayouts)
    return
  }
  const known = new Set((currentButtons.value ?? []).map((b: any) => b?.id).filter((id) => typeof id === 'string'))
  const targets = (items ?? []).filter((it) => it?.id && known.has(String(it.id)))
  if (!targets.length) {
    // Nada que persistir (todo fantasma): reconciliar con la BD en segundo
    // plano para expulsar los nodos duplicados del grid.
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
      // Dentro de la cuadrícula: y ≤ rows-1 y h sin desbordar (el desborde
      // histórico previo se conserva hasta que el usuario lo mueva).
      const y = Math.min(Math.max(0, Math.floor(Number(it.y) || 0)), Math.max(0, rows - 1))
      const h = Math.min(h0, Math.max(1, rows - y))
      return apiPut(`/buttons/${encodeURIComponent(it.id)}`, { x, y, w, h }).catch((e) => {
        // La tecla pudo borrarse entre el drag y el PUT: no tumbar el resto.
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
    // Reconciliar en segundo plano sin bloquear: la BD manda.
    loadProfile().catch(() => {})
  }
}

// ---- Layouts por dispositivo (páginas libres): edición en el editor ----
// El estado vive aquí; StageBoard solo pinta/emite. Persistencia: el mismo
// PUT de página (updatePage con data fusionada), validado en el daemon.
const editingLayoutKey = ref<string | null>(null)
let layoutSaveTimer: ReturnType<typeof setTimeout> | null = null
let pendingLayoutSave: { pageId: string; layouts: PageLayoutsMap } | null = null

const flushLayoutSave = async () => {
  if (layoutSaveTimer) { clearTimeout(layoutSaveTimer); layoutSaveTimer = null }
  const pending = pendingLayoutSave
  pendingLayoutSave = null
  if (!pending) return
  try {
    const page = currentPages.value.find((p: any) => p.id === pending.pageId)
    const base = page ? parsePageData((page as any).data) : {}
    await updatePage(pending.pageId, { data: { ...base, layouts: pending.layouts } } as any)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
    loadProfile().catch(() => {})
  }
}
const scheduleLayoutSave = (pageId: string, layouts: PageLayoutsMap) => {
  pendingLayoutSave = { pageId, layouts }
  if (layoutSaveTimer) clearTimeout(layoutSaveTimer)
  layoutSaveTimer = setTimeout(() => { void flushLayoutSave() }, 300)
}

/** Geometría base de los widgets actuales (espejo de la derivación de
 *  StageBoard: x/y/w/h guardados o position enrollada) para el snapshot. */
const baseGeomForSnapshot = () => {
  const cols = Math.max(1, gridCols.value)
  const rows = Math.max(1, gridRows.value)
  return (currentButtons.value ?? [])
    .filter((b: any) => typeof b?.id === 'string' && b.id)
    .map((b: any) => {
      const w = Math.min(cols, Math.max(1, Math.round(Number(b.w) || 1)))
      const h = Math.max(1, Math.round(Number(b.h) || 1))
      const pos = Number.isInteger(b.position) ? (b.position as number) : 0
      const rawX = Number.isFinite(b.x) ? Number(b.x) : pos % cols
      const rawY = Number.isFinite(b.y) ? Number(b.y) : Math.floor(pos / cols) % rows
      return {
        id: String(b.id),
        x: Math.min(Math.max(0, Math.floor(rawX)), Math.max(0, cols - w)),
        y: Math.max(0, Math.floor(rawY)),
        w, h,
      }
    })
}

const onLayoutEditStart = async (key: string) => {
  if (!currentPage.value || mode.value !== 'edit' || pageLayoutMode.value === 'classic') return
  if (pageLockedBy((currentPage.value as any)?.data)) {
    bdShowToast(t('bd.hardwareLockedNote', { device: lockedDeviceNameOf(currentPage.value) }))
    return
  }
  const pid = (currentPage.value as any).id as string
  const layouts = pageLayoutsOf((currentPage.value as any)?.data)
  if (!layouts[key]) {
    if (Object.keys(layouts).length >= 8) {
      bdShowToast(t('bd.layoutsMax'))
      return
    }
    // Al crear: snapshot de las placements base actuales (cols/rows base);
    // `phone` nace con scroll=true (su segregación en la resolución).
    const snap = snapshotLayout(baseGeomForSnapshot(), gridCols.value, gridRows.value, {
      scroll: key === 'phone' ? true : undefined,
    })
    try {
      await updatePage(pid, {
        data: { ...parsePageData((currentPage.value as any)?.data), layouts: { ...layouts, [key]: snap } },
      } as any)
    } catch (e) {
      bdShowToast(String((e as Error)?.message ?? e))
      return
    }
  }
  editingLayoutKey.value = key
}

const onLayoutEditExit = () => {
  void flushLayoutSave()
  editingLayoutKey.value = null
}

const onLayoutDelete = async (key: string) => {
  if (!currentPage.value || pageLayoutMode.value === 'classic') return
  const ok = await askConfirm(t('bd.layoutDeleteTitle'), t('bd.layoutDeleteMsg', { name: key }), t('bd.layoutDeleteOk'))
  if (!ok) return
  const pid = (currentPage.value as any).id as string
  if (editingLayoutKey.value === key) {
    // Cancelar el guardado pendiente de ese layout antes de borrarlo.
    if (pendingLayoutSave?.pageId === pid) pendingLayoutSave = null
    if (layoutSaveTimer) { clearTimeout(layoutSaveTimer); layoutSaveTimer = null }
    editingLayoutKey.value = null
  }
  const layouts = withoutLayoutKey(pageLayoutsOf((currentPage.value as any)?.data), key)
  try {
    await updatePage(pid, {
      data: { ...parsePageData((currentPage.value as any)?.data), layouts },
    } as any)
  } catch (e) {
    bdShowToast(String((e as Error)?.message ?? e))
    loadProfile().catch(() => {})
  }
}

// Cambiar de página saliendo de la edición (con flush del guardado pendiente
// de la página anterior, que lleva su propio pageId capturado).
watch(() => (currentPage.value as any)?.id, (id, prev) => {
  if (editingLayoutKey.value && prev && id !== prev) {
    void flushLayoutSave()
    editingLayoutKey.value = null
  }
})

/** Crear tecla libre. Una petición acotada + finally evita dejar Añadir
 *  deshabilitado indefinidamente si el daemon no responde. */
const createFreeKey = async (opts: { x?: number; y?: number; actionType?: string } = {}) => {
  if (!currentPage.value || pageBusy.value) {
    if (pageBusy.value) bdShowToast(t('bd.pageBusyRetry'))
    return
  }
  // Página bloqueada por hardware: no se crean teclas nuevas (el layout lo
  // manda el diseño de sus ajustes); las acciones se asignan a las que hay.
  if (pageLockedBy((currentPage.value as any)?.data)) {
    bdShowToast(t('bd.hardwareLockedNote', { device: lockedDeviceNameOf(currentPage.value) }))
    return
  }
  try {
    pageBusy.value = true
    const cols = Math.max(1, gridCols.value)
    const rows = Math.max(1, gridRows.value)
    const buttons = (currentButtons.value ?? []) as any[]
    // Tamaño de la tecla nueva: el resuelto de la acción (metadato `size` >
    // default de tipo > 1×1, drawer Fase 1) — el mismo que anuncia el Peek
    // en libre. Sin acción (Añadir a secas) sigue siendo 1×1 como siempre.
    const size = opts.actionType
      ? resolveActionSize(findActionAdata(plugins.value as any, opts.actionType))
      : { w: 1, h: 1 }
    // Un drop en una zona libre conserva el punto donde se soltó (acotado
    // al grid visible para que el rectángulo quepa: antes una suelta debajo
    // de la placa persistía y enormes, p. ej. y=50, y el grid crecía a
    // decenas de filas con el stepper marcando 3). Si el rectángulo solapa
    // algo (o no hay coordenadas), primer hueco del mismo tamaño que Añadir.
    // planFreeWidget solo mira ocupación geométrica: `position` puede quedar
    // stale al mover widgets en modo libre, pero su valor devuelto es único.
    const drop = opts.x !== undefined && opts.y !== undefined ? { x: opts.x, y: opts.y } : undefined
    // Celdas: filas DECLARADAS fijas — mismo tamaño resuelto buscando hueco
    // (drop o primer hueco) y encogiendo hasta 1×1; sin hueco, no crear y
    // avisar. Libre: comportamiento actual (las filas pueden crecer).
    const spot = pageLayoutMode.value === 'cells'
      ? planCellsWidget(buttons, cols, rows, size.w, size.h, drop)
      : planFreeWidget(buttons, cols, rows, size.w, size.h, drop)
    if (!spot) throw new Error(pageLayoutMode.value === 'cells' ? t('bd.cellsNoRoom') : t('bd.gsNoRoom'))
    // Tecla creada con acción (drop en vacío / pulsar sin selección): hereda
    // etiqueta e icono de esa acción; `ensureDefaultIcon` solo rellena el
    // Zap cuando la acción no declara icono válido.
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
      w: spot.w,
      h: spot.h,
      data,
    }, 15000)
    // POST devuelve la fila creada; no hace falta un segundo GET que también
    // podría quedarse pendiente y mantener bloqueado el control.
    // Upsert (no push ciego): el eco `button.created` del WS puede llegar
    // ANTES de que responda el POST y ya habría añadido la tecla → el push
    // duplicaba el id, GridStack veía dos nodos con el mismo gs-id,
    // recolocaba uno (p. ej. y=1) y emitía un fantasma `<id>_1` cuyos PUTs
    // devolvían 500 "Botón no encontrado".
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
/** Añadir tecla vacía en el primer hueco libre. */
const onGsAdd = async () => createFreeKey()
/** Soltar acción en espacio vacío del grid crea y configura la tecla en un POST. */
const onGsActionDrop = async (x: number, y: number, type: string) => {
  if (mode.value !== 'edit' || pageLayoutMode.value === 'classic') return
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

// Registros de pulsación: el StageBoard emite la posición; aquí se resuelve
// el buttonId y se abre el diálogo (que pide GET /buttons/:id/logs).
const onButtonLogs = (position: number) => {
  const btn = getButton(position)
  if (!btn) return
  // getButtonData es un computed en useStreamDeck: el data plano sale del botón.
  const data = (btn as any)?.data ?? null
  const label = String(data?.label ?? data?.textTop ?? data?.textBottom ?? '')
  void pressLogsDialog.value?.show({ buttonId: btn.id, buttonLabel: label || null })
}
// «Ver registros» del inspector: la tecla en edición.
const onKeyViewLogs = () => {
  if (selectedButton.value === null || selectedButton.value === undefined) return
  onButtonLogs(selectedButton.value)
}
// Contextmenu sobre una acción del inspector: filtra por botón + tipo.
const onKeyActionLogs = (p: { kind: string; index: number; actionType: string }) => {
  const pos = selectedButton.value
  const btn = pos !== null && pos !== undefined ? getButton(pos) : undefined
  void pressLogsDialog.value?.show({
    buttonId: btn?.id ?? null,
    actionType: p?.actionType || null,
  })
}
// Contextmenu en la biblioteca: solo tipo de acción (columna botón visible).
const onActionTypeLogs = (p: { actionType: string }) => {
  if (!p?.actionType) return
  void pressLogsDialog.value?.show({ actionType: p.actionType })
}
// Drawer de ajustes pedido por un widget (NeedsConfig →
// `bundeck:open-action-settings`): equivale a clicar la tecla (selección) y
// asegura el drawer derecho abierto. En kiosco no hay drawer: no se cancela
// el evento y el widget queda como no-gestionado.
const onOpenActionSettings = (e: Event) => {
  if (kiosk.value) return
  const pos = Number((e as CustomEvent<{ position?: unknown }>)?.detail?.position)
  try {
    e.preventDefault()
  } catch {
    /* evento no cancelable: igual se intenta abrir el drawer */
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

// Copiar el código de escape al relay (pantalla "Sin permiso" con
// ?relayFallback=): el código queda seleccionado a mano si no hay clipboard.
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
    // Variables que usa (se crean las que falten; el deshacer las quita).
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

// Plugins: ciclo de vida real contra el daemon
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
/** Activar en 1 clic desde la biblioteca (drawer o Ctrl+K): el plugin
 *  desactivado ya se lista atenuado para descubribilidad; el 1er clic lo
 *  activa, el 2º ya añade la acción. */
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

// ---- Servidor MCP propio (URL + tokens) ----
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

// Estado del StreamDeck físico (selector + repintado viven en Ajustes → Dispositivo)
const deviceConnected = ref(false)
// Diálogo de conflicto con la app oficial: se sondea solo y se muestra en
// cuanto el daemon ve el proceso (o el HID ocupado); aquí se guarda la ref
// para re-sondear tras montar y ante `bundeck:devices-changed`.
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

// Deshacer del toast
const doUndo = async () => {
  const undo = bdToast.value?.undo
  bdHideToast()
  if (undo) await undo()
}

// Updater: en producción el dueño es el launcher (UPDATE_SYSTEM.md);
// aquí solo se consulta la versión instalada y, bajo Electrobun dev,
// el modal legacy (el daemon devuelve 501 en version/check y update).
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

// Insignia de actualización en la nav superior. Política: la descarga queda
// staged y SOLO se aplica al reiniciar la app o cuando el usuario la fuerza
// (Actualizaciones → Reiniciar para actualizar); nunca auto-aplica. El badge
// abre el diálogo del sistema. Avisa de dos cosas: staged pendiente de
// reinicio (update/status, sondeo 60 s) y versión nueva detectada
// (update/check, sondeo 30 min + lo que detecte el diálogo). Estado
// compartido con SystemUpdateDialog (persiste en localStorage).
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
// Sondeo rápido mientras descarga (2 s) para que el % del badge se mueva;
// en reposo el sondeo de 60 s basta.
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
  } catch { /* sin daemon: sin insignia */ }
}
// Detección de versión nueva sin abrir el diálogo. Solo con la pestaña
// visible (en tests/jsdom document.hidden la salta) y con try/catch para no
// ensuciar nunca la UI si no hay red o daemon.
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
  } catch { /* sin red/daemon: se conserva lo último */ }
}
const openSystemUpdateFromNav = () => {
  settingsDialog.value?.openSystemUpdate()
}
// Sincronía reactiva con el diálogo: SystemUpdateDialog escribe el estado
// compartido (useUpdateState) en su propio sondeo de 2 s. Sin estos watchers
// el nav solo se enteraba en su sondeo de 60 s (o nunca armaba el poll
// rápido porque el primer GET tras encolar aún devuelve download:null).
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

// Pantalla encendida en kiosco: ver `useKioskWakeLock` (Wake Lock API con
// fallback de vídeo para iPads antiguos / HTTP local). Sin bloque propio aquí.

// Autoguardado (igual que antes)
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
// Autoguardado (igual que antes): el watcher observa el contador de
// ediciones en vez de comparar JSON.stringify del config en cada tecla.
// Cada mutación local (onUpdateField/onUpdateAction,
// add/remove/reorder/param en el composable) incrementa el contador; los
// sets programáticos (selectButton/selectPage) no lo tocan y por tanto no
// disparan guardados. El debounce de 800 ms se mantiene en debouncedSave.
watch(
  buttonConfigVersion,
  () => {
    // No bloquear por isSaving: si se está guardando, saveButtonConfig
    // reprograma el cambio en vez de perderlo (ver debouncedSave).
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
    // En kiosco, Escape pide salir del kiosco (con confirmación); fuera de
    // él, vuelve al modo edición como antes.
    if (kiosk.value) void requestKioskExit('escape')
    else setMode('edit')
  }
}

onMounted(async () => {
  // Entrada por invitación LAN (?invite= del QR/enlace): canjear ANTES de
  // cargar nada; sin invitación válida el daemon responde 401/403 y se
  // muestra la pantalla "Sin permiso".
  try {
    await redeemLanInviteFromUrl()
  } catch {
    /* el canje fallido deja lanDenied según la sonda */
  }
  // Entrada por QR: ?kiosk=1/?mode=kiosk/#kiosk → kiosco directo en modo uso.
  // Entrada por túnel del relay (/t/<token>/) sin param → modo uso (nunca editar);
  // el kiosco pleno lo pide el param (los QR/links lo propagan).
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
    /* sin location (SSR/tests): se queda en edición como antes */
  }
  // Guard de primera ejecución: decide en background; en la superficie
  // local bloquea dashboard/wizard hasta resolverse (estado neutro), en
  // el resto no bloquea nada y solo migra el flag legacy si aplica.
  void resolveOnboardingGuard()
  // Apariencia compartida host ↔ remotos: adoptar el tema del servidor
  // (el remoto sigue al host, incluido el `auto` resuelto por el host).
  initAppearanceSync().catch(() => {})
  // Idioma guardado en el daemon (ui.language): completa la prioridad
  // guardado > detectado > inglés cuando este navegador no guardó nada.
  // (nunca rechaza; el `?.` cubre los tests que mockean el store).
  void syncLocaleFromDaemon?.(API_BASE.value)
  // Insignia de update pendiente: estado inicial + sondeo cada 60 s.
  void refreshUpdateBadge()
  updateBadgeTimer.value = setInterval(() => void refreshUpdateBadge(), 60000)
  // Detección de versión nueva en segundo plano: primer chequeo + cada 30 min
  // (refreshUpdateAvailable se salta solo si la pestaña está oculta o no hay red).
  void refreshUpdateAvailable()
  updateAvailableTimer.value = setInterval(() => void refreshUpdateAvailable(), 30 * 60 * 1000)
  // Re-sync de apariencia al recuperar foco/visibilidad/red: cubre el caso
  // en que el WS no llegó a caer pero se perdieron broadcasts (suspensión,
  // pestaña congelada). El throttle interno (2 s) y el solo-avance por
  // updatedAt evitan bucles y pisados.
  document.addEventListener('visibilitychange', onAppearanceVisibility)
  window.addEventListener('focus', resyncAppearance)
  window.addEventListener('online', resyncAppearance)
  loadProfiles().then(async () => {    // Reglas «load» de la página inicial.
    try { engine.runLoad(allPositions) } catch { /* noop */ }
    // Asignaciones del perfil inicial (el GET repara incompatibles).
    try {
      if (selectedProfile.value) await devStore.loadAssignments(selectedProfile.value)
    } catch { /* sin daemon */ }
  }).catch(() => {})
  devStore.loadDevices().catch(() => {})
  devStore.loadHwStatus().catch(() => {})
  window.addEventListener('bundeck:button-pressed', clearGuessFromEvent as EventListener)
  window.addEventListener('bundeck:action-finished', clearGuessFromEvent as EventListener)
  window.addEventListener('bundeck:action-error', clearGuessFromEvent as EventListener)
  window.addEventListener('bundeck:devices-changed', onDevicesChanged)
  window.addEventListener('bundeck:page-blocked', onPageBlockedMsg as EventListener)
  window.addEventListener('bundeck:action-error', onActionErrorMsg as EventListener)
  window.addEventListener('bundeck:notification', onNotificationMsg as EventListener)
  window.addEventListener('bundeck:input-key', onInputKeyMsg as EventListener)
  // Widgets de superficie (NeedsConfig vía useOpenActionSettings): en modo uso
  // los clics dentro del widget no seleccionan la tecla (ControlSurface los
  // detiene), así que piden aquí selección + drawer derecho con los ajustes
  // de la acción. En edición los clics ya burbujean y seleccionan; el evento
  // además asegura el drawer abierto.
  // preventDefault() marca el evento como gestionado (ver el composable).
  window.addEventListener(OPEN_ACTION_SETTINGS_EVENT, onOpenActionSettings as EventListener)
  loadMarketplace().catch(() => {})
  loadMcpTokens().catch(() => {})
  loadMcpScopes().catch(() => {})
  refreshDeviceStatus().catch(() => {})
  // El diálogo de conflicto se auto-muestra al montar (sondea el status);
  // este re-sondeo explícito cubre el caso en que el status del arranque ya
  // traía conflicto y el diálogo aún no había pintado su primer tick.
  try {
    await sdConflictDialog.value?.refresh()
  } catch { /* el diálogo reintenta en su siguiente tick */ }
  connectWebSocket()
  // WebRTC P2P en túnel: intenta en background sin bloquear la carga (el
  // transporte relay sigue funcionando aunque P2P falle por NAT).
  try {
    const tunTok = getTunnelToken()
    if (tunTok) {
      // Entrada por túnel: intento nuevo y determinista. El singleton RTC
      // sobrevive a HMR/remontajes con un estado terminal (fallback) o un
      // `pc` rancio que haría que connect() devolviese false sin transitar:
      // se resetea a idle para que la modal salga desde el primer pintado
      // (una vez por intento; el cierre manual sigue sin reabrir y la modal
      // se cierra sola al resolver).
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
      // Ruta con pinta de relay pero sin token extraíble: lo deja anotado
      // para diagnosticar por qué no sale la modal de conexión.
      console.debug('[tunnel] posible ruta relay sin token extraíble:', window.location.pathname)
    }
  } catch {
    /* RTC opcional */
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('dragenter', onSdDragEnter)
  window.addEventListener('dragover', onSdDragOver)
  window.addEventListener('dragleave', onSdDragLeave)
  window.addEventListener('drop', onSdDrop)
  document.addEventListener('click', onDocClickHeader)
  document.addEventListener('keydown', onDocKeyProfile)
  window.addEventListener('resize', onViewportChangeCloseProfile)
  // Capture para pillar también el scroll interno de .bd-tabs.
  window.addEventListener('scroll', onViewportChangeCloseProfile, true)
  // Motor de reglas: tic de 1 s (temporizadores + reevaluar apariencia).
  ruleTimer = setInterval(() => {
    try { engine.onTick(allPositions) } catch { /* noop */ }
  }, 1000)
  // Al cambiar una variable: reglas «var» que la observan.
  unsubVar = onVarChange((name) => {
    try { engine.onVarChange(name, allPositions) } catch { /* noop */ }
  })
  document.addEventListener('fullscreenchange', () => {
    isFullscreen.value = !!document.fullscreenElement
  })
  isIPhone.value = /iphone/.test(window.navigator.userAgent.toLowerCase())
  // Guía de bienvenida: ya no se auto-muestra aquí; la dispara
  // maybeAutoShowWelcome() cuando el guard de onboarding resuelve sin
  // wizard (con onboarded=true su lógica legacy queda intacta).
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
  // Marquee del kiosco: primera medida tras pintar + remedida al cargar
  // las fuentes (el ancho del texto puede cambiar).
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
  window.removeEventListener('bundeck:button-pressed', clearGuessFromEvent as EventListener)
  window.removeEventListener('bundeck:action-finished', clearGuessFromEvent as EventListener)
  window.removeEventListener('bundeck:action-error', clearGuessFromEvent as EventListener)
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
