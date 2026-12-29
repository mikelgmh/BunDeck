<template>
  <div data-cy="diagnostics-pane">
    <h2>{{ t('bd.secLogs') }}</h2>
    <p class="bd-sub">{{ t('bd.logsSub') }}</p>

    <section class="bd-settings-group" aria-labelledby="bd-diag-services-title" data-cy="diagnostics-services">
      <h3 id="bd-diag-services-title" class="bd-settings-group__title">{{ t('bd.diagServices') }}</h3>
      <div
        v-for="s in services"
        :key="s.id"
        class="bd-srow"
        :data-cy="`diagnostics-status-${s.id}`"
      >
        <div>
          <b>{{ s.label }}</b>
          <p class="bd-mono" style="word-break: break-all">{{ s.detail }}</p>
        </div>
        <div class="bd-ctl">
          <span
            class="bd-tag-def"
            :style="s.ok ? 'background: var(--bd-ok, #2f9e44); color: #fff' : 'background: var(--bd-err, #e03131); color: #fff'"
          >{{ s.ok ? `OK${s.ms != null ? ` · ${s.ms} ms` : ''}` : t('bd.diagError') }}</span>
        </div>
      </div>
      <p v-if="apiFailed" class="bd-hint" data-cy="diagnostics-lan-hint">{{ t('bd.diagApiHint') }}</p>
      <p v-else-if="!wsConnected" class="bd-hint" data-cy="diagnostics-ws-hint">{{ t('bd.diagWsHint') }}</p>
    </section>

    <section class="bd-settings-group" aria-labelledby="bd-diag-logs-title">
      <h3 id="bd-diag-logs-title" class="bd-settings-group__title">{{ t('bd.diagLogs') }}</h3>
      <div class="bd-srow">
        <div>
          <b>{{ t('bd.diagLevel') }}</b>
        </div>
        <div class="bd-ctl" style="display: flex; gap: 8px; flex-wrap: wrap">
          <select
            class="bd-inp"
            :value="level"
            :aria-label="t('bd.diagLevel')"
            data-cy="diagnostics-level"
            @change="onLevelChange(($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ t('bd.diagAll') }}</option>
            <option value="info">info</option>
            <option value="warn">warn</option>
            <option value="error">error</option>
            <option value="debug">debug</option>
          </select>
          <select
            class="bd-inp"
            :value="String(pageSize)"
            :aria-label="t('bd.diagPerPage')"
            :title="t('bd.diagPerPage')"
            data-cy="diagnostics-page-size"
            @change="onPageSizeChange(+($event.target as HTMLSelectElement).value)"
          >
            <option value="20">20</option>
            <option value="50">50</option>
            <option value="100">100</option>
          </select>
          <button class="bd-btn" data-cy="diagnostics-refresh" :disabled="busy" @click="refreshAll">
            {{ t('bd.diagRefresh') }}
          </button>
          <button class="bd-btn" data-cy="diagnostics-copy" @click="copyDiagnostics">
            {{ t('bd.diagCopy') }}
          </button>
          <textarea
            v-if="diagFallback"
            class="bd-inp"
            readonly
            :value="diagFallback"
            data-cy="diagnostics-copy-fallback"
            style="width: 100%; min-height: 160px; box-sizing: border-box"
            @focus="($event.target as HTMLTextAreaElement).select()"
          />
        </div>
      </div>
      <p v-if="logsError" class="bd-err" role="alert">{{ logsError }}</p>
      <p v-else-if="!total && !busy" class="bd-hint" data-cy="diagnostics-logs-empty">
        {{ t('bd.diagEmpty') }}
      </p>
      <ul v-else data-cy="diagnostics-logs" class="bd-diag-logs">
        <li v-for="l in logs" :key="`${l.ts}-${l.id ?? l.message}`" data-cy="diagnostics-log" class="bd-diag-log">
          <span class="bd-mono bd-diag-ts">{{ formatTime(l.ts) }}</span>
          <span class="bd-tag-def bd-diag-lv" :data-level="l.level">{{ l.level }}</span>
          <span class="bd-diag-msg">{{ l.message }}</span>
        </li>
      </ul>
      <div v-if="total > 0" class="bd-diag-pager" data-cy="diagnostics-pager">
        <div class="join" role="navigation" :aria-label="t('bd.diagLogs')">
          <button
            class="join-item btn btn-sm"
            :disabled="busy || page <= 0"
            data-cy="diagnostics-prev"
            :aria-label="t('bd.diagPrev')"
            @click="gotoPage(page - 1)"
          >«</button>
          <button
            v-for="p in visiblePages"
            :key="p"
            class="join-item btn btn-sm"
            :class="{ 'btn-active': p === page }"
            :data-cy="`diagnostics-page-${p + 1}`"
            :aria-label="`${p + 1}`"
            :aria-current="p === page ? 'page' : undefined"
            @click="gotoPage(p)"
          >{{ p + 1 }}</button>
          <button
            class="join-item btn btn-sm"
            :disabled="busy || page + 1 >= pageCount"
            data-cy="diagnostics-next"
            :aria-label="t('bd.diagNext')"
            @click="gotoPage(page + 1)"
          >»</button>
        </div>
        <span class="bd-diag-page" data-cy="diagnostics-page">
          {{ t('bd.diagPage', { page: page + 1, pages: pageCount, total }) }}
        </span>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import { isTunnelMode } from '../../composables/useTunnel'
