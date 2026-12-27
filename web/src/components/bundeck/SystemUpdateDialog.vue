<template>
  <dialog
    ref="dialog"
    class="bd-dlg bd-remote-approval bd-sysupdate"
    role="dialog"
    aria-modal="true"
    aria-labelledby="bd-sysupdate-title"
    data-cy="bd-sysupdate"
    @cancel.prevent="close"
  >
    <div class="bd-remote-approval__body">
      <span class="bd-remote-approval__mark" aria-hidden="true"><RefreshCw :size="20" /></span>
      <div class="bd-sysupdate-head">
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

        <div v-if="downloadingReal && downloadStage !== 'queued'" data-cy="bd-sysupdate-progress">
          <div class="bd-rg bd-sysupdate-progress-row">
            <div
              class="bd-sysupdate-track"
              role="progressbar"
              :aria-valuemin="progressHasTotal ? 0 : undefined"
              :aria-valuemax="progressHasTotal ? 100 : undefined"
              :aria-valuenow="progressHasTotal ? progressPct : undefined"
              :aria-label="downloadStage || t('bd.sysUpdateDownloadingPending')"
            >
              <div
                class="bd-sysupdate-fill"
                :class="{ 'is-indeterminate': !progressHasTotal }"
                :style="progressHasTotal ? { width: progressPct + '%' } : undefined"
              ></div>
            </div>
            <output v-if="progressHasTotal">{{ progressPct }}%</output>
            <LoaderCircle v-else :size="14" class="bd-spin" aria-hidden="true" />
          </div>
          <p class="bd-hint">{{ downloadStage || t('bd.sysUpdateDownloadingPending') }}</p>
        </div>

        <div v-if="applying" class="bd-hint" data-cy="bd-sysupdate-applying">
          <LoaderCircle :size="14" class="bd-spin" aria-hidden="true" />
          {{ daemonDark ? t('bd.sysUpdateReconnecting') : t('bd.sysUpdateApplying') }}
        </div>
        <div v-if="applyDone" class="bd-sysupdate-done" role="status" data-cy="bd-sysupdate-done">
          <p>{{ t('bd.sysUpdateDone', { v: 'v' + applyDone }) }}</p>
          <p v-if="autoReload && reloadCountdown > 0" class="bd-hint">{{ t('bd.sysUpdateReloadAuto', { s: reloadCountdown }) }}</p>
          <button class="bd-btn bd-pri" type="button" data-cy="bd-sysupdate-reload" @click="reloadNow">
            {{ t('bd.sysUpdateReloadNow') }}
          </button>
        </div>
        <div v-if="!applying && applyError" class="bd-hint" data-cy="bd-sysupdate-apply-error">
          {{ t('bd.sysUpdateError', { msg: applyError }) }}
        </div>

        <details v-if="logTail.length" class="bd-hp" data-cy="bd-sysupdate-log">
          <summary>{{ t('bd.sysUpdateLog') }}</summary>
          <pre class="bd-mono bd-diag-logs">{{ logTail.join('\n') }}</pre>
        </details>
      </template>

      <p v-if="error" class="bd-err" role="alert">{{ error }}</p>
    </div>

    <div class="bd-remote-approval__actions bd-sysupdate-actions">
      <button class="bd-btn bd-quiet" type="button" :disabled="busy || applying" data-cy="bd-sysupdate-check" @click="checkNow">
        {{ t('bd.sysUpdateCheck') }}
      </button>
      <span class="bd-spacer" aria-hidden="true"></span>
      <button class="bd-btn" type="button" :disabled="busy || applying" data-cy="bd-sysupdate-close" @click="close">
        {{ t('bd.done') }}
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
      <button
        v-else-if="canDownload"
        class="bd-btn bd-pri"
        type="button"
        :disabled="busy || downloadActive"
        data-cy="bd-sysupdate-download"
        @click="download"
      >
        <LoaderCircle v-if="downloadActive" :size="14" class="bd-spin" aria-hidden="true" />
        {{ downloadLabel }}
      </button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue'
import { RefreshCw, LoaderCircle } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import { useUpdateState } from '../../composables/useUpdateState'

