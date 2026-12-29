<template>
  <dialog ref="dialog" class="bd-dlg bd-grid" :aria-label="t('bd.dlgSettings')" data-cy="bd-settings">
    <nav class="bd-dnav" role="tablist" aria-orientation="vertical" :aria-label="t('bd.dlgSettings')">
      <span class="bd-sh">{{ t('bd.dlgSettings') }}</span>
      <button
        v-for="item in filteredNav"
        :key="item.id"
        role="tab"
        :data-sec="item.id"
        :aria-selected="section === item.id"
        @click="selectSection(item.id)"
      >
        <component :is="item.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
        {{ item.label }}
      </button>
      <p v-if="query && !filteredNav.length" class="bd-dempty">{{ t('bd.settingsNoResults', { q: query }) }}</p>
    </nav>

    <div class="bd-dbody" ref="bodyEl">
      <!-- Resultados de búsqueda: filtra el menú y salta al ajuste concreto -->
      <template v-if="isSearching">
        <div class="bd-sec-head is-open">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.settingsResults', { n: searchResults.length }) }}</h2>
            <p class="bd-sub">{{ t('bd.settingsResultsHint') }}</p>
          </div>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <div v-if="searchResults.length" class="bd-sres-list">
          <button
            v-for="r in searchResults"
            :key="`${r.section}:${r.id}`"
            class="bd-sres"
            :data-cy="`bd-search-result-${r.section}-${r.id}`"
            @click="goToResult(r)"
          >
            <span class="bd-sres-sec">{{ r.sectionLabel }}</span>
            <b>{{ r.title }}</b>
            <span v-if="r.hint" class="bd-sres-hint">{{ r.hint }}</span>
          </button>
        </div>
        <p v-else class="bd-hint">{{ t('bd.settingsNoResults', { q: query }) }}</p>
      </template>
      <!-- General -->
      <template v-else-if="section === 'general'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secGeneral') }}</h2>
            <p class="bd-sub">{{ t('bd.generalSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <div class="bd-srow" data-setting="autostart">
          <div><b>{{ t('bd.startWithSystem') }}</b><p>{{ t('bd.startWithSystemHint') }}</p></div>
          <div class="bd-ctl"><label class="bd-sw"><input type="checkbox" :checked="autostartEnabled" :disabled="autostartLoading" :aria-label="t('bd.startWithSystem')" @change="toggleAutostart(($event.target as HTMLInputElement).checked)" /><span></span></label></div>
        </div>
        <p v-if="autostartError" class="bd-err" role="alert">{{ autostartError }}</p>
        <div class="bd-srow" data-setting="start-minimized">
          <div><b>{{ t('bd.startMinimized') }}</b><p>{{ t('bd.startMinimizedHint') }}</p></div>
          <div class="bd-ctl"><label class="bd-sw"><input type="checkbox" :checked="startMinimizedEnabled" :disabled="startMinimizedLoading" :aria-label="t('bd.startMinimized')" @change="toggleStartMinimized(($event.target as HTMLInputElement).checked)" /><span></span></label></div>
        </div>
        <p v-if="startMinimizedError" class="bd-err" role="alert">{{ startMinimizedError }}</p>
        <div class="bd-srow" data-setting="autoswitch">
          <div><b>{{ t('bd.autoSwitch') }}</b><p>{{ t('bd.autoSwitchHint') }}</p></div>
          <div class="bd-ctl"><label class="bd-sw"><input type="checkbox" :checked="autoCfg.enabled" :aria-label="t('bd.autoSwitch')" @change="toggleAutoSwitch(($event.target as HTMLInputElement).checked)" /><span></span></label></div>
        </div>
      </template>

      <!-- Dispositivos: hardware conectado y pantallas por dispositivo -->
      <template v-else-if="section === 'devices'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secDevices') }}</h2>
            <p class="bd-sub">{{ t('bd.devicesIntro') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        <!-- Dispositivos: lista unificada (Stream Decks + keypads + detectados).
             Los ajustes por dispositivo viven en DeviceSettingsDialog (rueda
             de cada fila vinculada); la adopción solo vía wizard. -->
        <KeypadsPane
          ref="keypadsPane"
          :api-base="apiBase()"
          @notify="(msg) => emit('notify', msg)"
        />
      </template>

      <!-- Perfiles (cableado a datos reales) -->
      <template v-else-if="section === 'profiles'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secProfiles') }}</h2>
            <p class="bd-sub">{{ t('bd.profilesSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <div class="bd-pauto-banner" data-setting="streamdeck-import">
          <div class="bd-pauto-info">
            <div class="bd-tile"><Import :size="20" stroke-width="1.75" aria-hidden="true" /></div>
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                <b>{{ t('bd.sdImportTitle') }}</b>
              </div>
              <p class="bd-cap" style="margin-top: 2px">{{ t('bd.sdImportHint') }}</p>
              <div v-if="sdProfiles.length" class="bd-sdimport-list" data-cy="bd-sdimport-list">
                <label v-for="p in sdProfiles" :key="p.uuid" class="bd-sdimport-item">
                  <input
                    type="checkbox"
                    :checked="sdChecked.includes(p.uuid)"
                    :data-cy="`bd-sdimport-check-${p.uuid}`"
                    @change="sdToggle(p.uuid, ($event.target as HTMLInputElement).checked)"
                  />
                  <span>{{ p.name }}</span>
                </label>
              </div>
              <p v-if="sdStatus" class="bd-cap" data-cy="bd-sdimport-status" aria-live="polite">{{ sdStatus }}</p>
            </div>
          </div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap">
            <button class="bd-btn" data-cy="bd-sdimport-detect" :disabled="sdBusy" @click="sdDetect">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />{{ sdBusy ? t('bd.sdDetecting') : t('bd.sdDetect') }}
            </button>
            <button class="bd-btn" data-cy="bd-sdimport-upload" :disabled="sdBusy" @click="sdFileInput?.click()">
              <Upload :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.sdUpload') }}
            </button>
            <button
              class="bd-btn bd-pri"
              data-cy="bd-sdimport-go"
              :disabled="sdBusy || !sdChecked.length"
              @click="sdImportSelected"
            >
              <Download :size="16" stroke-width="1.75" aria-hidden="true" />{{ sdBusy ? t('bd.sdImporting') : t('bd.sdImport') }}
            </button>
            <input
              ref="sdFileInput"
              type="file"
              accept=".streamDeckProfile,.zip"
              style="display: none"
              aria-hidden="true"
              tabindex="-1"
              @change="sdUpload(($event.target as HTMLInputElement).files?.[0] ?? null); ($event.target as HTMLInputElement).value = ''"
            />
          </div>
        </div>
        <div class="bd-pauto-banner">
          <div class="bd-pauto-info">
            <div class="bd-tile"><AppWindow :size="20" stroke-width="1.75" aria-hidden="true" /></div>
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                <b>{{ t('bd.autoBannerTitle') }}</b>
                <span class="bd-pauto-badge" :class="{ on: autoCfg.enabled }"><i></i>{{ autoBadgeText }}</span>
              </div>
              <p class="bd-cap" style="margin-top: 2px">{{ t('bd.autoBannerHint') }}</p>
            </div>
          </div>
          <button class="bd-btn bd-pri" data-cy="bd-open-auto" @click="openAuto()"><SlidersHorizontal :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.configure') }}</button>
        </div>
        <div class="bd-pauto-banner">
          <div class="bd-pauto-info">
            <div class="bd-tile"><LayoutGrid :size="20" stroke-width="1.75" aria-hidden="true" /></div>
            <div>
              <b>{{ t('bd.galleryBannerTitle') }}</b>
              <p class="bd-cap" style="margin-top: 2px">{{ t('bd.galleryBannerHint') }}</p>
            </div>
          </div>
          <button class="bd-btn bd-pri" data-cy="bd-open-gallery" @click="openGallery()"><LayoutGrid :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.galleryOpen') }}</button>
        </div>
        <div v-for="p in profiles" :key="p.id" class="bd-pr">
          <div style="display: flex; align-items: center; gap: 8px; min-width: 0">
            <input
              type="text"
              class="bd-inp"
              :value="p.name"
              :aria-label="t('bd.profileName')"
              @change="emit('profile-updated', p.id, { name: ($event.target as HTMLInputElement).value })"
            />
            <span v-if="isDefaultProfile(p)" class="bd-tag-def" :title="t('bd.autoDefaultHint')">{{ t('bd.isDefaultTag') }}</span>
            <button
              class="bd-ibtn"
              :aria-label="`${t('bd.exportProfile')} ${p.name}`"
              :title="t('bd.exportProfile')"
              :disabled="!!exportingProfileId"
              :aria-busy="exportingProfileId === p.id"
              :data-cy="`bd-export-profile-${p.id}`"
              @click="exportProfile(p)"
            >
              <Download :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
          <button class="bd-chip" :title="t('bd.configure')" @click="openAuto(p.id)" data-cy="bd-profile-windows">
            <AppWindow :size="14" stroke-width="1.75" aria-hidden="true" />{{ ruleCountLabel(p.id) }}
          </button>
          <button class="bd-btn" @click="emit('profile-duplicated', p.id)">{{ t('bd.duplicate') }}</button>
          <button class="bd-btn bd-dng" :disabled="profiles.length < 2" @click="emit('profile-deleted', p.id)">{{ t('bd.delete') }}</button>
        </div>
        <div style="margin-top: 16px">
          <button class="bd-btn" @click="emit('profile-created')">
            <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.newProfileBtn') }}
          </button>
        </div>
      </template>

      <!-- Exportación de la configuración -->
      <template v-else-if="section === 'backup'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secBackup') }}</h2>
            <p class="bd-sub">{{ t('bd.backupSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <section class="bd-settings-group" aria-labelledby="bd-backup-export-title" data-cy="bd-backup-export">
          <h3 id="bd-backup-export-title" class="bd-settings-group__title">{{ t('bd.backupExportTitle') }}</h3>
          <p class="bd-settings-group__sub">{{ t('bd.backupExportSub') }}</p>
          <div class="bd-backup-warning" role="note">
            <ShieldAlert :size="18" stroke-width="1.75" aria-hidden="true" />
            <p>{{ t('bd.backupSensitiveWarning') }}</p>
          </div>
          <div class="bd-srow" data-setting="backup-export">
            <div>
              <b>{{ t('bd.backupFullLabel') }}</b>
              <p>{{ t('bd.backupFullHint') }}</p>
            </div>
            <div class="bd-ctl">
              <button
                class="bd-btn bd-pri"
                data-cy="bd-export-full-backup"
                :disabled="exportingBackup"
                :aria-busy="exportingBackup"
                @click="exportFullBackup"
              >
                <Download :size="16" stroke-width="1.75" aria-hidden="true" />
                {{ exportingBackup ? t('bd.backupExporting') : t('bd.exportBackup') }}
              </button>
            </div>
          </div>
        </section>
        <section class="bd-settings-group" aria-labelledby="bd-backup-sdimport-title" data-cy="bd-backup-sdimport">
          <h3 id="bd-backup-sdimport-title" class="bd-settings-group__title">{{ t('bd.sdImportTitle') }}</h3>
          <div class="bd-srow" data-setting="backup-streamdeck">
            <div>
              <b>{{ t('bd.sdImportTitle') }}</b>
              <p>{{ t('bd.sdFromBackup') }}</p>
            </div>
            <div class="bd-ctl">
              <button class="bd-btn" data-cy="bd-backup-goto-sdimport" @click="section = 'profiles'">
                <Import :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.sdGoToImport') }}
              </button>
            </div>
          </div>
        </section>
        <BackupHistory
          :api-base="apiBase()"
          @notify="(msg) => emit('notify', msg)"
          @restored="() => emit('backup-restored')"
        />
      </template>

      <!-- Apariencia (funcional) -->
      <template v-else-if="section === 'appearance'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secAppearance') }}</h2>
            <p class="bd-sub">{{ t('bd.appearanceSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <div class="bd-srow" data-setting="language">
          <div><b>{{ t('bd.language') }}</b><p>{{ t('bd.interfaceLang') }}</p></div>
          <div class="bd-ctl">
            <select class="bd-inp" :aria-label="t('bd.language')" :value="currentLocale" data-cy="bd-language-select" @change="emit('language-changed', ($event.target as HTMLSelectElement).value)">
              <option value="es">{{ t('toolbar.spanish') }}</option>
              <option value="en">{{ t('toolbar.english') }}</option>
            </select>
          </div>
        </div>
        <div class="bd-srow bd-col" data-setting="palette">
          <div><b>{{ t('bd.palette') }}</b><p>{{ t('bd.paletteHint') }}</p></div>
          <div class="bd-pals">
            <button
              v-for="pal in palettes"
              :key="pal.id"
              class="bd-pal"
              :aria-pressed="bdPalette === pal.id"
              @click="bdSetPalette(pal.id)"
            >
              <span class="bd-sw4"><i v-for="(c, i) in pal.colors" :key="i" :style="{ background: c }"></i></span>
              {{ pal.label }}
            </button>
          </div>
        </div>
        <AppearanceCustomEditor v-if="bdPalette === 'custom'" />
        <div class="bd-srow" data-setting="colormode">
          <div><b>{{ t('bd.colorMode') }}</b><p>{{ t('bd.colorModeHint') }}</p></div>
          <div class="bd-ctl">
            <select class="bd-inp" :aria-label="t('bd.colorMode')" :value="bdColorMode" data-cy="bd-color-mode" @change="bdSetColorMode(($event.target as HTMLSelectElement).value as any)">
              <option value="auto">{{ t('bd.colorModeAuto') }}</option>
              <option value="dark">{{ t('bd.colorModeDark') }}</option>
              <option value="light">{{ t('bd.colorModeLight') }}</option>
              <option value="hours">{{ t('bd.colorModeHours') }}</option>
              <option value="system">{{ t('bd.colorModeSystem') }}</option>
            </select>
          </div>
        </div>
        <div v-if="bdColorMode === 'hours'" class="bd-srow" data-setting="colorhours">
          <div><b>{{ t('bd.colorHours') }}</b><p>{{ t('bd.colorHoursHint') }}</p></div>
          <div class="bd-ctl">
            <label class="bd-obsettings-time">{{ t('bd.colorFrom') }}
              <input type="time" class="bd-inp" :value="bdColorFrom" data-cy="bd-color-from" @change="bdSetColorHours(($event.target as HTMLInputElement).value, bdColorTo)" />
            </label>
            <label class="bd-obsettings-time">{{ t('bd.colorTo') }}
              <input type="time" class="bd-inp" :value="bdColorTo" data-cy="bd-color-to" @change="bdSetColorHours(bdColorFrom, ($event.target as HTMLInputElement).value)" />
            </label>
          </div>
        </div>
        <div class="bd-srow" data-setting="uibrightness">
          <div><b>{{ t('bd.uiBrightness') }}</b><p>{{ t('bd.uiBrightnessHint') }}</p></div>
          <div class="bd-ctl">
            <div class="bd-rg">
              <input type="range" class="bd-inp" min="0" max="100" step="1" :value="bdBrightness" :aria-label="t('bd.uiBrightness')" data-cy="bd-ui-brightness" @input="bdSetBrightness(+($event.target as HTMLInputElement).value)" />
              <output>{{ bdBrightness }}%</output>
            </div>
          </div>
        </div>
        <div class="bd-srow" data-setting="keysize">
          <div><b>{{ t('bd.keySize') }}</b><p>{{ t('bd.keySizeHint') }}</p></div>
          <div class="bd-ctl">
            <div class="bd-rg">
              <input type="range" class="bd-inp" min="56" max="96" step="4" :value="bdKeySize" :aria-label="t('bd.keySize')" @input="bdSetKeySize(+($event.target as HTMLInputElement).value)" />
              <output>{{ bdKeySize }} px</output>
            </div>
          </div>
        </div>
        <div class="bd-srow" data-setting="rounding">
          <div><b>{{ t('bd.rounding') }}</b><p>{{ t('bd.roundingHint') }}</p></div>
          <div class="bd-ctl">
            <div class="bd-rg">
              <input type="range" class="bd-inp" min="8" max="28" step="4" :value="bdRadius" :aria-label="t('bd.rounding')" @input="bdSetRadius(+($event.target as HTMLInputElement).value)" />
              <output>{{ bdRadius }} px</output>
            </div>
          </div>
        </div>
        <div class="bd-srow" data-setting="labels">
          <div><b>{{ t('bd.keyLabels') }}</b><p>{{ t('bd.keyLabelsHint') }}</p></div>
          <div class="bd-ctl">
            <div class="bd-seg">
              <button :aria-pressed="bdLabelMode === 'a'" @click="bdSetLabelMode('a')">{{ t('bd.labelsAlways') }}</button>
              <button :aria-pressed="bdLabelMode === 'h'" @click="bdSetLabelMode('h')">{{ t('bd.labelsHover') }}</button>
              <button :aria-pressed="bdLabelMode === 'n'" @click="bdSetLabelMode('n')">{{ t('bd.labelsNever') }}</button>
            </div>
          </div>
        </div>
        <div class="bd-srow" data-setting="animations">
          <div><b>{{ t('bd.animations') }}</b><p>{{ t('bd.animationsHint') }}</p></div>
          <div class="bd-ctl"><label class="bd-sw"><input type="checkbox" :checked="bdAnimations" :aria-label="t('bd.animations')" @change="bdSetAnimations(($event.target as HTMLInputElement).checked)" /><span></span></label></div>
        </div>
        <div class="bd-srow bd-col" data-setting="navbar">
          <div><b>{{ t('bd.navBarTitle') }}</b><p>{{ t('bd.navBarHint') }}</p></div>
          <NavPrefsField :value="bdNavPrefs" @change="bdSetNavPrefs" />
        </div>
      </template>

      <!-- Variables (globales: condiciones y textos {{}}) -->
      <template v-else-if="section === 'vars'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secVars') }}</h2>
            <p class="bd-sub">{{ t('bd.varsSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <div>
          <div v-for="(v, i) in varRows" :key="v.n" class="bd-vr">
            <div>
              <input
                type="text"
                class="bd-inp bd-mi"
                :value="v.n"
                :aria-label="t('bd.varName')"
                spellcheck="false"
                @change="renameVar(i, ($event.target as HTMLInputElement).value)"
              />
              <span v-if="varErr[i]" class="bd-err">{{ varErr[i] }}</span>
            </div>
            <select class="bd-inp" :value="v.t" :aria-label="t('bd.varType')" @change="changeVarType(i, ($event.target as HTMLSelectElement).value)">
              <option value="num">{{ t('bd.varNum') }}</option>
              <option value="txt">{{ t('bd.varTxt') }}</option>
              <option value="bool">{{ t('bd.varBool') }}</option>
            </select>
            <div>
              <label v-if="v.t === 'bool'" class="bd-sw">
                <input type="checkbox" :checked="!!v.v" :aria-label="`${t('bd.varValue')}: ${v.n}`" @change="changeVarValue(i, ($event.target as HTMLInputElement).checked)" />
                <span></span>
              </label>
              <input
                v-else
                :type="v.t === 'num' ? 'number' : 'text'"
                class="bd-inp"
                :value="v.v as any"
                :aria-label="`${t('bd.varValue')}: ${v.n}`"
                @change="changeVarValue(i, ($event.target as HTMLInputElement).value)"
              />
            </div>
            <button class="bd-ibtn" :aria-label="t('bd.delete')" :title="t('bd.delete')" @click="delVar(i)">
              <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div style="margin-top: 16px">
          <button class="bd-btn" @click="addVarRow">
            <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.newVar') }}
          </button>
        </div>
        <details class="bd-hp">
          <summary>{{ t('bd.helpTitle') }}</summary>
          <p>{{ t('bd.helpOps') }}</p>
          <p>{{ t('bd.helpFns') }}</p>
          <p>{{ t('bd.helpBuiltins') }}</p>
        </details>
      </template>

      <!-- Plugins -->
      <template v-else-if="section === 'plugins'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secPlugins') }}</h2>
            <p class="bd-sub">{{ t('bd.pluginsSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <PluginsPane
          ref="pluginsPane"
          :plugins="props.plugins"
          :detailed="props.detailed"
          :busy-id="props.busyId"
          :uploading="props.uploading"
          :install-progress="props.installProgress"
          :api-base="apiBase()"
          :updates="props.pluginUpdates"
          :updates-loading="props.pluginUpdatesLoading"
          :updates-checked-at="props.pluginUpdatesCheckedAt"
          @toggle-plugin="(id, on) => emit('toggle-plugin', id, on)"
          @remove-plugin="(id, name) => emit('remove-plugin', id, name)"
          @install-file="(f) => emit('install-file', f)"
          @install-url="(url) => emit('install-url', url)"
          @update-plugin="(id) => emit('update-plugin', id)"
          @rollback-plugin="(id) => emit('rollback-plugin', id)"
          @reload-plugin="(id) => emit('reload-plugin', id)"
          @check-plugin-updates="emit('check-plugin-updates')"
          @open-settings="(id) => emit('open-plugin-settings', id)"
          @dismiss-install-progress="emit('dismiss-install-progress')"
          @notify="(msg) => emit('notify', msg)"
          @open-mcp-settings="section = 'mcp'"
        />
      </template>

      <!-- MCP -->
      <template v-else-if="section === 'mcp'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secMcp') }}</h2>
            <p class="bd-sub">{{ t('bd.mcpSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <McpPane
          :mcp-url="props.mcpUrl"
          :mcp-tokens="props.mcpTokens"
          :mcp-secret="props.mcpSecret"
          :mcp-scopes="props.mcpScopes"
          @create-mcp-token="(name, scopes) => emit('create-mcp-token', name, scopes)"
          @update-mcp-token="(id, patch) => emit('update-mcp-token', id, patch)"
          @revoke-mcp-token="(id) => emit('revoke-mcp-token', id)"
          @notify="(msg) => emit('notify', msg)"
        />
      </template>

      <!-- Webhooks (solo LAN) -->
      <template v-else-if="section === 'webhooks'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secWebhooks') }}</h2>
            <p class="bd-sub">{{ t('bd.webhooksSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <WebhooksPane
          :api-base="apiBase()"
          :plugins="props.plugins"
          :detailed="props.detailed"
          @notify="(msg) => emit('notify', msg)"
        />
      </template>

      <!-- Acceso remoto E2E (el título vive en RemotePane: barra de herramientas) -->
      <template v-else-if="section === 'remote'">
        <div class="bd-sec-head bd-sec-head--tool" :class="{ 'is-open': searchOpen || !!query }">
          <span class="bd-sp"></span>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <RemotePane />
      </template>

      <!-- Atajos (capturables, con listener global in-app) -->
      <template v-else-if="section === 'shortcuts'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secShortcuts') }}</h2>
            <p class="bd-sub">{{ t('bd.shortcutsSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <p class="bd-hint">{{ t('bd.shortcutGlobalHint') }}</p>
        <div v-if="shortcutConflicts.length" class="bd-backup-warning" role="alert" data-cy="bd-shortcut-conflicts">
          <b>{{ t('bd.shortcutConflict') }}:</b>
          {{ shortcutConflicts.map((g) => g.map((id) => shortcutLabel(id)).join(' + ')).join(' · ') }}
        </div>
        <div v-for="id in shortcutIds" :key="id" class="bd-srow" :data-setting="`shortcut-${id}`">
          <div>
            <b>{{ shortcutLabel(id) }}</b>
            <p v-if="shortcutHasConflict(id)" class="bd-err">{{ t('bd.shortcutConflict') }}</p>
          </div>
          <div class="bd-ctl">
            <button
              class="bd-btn"
              :data-cy="`bd-shortcut-recapture-${id}`"
              :aria-label="`${shortcutLabel(id)}: ${shortcutsMap[id].combo}`"
              @click="startCapture(id)"
            >
              <template v-if="capturingId === id">{{ t('bd.shortcutPressKeys') }}…</template>
              <template v-else><kbd v-for="(part, i) in shortcutsMap[id].combo.split('+')" :key="i" class="bd-kbd">{{ part }}</kbd></template>
            </button>
            <label class="bd-sw">
              <input
                type="checkbox"
                :checked="shortcutsMap[id].enabled"
                :data-cy="`bd-shortcut-toggle-${id}`"
                :aria-label="shortcutLabel(id)"
                @change="setShortcutEnabled(id, ($event.target as HTMLInputElement).checked)"
              /><span></span>
            </label>
          </div>
        </div>
        <div class="bd-srow" data-setting="shortcuts-reset">
          <div><b>{{ t('bd.shortcutReset') }}</b><p>{{ t('bd.shortcutHint') }}</p></div>
          <div class="bd-ctl"><button class="bd-btn" data-cy="bd-shortcuts-reset" @click="resetShortcuts">{{ t('bd.shortcutReset') }}</button></div>
        </div>
      </template>

      <!-- Avanzado -->
      <template v-else-if="section === 'advanced'">
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secAdvanced') }}</h2>
            <p class="bd-sub">{{ t('bd.advancedSub') }}</p>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <FactoryResetSection
          :api-base="apiBase()"
          @notify="(msg) => emit('notify', msg)"
          @reset-done="handleFactoryResetDone"
        />
      </template>

      <!-- Registros: estado de servicios + logs del daemon (el título vive en DiagnosticsPane: barra de herramientas) -->
      <template v-else-if="section === 'logs'">
        <div class="bd-sec-head bd-sec-head--tool" :class="{ 'is-open': searchOpen || !!query }">
          <span class="bd-sp"></span>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <DiagnosticsPane
          :api-base="apiBase()"
          :ws-url="props.wsUrl"
          :ws-connected="props.wsConnected"
          @notify="(msg) => emit('notify', msg)"
        />
      </template>

      <!-- Acerca de -->
      <template v-else>
        <div class="bd-sec-head" :class="{ 'is-open': searchOpen || !!query }">
          <div class="bd-sec-head__txt">
            <h2>{{ t('bd.secAbout') }}</h2>
          </div>
          <button
            v-if="!searchOpen && !query"
            class="bd-ibtn bd-sec-search-btn"
            :aria-label="t('bd.settingsSearch')"
            :title="t('bd.settingsSearch')"
            data-cy="bd-settings-search-btn"
            @click="openSearch"
          >
            <Search :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
          <div class="bd-sec-searchrow">
            <div class="bd-sec-searchrow__in">
              <Search :size="16" stroke-width="1.75" aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                class="bd-inp"
                :placeholder="t('bd.settingsSearch')"
                :aria-label="t('bd.settingsSearch')"
                data-cy="bd-settings-search"
                @keydown.escape="onSearchEscape"
              />
              <button class="bd-ibtn" :aria-label="t('bd.settingsClear')" :title="t('bd.settingsClear')" @click="clearOrCollapse">
                <X :size="14" stroke-width="1.75" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <div class="bd-srow">
          <div><b>{{ t('bd.aboutTitle') }}</b><p>{{ t('bd.aboutText') }}</p></div>
          <div class="bd-ctl"><span class="bd-mono" data-cy="bd-version">{{ versionLine }}</span></div>
        </div>
        <!-- Diagnóstico anti "1.33 instalada muestra 1.30": en uso (lo que
          responde el daemon en :3001) vs instalada (active.json del launcher)
          vs pendiente de aplicar. Si en uso ≠ instalada hay un zombie o un
          exe sin reemplazar: se ve a simple vista. -->
        <div class="bd-srow" data-setting="about-versions">
          <div><b>{{ t('bd.aboutVersionsTitle') }}</b><p>{{ t('bd.aboutVersionsHint') }}</p></div>
          <div class="bd-ctl">
            <dl class="bd-verstack">
              <div><dt>{{ t('bd.sysUpdateInUse') }}</dt><dd class="bd-mono" data-cy="bd-version-running">{{ runningTag }}</dd></div>
              <div><dt>{{ t('bd.sysUpdateActive') }}</dt><dd class="bd-mono" data-cy="bd-version-active">{{ activeTag }}</dd></div>
              <div><dt>{{ t('bd.sysUpdatePending') }}</dt><dd class="bd-mono" data-cy="bd-version-pending">{{ pendingTag }}</dd></div>
            </dl>
            <p v-if="versionMismatch" class="bd-err" role="alert" data-cy="bd-version-mismatch">{{ t('bd.versionMismatch', { running: runningTag, active: activeTag }) }}</p>
            <p v-else-if="updateUnmanaged" class="bd-hint" data-cy="bd-version-unmanaged">{{ t('bd.sysUpdateUnmanaged') }}</p>
            <p v-if="staleError" class="bd-err" role="alert" data-cy="bd-version-stale-error">{{ staleError }}</p>
          </div>
        </div>
        <div class="bd-srow">
          <div><b>{{ t('bd.aboutGuideTitle') }}</b><p>{{ t('bd.aboutGuideHint') }}</p></div>
          <div class="bd-ctl"><button class="bd-btn" data-cy="bd-open-welcome" @click="emit('open-welcome')"><Sparkles :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.aboutGuideBtn') }}</button></div>
        </div>
        <div class="bd-srow" data-setting="system-update">
          <div><b>{{ t('bd.sysUpdateTitle') }}</b><p>{{ t('bd.sysUpdateHint') }}</p></div>
          <div class="bd-ctl"><button class="bd-btn bd-pri" data-cy="bd-open-sysupdate" @click="openSystemUpdate"><RefreshCw :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.sysUpdateBtn') }}</button></div>
        </div>
        <div class="bd-srow">
          <div><b>{{ t('bd.secAbout') }}</b><p>{{ t('bd.aboutReview') }}</p></div>
        </div>
      </template>
    </div>

    <div class="bd-dfoot">
      <span>{{ t('bd.instantSave') }}</span>
      <button class="bd-btn bd-pri" @click="close">{{ t('bd.done') }}</button>
    </div>
  </dialog>
  <AutoProfileDialog
    ref="autoDialog"
    :profiles="profiles"
    @config-changed="loadAutoCfg().catch(() => {})"
    @activate-profile="(id) => emit('activate-profile', id)"
    @notify="(msg) => emit('notify', msg)"
  />
  <SystemUpdateDialog
    ref="sysUpdateDialog"
    :api-base="apiBase()"
    @notify="(msg) => emit('notify', msg)"
    @status-changed="emit('update-status-changed')"
  />
  <GalleryDialog
    ref="galleryDialog"
    :api-base="apiBase()"
    @notify="(msg) => emit('notify', msg)"
    @installed="() => emit('gallery-installed')"
  />
</template>

<script setup lang="ts">
import { ref, computed, nextTick, watch, onMounted, onUnmounted, defineAsyncComponent } from 'vue'
import {
  SlidersHorizontal, Users, Paintbrush, Puzzle, Network, Command, Wrench, Info, Plus, AppWindow, Variable, Trash2, Smartphone, MonitorSmartphone, Database, Download, Upload, Import, ShieldAlert, Sparkles, ScrollText, Search, X, Webhook, RefreshCw, LayoutGrid
} from 'lucide-vue-next'
import PluginsPane, { type PluginsTab } from './PluginsPane.vue'
import FactoryResetSection from './FactoryResetSection.vue'
import BackupHistory from './BackupHistory.vue'
// Paneles secundarios: chunks diferidos. PluginsPane queda estático porque
// show('plugins') necesita setTab de forma síncrona tras nextTick.
const McpPane = defineAsyncComponent(() => import('./McpPane.vue'))
const WebhooksPane = defineAsyncComponent(() => import('./WebhooksPane.vue'))
const RemotePane = defineAsyncComponent(() => import('./RemotePane.vue'))
const DiagnosticsPane = defineAsyncComponent(() => import('./DiagnosticsPane.vue'))
const AutoProfileDialog = defineAsyncComponent(() => import('./AutoProfileDialog.vue'))
const SystemUpdateDialog = defineAsyncComponent(() => import('./SystemUpdateDialog.vue'))
const KeypadsPane = defineAsyncComponent(() => import('./KeypadsPane.vue'))
const GalleryDialog = defineAsyncComponent(() => import('./GalleryDialog.vue'))
import { useI18nStore } from '../../composables/useI18n'
import AppearanceCustomEditor from './AppearanceCustomEditor.vue'
import NavPrefsField from './NavPrefsField.vue'
import {
  bdPalette, bdColorMode, bdColorFrom, bdColorTo, bdCustomPalette, bdLabelMode, bdKeySize, bdRadius, bdBrightness, bdAnimations,
  bdNavPrefs, bdSetNavPrefs,
  bdSetPalette, bdSetColorMode, bdSetColorHours, bdSetLabelMode, bdSetKeySize, bdSetRadius, bdSetBrightness, bdSetAnimations,
  bdShowLeft, bdShowRight, bdSetPanels
} from '../../composables/useBunDeckUi'
import { useAutoProfile } from '../../composables/useAutoProfile'
import { loadAutostart, saveAutostart } from '../../composables/useAutostart'
import { loadStartMinimized, saveStartMinimized } from '../../composables/useStartMinimized'
import { getTunnelToken, tunnelApiBase, tunnelConfigUrl } from '../../composables/useTunnel'
import {
  fetchDetectedProfiles, importDetectedProfiles, importStreamDeckFile, summarizeImportPlan,
  type DetectedSDProfile,
} from '../../composables/useStreamDeckImport'
import { vars, addVar, coerceVal, persistVars, setVarValue, pushVarToDaemon } from '../../composables/useVars'
import { IDRE, RES } from '../../composables/useExpressions'
import {
  SHORTCUT_IDS, DEFAULT_SHORTCUTS, SHORTCUTS_CONFIG_KEY,
  loadShortcutsState, saveShortcutsState, parseDaemonShortcutsConfig, serializeDaemonShortcutsConfig,
  findShortcutConflicts, comboFromEvent, stepProfile,
  installGlobalShortcuts,
  type ShortcutId, type ShortcutMap, type KeyEventLike,
} from '../../composables/useShortcuts'
import type { ProfileData } from '../../types/streamdeck'

const { t } = useI18nStore()

type Section = 'general' | 'devices' | 'profiles' | 'backup' | 'appearance' | 'vars' | 'plugins' | 'mcp' | 'webhooks' | 'remote' | 'shortcuts' | 'advanced' | 'logs' | 'about'

interface Props {
  currentLocale: string
  showUpdates: boolean
  profiles: ProfileData[]
  /** Perfil activo (para perfil siguiente/anterior por atajo). */
  activeProfileId?: string | null
  plugins?: any[]
  detailed?: any[]
  busyId?: string | null
  uploading?: boolean
  mcpUrl?: string
  mcpTokens?: any[]
  mcpSecret?: string | null
  mcpScopes?: Array<{ id: string; group: string }>
  installProgress?: { key: string; stage: string; message: string } | null
  wsConnected?: boolean
  wsUrl?: string
  pluginUpdates?: any[]
  pluginUpdatesLoading?: boolean
  pluginUpdatesCheckedAt?: number | null
}

interface Emits {
  (e: 'language-changed', locale: string): void
  (e: 'streamdeck-connected'): void
  (e: 'streamdeck-disconnected'): void
  (e: 'check-updates'): void
  (e: 'profile-updated', profileId: string, updates: any): void
  (e: 'profile-deleted', profileId: string): void
  (e: 'profile-created'): void
  (e: 'profile-duplicated', profileId: string): void
  (e: 'activate-profile', profileId: string): void
  (e: 'streamdeck-imported'): void
  (e: 'backup-restored'): void
  (e: 'gallery-installed'): void
  (e: 'notify', message: string, undo?: () => void): void
  (e: 'toggle-plugin', pluginId: string, on: boolean): void
  (e: 'remove-plugin', pluginId: string, name: string): void
  (e: 'install-file', file: File): void
  (e: 'install-url', url: string): void
  (e: 'update-plugin', pluginId: string): void
  (e: 'rollback-plugin', pluginId: string): void
  (e: 'reload-plugin', pluginId: string): void
  (e: 'check-plugin-updates'): void
  (e: 'create-mcp-token', name: string, scopes: string[]): void
  (e: 'update-mcp-token', id: string, patch: { scopes: string[] }): void
  (e: 'revoke-mcp-token', id: string): void
  (e: 'dismiss-install-progress'): void
  (e: 'open-welcome'): void
  (e: 'update-status-changed'): void
  /** Reenvío: ajustes de un plugin (el shell abre el diálogo enfocado). */
  (e: 'open-plugin-settings', pluginId: string): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const dialog = ref<HTMLDialogElement | null>(null)
const bodyEl = ref<HTMLElement | null>(null)
const section = ref<Section>('general')
const pluginsPane = ref<InstanceType<typeof PluginsPane> | null>(null)
const keypadsPane = ref<{ refresh: () => void; openById: (id?: string | null, usage?: number | null) => void } | null>(null)

const navItems = computed(() => [
  { id: 'general' as const, label: t('bd.secGeneral'), icon: SlidersHorizontal },
  { id: 'devices' as const, label: t('bd.secDevices'), icon: MonitorSmartphone },
  { id: 'profiles' as const, label: t('bd.secProfiles'), icon: Users },
  { id: 'backup' as const, label: t('bd.secBackup'), icon: Database },
  { id: 'appearance' as const, label: t('bd.secAppearance'), icon: Paintbrush },
  { id: 'vars' as const, label: t('bd.secVars'), icon: Variable },
  { id: 'plugins' as const, label: t('bd.secPlugins'), icon: Puzzle },
  { id: 'mcp' as const, label: t('bd.secMcp'), icon: Network },
  { id: 'webhooks' as const, label: t('bd.secWebhooks'), icon: Webhook },
  { id: 'remote' as const, label: t('bd.secRemote'), icon: Smartphone },
  { id: 'shortcuts' as const, label: t('bd.secShortcuts'), icon: Command },
  { id: 'advanced' as const, label: t('bd.secAdvanced'), icon: Wrench },
  { id: 'logs' as const, label: t('bd.secLogs'), icon: ScrollText },
  { id: 'about' as const, label: t('bd.secAbout'), icon: Info }
])

// Buscador: la lupa vive a la derecha de cada cabecera sticky de sección.
// Al pulsarla, la parte superior se expande con animación mostrando la fila
// del input; autofocus al expandir. Escape lo repliega y limpia; X limpia
// primero y, si ya está vacío, repliega.
const query = ref('')
const searchOpen = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)
const openSearch = () => {
  searchOpen.value = true
  nextTick(() => searchInput.value?.focus())
}
const closeSearch = () => {
  query.value = ''
  searchOpen.value = false
}
const onSearchEscape = (e: KeyboardEvent) => {
  // Primer Esc: solo repliega la búsqueda (sin cerrar el diálogo). Si ya
  // está replegada y vacía, burbujea al <dialog> y Esc cierra (cancel nativo).
  if (query.value || searchOpen.value) {
    e.stopPropagation()
    closeSearch()
  }
}
const clearOrCollapse = () => {
  if (query.value) query.value = ''
  else searchOpen.value = false
}
const norm = (s: string) =>
  (s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
const filteredNav = computed(() => {
  const q = norm(query.value.trim())
  if (!q) return navItems.value
  return navItems.value.filter((i) => norm(i.label).includes(q))
})
interface SearchEntry { section: Section; id: string; title: string; hint: string; sectionLabel: string }
const searchIndex = computed<SearchEntry[]>(() => {
  const L = (sec: Section, id: string, title: string, hint = ''): SearchEntry => ({
    section: sec,
    id,
    title,
    hint,
    sectionLabel: navItems.value.find((n) => n.id === sec)?.label ?? sec,
  })
  const entries: SearchEntry[] = [
    // Secciones (para que "apariencia", "copias", "atajos"… lleven a su página)
    ...navItems.value.map((n) => L(n.id, `sec-${n.id}`, n.label)),
    // General
    L('general', 'autostart', t('bd.startWithSystem'), t('bd.startWithSystemHint')),
    L('general', 'start-minimized', t('bd.startMinimized'), t('bd.startMinimizedHint')),
    L('general', 'autoswitch', t('bd.autoSwitch'), t('bd.autoSwitchHint')),
    // Dispositivos: la sección es la lista unificada (KeypadsPane); los
    // ajustes finos (brillo, dim, idle, háptica…) viven en el diálogo por
    // dispositivo (rueda de cada fila). Se conservan las entradas para no
    // romper el buscador: al navegar, caen al inicio de la sección.
    L('devices', 'device', t('bd.streamdeckDevice'), t('bd.streamdeckDeviceHint')),
    L('devices', 'hwbrightness', t('bd.hwBrightness'), t('bd.hwBrightnessHint')),
    L('devices', 'dim', t('bd.dimAfterMin'), t('bd.dimAfterMinHint')),
    L('devices', 'idle', t('bd.idleAction'), t('bd.idleActionHint')),
    L('devices', 'idlemin', t('bd.idleMinutes'), t('bd.idleMinutesHint')),
    L('devices', 'longpress', t('bd.longPressTime'), t('bd.longPressTimeHint')),
    L('devices', 'haptic', t('bd.haptic'), t('bd.hapticHint')),
    L('devices', 'sound', t('bd.clickSound'), t('bd.clickSoundHint')),
    L('devices', 'keypads', t('keypad.title'), t('keypad.intro')),
    L('devices', 'keypad-wizard', t('keypad.wizardTitle'), t('keypad.wizardSub', { name: '' })),
    L('devices', 'keypad-capture', t('keypad.captureMode'), t('keypad.captureHint')),
    // Copias
    L('backup', 'backup-export', t('bd.backupExportTitle'), t('bd.backupExportSub')),
    L('backup', 'backup-streamdeck', t('bd.sdImportTitle'), t('bd.sdFromBackup')),
    // Perfiles
    L('profiles', 'streamdeck-import', t('bd.sdImportTitle'), t('bd.sdImportHint')),
    // Apariencia (incluye el idioma movido desde General)
    L('appearance', 'language', t('bd.language'), t('bd.interfaceLang')),
    L('appearance', 'palette', t('bd.palette'), t('bd.paletteHint')),
    L('appearance', 'colormode', t('bd.colorMode'), t('bd.colorModeHint')),
    L('appearance', 'custompalette', t('bd.customPaletteTitle'), t('bd.customPaletteHint')),
    L('appearance', 'uibrightness', t('bd.uiBrightness'), t('bd.uiBrightnessHint')),
    L('appearance', 'keysize', t('bd.keySize'), t('bd.keySizeHint')),
    L('appearance', 'rounding', t('bd.rounding'), t('bd.roundingHint')),
    L('appearance', 'labels', t('bd.keyLabels'), t('bd.keyLabelsHint')),
    L('appearance', 'animations', t('bd.animations'), t('bd.animationsHint')),
    L('appearance', 'navbar', t('bd.navBarTitle'), t('bd.navBarHint')),
    // Atajos
    L('shortcuts', 'shortcut-toggle-panels', t('bd.showHideWindow'), t('bd.shortcutGlobalHint')),
    L('shortcuts', 'shortcut-next-profile', t('bd.nextProfile')),
    L('shortcuts', 'shortcut-prev-profile', t('bd.prevProfile')),
    L('shortcuts', 'shortcut-mute-all', t('bd.muteAll')),
    L('shortcuts', 'shortcut-toggle-kiosk', t('bd.toggleKiosk')),
    // Webhooks
    L('webhooks', 'webhook-new', t('bd.webhookNew'), t('bd.webhooksSub')),
    L('webhooks', 'webhook-list', t('bd.secWebhooks'), t('bd.webhooksLocalOnly')),
    // Avanzado
    L('advanced', 'reset', t('bd.resetSettings'), t('bd.resetSettingsHint')),
  ]
  // Sin duplicados sección+id (las entradas de sección usan `sec-*`)
  const seen = new Set<string>()
  return entries.filter((e) => {
    const k = `${e.section}:${e.id}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
})
const isSearching = computed(() => query.value.trim().length > 0)
// Cada cabecera monta su propio input: al pasar de sección a resultados (o
// al revés) el foco se pierde; si la búsqueda sigue abierta, se recupera.
watch(isSearching, () => {
  if (searchOpen.value) nextTick(() => searchInput.value?.focus())
})
const searchResults = computed(() => {
  const q = norm(query.value.trim())
  if (!q) return []
  return searchIndex.value
    .filter((e) => norm(`${e.title} ${e.hint} ${e.sectionLabel}`).includes(q))
    .slice(0, 30)
})
const selectSection = (id: Section) => {
  section.value = id
  closeSearch()
  nextTick(() => bodyEl.value?.scrollTo(0, 0))
}
const goToResult = (r: SearchEntry) => {
  section.value = r.section
  const target = r.id.startsWith('sec-') ? null : r.id
  closeSearch()
  nextTick(() => {
    bodyEl.value?.scrollTo(0, 0)
    if (!target || !bodyEl.value) return
    requestAnimationFrame(() => {
      const el = bodyEl.value?.querySelector(`[data-setting="${target}"]`)
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  })
}

const palettes = computed(() => [
  { id: 'auto' as const, label: t('bd.palAuto'), colors: ['#121315', '#f3f3f1', '#e0a84a', '#2d5be3'] },
  { id: 'grafito' as const, label: t('bd.palGrafito'), colors: ['#121315', '#1a1c1f', '#2d3036', '#e0a84a'] },
  { id: 'papel' as const, label: t('bd.palPapel'), colors: ['#f3f3f1', '#fbfbfa', '#2b2d31', '#2d5be3'] },
  { id: 'medianoche' as const, label: t('bd.palMedianoche'), colors: ['#0d131f', '#141c2c', '#1e2943', '#5ea2ff'] },
  { id: 'bosque' as const, label: t('bd.palBosque'), colors: ['#0f140f', '#161d16', '#212b20', '#a3d16b'] },
  { id: 'arena' as const, label: t('bd.palArena'), colors: ['#f0ebe2', '#f8f5ee', '#3a362e', '#5b7b38'] },
  {
    id: 'custom' as const,
    label: t('bd.palCustom'),
    colors: bdCustomPalette.value
      ? [bdCustomPalette.value.bg, bdCustomPalette.value.tile, bdCustomPalette.value.text, bdCustomPalette.value.accent]
      : ['#121315', '#1a1c1f', '#e8e9eb', '#e0a84a'],
  },
])

// (Sin estado mock: todos los ajustes de este diálogo son reales —
//  daemon, localStorage con clave propia o composables dedicados.)

// ---- Atajos de teclado (Fase 1 in-app + registro para el launcher) ----
// El estado vive aquí (el diálogo siempre está montado): combos + toggles,
// listener keydown global, recaptura por botón y sincronización con el
// daemon (`settings` → `shortcuts.config`, que el launcher Rust sondea).
const shortcutIds = SHORTCUT_IDS
const shortcutsMap = ref<ShortcutMap>(loadShortcutsState())
const capturingId = ref<ShortcutId | null>(null)
const seenShortcutExecutions = new Set<string>()
const shortcutConflicts = computed(() => findShortcutConflicts(shortcutsMap.value))
const shortcutHasConflict = (id: ShortcutId) => shortcutConflicts.value.some((g) => g.includes(id))
const shortcutLabel = (id: ShortcutId): string =>
  id === 'toggle-panels' ? t('bd.showHideWindow')
  : id === 'next-profile' ? t('bd.nextProfile')
  : id === 'prev-profile' ? t('bd.prevProfile')
  : id === 'mute-all' ? t('bd.muteAll')
  : t('bd.toggleKiosk')

let shortcutSyncTimer: ReturnType<typeof setTimeout> | null = null
const syncShortcutsToDaemon = () => {
  if (shortcutSyncTimer) return
  shortcutSyncTimer = setTimeout(() => {
    shortcutSyncTimer = null
    try {
      void fetch(`${apiBase()}/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: SHORTCUTS_CONFIG_KEY, value: serializeDaemonShortcutsConfig(shortcutsMap.value) }),
      }).catch(() => {})
    } catch { /* sin daemon: el estado local sigue mandando */ }
  }, 400)
}
const persistShortcuts = () => {
  saveShortcutsState(shortcutsMap.value)
  syncShortcutsToDaemon()
}
const loadShortcutsFromDaemon = async () => {
  try {
    const res = await fetch(`${apiBase()}/settings?key=${encodeURIComponent(SHORTCUTS_CONFIG_KEY)}`)
    if (!res.ok) return
    const parsed = parseDaemonShortcutsConfig((await res.json())?.value)
    if (parsed) {
      shortcutsMap.value = parsed
      saveShortcutsState(parsed)
    }
  } catch { /* sin daemon */ }
}
const setShortcutEnabled = (id: ShortcutId, on: boolean) => {
  shortcutsMap.value[id].enabled = on
  persistShortcuts()
}
const resetShortcuts = () => {
  shortcutsMap.value = JSON.parse(JSON.stringify(DEFAULT_SHORTCUTS))
  capturingId.value = null
  persistShortcuts()
  emit('notify', t('bd.settingsReset'))
}
const startCapture = (id: ShortcutId) => {
  capturingId.value = id
}
const onCaptureKeydown = (ev: KeyboardEvent) => {
  const id = capturingId.value
  if (!id) return
  ev.preventDefault()
  ev.stopPropagation()
  if (ev.key === 'Escape') {
    capturingId.value = null
    return
  }
  const combo = comboFromEvent(ev as unknown as KeyEventLike)
  if (combo) {
    shortcutsMap.value[id].combo = combo
    capturingId.value = null
    persistShortcuts()
  }
}

const runShortcutLocal = async (id: ShortcutId): Promise<void> => {
  if (id === 'next-profile' || id === 'prev-profile') {
    const ids = props.profiles.map((p) => p.id)
    const target = stepProfile(ids, props.activeProfileId ?? null, id === 'next-profile' ? 1 : -1)
    if (target) emit('activate-profile', target)
    return
  }
  if (id === 'toggle-panels') {
    const hidden = !bdShowLeft.value && !bdShowRight.value
    bdSetPanels(hidden, hidden)
    return
  }
  if (id === 'toggle-kiosk') {
    window.dispatchEvent(new CustomEvent('bundeck:toggle-kiosk'))
    return
  }
  if (id === 'mute-all') {
    try {
      const res = await fetch(`${apiBase()}/actions/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: { type: 'app-volume', pluginId: 'audio-mixer', parameters: { mute: 'true' } },
          context: { source: 'shortcut', shortcutId: id },
        }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    } catch (error) {
      emit('notify', `${t('bd.muteAll')}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

// Ejecuta un atajo con anti-doble-ejecución por `executionId`.
// - local (tecla pulsada aquí): se ejecuta + se avisa al daemon en modo
//   `notifyOnly` para que difunda a otros clientes sin re-ejecutar.
// - remoto (`bundeck:shortcut` desde el broadcast del daemon, p. ej.
//   hotkey global del launcher): el daemon ya aplicó las acciones de
//   servidor; aquí solo se aplican las solo-UI (paneles, kiosco).
const SERVER_SHORTCUTS: ShortcutId[] = ['next-profile', 'prev-profile', 'mute-all']
const triggerShortcut = (id: ShortcutId, executionId: string, remote: boolean) => {
  if (seenShortcutExecutions.has(executionId)) return
  seenShortcutExecutions.add(executionId)
  if (seenShortcutExecutions.size > 200) {
    const first = seenShortcutExecutions.values().next().value
    if (first) seenShortcutExecutions.delete(first)
  }
  if (remote && SERVER_SHORTCUTS.includes(id)) return
  void runShortcutLocal(id)
  if (!remote) {
    try {
      void fetch(`${apiBase()}/shortcuts/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, source: 'web', executionId, notifyOnly: true }),
      }).catch(() => {})
    } catch { /* noop */ }
  }
}
let uninstallShortcuts: (() => void) | null = null
const onRemoteShortcut = (ev: Event) => {
  const d = (ev as CustomEvent).detail ?? {}
  if (typeof d?.id !== 'string' || !(SHORTCUT_IDS as readonly string[]).includes(d.id)) return
  triggerShortcut(d.id as ShortcutId, typeof d?.executionId === 'string' && d.executionId ? d.executionId : `remote-${Date.now()}`, true)
}

// Arranque con el sistema: setting real `system.autostart` del daemon
// (ver daemon/src/system-autostart.ts). Lo aplica el launcher Rust en el
// SO; aquí solo se lee/escribe la preferencia, con estado de carga y error.
const autostartEnabled = ref(false)
const autostartLoading = ref(false)
const autostartError = ref('')
const loadAutostartState = async () => {
  autostartLoading.value = true
  autostartError.value = ''
  try {
    autostartEnabled.value = await loadAutostart(apiBase())
  } catch {
    autostartError.value = t('bd.autostartError')
  } finally {
    autostartLoading.value = false
  }
}
const toggleAutostart = async (on: boolean) => {
  autostartLoading.value = true
  autostartError.value = ''
  try {
    await saveAutostart(apiBase(), on)
    autostartEnabled.value = on
  } catch (error) {
    autostartError.value = t('bd.autostartError')
    emit('notify', `${t('bd.autostartError')}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    autostartLoading.value = false
  }
}

// Iniciar minimizado: setting real `system.start_minimized` del daemon
// (default ON: el arranque automático no debe robar la ventana). Lo aplica
// el launcher Rust registrando el flag `--minimized` en el SO.
const startMinimizedEnabled = ref(true)
const startMinimizedLoading = ref(false)
const startMinimizedError = ref('')
const loadStartMinimizedState = async () => {
  startMinimizedLoading.value = true
  startMinimizedError.value = ''
  try {
    startMinimizedEnabled.value = await loadStartMinimized(apiBase())
  } catch {
    // Sin daemon: se mantiene el default ON (checked) y se avisa.
    startMinimizedEnabled.value = true
    startMinimizedError.value = t('bd.startMinimizedError')
  } finally {
    startMinimizedLoading.value = false
  }
}
const toggleStartMinimized = async (on: boolean) => {
  startMinimizedLoading.value = true
  startMinimizedError.value = ''
  try {
    await saveStartMinimized(apiBase(), on)
    startMinimizedEnabled.value = on
  } catch (error) {
    startMinimizedError.value = t('bd.startMinimizedError')
    emit('notify', `${t('bd.startMinimizedError')}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    startMinimizedLoading.value = false
  }
}

// Cambio automático de perfil (real, persistido en el daemon vía settings)
const { config: autoCfg, loadConfiguration: loadAutoCfg, persist: persistAutoCfg } = useAutoProfile()
const autoActiveRules = computed(() => autoCfg.value.rules.filter((r) => r.enabled).length)
const autoBadgeText = computed(() =>
  !autoCfg.value.enabled
    ? t('bd.autoOff')
    : autoActiveRules.value === 1
      ? t('bd.autoActiveOne')
      : t('bd.autoActive', { n: autoActiveRules.value })
)
const toggleAutoSwitch = async (on: boolean) => {
  autoCfg.value.enabled = on
  await persistAutoCfg()
}
onMounted(() => {
  loadAutoCfg().catch(() => {})
  loadShortcutsFromDaemon().catch(() => {})
  uninstallShortcuts = installGlobalShortcuts(
    (id, executionId) => triggerShortcut(id, executionId, false),
    { getMap: () => shortcutsMap.value, isCapturing: () => capturingId.value !== null },
  )
  window.addEventListener('bundeck:shortcut', onRemoteShortcut)
  window.addEventListener('keydown', onCaptureKeydown, true)
  // Toast "tecla sin asignar → asignar ahora": abre Ajustes en Dispositivos
  // y delega el wizard a KeypadsPane (ya montado aunque la sección cambie).
  window.addEventListener('bundeck:open-keylearn', onOpenKeylearn as EventListener)
})
onUnmounted(() => {
  uninstallShortcuts?.()
  uninstallShortcuts = null
  window.removeEventListener('bundeck:shortcut', onRemoteShortcut)
  window.removeEventListener('keydown', onCaptureKeydown, true)
  window.removeEventListener('bundeck:open-keylearn', onOpenKeylearn as EventListener)
  if (shortcutSyncTimer) {
    clearTimeout(shortcutSyncTimer)
    shortcutSyncTimer = null
  }
})
const parseProfileData = (p: ProfileData) => {
  let d: any = p.data
  if (typeof d === 'string') {
    try {
      d = JSON.parse(d)
    } catch {
      d = {}
    }
  }
  return d ?? {}
}
const isDefaultProfile = (p: ProfileData) => {
  if (autoCfg.value.defaultProfileId) return autoCfg.value.defaultProfileId === p.id
  return parseProfileData(p)?.isDefault === true
}
const ruleCountLabel = (profileId: string) => {
  const n = autoCfg.value.rules.filter((r) => r.profileId === profileId).length
  if (n === 0) return t('bd.noWindows')
  if (n === 1) return t('bd.oneWindow')
  return t('bd.windowCount', { n })
}
const autoDialog = ref<InstanceType<typeof AutoProfileDialog> | null>(null)
const sysUpdateDialog = ref<InstanceType<typeof SystemUpdateDialog> | null>(null)
const openSystemUpdate = () => {
  // Async chunk: reintentar unos ticks si aún está cargando (igual que autoDialog).
  let tries = 5
  const attempt = () => {
    if (sysUpdateDialog.value?.show) {
      void sysUpdateDialog.value.show()
      return
    }
    if (--tries > 0) nextTick(attempt)
  }
  attempt()
}
const openAuto = (focusProfileId?: string) => {
  // AutoProfileDialog es async: si su chunk aún está cargando, reintentar
  // unos ticks antes de rendirse (evita el clic "muerto" en arranque frío).
  let tries = 5
  const attempt = () => {
    if (autoDialog.value?.show) {
      autoDialog.value.show(focusProfileId)
      return
    }
    if (--tries > 0) nextTick(attempt)
  }
  attempt()
}
// Galería de plantillas demo (1 clic): mismo reintento que autoDialog.
const galleryDialog = ref<InstanceType<typeof GalleryDialog> | null>(null)
const openGallery = () => {
  let tries = 5
  const attempt = () => {
    if (galleryDialog.value?.show) {
      void galleryDialog.value.show()
      return
    }
    if (--tries > 0) nextTick(attempt)
  }
  attempt()
}

// Variables globales (intérprete propio; persisten en localStorage)
const varRows = vars
const varErr = ref<Record<number, string>>({})
const addVarRow = () => {
  const v = addVar()
  // La crea también en el daemon (hardware + reglas la ven enseguida).
  pushVarToDaemon(v.n)
}
const renameVar = (i: number, name: string) => {
  const n = name.trim()
  if (!IDRE.test(n) || RES.includes(n.toLowerCase())) {
    varErr.value[i] = t('bd.varBadName')
    return
  }
  if (vars.value.some((v, j) => j !== i && v.n === n)) {
    varErr.value[i] = t('bd.varExists')
    return
  }
  varErr.value[i] = ''
  vars.value[i].n = n
  persistVars()
}
const changeVarType = (i: number, vtype: string) => {
  const v = vars.value[i]
  v.t = vtype === 'bool' ? 'bool' : vtype === 'txt' ? 'txt' : 'num'
  v.v = coerceVal(v.t, v.t === 'num' ? 0 : v.t === 'bool' ? false : '')
  persistVars()
  pushVarToDaemon(v.n)
}
const changeVarValue = (i: number, raw: any) => {
  const v = vars.value[i]
  if (v && setVarValue(v.n, raw)) pushVarToDaemon(v.n)
}
const delVar = (i: number) => {
  vars.value.splice(i, 1)
  persistVars()
}

// (Los ajustes de dispositivo —Stream Deck y keypads— viven ahora en la
// lista unificada de KeypadsPane + DeviceSettingsDialog; aquí solo queda
// la versión para el diagnóstico "Acerca de".)
const versionLine = ref('')
// Estado del update gestionado (mismo GET /api/v1/update/status que
// SystemUpdateDialog): instalada (active.json) y pendiente de aplicar.
const updateStatus = ref<{ managed: boolean; current?: string | null; active?: string | null; pending?: string | null; download?: { error?: string | null } | null } | null>(null)
const exportingProfileId = ref<string | null>(null)
const exportingBackup = ref(false)

const apiPort = ref(3001)
const apiBase = () => {
  if (typeof window !== 'undefined') {
    const tunnelToken = getTunnelToken()
    if (tunnelToken) return tunnelApiBase(tunnelToken)
    return `${window.location.protocol}//${window.location.hostname}:${apiPort.value}/api/v1`
  }
  return 'http://localhost:3001/api/v1'
}

const downloadBackup = async (path: string, filename: string) => {
  const res = await fetch(`${apiBase()}${path}`)
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error || `HTTP ${res.status}`)
  }

  const blob = await res.blob()
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 1000)
}

const safeFilename = (name: string) =>
  name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'perfil'

const exportProfile = async (profile: ProfileData) => {
  if (exportingProfileId.value) return
  exportingProfileId.value = profile.id
  try {
    await downloadBackup(
      `/backups/profiles/${encodeURIComponent(profile.id)}/export`,
      `bundeck-perfil-${safeFilename(profile.name)}.json`
    )
    emit('notify', t('bd.profileExported', { name: profile.name }))
  } catch (error) {
    emit('notify', `${t('bd.backupExportFailed')}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    exportingProfileId.value = null
  }
}

const exportFullBackup = async () => {
  if (exportingBackup.value) return
  exportingBackup.value = true
  try {
    const date = new Date().toISOString().slice(0, 10)
    await downloadBackup('/backups/export', `bundeck-backup-${date}.json`)
    emit('notify', t('bd.backupExported'))
  } catch (error) {
    emit('notify', `${t('bd.backupExportFailed')}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    exportingBackup.value = false
  }
}

// Importar perfiles de Stream Deck (Elgato): detectados o .streamDeckProfile.
// Siempre crea perfiles nuevos «(importado)»; al terminar se avisa al padre
// para recargar la lista de perfiles.
const sdProfiles = ref<DetectedSDProfile[]>([])
const sdChecked = ref<string[]>([])
const sdBusy = ref(false)
const sdStatus = ref('')
const sdFileInput = ref<HTMLInputElement | null>(null)

const sdDescribe = (r: { counts: { native: number; bridge: number; placeholder: number; buttons: number } }) => {
  const s = summarizeImportPlan({ counts: r.counts, warnings: [] })
  return t('bd.sdSummary', { total: s.total, native: s.native, bridge: s.bridge, pending: s.pending })
}

const sdDetect = async () => {
  if (sdBusy.value) return
  sdBusy.value = true
  sdStatus.value = ''
  try {
    sdProfiles.value = await fetchDetectedProfiles(apiBase())
    sdChecked.value = sdProfiles.value.map((p) => p.uuid)
    sdStatus.value = sdProfiles.value.length === 0
      ? t('bd.sdImportNotFound')
      : sdProfiles.value.length === 1
        ? t('bd.sdImportDetectedOne')
        : t('bd.sdImportDetected', { n: sdProfiles.value.length })
  } catch (error) {
    sdStatus.value = `${t('bd.sdImportFailed')}: ${error instanceof Error ? error.message : String(error)}`
  } finally {
    sdBusy.value = false
  }
}

const sdToggle = (uuid: string, on: boolean) => {
  sdChecked.value = on
    ? [...new Set([...sdChecked.value, uuid])]
    : sdChecked.value.filter((u) => u !== uuid)
}

const sdImportSelected = async () => {
  if (sdBusy.value || !sdChecked.value.length) {
    if (!sdChecked.value.length) emit('notify', t('bd.sdNoSelection'))
    return
  }
  sdBusy.value = true
  sdStatus.value = t('bd.sdImporting')
  try {
    const results = await importDetectedProfiles(apiBase(), sdChecked.value)
    for (const r of results) {
      emit('notify', `${t('bd.sdImported', { name: r.profileName ?? r.name })} — ${sdDescribe(r)}`)
    }
    sdStatus.value = results.map((r) => `${t('bd.sdImported', { name: r.profileName ?? r.name })} — ${sdDescribe(r)}`).join(' · ')
    emit('streamdeck-imported')
  } catch (error) {
    const msg = `${t('bd.sdImportFailed')}: ${error instanceof Error ? error.message : String(error)}`
    sdStatus.value = msg
    emit('notify', msg)
  } finally {
    sdBusy.value = false
  }
}

const sdUpload = async (file: File | null) => {
  if (!file || sdBusy.value) return
  sdBusy.value = true
  sdStatus.value = t('bd.sdImporting')
  try {
    const r = await importStreamDeckFile(apiBase(), file)
    emit('notify', `${t('bd.sdImported', { name: r.profileName ?? r.name })} — ${sdDescribe(r)}`)
    sdStatus.value = `${t('bd.sdImported', { name: r.profileName ?? r.name })} — ${sdDescribe(r)}`
    emit('streamdeck-imported')
  } catch (error) {
    const msg = `${t('bd.sdImportFailed')}: ${error instanceof Error ? error.message : String(error)}`
    sdStatus.value = msg
    emit('notify', msg)
  } finally {
    sdBusy.value = false
  }
}

const syncApiPort = async () => {
  try {
    const tunnelToken = getTunnelToken()
    const url = tunnelToken
      ? tunnelConfigUrl(tunnelToken)
      : typeof window !== 'undefined'
        ? `${window.location.protocol}//${window.location.hostname}:3001/config`
        : '/config'
    const res = await fetch(url)
    if (res.ok) {
      const cfg = await res.json()
      if (cfg.apiPort) apiPort.value = cfg.apiPort
    }
  } catch { /* puerto por defecto */ }
}
const loadVersion = async () => {
  try {
    const res = await fetch(`${apiBase()}/version`)
    if (res.ok) {
      const data = await res.json()
      versionLine.value = data.version ? `v${data.version}` : ''
    }
  } catch { /* noop */ }
}
// En uso / instalada / pendiente para el diagnóstico de versión.
// `current` lo responde el daemon en 3001 (igual que /version);
// `active` es active.json del launcher; si difieren hay zombie o exe
// sin reemplazar (el caso "1.33 instalada muestra 1.30").
const loadUpdateStatus = async () => {
  try {
    const res = await fetch(`${apiBase()}/update/status`)
    if (res.ok) {
      updateStatus.value = await res.json()
    }
  } catch { /* noop */ }
}
const plainVersion = (v: unknown): string | null => {
  const s = String(v ?? '').trim()
  return s ? s.replace(/^[vV]+/, '') : null
}
const runningTag = computed(() => {
  const fromStatus = plainVersion(updateStatus.value?.current)
  if (fromStatus) return `v${fromStatus}`
  return versionLine.value || '—'
})
const activeTag = computed(() => {
  const v = plainVersion(updateStatus.value?.active)
  return v ? `v${v}` : '—'
})
const pendingTag = computed(() => {
  const v = plainVersion(updateStatus.value?.pending)
  return v ? `v${v}` : '—'
})
const updateUnmanaged = computed(() => updateStatus.value != null && updateStatus.value.managed === false)
// Fail-loud del launcher (gate tras MAX_MISMATCH_RESPAWNS): el error de
// update-status.json se enseña tal cual en vez de declarar éxito silencioso.
const staleError = computed(() => {
  const err = updateStatus.value?.download?.error
  return typeof err === 'string' && err.trim() !== '' ? err : null
})
// current≠active a simple vista: el diagnóstico del zombie/exe sin reemplazar.
const versionMismatch = computed(() => {
  if (!updateStatus.value?.managed) return false
  const running = plainVersion(updateStatus.value?.current) ?? plainVersion(versionLine.value)
  const active = plainVersion(updateStatus.value?.active)
  return !!running && !!active && running !== active
})
const handleFactoryResetDone = () => {
  // El daemon ya restauró la instalación fresca y se limpió el
  // localStorage: recargar deja la UI en el estado por defecto.
  window.location.reload()
}

/** Toast "asignar ahora": abre la sección y el wizard con el usage preseleccionado. */
const onOpenKeylearn = (ev: Event) => {
  const p = (ev as CustomEvent).detail ?? {}
  const id = typeof p.deviceId === 'string' ? p.deviceId : null
  const usage = Number.isFinite(+p.usage) ? +p.usage : null
  show('devices')
  nextTick(() => {
    try {
      keypadsPane.value?.openById(id, usage)
    } catch {
      /* el chunk aún carga: el usuario abre el asistente a mano */
    }
  })
}

const show = (at?: Section, pluginTab?: PluginsTab) => {
  section.value = at ?? 'general'
  query.value = ''
  searchOpen.value = false
  if (at === 'plugins') {
    nextTick(() => pluginsPane.value?.setTab(pluginTab ?? 'inst'))
  }
  if (at === 'profiles' || !at) {
    loadAutoCfg().catch(() => {})
  }
  bodyEl.value?.scrollTo(0, 0)
  dialog.value?.showModal()
  void syncApiPort().then(() => {
    // Los dispositivos los carga la lista unificada (KeypadsPane.refresh):
    // aquí solo quedan los toggles de arranque.
    loadAutostartState().catch(() => {})
    loadStartMinimizedState().catch(() => {})
  })
  loadVersion()
  loadUpdateStatus()
}
const close = () => dialog.value?.close()

defineExpose({ show, close, openSystemUpdate })
</script>

<style scoped>
.bd-obsettings-time {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}
</style>
