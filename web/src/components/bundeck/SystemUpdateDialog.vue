<template>
  <dialog
    ref="dialog"
    class="bd-dlg bd-remote-approval"
    role="dialog"
    aria-modal="true"
    aria-labelledby="bd-sysupdate-title"
    data-cy="bd-sysupdate"
    @cancel.prevent="close"
  >
    <div class="bd-remote-approval__body">
      <span class="bd-remote-approval__mark" aria-hidden="true"><RefreshCw :size="20" /></span>
      <div>
        <h2 id="bd-sysupdate-title">{{ t('bd.sysUpdateTitle') }}</h2>
        <p class="bd-sub">{{ t('bd.sysUpdateHint') }}</p>
      </div>

      <div v-if="loading && !status" class="bd-hint">{{ t('bd.sysUpdateChecking') }}</div>

      <template v-else-if="status">
        <dl class="bd-remote-approval__details">
          <div data-setting="sysupdate-current">
            <dt>{{ t('bd.sysUpdateInUse') }}</dt>
            <dd class="bd-mono">v{{ status.current ?? '?' }}</dd>
          </div>
          <div v-if="status.managed" data-setting="sysupdate-active">
            <dt>{{ t('bd.sysUpdateActive') }}</dt>
            <dd class="bd-mono">{{ status.active ? `v${status.active}` : '—' }}</dd>
          </div>
          <div data-setting="sysupdate-latest">
            <dt>{{ t('bd.sysUpdateLatest') }}</dt>
            <dd class="bd-mono">{{ latestTag }}</dd>
          </div>
        </dl>

        <div v-if="!status.managed" class="bd-hint" data-cy="bd-sysupdate-unmanaged">
          {{ t('bd.sysUpdateUnmanaged') }}
        </div>

        <div v-if="hasUpdate" class="bd-backup-warning" role="note" data-cy="bd-sysupdate-available">
          <p>{{ t('bd.sysUpdateAvailable', { v: latestTag }) }}</p>
        </div>
        <div v-else-if="checked" class="bd-hint" data-cy="bd-sysupdate-uptodate">
          {{ t('bd.sysUpdateUpToDate') }}
        </div>

        <div v-if="downloading" data-cy="bd-sysupdate-progress">
          <div class="bd-rg">
            <progress class="bd-inp" :max="progressTotal" :value="progressDone">{{ progressPct }}%</progress>
            <output>{{ progressPct }}%</output>
          </div>
          <p class="bd-hint">{{ downloadStage }}</p>
        </div>

        <div v-if="applying || applyError" class="bd-hint" data-cy="bd-sysupdate-applying">
          {{ applyError ? t('bd.sysUpdateError', { msg: applyError }) : t('bd.sysUpdateApplying') }}
        </div>

        <details v-if="logTail.length" class="bd-hp" data-cy="bd-sysupdate-log">
          <summary>{{ t('bd.sysUpdateLog') }}</summary>
          <pre class="bd-mono bd-diag-logs">{{ logTail.join('\n') }}</pre>
        </details>

        <p v-if="error" class="bd-err" role="alert">{{ error }}</p>
      </template>
    </div>

    <div class="bd-remote-approval__actions">
      <button class="bd-btn" type="button" :disabled="busy" data-cy="bd-sysupdate-check" @click="checkNow">
        {{ t('bd.sysUpdateCheck') }}
      </button>
      <button
        v-if="canDownload"
        class="bd-btn bd-pri"
        type="button"
        :disabled="busy"
        data-cy="bd-sysupdate-download"
        @click="download"
      >
        {{ t('bd.sysUpdateDownload') }}
      </button>
      <button
        v-if="canApply"
        class="bd-btn bd-pri"
        type="button"
        :disabled="busy"
        data-cy="bd-sysupdate-apply"
        @click="apply"
      >
        {{ t('bd.sysUpdateApply') }}
      </button>
      <button class="bd-btn" type="button" data-cy="bd-sysupdate-close" @click="close">
        {{ t('bd.done') }}
      </button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'

const { t } = useI18nStore()

interface Props {
  apiBase: string
}

