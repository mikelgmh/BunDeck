<template>
  <div class="bd-apipoll" data-cy="apipoll-editor">
    <div class="bd-fld">
      <label class="bd-lb" for="apipoll-url">URL</label>
      <input
        id="apipoll-url"
        type="url"
        class="bd-inp bd-mono"
        data-cy="apipoll-url"
        :value="params.url ?? ''"
        placeholder="https://api.example.com/status"
        spellcheck="false"
        autocomplete="off"
        @input="setParam('url', ($event.target as HTMLInputElement).value)"
      />
      <p class="bd-hint" v-pre>JSON API URL to poll. Supports {{variables}}.</p>
    </div>

    <div class="bd-fld">
      <label class="bd-lb" for="apipoll-method">Method</label>
      <select
        id="apipoll-method"
        class="bd-inp"
        data-cy="apipoll-method"
        :value="params.method ?? 'GET'"
        @change="setParam('method', ($event.target as HTMLSelectElement).value)"
      >
        <option>GET</option>
        <option>POST</option>
        <option>PUT</option>
        <option>DELETE</option>
        <option>PATCH</option>
      </select>
    </div>

    <div class="bd-fld">
      <label class="bd-lb" for="apipoll-headers">Headers (JSON)</label>
      <textarea
        id="apipoll-headers"
        class="bd-inp bd-mono"
        data-cy="apipoll-headers"
        :value="jsonText('headers')"
        @input="onJsonParam('headers', ($event.target as HTMLTextAreaElement).value)"
        placeholder='{"Authorization": "Bearer ..."}'
        rows="3"
        spellcheck="false"
        autocomplete="off"
      ></textarea>
      <p class="bd-hint" v-pre>Values support {{variables}}. Authorization values are never logged.</p>
      <p v-if="jsonErr.headers" class="bd-hint">{{ jsonErr.headers }}</p>
    </div>

    <div class="bd-fld">
      <label class="bd-lb" for="apipoll-query">Query (JSON)</label>
      <textarea
        id="apipoll-query"
        class="bd-inp bd-mono"
        data-cy="apipoll-query"
        :value="jsonText('queryParams')"
        @input="onJsonParam('queryParams', ($event.target as HTMLTextAreaElement).value)"
        placeholder='{"q": "bun"}'
        rows="2"
        spellcheck="false"
        autocomplete="off"
      ></textarea>
      <p class="bd-hint" v-pre>Query string parameters as JSON. Values support {{variables}}.</p>
      <p v-if="jsonErr.queryParams" class="bd-hint">{{ jsonErr.queryParams }}</p>
    </div>

    <div class="bd-fld">
      <label class="bd-lb" for="apipoll-body">Body</label>
      <textarea
        id="apipoll-body"
        class="bd-inp bd-mono"
        data-cy="apipoll-body"
        :value="bodyText"
        @input="setParam('body', ($event.target as HTMLTextAreaElement).value)"
        placeholder='{"key": "value"}'
        rows="3"
        spellcheck="false"
        autocomplete="off"
      ></textarea>
      <p class="bd-hint" v-pre>Sent for POST/PUT/PATCH. An object is sent as JSON, text is sent raw. Supports {{variables}}.</p>
    </div>

    <div class="bd-r2">
      <div class="bd-fld">
        <label class="bd-lb" for="apipoll-interval">Interval (ms)</label>
        <input
          id="apipoll-interval"
          type="number"
          class="bd-inp"
          data-cy="apipoll-interval"
          :value="params.intervalMs ?? 60000"
          min="5000"
          max="600000"
          step="1000"
          @input="setParam('intervalMs', numVal(($event.target as HTMLInputElement).value, 60000))"
        />
      </div>
      <div class="bd-fld">
        <label class="bd-lb" for="apipoll-timeout">Timeout (ms)</label>
        <input
          id="apipoll-timeout"
          type="number"
          class="bd-inp"
          data-cy="apipoll-timeout"
          :value="params.timeoutMs ?? 15000"
          min="500"
          max="60000"
          step="500"
          @input="setParam('timeoutMs', numVal(($event.target as HTMLInputElement).value, 15000))"
        />
      </div>
    </div>
    <p class="bd-hint">Polling interval in ms (5000-600000, default 60000). Used as the dynamic poll cadence.</p>

    <div class="bd-fld">
      <span class="bd-lb">Mappings</span>
      <p class="bd-hint" v-pre>JSON paths to global variables, e.g. data[0].readings[0].glucose. Variables update live (titles {{var}} and looks).</p>
      <div v-for="(m, i) in mappings" :key="i" class="bd-apipoll-map" :data-cy="`apipoll-mapping-${i}`">
        <input
          type="text"
          class="bd-inp bd-mono"
          :data-cy="`apipoll-mapping-${i}-path`"
          :value="m.path ?? ''"
          placeholder="data[0].glucose"
          spellcheck="false"
          autocomplete="off"
          aria-label="JSON path"
          @input="setMapping(i, 'path', ($event.target as HTMLInputElement).value)"
        />
        <input
          type="text"
          class="bd-inp bd-mono"
          :data-cy="`apipoll-mapping-${i}-var`"
          :value="m.varName ?? ''"
          placeholder="glucose"
          spellcheck="false"
          autocomplete="off"
          aria-label="Variable name"
          @input="setMapping(i, 'varName', ($event.target as HTMLInputElement).value)"
        />
        <select
          class="bd-inp"
          :data-cy="`apipoll-mapping-${i}-type`"
          :value="m.type ?? 'txt'"
          aria-label="Variable type"
          @change="setMapping(i, 'type', ($event.target as HTMLSelectElement).value)"
        >
          <option value="bool">bool</option>
          <option value="numeric">numeric</option>
          <option value="txt">txt</option>
        </select>
        <button
          type="button"
          class="bd-btn"
          :data-cy="`apipoll-mapping-${i}-del`"
          aria-label="Remove mapping"
          title="Remove mapping"
          @click="delMapping(i)"
        >×</button>
      </div>
      <button type="button" class="bd-btn bd-wide" data-cy="apipoll-add-mapping" @click="addMapping()">
        + Add mapping
      </button>
    </div>

    <div class="bd-fld">
      <button
        type="button"
        class="bd-btn"
        data-cy="apipoll-test"
        :disabled="testing || !(params.url ?? '').trim()"
        @click="testFetch"
      >{{ testing ? 'Testing…' : 'Test fetch' }}</button>
      <p v-if="testError" class="bd-hint" data-cy="apipoll-error" role="alert">{{ testError }}</p>
    </div>

    <div v-if="testResult" class="bd-fld" data-cy="apipoll-result">
      <span class="bd-lb">Last response ({{ testResult.status ?? 'no status' }})</span>
      <p class="bd-hint" v-if="testResult.preview">Click a field to add a mapping (variable name and type are suggested).</p>
      <ul class="bd-apipoll-leaves">
        <li v-for="leaf in leaves" :key="leaf.path" class="bd-apipoll-leaf">
          <button
            type="button"
            class="bd-apipoll-add"
            :data-cy="`apipoll-leaf-${leaf.path}`"
            :title="`Add mapping for ${leaf.path}`"
            @click="addMappingFromLeaf(leaf)"
          >+</button>
          <code class="bd-mono">{{ leaf.path }}</code>
          <span class="bd-tag">{{ leaf.type }}</span>
          <span class="bd-apipoll-val">{{ leaf.preview }}</span>
        </li>
      </ul>
      <details class="bd-apipoll-raw">
        <summary>Raw JSON</summary>
        <pre class="bd-mono">{{ testResult.preview }}</pre>
      </details>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { getTunnelToken, tunnelApiBase } from '../../composables/useTunnel'
