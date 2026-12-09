<template>
  <!--
    Monta el SystemUpdateDialog REAL (sin réplica) y lo abre con `show()`.
    El backend se sustituye por respuestas fijas según `scenario`, así cada
    estado se fuerza sin daemon ni launcher.
  -->
  <SystemUpdateDialog ref="dialogRef" :api-base="API_BASE" :auto-reload="false" />
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import SystemUpdateDialog from '../../components/bundeck/SystemUpdateDialog.vue'
import { installFetchMock, json } from './fetchMock'

export type UpdateScenario =
  | 'checking'
  | 'uptodate'
  | 'available'
  | 'downloading'
  | 'applying'
  | 'done'
  | 'error'
  | 'unmanaged'

const props = defineProps<{ scenario: UpdateScenario }>()
const dialogRef = ref<InstanceType<typeof SystemUpdateDialog> | null>(null)

const API_BASE = 'http://storybook.local'

const never: Promise<never> = new Promise(() => {})
const LOG = ['[updater] bundeck-v1.3.0 manifest ok', '[updater] fetching bundle…']

let restore: (() => void) | null = null
let timers: Array<ReturnType<typeof setTimeout>> = []

function statusFor(scenario: UpdateScenario, postApply: boolean) {
  switch (scenario) {
    case 'uptodate':
      return {
        managed: true, current: '1.2.0', active: '1.2.0',
        pending: null, download: null, logTail: [],
      }
    case 'available':
    case 'unmanaged':
      return scenario === 'unmanaged'
        ? { managed: false, current: '1.2.0', active: null, pending: null, download: null, logTail: [] }
        : {
            managed: true, current: '1.2.0', active: '1.2.0',
            pending: null, download: null, logTail: [],
          }
    case 'downloading':
      return {
        managed: true, current: '1.2.0', active: '1.2.0', pending: null,
        download: { stage: 'Descargando paquete…', downloaded: 42, total: 100, done: false, error: null },
        logTail: LOG,
      }
    case 'applying':
      // Tras el apply el daemon cae: el diálogo muestra "reconectando".
      if (postApply) throw new Error('Failed to fetch')
      return {
        managed: true, current: '1.2.0', active: '1.2.0', pending: '1.3.0',
        download: { stage: 'Aplicando…', downloaded: 100, total: 100, done: false, error: null },
        logTail: LOG,
      }
    case 'done':
      if (postApply) {
        return {
          managed: true, current: '1.3.0', active: '1.3.0', pending: null,
          download: { stage: null, downloaded: null, total: null, done: true, error: null },
          logTail: [...LOG, '[updater] applied bundeck-v1.3.0'],
        }
      }
      return {
        managed: true, current: '1.2.0', active: '1.2.0', pending: '1.3.0',
        download: null, logTail: [],
      }
    case 'error':
      return {
        managed: true, current: '1.2.0', active: '1.2.0', pending: '1.3.0',
        download: { stage: null, downloaded: null, total: null, done: false, error: 'checksum mismatch en bundeck-v1.3.0.zip' },
        logTail: [...LOG, '[updater] ERROR checksum mismatch'],
      }
    case 'checking':
      return null
  }
}

function checkFor(scenario: UpdateScenario) {
  if (scenario === 'uptodate') return { current: '1.2.0', latest: '1.2.0', hasUpdate: false }
  return { current: '1.2.0', latest: '1.3.0', hasUpdate: true }
}

onMounted(() => {
  let postApply = false
  restore = installFetchMock((url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.endsWith('/update/status') && method === 'GET') {
      if (props.scenario === 'checking') return never
      return json(statusFor(props.scenario, postApply))
    }
    if (url.endsWith('/update/check') && method === 'POST') {
      if (props.scenario === 'checking') return never
      return json(checkFor(props.scenario))
    }
    if (url.endsWith('/update/download') && method === 'POST') {
      return json({ ok: true })
    }
    if (url.endsWith('/update/apply') && method === 'POST') {
      postApply = true
      return json({ ok: true })
    }
    return json({})
  })

  void dialogRef.value?.show()

  // Escenarios applying/done: pulsan "Reiniciar para actualizar" solos para
  // llegar al estado final sin interacción manual.
  if (props.scenario === 'applying' || props.scenario === 'done') {
    let clicked = false
    for (let i = 0; i < 25 && !clicked; i++) {
      timers.push(
        setTimeout(() => {
          if (clicked) return
          const btn = document.querySelector<HTMLButtonElement>(
            '[data-cy="bd-sysupdate-apply"]:not(:disabled)',
          )
          if (btn) {
            clicked = true
            btn.click()
          }
        }, 400 + i * 200),
      )
    }
  }
})

onUnmounted(() => {
  timers.forEach(clearTimeout)
  timers = []
  try {
    dialogRef.value?.close()
  } catch {
    /* diálogo ya cerrado */
  }
  restore?.()
  restore = null
})
</script>
