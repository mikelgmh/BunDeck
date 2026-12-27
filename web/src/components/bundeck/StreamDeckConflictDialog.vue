<template>
  <dialog
    ref="dialog"
    class="bd-dlg bd-conflict"
    :data-variant="variant ?? 'none'"
    :aria-label="variant === 'hid' ? t('bd.sdConflictHidBusyTitle') : t('bd.sdConflictTitle')"
    data-cy="streamdeck-conflict-dialog"
    @cancel.prevent
  >
    <div class="bd-pb" style="align-items: center; text-align: center">
      <div class="bd-warn-ic" aria-hidden="true">
        <TriangleAlert :size="28" stroke-width="1.75" />
      </div>
      <h2>{{ variant === 'hid' ? t('bd.sdConflictHidBusyTitle') : t('bd.sdConflictTitle') }}</h2>
      <p class="bd-hint" style="font-size: 14px; color: var(--bd-ink)">
        {{ variant === 'hid' ? t('bd.sdConflictHidBusyMessage') : t('bd.sdConflictMessage') }}
      </p>
      <p v-if="variant !== 'hid' && processLabel" class="bd-hint" data-cy="streamdeck-conflict-processes">
        {{ processLabel }}
      </p>
      <p v-if="variant !== 'hid'" class="bd-hint">{{ t('bd.sdConflictHint') }}</p>
      <p v-if="closeError" class="bd-hint" style="color: var(--bd-danger, #e5484d)" data-cy="streamdeck-conflict-error">
        {{ closeError }}
      </p>
      <p v-if="actionMsg" class="bd-hint" data-cy="streamdeck-reconnect-msg">
        {{ actionMsg }}
      </p>
      <div style="display: flex; gap: 8px; width: 100%; margin-top: 12px">
        <button
          class="btn bd-btn"
          :disabled="checking || reconnecting"
          data-cy="streamdeck-conflict-recheck"
          @click="recheck"
        >
          {{ checking ? t('bd.sdConflictChecking') : t('bd.sdConflictRecheck') }}
        </button>
        <button
          v-if="variant !== 'hid'"
          class="btn bd-btn bd-pri"
          style="flex: 1"
          :disabled="closing || checking || reconnecting"
          data-cy="streamdeck-conflict-close-app"
          autofocus
          @click="closeApp"
        >
          {{ closing ? t('bd.sdConflictClosing') : t('bd.sdConflictClose') }}
        </button>
      </div>
      <div style="display: flex; gap: 8px; width: 100%; margin-top: 8px">
        <button
          class="btn bd-btn"
          style="flex: 1"
          :disabled="checking || closing || reconnecting"
          data-cy="streamdeck-reconnect"
          @click="reconnect"
        >
          {{ reconnecting ? t('bd.sdConflictReconnecting') : t('bd.sdConflictReconnect') }}
        </button>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { TriangleAlert } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import {
  fetchStreamDeckStatus,
  requestCloseOfficialApp,
  requestReconnectDevice,
  conflictKind,
  type ConflictProcessInfo,
} from '../../composables/useStreamDeckConflict'

const { t } = useI18nStore()
const dialog = ref<HTMLDialogElement | null>(null)

const processes = ref<ConflictProcessInfo[]>([])
const checking = ref(false)
const closing = ref(false)
const reconnecting = ref(false)
const closeError = ref('')
const actionMsg = ref('')
/** Visible variant: 'process' (blocking, official app) or 'hid'
 *  (non-blocking, busy HID / USB not ready yet). null = hidden. */
const variant = ref<'process' | 'hid' | null>(null)

const POLL_MS = 5000
let timer: ReturnType<typeof setInterval> | null = null
let inFlight = false
let msgTimer: ReturnType<typeof setTimeout> | null = null
/** There was an official process in this session: allows the transition
 *  process -> hid (USB still not ready after closing the app). Without this, a
 *  machine with no Stream Deck (empty HID list by default) would see the
 *  "USB aún no listo" warning on every fresh install. */
let seenProcess = false
/** Real mode of the open <dialog>: allows degrading modal -> non-modal
 *  (process -> hid) without showModal()/show() throwing for being open. */
let lastMode: 'modal' | 'modeless' | null = null

const processLabel = computed(() => {
  if (processes.value.length === 0) return ''
  return processes.value
    .map((p) => (typeof p.pid === 'number' ? `${p.name} (pid ${p.pid})` : p.name))
    .join(', ')
})

function flashMessage(msg: string) {
  actionMsg.value = msg
  if (msgTimer) clearTimeout(msgTimer)
  msgTimer = setTimeout(() => {
    actionMsg.value = ''
    msgTimer = null
  }, 10000)
}