import { getStoredLanSession } from '../../utils/lanInvite'

interface ApiPollMapping {
  path?: string
  varName?: string
  type?: string
}

interface Props {
  modelValue?: Record<string, any>
  apiBase?: string
}

interface Emits {
  (e: 'update:modelValue', value: Record<string, any>): void
}

const props = withDefaults(defineProps<Props>(), { modelValue: () => ({}), apiBase: '' })
const emit = defineEmits<Emits>()

const params = computed(() => props.modelValue ?? {})

const setParam = (key: string, value: any) => {
  emit('update:modelValue', { ...(props.modelValue ?? {}), [key]: value })
}

const numVal = (raw: string, fallback: number): number => {
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

/** Display helper: raw strings pass through, objects are stringified. */
const jsonDisplay = (v: unknown): string => {
  if (v === undefined || v === null || v === '') return ''
  if (typeof v === 'string') return v
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

const jsonText = (key: 'headers' | 'queryParams'): string => jsonDisplay((params.value as any)?.[key])

const jsonErr = reactive<Record<string, string>>({})

const onJsonParam = (key: 'headers' | 'queryParams', text: string) => {
  const t = String(text ?? '')
  if (!t.trim()) {
    delete jsonErr[key]
    setParam(key, undefined)
    return
  }
  try {
    setParam(key, JSON.parse(t))
    delete jsonErr[key]
  } catch {
    jsonErr[key] = 'Invalid JSON (text kept until it parses).'
    setParam(key, t)
  }
}

const bodyText = computed(() => {
  const b = (params.value as any)?.body
  if (b === undefined || b === null) return ''
  if (typeof b === 'string') return b
  return jsonDisplay(b)
})

/** Mappings may be stored as an array or a JSON string (SchemaForm compat). */
const mappings = computed<ApiPollMapping[]>(() => {
  const raw = (params.value as any)?.mappings
  if (Array.isArray(raw)) return raw as ApiPollMapping[]
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed as ApiPollMapping[]
    } catch { /* fall through */ }
  }
  return []
})