import { fetchAppVersion } from '../../utils/appVersion'
import { buildDiagnosticReport, copyTextWithFallback } from '../../utils/diagnostics'
import { computePendingPlugins } from '../../utils/pluginSettings'
import { ONBOARDED_SETTING_KEY, WIZARD_COMPLETED_SETTING_KEY, parseOnboardedSetting } from '../../composables/useOnboarding'

const { t } = useI18nStore()

interface Props {
  apiBase: string
  wsUrl?: string
  wsConnected?: boolean
}

interface Emits {
  (e: 'notify', message: string): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

interface ServiceState {
  id: string
  label: string
  ok: boolean
  detail: string
  ms?: number | null
}

interface LogRow {
  id?: number
  level: string
  message: string
  ts: number
}

const services = ref<ServiceState[]>([])
const allLogs = ref<LogRow[]>([])
const logsError = ref('')
const level = ref('')
const busy = ref(false)

// Paginación en memoria sobre la ventana cargada: se trae una ventana
// amplia de ambas fuentes (/logs + /press-logs, ya fusionadas y ordenadas)
// y se pagina en el cliente con tamaño de página configurable.
const FETCH_LIMIT = 500
const CACHE_MAX = 1000
const page = ref(0)
const pageSize = ref(50)

const total = computed(() => allLogs.value.length)
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / Math.max(1, pageSize.value))))
const logs = computed(() =>
  allLogs.value.slice(page.value * pageSize.value, page.value * pageSize.value + pageSize.value)
)
/** Ventana de hasta 5 números de página alrededor de la actual. */
const visiblePages = computed(() => {
  const count = pageCount.value
  const cur = Math.min(page.value, count - 1)
  let start = Math.max(0, Math.min(cur - 2, count - 5))
  const end = Math.min(count, start + 5)
  start = Math.max(0, end - 5)
  const out: number[] = []
  for (let p = start; p < end; p++) out.push(p)
  return out
})

const clampPage = () => {
  page.value = Math.min(page.value, Math.max(0, pageCount.value - 1))
}

const gotoPage = (p: number) => {
  page.value = Math.min(Math.max(0, p), Math.max(0, pageCount.value - 1))
}

const onLevelChange = (v: string) => {
  level.value = v
  page.value = 0
  void loadLogs()
}

const onPageSizeChange = (v: number) => {
  pageSize.value = Number.isFinite(v) && v > 0 ? Math.floor(v) : 50
  page.value = 0
}

const apiFailed = computed(() => {
  const api = services.value.find((s) => s.id === 'api')
  return !!api && !api.ok
})