interface UpdateStatus {
  managed: boolean
  current?: string
  active?: string | null
  pending?: string | null
  stagedComplete?: boolean
  download?: {
    stage?: string | null
    downloaded?: number | null
    total?: number | null
    done?: boolean
    error?: string | null
  } | null
  logTail?: string[]
}

interface UpdateCheck {
  current: string
  latest: string
  hasUpdate: boolean
  notes_url?: string
}

const props = defineProps<Props>()
const emit = defineEmits<{
  (e: 'notify', message: string): void
  (e: 'status-changed'): void
}>()

const dialog = ref<HTMLDialogElement | null>(null)
const status = ref<UpdateStatus | null>(null)
const check = ref<UpdateCheck | null>(null)
const checked = ref(false)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
let pollTimer: ReturnType<typeof setInterval> | null = null

const latestTag = computed(() => {
  if (check.value?.latest) return `v${check.value.latest}`
  if (status.value?.pending) return `v${status.value.pending}`
  if (status.value?.current) return `v${status.value.current}`
  return '—'
})

const hasUpdate = computed(() => {
  if (check.value) return check.value.hasUpdate
  return !!status.value?.pending
})

const downloading = computed(() => {
  const d = status.value?.download
  return !!d && !d.done && !d.error && (d.downloaded != null || (d.stage ?? '') !== '')
})

const progressDone = computed(() => status.value?.download?.downloaded ?? 0)
const progressTotal = computed(() => status.value?.download?.total || 1)
const progressPct = computed(() => {
  const total = status.value?.download?.total
  const done = status.value?.download?.downloaded ?? 0
  if (!total || total <= 0) return 0
  return Math.min(100, Math.round((done / total) * 100))
})
const downloadStage = computed(() => status.value?.download?.stage || '')
const applying = computed(() => {
  const s = (status.value?.download?.stage ?? '').toLowerCase()
  return s.includes('aplicando') || s.includes('activando') || s.includes('backup')
})
const applyError = computed(() => status.value?.download?.error || '')
const logTail = computed(() => status.value?.logTail ?? [])

const canDownload = computed(() => {
  if (!status.value?.managed || busy.value) return false
  if (status.value.pending) return false
  return hasUpdate.value
})
const canApply = computed(() => {
  if (!status.value?.managed || busy.value) return false
  return !!status.value.pending
})

const stopPoll = () => {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

const refreshStatus = async () => {
  try {
    const res = await fetch(`${props.apiBase}/update/status`)
    if (res.ok) status.value = (await res.json()) as UpdateStatus
  } catch { /* sin daemon: se conserva lo último */ }
}

const checkNow = async () => {
  busy.value = true
  error.value = ''
  try {
    const res = await fetch(`${props.apiBase}/update/check`, { method: 'POST' })
    const data = await res.json()
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
    check.value = data as UpdateCheck
    checked.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
  await refreshStatus()
}

const download = async () => {
  const version = check.value?.latest
  busy.value = true
  error.value = ''
  try {
    const res = await fetch(`${props.apiBase}/update/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(version ? { version } : {}),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
    emit('notify', t('bd.sysUpdateDownloadStarted'))
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
    emit('status-changed')
  }
}

const apply = async () => {
  const version = status.value?.pending ?? check.value?.latest
  busy.value = true
  error.value = ''
  try {
    const res = await fetch(`${props.apiBase}/update/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(version ? { version } : {}),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
    emit('notify', t('bd.sysUpdateApplyStarted'))
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
    emit('status-changed')
  }
}

const show = async () => {
  loading.value = true
  error.value = ''
  const el = dialog.value
  if (el && !el.open) {
    try {
      el.showModal()
    } catch {
      el.setAttribute('open', '')
    }
  }
  await Promise.all([refreshStatus(), checkNow().catch(() => {})])
  loading.value = false
  emit('status-changed')
  stopPoll()
  pollTimer = setInterval(() => void refreshStatus(), 2000)
}

const close = () => {
  stopPoll()
  dialog.value?.close()
}

onUnmounted(stopPoll)

defineExpose({ show, close })
</script>

<style scoped>
progress.bd-inp {
  width: 100%;
  height: 10px;
}
pre.bd-diag-logs {
  max-height: 180px;
  overflow-y: auto;
  white-space: pre-wrap;
  font-size: 11px;
}
</style>
