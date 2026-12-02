<template>
  <!--
    Réplica 1:1 del badge de actualización pendiente del nav superior.
    Fuente: src/components/bundeck/BunDeckApp.vue (botón con
    data-cy="bd-update-badge"). Se muestra solo cuando hay versión pendiente.
  -->
  <button
    v-if="pendingVersion"
    class="bd-ibtn"
    style="position: relative"
    :title="t('bd.sysUpdateAvailable', { v: 'v' + pendingVersion })"
    :aria-label="t('bd.sysUpdateAvailable', { v: 'v' + pendingVersion })"
    data-cy="bd-update-badge"
    type="button"
    @click="emit('open')"
  >
    <Download :size="20" :stroke-width="1.75" aria-hidden="true" />
    <i class="bd-dot bd-warn" style="position: absolute; top: 4px; right: 4px" aria-hidden="true" />
  </button>
  <p v-else class="sb-empty">
    Sin versión pendiente: el badge está oculto (v-if).
  </p>
</template>

<script setup lang="ts">
import { Download } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'

defineProps<{ pendingVersion: string | null }>()
const emit = defineEmits<{ (e: 'open'): void }>()

const { t } = useI18nStore()
</script>

<style scoped>
.sb-empty {
  margin: 0;
  color: var(--ld-muted, #66727e);
  font-size: 12px;
}
</style>