const configUrl = computed(() => props.apiBase.replace(/\/api\/v1\/?$/, '/config'))

const withTimeout = (ms = 8000): AbortSignal => {
  // Por el túnel (internet) cada petición da varios saltos relay↔daemon:
  // con 8 s Safari abortaba ("Fetch is aborted") en las respuestas pesadas.
  const budget = isTunnelMode() ? Math.max(ms, 30000) : ms
  return AbortSignal.timeout(budget)
}

async function timedFetch(url: string, init?: RequestInit): Promise<{ res: Response; ms: number }> {
  const t0 = performance.now()
  const res = await fetch(url, { ...init, signal: withTimeout() })
  return { res, ms: Math.round(performance.now() - t0) }
}

const fmtErr = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function checkApi(): Promise<ServiceState> {
  const label = t('bd.diagApi')
  const url = `${props.apiBase}/test`
  try {
    const { res, ms } = await timedFetch(url)
    if (!res.ok) return { id: 'api', label, ok: false, detail: `${url} → HTTP ${res.status}` }
    return { id: 'api', label, ok: true, detail: url, ms }
  } catch (e) {
    return { id: 'api', label, ok: false, detail: `${url} → ${fmtErr(e)}` }
  }
}

async function checkConfig(): Promise<ServiceState> {
  const label = t('bd.diagConfig')
  try {
    const { res, ms } = await timedFetch(configUrl.value)
    if (!res.ok) return { id: 'config', label, ok: false, detail: `${configUrl.value} → HTTP ${res.status}` }
    const cfg = await res.json()
    return {
      id: 'config', label, ok: true,
      detail: `api:${cfg.apiPort ?? '?'} ws:${cfg.wsPort ?? '?'} frontend:${cfg.frontendPort ?? '?'}`, ms,
    }
  } catch (e) {
    return { id: 'config', label, ok: false, detail: `${configUrl.value} → ${fmtErr(e)}` }
  }
}

function checkWs(): ServiceState {
  const ok = !!props.wsConnected
  return {
    id: 'ws', label: t('bd.diagWs'), ok,
    detail: ok
      ? `${props.wsUrl ?? ''}`
      : `${props.wsUrl ?? ''} — ${t('bd.disconnected')}`,
  }
}

async function checkVersion(): Promise<ServiceState> {
  const label = t('bd.diagVersion')
  try {
    const { res, ms } = await timedFetch(`${props.apiBase}/version`)
    if (!res.ok) return { id: 'version', label, ok: false, detail: `HTTP ${res.status}` }
    const v = await res.json()
    return { id: 'version', label, ok: true, detail: `v${v.version ?? '?'} · ${v.channel ?? ''}`.trim(), ms }
  } catch (e) {
    return { id: 'version', label, ok: false, detail: fmtErr(e) }
  }
}

async function checkProfiles(): Promise<ServiceState> {
  const label = t('bd.diagProfiles')
  try {
    const { res, ms } = await timedFetch(`${props.apiBase}/profiles`)
    if (!res.ok) return { id: 'profiles', label, ok: false, detail: `HTTP ${res.status}` }
    const list = await res.json()
    const n = Array.isArray(list) ? list.length : 0
    return { id: 'profiles', label, ok: true, detail: t('bd.diagCountProfiles', { n }), ms }
  } catch (e) {
    return { id: 'profiles', label, ok: false, detail: fmtErr(e) }
  }
}

async function checkPlugins(): Promise<ServiceState> {
  const label = t('bd.diagPlugins')
  try {
    const { res, ms } = await timedFetch(`${props.apiBase}/plugins/actions`)
    if (!res.ok) return { id: 'plugins', label, ok: false, detail: `HTTP ${res.status}` }
    const list = await res.json()
    const np = Array.isArray(list) ? list.length : 0
    let na = 0
    if (Array.isArray(list)) {
      for (const [, data] of list as Array<[string, any]>) {
        if (Array.isArray((data as any)?.actions)) na += (data as any).actions.length
      }
    }
    return { id: 'plugins', label, ok: true, detail: t('bd.diagCountPlugins', { n: np, m: na }), ms }
  } catch (e) {
    return { id: 'plugins', label, ok: false, detail: fmtErr(e) }
  }
}