const writeMappings = (list: ApiPollMapping[]) => {
  setParam('mappings', list)
}

const addMapping = (seed?: ApiPollMapping) => {
  writeMappings([...mappings.value, { path: '', varName: '', type: 'txt', ...(seed ?? {}) }])
}

const setMapping = (i: number, key: 'path' | 'varName' | 'type', value: string) => {
  const list = mappings.value.map((m) => ({ ...m }))
  while (list.length <= i) list.push({ path: '', varName: '', type: 'txt' })
  list[i] = { ...list[i], [key]: value }
  writeMappings(list)
}

const delMapping = (i: number) => {
  writeMappings(mappings.value.filter((_, j) => j !== i))
}

/* ---------- Test fetch: one daemon call, clickable JSON tree ---------- */

const testing = ref(false)
const testError = ref('')
const testResult = ref<{ status: number | null; preview: string; json: unknown } | null>(null)

interface Leaf {
  path: string
  type: 'bool' | 'numeric' | 'txt'
  preview: string
  value: unknown
}

const MAX_LEAVES = 200
const MAX_DEPTH = 6

function leafPreview(v: unknown): string {
  if (v === null) return 'null'
  if (v === undefined) return 'undefined'
  if (typeof v === 'string') return v.length > 60 ? `${v.slice(0, 60)}…` : v
  try {
    const s = JSON.stringify(v)
    return s.length > 60 ? `${s.slice(0, 60)}…` : s
  } catch { return String(v) }
}

function inferType(v: unknown): 'bool' | 'numeric' | 'txt' {
  if (typeof v === 'boolean') return 'bool'
  if (typeof v === 'number' && Number.isFinite(v)) return 'numeric'
  return 'txt'
}

function flattenJson(root: unknown): Leaf[] {
  const out: Leaf[] = []
  const walk = (node: unknown, path: string, depth: number) => {
    if (out.length >= MAX_LEAVES || depth > MAX_DEPTH) return
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        const p = `${path}[${i}]`
        if (item !== null && typeof item === 'object') walk(item, p, depth + 1)
        else if (out.length < MAX_LEAVES) out.push({ path: p, type: inferType(item), preview: leafPreview(item), value: item })
      })
      return
    }
    if (node !== null && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const seg = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? (path ? `.${k}` : k) : `["${k}"]`
        const p = path ? `${path}${seg}` : seg.replace(/^\./, '')
        if (v !== null && typeof v === 'object') walk(v, p, depth + 1)
        else if (out.length < MAX_LEAVES) out.push({ path: p, type: inferType(v), preview: leafPreview(v), value: v })
      }
      return
    }
    if (path) out.push({ path, type: inferType(node), preview: leafPreview(node), value: node })
  }
  walk(root, '', 0)
  return out
}

const leaves = computed<Leaf[]>(() => {
  if (!testResult.value) return []
  try { return flattenJson(testResult.value.json) } catch { return [] }
})

const SUGGEST_RESERVED = new Set([
  'y', 'o', 'no', 'and', 'or', 'not', 'true', 'false', 'verdadero', 'falso',
  'hora', 'minuto', 'segundo', 'dia', 'perfil', 'pagina', 'vars',
])

