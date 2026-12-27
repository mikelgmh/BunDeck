<template>
  <!--
    1:1 replica of the top-nav update badge.
    Source: src/components/bundeck/BunDeckApp.vue (button with
    data-cy="bd-update-badge"). Shows when there is staged pending
    restart OR a detected new version.
  -->
  <button
    v-if="pendingVersion || availableVersion"
    class="bd-ibtn"
    style="position: relative"
    :title="badgeTitle"
    :aria-label="badgeTitle"
    data-cy="bd-update-badge"
    type="button"
    @click="emit('open')"
  >
    <Download :size="20" :stroke-width="1.75" aria-hidden="true" />
    <i class="bd-dot bd-warn" style="position: absolute; top: 4px; right: 4px" aria-hidden="true" />
  </button>
  <p v-else class="sb-empty">
    Sin versión nueva ni pendiente: el badge está oculto (v-if).
  </p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Download } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'

const props = withDefaults(
  defineProps<{ pendingVersion?: string | null; availableVersion?: string | null }>(),
  { pendingVersion: null, availableVersion: null }
)
const emit = defineEmits<{ (e: 'open'): void }>()

const { t } = useI18nStore()

const badgeTitle = computed(() =>
  props.pendingVersion
    ? `${t('bd.sysUpdateApply')}: v${props.pendingVersion}`
    : t('bd.sysUpdateAvailable', { v: `v${props.availableVersion ?? ''}` })
)
</script>

<style scoped>
.sb-empty {
  margin: 0;
  color: var(--ld-muted, #66727e);
  font-size: 12px;
}
</style>