async function checkHw(): Promise<ServiceState> {
  const label = t('bd.diagHw')
  try {
    const { res, ms } = await timedFetch(`${props.apiBase}/devices/streamdeck/status`)
    if (!res.ok) return { id: 'hw', label, ok: false, detail: `HTTP ${res.status}` }
    const st = await res.json()
    return {
      id: 'hw', label, ok: true,
      detail: st.isConnected ? `${t('bd.diagHwOn')}${st.grid ? ` · ${st.grid.cols}×${st.grid.rows}` : ''}` : t('bd.diagHwOff'),
      ms,
    }
  } catch (e) {
    return { id: 'hw', label, ok: false, detail: fmtErr(e) }
  }
}

async function checkLan(): Promise<ServiceState> {
  const label = t('bd.diagLan')
  const here = typeof window !== 'undefined' ? window.location.host : ''
  try {
    const { res, ms } = await timedFetch(`${props.apiBase}/network/ips`)
    if (!res.ok) return { id: 'lan', label, ok: false, detail: `HTTP ${res.status} · ${t('bd.diagLanHere')} ${here}` }
    const data = await res.json()
    const ips = Array.isArray(data?.ips) ? data.ips.join(', ') : '—'
    return { id: 'lan', label, ok: true, detail: `${ips} · ${t('bd.diagLanHere')} ${here}`, ms }
  } catch (e) {
    return { id: 'lan', label, ok: false, detail: `${fmtErr(e)} · ${t('bd.diagLanHere')} ${here}` }
  }
}

async function loadLogs(): Promise<void> {
  logsError.value = ''
  try {
    const q = level.value ? `?limit=${FETCH_LIMIT}&level=${encodeURIComponent(level.value)}` : `?limit=${FETCH_LIMIT}`
    // Registros clásicos + actividad por pulsación (la tabla button_press_logs
    // es la que SÍ se escribe en ambas vías, web y HW): se fusionan para que
    // el menú muestre actividad real aunque `logs` esté vacío.
    const [logsRes, pressRows] = await Promise.all([
      (async () => {
        const { res } = await timedFetch(`${props.apiBase}/logs${q}`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const list = await res.json()
        return Array.isArray(list) ? list : []
      })(),
      loadPressLogs(),
    ])
    const merged: LogRow[] = [...logsRes, ...pressRows]
      .filter((l) => !level.value || l.level === level.value)
      .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))
    allLogs.value = merged.slice(0, CACHE_MAX)
    clampPage()
  } catch (e) {
    logsError.value = fmtErr(e)
    allLogs.value = []
    page.value = 0
  }
}

/** Una fila por (pulsación × acción): la actividad real de web y HW. */
async function loadPressLogs(): Promise<LogRow[]> {
  try {
    const { res } = await timedFetch(`${props.apiBase}/press-logs?limit=${FETCH_LIMIT}`)
    if (!res.ok) return []
    const data = await res.json()
    const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : [])
    return items.map((p: any): LogRow => ({
      id: typeof p?.id === 'number' ? p.id : undefined,
      level: p?.success === false ? 'error' : 'info',
      message: `Press ${p?.buttonId ?? '?'} · ${p?.actionType ?? '?'} → ${
        p?.success === false ? `FALLO: ${p?.error ?? 'error'}` : 'ok'
      }${p?.deviceName ?? p?.source ? ` [${p?.deviceName ?? p?.source}]` : ''}`,
      ts: typeof p?.ts === 'number' ? p.ts : Date.now(),
    }))
  } catch {
    return []
  }
}

// En vivo: el cliente principal está suscrito al tópico `logs` y reemite
// cada `log.created` por ventana (ver useStreamDeck.ts).
const onLiveLog = (e: Event) => {
  const p = (e as CustomEvent).detail ?? {}
  const row: LogRow = {
    level: typeof p?.level === 'string' ? p.level : 'info',
    message: typeof p?.message === 'string' ? p.message : JSON.stringify(p),
    ts: typeof p?.ts === 'number' ? p.ts : Date.now(),
  }
  if (level.value && row.level !== level.value) return
  allLogs.value = [row, ...allLogs.value].slice(0, CACHE_MAX)
  clampPage()
}