function suggestVarName(path: string): string {
  const parts = String(path).split(/[.\[\]]+/).filter(Boolean)
  for (let i = parts.length - 1; i >= 0; i--) {
    let s = parts[i].replace(/["']/g, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    if (/^[0-9]/.test(s)) s = `v_${s}`
    if (!s) continue
    // Reserved evaluator names are rejected by the daemon: prefix them so
    // the suggestion is always usable as-is.
    if (SUGGEST_RESERVED.has(s)) s = `v_${s}`
    return s.slice(0, 40)
  }
  return 'apiValue'
}

const addMappingFromLeaf = (leaf: Leaf) => {
  const exists = mappings.value.some((m) => m.path === leaf.path)
  if (exists) return
  addMapping({ path: leaf.path, varName: suggestVarName(leaf.path), type: leaf.type })
}

/** API v1 root with exactly one `/api/v1` suffix (the inspector passes a
 *  base that already ends with it; the local fallback does not). */
let cachedApiPort: number | null = null
let cachedApiPortAt = 0
const resolveApiV1 = async (): Promise<string> => {
  const explicit = String(props.apiBase ?? '').replace(/\/+$/, '').replace(/\/api\/v1$/, '')
  if (explicit) return `${explicit}/api/v1`
  try {
    const tunnelToken = getTunnelToken()
    if (tunnelToken) return tunnelApiBase(tunnelToken)
  } catch { /* fall through */ }
  const now = Date.now()
  if (cachedApiPort === null || now - cachedApiPortAt > 5 * 60 * 1000) {
    try {
      const configUrl = typeof window !== 'undefined' && window.location.port !== '3001'
        ? `${window.location.protocol}//${window.location.hostname}:3001/config`
        : '/config'
      const res = await fetch(configUrl, { signal: AbortSignal.timeout(5000) })
      if (res.ok) {
        const cfg = await res.json().catch(() => null)
        if (cfg && Number.isFinite(Number(cfg.apiPort))) {
          cachedApiPort = Number(cfg.apiPort)
          cachedApiPortAt = now
        }
      }
    } catch { /* fallback to canonical port */ }
  }
  const port = cachedApiPort ?? 3001
  return `${window.location.protocol}//${window.location.hostname}:${port}/api/v1`
}

/** Same LAN credential carrier as apiRequest: guests authenticate via the
 *  stored bearer session (tunnel traffic already carries its session). */
const lanAuthHeaders = (): Record<string, string> => {
  try {
    if (getTunnelToken()) return {}
    const sess = getStoredLanSession()
    if (sess) return { Authorization: `Bearer ${sess}` }
  } catch { /* no session: anonymous loopback */ }
  return {}
}

const testFetch = async () => {
  testing.value = true
  testError.value = ''
  testResult.value = null
  try {
    const base = await resolveApiV1()
    const res = await fetch(`${base}/actions/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...lanAuthHeaders() },
      body: JSON.stringify({
        action: { type: 'http.api-poll', parameters: { ...(props.modelValue ?? {}) } },
        context: { quiet: true, source: 'api-poll-editor-test' },
      }),
    })
    const payload = await res.json().catch(() => null)
    if (!res.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : `Request failed (${res.status})`)
    const result = payload?.result ?? payload?.data ?? payload
    if (payload?.success === false) throw new Error(typeof payload?.error === 'string' ? payload.error : 'Action failed')
    const status = typeof result?.status === 'number' ? result.status : null
    // The suggestion tree must resolve against the SOURCE JSON, not the
    // daemon's mapped values (paths are source paths). The daemon returns
    // a truncated `preview` of the raw response body for exactly this.
    const previewText = typeof result?.preview === 'string' ? result.preview : ''
    let json: unknown = null
    if (previewText) {
      try { json = JSON.parse(previewText) } catch { json = null }
    }
    if (json === null || typeof json !== 'object') {
      json = (result?.values && typeof result.values === 'object' && Object.keys(result.values).length > 0)
        ? result.values
        : result
    }
    testResult.value = { status, preview: previewText || JSON.stringify(result, null, 2), json }
    if (result?.httpOk === false) {
      testError.value = typeof result?.error === 'string' && result.error
        ? result.error
        : `HTTP ${status ?? 'error'}: no values updated (last values kept).`
    }
  } catch (e) {
    testError.value = e instanceof Error ? e.message : 'Test fetch failed.'
  } finally {
    testing.value = false
  }
}
</script>

<style scoped>
.bd-apipoll {
  display: grid;
  gap: 4px;
}
.bd-r2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.bd-apipoll-map {
  display: grid;
  grid-template-columns: 1fr 1fr 96px 36px;
  gap: 6px;
  margin-bottom: 6px;
}
.bd-apipoll-leaves {
  list-style: none;
  margin: 8px 0;
  padding: 0;
  display: grid;
  gap: 4px;
  max-height: 260px;
  overflow: auto;
}
.bd-apipoll-leaf {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 8px;
}
.bd-apipoll-leaf code {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-apipoll-val {
  opacity: 0.75;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-apipoll-add {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--bd-ln, #303237);
  background: var(--bd-sf, #1a1c1f);
  color: inherit;
  cursor: pointer;
}
.bd-apipoll-raw {
  margin-top: 8px;
}
.bd-apipoll-raw pre {
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