const { t } = useI18nStore()
const {
  setFromUpdateStatus,
  setFromUpdateCheck,
  setUpdateAvailable,
  noteDownloadRequested,
  clearDownloadRequested,
  getApplyTarget,
  setApplyTarget
} = useUpdateState()

interface Props {
  apiBase: string
  /** In Storybook it is disabled so as not to reload the canvas when simulating `done`. */
  autoReload?: boolean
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

const autoReload = computed(() => props.autoReload !== false)

const dialog = ref<HTMLDialogElement | null>(null)
const status = ref<UpdateStatus | null>(null)
const check = ref<UpdateCheck | null>(null)
const checked = ref(false)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
// Follow-up of the forced apply from here: on apply, the daemon drops and
// the front disconnects; the spinner stays and on reconnect the version is confirmed
// (or the rollback/error). None of this blocks the dialog.
const applyTarget = ref<string | null>(null)
const applyStartedAt = ref(0)
const applyDone = ref<string | null>(null)
const daemonDark = ref(false)
// True when the daemon has been unreachable at least once since launching
// the apply: only then does `current !== target` mean rollback/other's
// apply. Without this, the first poll after queueing the apply (daemon still
// on the old version, launcher not yet consuming the request) cleared the spinner
// in ~2 s even though the restart had not started yet.
const sawRestart = ref(false)
const APPLY_TIMEOUT_MS = 180000
// Local download latch: the POST only queues and the launcher takes ~5 s to
// expose `download`. With no latch, the immediate refresh sees `download: null`,
// the button re-enables and the spinner vanishes until it really starts.
const downloadStarting = ref(false)
const downloadRequestedAtLocal = ref(0)
const DOWNLOAD_LATCH_MS = 60000
// Signature of the `download` the status already carried before asking for this download
// (e.g. the `done:true`/`error` the previous download left in
// update-status.json). The first refresh after the POST still sees that stale terminal
// one: if adopted, it releases the latch and the button re-enables at the
// same instant the toast appears, until the launcher (~5 s) exposes the
// real progress. A terminal with the same signature is stale, not from this
// download, and must not release the latch.
const downloadStaleSignature = ref('')
const downloadSignature = (d: UpdateStatus['download']) =>
  d ? JSON.stringify([d.stage ?? null, d.downloaded ?? null, d.total ?? null, d.done ?? false, d.error ?? null]) : ''
// Web reload after applying: the new version may bring a new UI.
const reloadCountdown = ref(0)
let reloadTimer: ReturnType<typeof setInterval> | null = null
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

const downloadingReal = computed(() => {
  const d = status.value?.download
  return !!d && !d.done && !d.error && (d.downloaded != null || (d.stage ?? '') !== '')
})
// Active download = daemon-real or just-requested optimistic latch.
const downloadActive = computed(() => {
  if (downloadingReal.value) return true
  return downloadStarting.value && Date.now() - downloadRequestedAtLocal.value < DOWNLOAD_LATCH_MS
})

const progressHasTotal = computed(() => {
  const total = status.value?.download?.total
  return typeof total === 'number' && total > 0
})
const progressPct = computed(() => {
  const total = status.value?.download?.total
  const done = status.value?.download?.downloaded ?? 0
  if (!total || total <= 0) return 0
  return Math.min(100, Math.round((done / total) * 100))
})
const downloadStage = computed(() => status.value?.download?.stage || '')
const downloadLabel = computed(() => {
  if (!downloadActive.value) return t('bd.sysUpdateDownload')
  // With a known % it shows; just queued (no totals) text with no %.
  if (progressHasTotal.value) return t('bd.sysUpdateDownloading', { p: progressPct.value })
  return t('bd.sysUpdateDownloadingPending')
})
// Applying = an apply launched from here is in progress (own state, not
// inferred from the stage text: during restart there is no stage to read).
const applying = computed(() => applyTarget.value != null)
const applyError = computed(() => {
  if (applyTarget.value) return ''
  return status.value?.download?.error || ''
})
const logTail = computed(() => status.value?.logTail ?? [])

const canDownload = computed(() => {
  if (!status.value?.managed || applyTarget.value) return false
  if (status.value.pending) return false
  return hasUpdate.value
})
const canApply = computed(() => {
  if (!status.value?.managed || busy.value || applyTarget.value) return false
  return !!status.value.pending
})

const stopReloadCountdown = () => {
  if (reloadTimer) {
    clearInterval(reloadTimer)
    reloadTimer = null
  }
  reloadCountdown.value = 0
}

const reloadNow = () => {
  stopReloadCountdown()
  try {
    window.location.reload()
  } catch {
    /* no window (tests): no-op */
  }
}

const scheduleReload = () => {
  stopReloadCountdown()
  if (!autoReload.value) return
  // Give time to read the success message before fetching the new UI.
  reloadCountdown.value = 6
  reloadTimer = setInterval(() => {
    reloadCountdown.value -= 1
    if (reloadCountdown.value <= 0) reloadNow()
  }, 1000)
}

const stopPoll = () => {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

const refreshStatus = async () => {
  try {
    const res = await fetch(`${props.apiBase}/update/status`)
    if (!res.ok) {
      // Daemon down mid-apply: reconnect spinner, not an error.
      if (applyTarget.value) {
        daemonDark.value = true
        sawRestart.value = true
      }
      return
    }
    const next = (await res.json()) as UpdateStatus
    // Download latch: if a download was requested and the launcher does not expose yet
    // `download` (nor pending), keep the optimistic object instead of
    // clobbering it with null (prevents the button from re-enabling).
    const latchAlive =
      downloadStarting.value && Date.now() - downloadRequestedAtLocal.value < DOWNLOAD_LATCH_MS
    const serverHasDownload =
      !!next.download && !next.download.done && !next.download.error &&
      (next.download.downloaded != null || (next.download.stage ?? '') !== '')
    // Terminal done/error with the same signature as before the click:
    // it is the previous download's remainder, not this one's result yet.
    const staleTerminal =
      latchAlive &&
      downloadStaleSignature.value !== '' &&
      !!next.download &&
      !!(next.download.done || next.download.error) &&
      downloadSignature(next.download) === downloadStaleSignature.value
    if (latchAlive && !serverHasDownload && !next.pending && ((!next.download?.error && !next.download?.done) || staleTerminal)) {
      status.value = {
        ...next,
        download: status.value?.download ?? { stage: 'queued', downloaded: 0, total: null, done: false, error: null },
      }
    } else {
      status.value = next
    }
    daemonDark.value = false
    setFromUpdateStatus(status.value)
    // The launcher already exposes real progress or staged: release the local latch.
    if (serverHasDownload || status.value.pending || status.value.download?.done || status.value.download?.error) {
      if (serverHasDownload || status.value.pending) {
        downloadStarting.value = false
      } else {
        // done/error with no pending: release too (see applyError).
        downloadStarting.value = false
        clearDownloadRequested()
      }
    } else if (!latchAlive) {
      // Expired latch with no launcher progress: release so as not to stuck the button.
      downloadStarting.value = false
      clearDownloadRequested()
    }
    if (applyTarget.value) {
      const target = applyTarget.value
      if (next.current === target) {
        // The daemon came back on the target version: confirmed success.
        applyDone.value = target
        applyTarget.value = null
        sawRestart.value = false
        setApplyTarget(null)
        check.value = null
        checked.value = true
        scheduleReload()
        emit('status-changed')
      } else if (next.current && next.current !== target) {
        // Came back on another version (rollback or someone else's apply): it is only a
        // failure if the daemon drop was already seen (restart observed). If not yet
        // dropped, the launcher has not acted yet: keep waiting.
        if (sawRestart.value) {
          applyTarget.value = null
          sawRestart.value = false
          setApplyTarget(null)
          emit('status-changed')
        }
      } else if (next.download?.error) {
        // The apply failed (see applyError in the UI).
        applyTarget.value = null
        sawRestart.value = false
        setApplyTarget(null)
        emit('status-changed')
      }
    }
  } catch {
    if (applyTarget.value) {
      daemonDark.value = true
      sawRestart.value = true
    }
    /* no daemon: keep the last known */
  }
  if (applyTarget.value && Date.now() - applyStartedAt.value > APPLY_TIMEOUT_MS) {
    applyTarget.value = null
    sawRestart.value = false
    setApplyTarget(null)
    error.value = t('bd.sysUpdateTimeout')
    emit('status-changed')
  }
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
    if (data.hasUpdate) setFromUpdateCheck(data as UpdateCheck)
    else setUpdateAvailable(null)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
  await refreshStatus()
}

const download = async () => {
  // Re-entry guard + synchronous busy: the button disables on
  // the same tick as the click, before any await/toast, and a second
  // click cannot POST again.
  if (busy.value || downloadStarting.value || downloadActive.value) return
  busy.value = true
  const version = check.value?.latest
  // Immediate latch: the button disables with spinner from the click,
  // without waiting for the POST or the launcher (~5 s to expose `download`).
  downloadStaleSignature.value = downloadSignature(status.value?.download)
  downloadStarting.value = true
  downloadRequestedAtLocal.value = Date.now()
  noteDownloadRequested()
  if (status.value && !downloadingReal.value) {
    // Also replace a stale terminal (previous done/error) with the
    // optimistic one: otherwise that remainder looks like own progress/result.
    status.value = {
      ...status.value,
      download: { stage: 'queued', downloaded: 0, total: null, done: false, error: null },
    }
    setFromUpdateStatus(status.value)
  }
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
    await refreshStatus()
  } catch (e) {
    downloadStarting.value = false
    downloadStaleSignature.value = ''
    clearDownloadRequested()
    // Remove only the optimistic (`queued`): the POST failed, but the
    // show() poll may meanwhile have adopted real launcher progress/terminal
    // (the request did get queued despite the response error);
    // that real state is kept. If `queued` remained,
    // `downloadingReal` would take it for real progress and the button stays
    // disabled after the failure with no download running.
    if (status.value?.download?.stage === 'queued') {
      const next = { ...status.value, download: null }
      status.value = next
      setFromUpdateStatus(next)
    }
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
    emit('status-changed')
  }
}

const apply = async () => {
  const version = status.value?.pending ?? check.value?.latest
  if (!version) return
  busy.value = true
  error.value = ''
  applyDone.value = null
  stopReloadCountdown()
  try {
    const res = await fetch(`${props.apiBase}/update/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version }),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
    applyTarget.value = version
    setApplyTarget(version)
    applyStartedAt.value = Date.now()
    sawRestart.value = false
    daemonDark.value = false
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
  // Resume an in-progress apply if the page reloaded mid-restart:
  // the "reconectando" spinner continues until the version is confirmed or exhausted
  // the timeout (see refreshStatus).
  if (!applyTarget.value) {
    const resumed = getApplyTarget()
    if (resumed) {
      applyTarget.value = resumed
      applyStartedAt.value = Date.now()
    }
  }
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
  // The post-reload countdown continues even if the dialog closes: the new
  // version brings a new UI and must refresh anyway.
  dialog.value?.close()
}

onUnmounted(() => {
  stopPoll()
  stopReloadCountdown()
})

defineExpose({ show, close })
</script>

<style scoped>
.bd-sysupdate-progress-row {
  align-items: center;
}
.bd-sysupdate-track {
  flex: 1;
  min-width: 0;
  height: 10px;
  border-radius: 999px;
  background: var(--bd-sf);
  border: 1px solid var(--bd-ln);
  overflow: hidden;
}
.bd-sysupdate-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--bd-ac);
  transition: width 0.3s ease;
}
.bd-sysupdate-fill.is-indeterminate {
  width: 40% !important;
  animation: bd-sysupdate-slide 1.2s ease-in-out infinite alternate;
}
@keyframes bd-sysupdate-slide {
  from { margin-left: -10%; }
  to { margin-left: 70%; }
}
.bd-sysupdate-progress-row output {
  min-width: 48px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
pre.bd-diag-logs {
  max-height: 180px;
  overflow-y: auto;
  white-space: pre-wrap;
  font-size: 11px;
}
.bd-sysupdate-done {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--bd-ac);
  background: var(--bd-as);
  border-radius: 12px;
  padding: 12px 16px;
}
.bd-sysupdate-done p {
  margin: 0;
  color: inherit;
  font-weight: 600;
}
.bd-sysupdate-done .bd-hint {
  font-weight: 400;
}
div[data-cy="bd-sysupdate-applying"] {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