function notifyDevicesChanged() {
  try {
    window.dispatchEvent(new CustomEvent('bundeck:devices-changed'))
  } catch {
    /* no window (SSR tests): ignore */
  }
}

function syncDialog(show: 'process' | 'hid' | null) {
  variant.value = show
  const el = dialog.value
  if (!el) return
  try {
    if (show === 'process') {
      // Truly blocking: no backdrop or Escape close
      // (@cancel.prevent). Closes only when the process disappears.
      // If it came open as non-modal (hid -> process transition), close it
      // first: showModal() with the dialog open throws.
      if (!el.open) el.showModal()
      else if (lastMode === 'modeless') {
        el.close()
        el.showModal()
      }
      lastMode = 'modal'
    } else if (show === 'hid') {
      // Non-blocking: the user can keep using the panel while
      // the HID frees up (show() instead of showModal()). If it came as
      // modal (process -> hid transition after closing the app), degrade
      // to non-modal so the interface stops being blocked.
      if (!el.open) {
        if (typeof el.show === 'function') el.show()
        else el.showModal()
        lastMode = typeof el.show === 'function' ? 'modeless' : 'modal'
      } else if (lastMode === 'modal') {
        el.close()
        if (typeof el.show === 'function') el.show()
        else el.showModal()
        lastMode = typeof el.show === 'function' ? 'modeless' : 'modal'
      }
    } else if (el.open) {
      el.close()
      lastMode = null
    } else {
      lastMode = null
    }
  } catch {
    /* dialog not mounted yet */
  }
}

async function refresh(opts?: { allowHid?: boolean }) {
  if (inFlight) return
  inFlight = true
  checking.value = true
  try {
    const status = await fetchStreamDeckStatus()
    const list = Array.isArray(status?.conflict?.processes)
      ? (status.conflict.processes as ConflictProcessInfo[])
      : []
    processes.value = list
    const kind = conflictKind(status)
    if (kind === 'process' || kind === 'both') {
      seenProcess = true
      syncDialog('process')
    } else if (kind === 'hid-busy') {
      // HID warning only in the conflict flow (after seeing a process) or after a
      // manual action (recheck/reconnect): the automatic poll of a
      // USB-less install never shows it (it would be a false positive covering
      // the interface on machines with no hardware).
      closeError.value = ''
      if (opts?.allowHid || seenProcess) syncDialog('hid')
      else syncDialog(null)
    } else {
      // The user closed it by hand (or the button killed it): free the UI.
      closeError.value = ''
      seenProcess = false
      syncDialog(null)
    }
  } catch {
    // With no daemon handy do not block: retry on the next tick.
  } finally {
    checking.value = false
    inFlight = false
  }
}

/** POST /connect + refresh + UI notice (lists). Used after closing the
 *  official app, after a clean recheck and from the Re-scan button. */
async function connectAndRefresh(): Promise<boolean> {
  reconnecting.value = true
  try {
    const res = await requestReconnectDevice()
    if (res && (res as { success?: boolean }).success) {
      notifyDevicesChanged()
    } else {
      flashMessage(t('bd.sdConflictReconnectFail'))
      return false
    }
  } catch {
    flashMessage(t('bd.sdConflictReconnectFail'))
    return false
  } finally {
    reconnecting.value = false
  }
  await refresh({ allowHid: true })
  if (variant.value === null) {
    flashMessage(t('bd.sdConflictReconnected'))
    notifyDevicesChanged()
    return true
  }
  return false
}

async function recheck() {
  closeError.value = ''
  actionMsg.value = ''
  await refresh({ allowHid: true })
  if (variant.value !== 'process') {
    // No official process (clean or HID busy only): retry the HID
    // open automatically.
    await connectAndRefresh()
  }
}

async function reconnect() {
  closeError.value = ''
  actionMsg.value = ''
  await connectAndRefresh()
}

async function closeApp() {
  closeError.value = ''
  actionMsg.value = ''
  closing.value = true
  try {
    const res = await requestCloseOfficialApp()
    processes.value = res.remaining ?? []
    if (res.remaining && res.remaining.length > 0) {
      // Still alive: continuing is not allowed; keep the dialog.
      closeError.value = t('bd.sdConflictStillOpen')
      syncDialog('process')
    } else {
      // Closed: reopen the HID automatically (the daemon restores the
      // session; if USB is still not ready the HID warning stays).
      await connectAndRefresh()
    }
  } catch {
    closeError.value = t('bd.sdConflictStillOpen')
    syncDialog('process')
  } finally {
    closing.value = false
  }
}

onMounted(() => {
  void refresh()
  timer = setInterval(() => void refresh(), POLL_MS)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  timer = null
  if (msgTimer) clearTimeout(msgTimer)
  msgTimer = null
})

defineExpose({ refresh, recheck, closeApp, reconnect, variant })
</script>
