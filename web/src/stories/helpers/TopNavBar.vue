<template>
  <!--
    Réplica visual de la barra superior del index (header.bd-top).
    Fuente: src/components/bundeck/BunDeckApp.vue (brand, estado de
    conexión, tabs de perfil y botones plugins/devices/badge/ajustes).
    Sirve para ver el badge de actualización EN CONTEXTO.
  -->
  <header class="bd-top" data-cy="sb-topnav">
    <div class="bd-brand">
      <svg class="bd-mark" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="sb-bdg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4d9a8"/><stop offset=".6" stop-color="#e3b77a"/><stop offset="1" stop-color="#c98f52"/></linearGradient></defs><ellipse cx="32" cy="55" rx="21" ry="4" opacity=".2"/><path d="M7 40c0-18 10-29 25-29s25 11 25 29c0 9-7 14-25 14S7 49 7 40" fill="url(#sb-bdg)"/><path d="M14 27c3-8 9-12 16-13" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="3" stroke-linecap="round"/><ellipse cx="19" cy="42" rx="3.5" ry="2.5" fill="#e0806a" opacity=".5"/><ellipse cx="45" cy="42" rx="3.5" ry="2.5" fill="#e0806a" opacity=".5"/><circle cx="24" cy="37" r="2.6" fill="#33200f"/><circle cx="40" cy="37" r="2.6" fill="#33200f"/><path d="M28 42c2 3 6 3 8 0" fill="none" stroke="#33200f" stroke-width="2" stroke-linecap="round"/></svg>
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
    <div class="bd-tabs" role="tablist" :aria-label="t('bd.secProfiles')">
      <div
        v-for="profile in profiles"
        :key="profile"
        class="bd-tabwrap"
        :class="{ 'bd-active': profile === selectedProfile }"
      >
        <button
          role="tab"
          class="bd-tab"
          :aria-selected="profile === selectedProfile"
          data-cy="bd-profile-tab"
          type="button"
          @click="emit('select-profile', profile)"
        >
          {{ profile }}
        </button>
      </div>
    </div>
    <button class="bd-ibtn" :title="t('bd.plugins')" :aria-label="t('bd.plugins')" data-cy="bd-open-plugins" type="button" @click="emit('open-plugins')">
      <Puzzle :size="20" :stroke-width="1.75" aria-hidden="true" />
    </button>
    <button
      class="bd-ibtn"
      :title="t('bd.secDevices')"
      :aria-label="t('bd.secDevices')"
      data-cy="bd-open-device"
      style="position: relative"
      type="button"
      @click="emit('open-devices')"
    >
      <Monitor :size="20" :stroke-width="1.75" aria-hidden="true" />
      <i class="bd-dot" :class="{ 'bd-ok': deviceConnected }" style="position: absolute; top: 4px; right: 4px" aria-hidden="true"></i>
    </button>
    <button
      v-if="pendingVersion || availableVersion || downloading"
      class="bd-ibtn bd-update-badge"
      :class="{ 'bd-downloading': downloading }"
      style="position: relative"
      :title="badgeTitle"
      :aria-label="badgeTitle"
      data-cy="bd-update-badge"
      type="button"
      @click="emit('open-updates')"
    >
      <svg v-if="downloading && downloadPct !== null && downloadPct !== undefined" class="bd-ring" viewBox="0 0 28 28" width="26" height="26" aria-hidden="true">
        <circle cx="14" cy="14" r="11" fill="none" stroke="var(--bd-ln)" stroke-width="3.5" />
        <circle
          cx="14" cy="14" r="11" fill="none" stroke="var(--bd-ac)" stroke-width="3.5"
          stroke-linecap="round" :stroke-dasharray="RING_C" :stroke-dashoffset="ringOffset(downloadPct)"
          transform="rotate(-90 14 14)"
        />
        <text x="14" y="14.5" text-anchor="middle" dominant-baseline="central" class="bd-ring-pct">{{ downloadPct }}%</text>
      </svg>
      <LoaderCircle v-else-if="downloading" :size="16" class="bd-spin" aria-hidden="true" />
      <Download v-else :size="20" :stroke-width="1.75" aria-hidden="true" />
      <i v-if="!downloading" class="bd-dot bd-warn" style="position: absolute; top: 4px; right: 4px" aria-hidden="true" />
    </button>
    <button class="bd-ibtn" :title="t('bd.settings')" :aria-label="t('bd.settings')" data-cy="bd-open-settings" type="button" @click="emit('open-settings')">
      <Settings :size="20" :stroke-width="1.75" aria-hidden="true" />
    </button>
  </header>
  <p v-if="!pendingVersion && !availableVersion && !downloading" class="sb-note">
    Sin versión nueva, descarga ni pendiente: el badge está oculto (v-if).
  </p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Download, LoaderCircle, Monitor, Puzzle, Settings } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import { RING_C, ringOffset } from '../../composables/useUpdateState'

const props = withDefaults(
  defineProps<{
    pendingVersion?: string | null
    availableVersion?: string | null
    downloading?: boolean
    downloadPct?: number | null
    profiles?: string[]
    selectedProfile?: string
    deviceConnected?: boolean
    isConnected?: boolean
  }>(),
  {
    pendingVersion: null,
    availableVersion: null,
    downloading: false,
    downloadPct: null,
    profiles: () => ['Default', 'Work', 'Gaming'],
    selectedProfile: 'Default',
    deviceConnected: false,
    isConnected: true
  }
)
const emit = defineEmits<{
  (e: 'select-profile', profile: string): void
  (e: 'open-plugins' | 'open-devices' | 'open-updates' | 'open-settings'): void
}>()

const { t } = useI18nStore()

const badgeTitle = computed(() => {
  if (props.downloading) {
    return props.downloadPct !== null && props.downloadPct !== undefined
      ? t('bd.sysUpdateDownloading', { p: props.downloadPct })
      : t('bd.sysUpdateDownload')
  }
  return props.pendingVersion
    ? `${t('bd.sysUpdateApply')}: v${props.pendingVersion}`
    : t('bd.sysUpdateAvailable', { v: `v${props.availableVersion ?? ''}` })
})
</script>

<style scoped>
.sb-note {
  margin: 12px 0 0;
  color: var(--ld-muted, #66727e);
  font-size: 12px;
}
</style>
