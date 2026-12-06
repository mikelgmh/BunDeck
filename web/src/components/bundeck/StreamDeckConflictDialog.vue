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
/** Variante visible: 'process' (bloqueante, app oficial) o 'hid'
 *  (no bloqueante, HID ocupado / USB aún no listo). null = oculto. */
const variant = ref<'process' | 'hid' | null>(null)

const POLL_MS = 5000
let timer: ReturnType<typeof setInterval> | null = null
let inFlight = false
let msgTimer: ReturnType<typeof setTimeout> | null = null
/** Hubo proceso oficial en esta sesión: permite la transición
 *  process → hid (USB aún no listo tras cerrar la app). Sin esto, un
 *  equipo sin Stream Deck (lista HID vacía de serie) vería el aviso
 *  "USB aún no listo" en cada instalación fresca. */
let seenProcess = false
/** Modo real del <dialog> abierto: permite degradar modal → no-modal
 *  (process → hid) sin que showModal()/show() lancen por estar abierto. */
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
    /* sin window (tests SSR): se ignora */
  }
}

function syncDialog(show: 'process' | 'hid' | null) {
  variant.value = show
  const el = dialog.value
  if (!el) return
  try {
    if (show === 'process') {
      // Bloqueante de verdad: sin cierre por backdrop ni por Escape
      // (@cancel.prevent). Solo se cierra cuando el proceso desaparece.
      // Si venía abierto como no-modal (transición hid → process), hay
      // que cerrarlo antes: showModal() con el diálogo abierto lanza.
      if (!el.open) el.showModal()
      else if (lastMode === 'modeless') {
        el.close()
        el.showModal()
      }
      lastMode = 'modal'
    } else if (show === 'hid') {
      // No bloqueante: el usuario puede seguir usando el panel mientras
      // el HID se libera (show() en vez de showModal()). Si venía como
      // modal (transición process → hid tras cerrar la app), se degrada
      // a no-modal para no seguir bloqueando la interfaz.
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
    /* diálogo aún no montado */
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
      // Aviso HID solo en flujo de conflicto (tras ver proceso) o tras
      // acción manual (recheck/reconectar): el sondeo automático de una
      // instalación sin USB nunca lo muestra (sería un falso positivo que
      // tapa la interfaz en equipos sin hardware).
      closeError.value = ''
      if (opts?.allowHid || seenProcess) syncDialog('hid')
      else syncDialog(null)
    } else {
      // El usuario la cerró a mano (o el botón la mató): liberar la UI.
      closeError.value = ''
      seenProcess = false
      syncDialog(null)
    }
  } catch {
    // Sin daemon a mano no se bloquea: se reintenta en el siguiente tick.
  } finally {
    checking.value = false
    inFlight = false
  }
}

/** POST /connect + refresco + aviso a la UI (listas). Usado tras cerrar la
 *  app oficial, tras un recheck limpio y desde el botón Re-escanear. */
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
    // Sin proceso oficial (limpio o solo HID ocupado): reintentar la
    // apertura del HID automáticamente.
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
      // Sigue viva: no se permite continuar; se mantiene el diálogo.
      closeError.value = t('bd.sdConflictStillOpen')
      syncDialog('process')
    } else {
      // Cerrada: reabrir el HID automáticamente (el daemon restaura la
      // sesión; si el USB aún no está listo queda el aviso HID).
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