async function refreshAll(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const results = await Promise.all([
      checkApi(), checkConfig(), Promise.resolve(checkWs()),
      checkVersion(), checkProfiles(), checkPlugins(), checkHw(), checkLan(),
    ])
    services.value = results
    await loadLogs()
  } finally {
    busy.value = false
  }
}

const diagFallback = ref('')

async function fetchSettingBool(key: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${props.apiBase}/settings?key=${encodeURIComponent(key)}`)
    if (!res.ok) return null
    const data = await res.json().catch(() => null)
    return parseOnboardedSetting(data?.value)
  } catch {
    return null
  }
}

async function fetchPendingPluginIds(): Promise<string[]> {
  try {
    const res = await fetch(`${props.apiBase}/plugins`)
    if (!res.ok) return []
    const data = await res.json().catch(() => null)
    const detailed: any[] = Array.isArray(data?.detailed) ? data.detailed : []
    return computePendingPlugins(
      detailed.map((p: any) => ({
        id: String(p.id),
        name: p.name,
        schema: p.manifest?.settingsSchema ?? p.manifest?.ui?.settingsSchema ?? null,
        manifest: p.manifest,
        missing: Array.isArray(p.missing) ? p.missing : undefined,
        requiresConfiguration: p.requiresConfiguration,
      })),
    ).map((p) => p.id)
  } catch {
    return []
  }
}

// Mismo helper compartido que el paso connect del wizard (4.3): reporte
// mínimo sin secretos (sin UA completa ni URL con query; ver utils/diagnostics).
async function copyDiagnostics(): Promise<void> {
  const [version, onboarded, wizardCompleted, pendingPluginIds] = await Promise.all([
    fetchAppVersion(props.apiBase),
    fetchSettingBool(ONBOARDED_SETTING_KEY),
    fetchSettingBool(WIZARD_COMPLETED_SETTING_KEY),
    fetchPendingPluginIds(),
  ])
  const report = buildDiagnosticReport({
    version,
    surface: 'settings-diagnostics',
    path: typeof window !== 'undefined' ? window.location.pathname : '',
    apiBase: props.apiBase,
    online: typeof navigator !== 'undefined' ? navigator.onLine : null,
    onboarded,
    wizardCompleted,
    pendingPluginIds,
    wsConnected: !!props.wsConnected,
    services: services.value.map(
      (s) => `${s.id}: ok=${s.ok}${s.detail ? ` ${s.detail}` : ''}${s.ms != null ? ` ${s.ms}ms` : ''}`,
    ),
  })
  diagFallback.value = ''
  const ok = await copyTextWithFallback(report)
  if (ok) {
    emit('notify', t('bd.diagCopied'))
  } else {
    diagFallback.value = report
  }
}

const formatTime = (ts: number): string => {
  try {
    return new Date(ts).toLocaleTimeString()
  } catch {
    return String(ts)
  }
}

onMounted(() => {
  void refreshAll()
  if (typeof window !== 'undefined') {
    window.addEventListener('bundeck:log-created', onLiveLog as EventListener)
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('bundeck:log-created', onLiveLog as EventListener)
  }
})

defineExpose({ refresh: refreshAll })
</script>

<style scoped>
.bd-diag-logs {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  max-height: 320px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bd-diag-log {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  border-bottom: 1px solid color-mix(in srgb, currentColor 12%, transparent);
  padding: 4px 0;
}
.bd-diag-ts {
  opacity: 0.7;
  white-space: nowrap;
}
.bd-diag-msg {
  word-break: break-word;
}
.bd-diag-pager {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
  flex-wrap: wrap;
}
.bd-diag-page {
  font-size: 12px;
  opacity: 0.75;
  white-space: nowrap;
}
</style>
