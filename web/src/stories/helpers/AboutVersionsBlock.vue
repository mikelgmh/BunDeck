<template>
  <!--
    Réplica del bloque de versiones de la pestaña "Acerca de".
    Fuente: src/components/bundeck/SettingsDialog.vue
    (div.bd-srow[data-setting="about-versions"]). Misma lógica de etiquetas
    (running/active/pending), mismatch current≠active y error stale del
    launcher, con los mismos data-cy para Cypress.
  -->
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
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18nStore } from '../../composables/useI18n'

interface UpdateStatus {
  managed?: boolean
  current?: string | null
  active?: string | null
  pending?: string | null
  download?: { error?: string | null } | null
}

const props = withDefaults(
  defineProps<{ status?: UpdateStatus | null; versionLine?: string }>(),
  { status: null, versionLine: '' },
)

const { t } = useI18nStore()

// Misma normalización que SettingsDialog.vue (plainVersion).
const plainVersion = (v: unknown): string | null => {
  const s = String(v ?? '').trim()
  return s ? s.replace(/^[vV]+/, '') : null
}

const runningTag = computed(() => {
  const fromStatus = plainVersion(props.status?.current)
  if (fromStatus) return `v${fromStatus}`
  return props.versionLine || '—'
})
const activeTag = computed(() => {
  const v = plainVersion(props.status?.active)
  return v ? `v${v}` : '—'
})
const pendingTag = computed(() => {
  const v = plainVersion(props.status?.pending)
  return v ? `v${v}` : '—'
})
const updateUnmanaged = computed(
  () => props.status != null && props.status.managed === false,
)
const staleError = computed(() => {
  const err = props.status?.download?.error
  return typeof err === 'string' && err.trim() !== '' ? err : null
})
const versionMismatch = computed(() => {
  if (!props.status?.managed) return false
  const running = plainVersion(props.status?.current) ?? plainVersion(props.versionLine)
  const active = plainVersion(props.status?.active)
  return !!running && !!active && running !== active
})
</script>
