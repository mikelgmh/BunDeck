/**
 * Native Uptime Plugin (websites + Uptime Kuma, unified)
 * Checks configured monitors over HTTP: a plain URL (HEAD with GET
 * fallback, expected status) or a public Uptime Kuma status page
 * (heartbeat API by slug). No cloud, no API key, no new dependencies.
 *
 * Configuration: the `monitors` plugin setting holds a JSON list
 * (textarea in settings, same pattern as http.api-poll mappings):
 *   [{ "slug": "nas", "kind": "http", "url": "https://nas.local",
 *      "intervalSec": 60, "expectedStatus": 200 },
 *    { "slug": "kuma-home", "kind": "kuma",
 *      "kumaBaseUrl": "https://status.example.com", "kumaSlug": "home" }]
 * `slug` is the local monitor id ([a-z][a-z0-9_-]{0,23}); for kuma
 * monitors `kumaSlug` defaults to `slug`.
 *
 * Polling: no background timers and no new watcher. The dynamic
 * actions declare pollMs (the existing frontend/runner dynamic
 * cycle); `check` always performs a fresh probe on execution, while
 * `list` (the widget source) only re-probes monitors whose
 * intervalSec has elapsed and serves the cached state for the rest.
 *
 * Variables (VariableStore names cannot contain dots, so the dotted
 * names from the design are published with underscores, same style
 * as homeassistant-watcher `ha_<entity>`):
 *   uptime_<slug>_up         bool    last known up state
 *   uptime_<slug>_status     numeric last HTTP/status code observed
 *   uptime_<slug>_ms         numeric last probe duration in ms
 *   uptime_<slug>_transition text    'up' | 'down', only on change
 * On a network/timeout error the last published variables are kept
 * untouched; the result reports the error and the cached state.
 * Transitions publish the new `up` value through the existing
 * VariableStore change events, so flows/looks can react. This plugin
 * never sends notifications by itself (that is notify.show in flows).
 *
 * Transport: fetch with an 8s timeout per probe. Never hangs.
 */

import { CONTRACT_API_VERSION, CONTRACT_ENGINE } from './contract'
import { getVariableStore } from '../variables/store'

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void
    getSetting?: (key: string) => string | null
    setSetting?: (key: string, value: string) => void
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>
}

export const UPTIME_TIMEOUT_MS = 8000
export const UPTIME_DEFAULT_INTERVAL_SEC = 60
export const UPTIME_MAX_MONITORS = 50

const SLUG_RE = /^[a-z][a-z0-9_-]{0,23}$/

export interface UptimeMonitor {
    slug: string
    kind: 'http' | 'kuma'
    url?: string
    kumaBaseUrl?: string
    kumaSlug?: string
    intervalSec: number
    expectedStatus?: number | string
    timeoutMs: number
}

export interface UptimeState {
    slug: string
    kind: 'http' | 'kuma'
    up: boolean | null
    status: number | null
    ms: number | null
    checkedAt: number | null
    error?: string
}

/** Normalize a monitor slug (lowercase, [a-z][a-z0-9_-]{0,23}). Null when unusable. Pure. */
export function normalizeSlug(raw: unknown): string | null {
    const s = String(raw ?? '').trim().toLowerCase()
    return SLUG_RE.test(s) ? s : null
}

/** Variable names published for a monitor (VariableStore rejects '-'; sanitized to '_'). Pure. */
export function uptimeVarNames(slug: string): { up: string; status: string; ms: string; transition: string } {
    const clean = String(slug).replace(/[^A-Za-z0-9_]/g, '_')
    return {
        up: `uptime_${clean}_up`,
        status: `uptime_${clean}_status`,
        ms: `uptime_${clean}_ms`,
        transition: `uptime_${clean}_transition`,
    }
}

/** Accept an array or a JSON string of monitors; skip unusable entries. Pure. */
export function normalizeMonitors(input: unknown): UptimeMonitor[] {
    let list: unknown = input
    if (typeof list === 'string') {
        const s = list.trim()
        if (!s) return []
        try { list = JSON.parse(s) } catch { return [] }
    }
    if (!Array.isArray(list)) return []
    const out: UptimeMonitor[] = []
    const seen = new Set<string>()
    for (const e of list) {
        if (!e || typeof e !== 'object') continue
        const slug = normalizeSlug((e as any).slug)
        if (!slug || seen.has(slug)) continue
        const kindRaw = String((e as any).kind ?? 'http').trim().toLowerCase()
        const kind: 'http' | 'kuma' = kindRaw === 'kuma' ? 'kuma' : kindRaw === 'http' ? 'http' : 'http'
        const url = String((e as any).url ?? '').trim()
        const kumaBaseUrl = String((e as any).kumaBaseUrl ?? (e as any).baseUrl ?? '').trim().replace(/\/+$/, '')
        if (kind === 'http' && !/^https?:\/\//i.test(url)) continue
        if (kind === 'kuma' && !/^https?:\/\//i.test(kumaBaseUrl)) continue
        const intervalRaw = Number((e as any).intervalSec)
        const intervalSec = Number.isFinite(intervalRaw) && intervalRaw >= 5 && intervalRaw <= 86400
            ? Math.round(intervalRaw)
            : UPTIME_DEFAULT_INTERVAL_SEC
        const timeoutRaw = Number((e as any).timeoutMs)
        const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 500 && timeoutRaw <= 30000
            ? Math.round(timeoutRaw)
            : UPTIME_TIMEOUT_MS
        const expected = (e as any).expectedStatus
        const expectedStatus = typeof expected === 'number' && Number.isFinite(expected)
            ? Math.round(expected)
            : typeof expected === 'string' && /^\dxx$/i.test(expected.trim())
                ? expected.trim().toLowerCase()
                : typeof expected === 'string' && /^\d{3}$/.test(expected.trim())
                    ? Number(expected.trim())
                    : undefined
        seen.add(slug)
        out.push({
            slug,
            kind,
            ...(kind === 'http' ? { url } : {}),
            ...(kind === 'kuma' ? { kumaBaseUrl, kumaSlug: String((e as any).kumaSlug ?? slug).trim() || slug } : {}),
            intervalSec,
            ...(expectedStatus !== undefined ? { expectedStatus } : {}),
            timeoutMs,
        })
        if (out.length >= UPTIME_MAX_MONITORS) break
    }
    return out
}

/** Does an HTTP status match the expected code or '2xx' style pattern? Pure. */
export function expectedMatches(status: number, expected?: number | string): boolean {
    if (expected === undefined) return status >= 200 && status < 300
    if (typeof expected === 'number') return status === expected
    const m = /^(\d)xx$/i.exec(String(expected).trim())
    if (m) return Math.floor(status / 100) === Number(m[1])
    return status >= 200 && status < 300
}

export interface KumaHeartbeat { id: string; name: string | null; up: boolean; status: number; time: string | null }

/**
 * Parse an Uptime Kuma public heartbeat payload
 * (`/api/status-page/heartbeat/<slug>`): heartbeatList[monitorId] is a
 * list of heartbeats, status 1=up, 0=down, 2=pending, 3=maintenance.
 * Returns the latest heartbeat per monitor. Pure, null-safe.
 */
export function parseKumaHeartbeats(json: any): KumaHeartbeat[] {
    const list = json?.heartbeatList
    if (!list || typeof list !== 'object') return []
    const names = (json?.monitorList && typeof json.monitorList === 'object') ? json.monitorList : {}
    const out: KumaHeartbeat[] = []
    for (const [id, beats] of Object.entries(list)) {
        if (!Array.isArray(beats) || beats.length === 0) continue
        const last = beats[beats.length - 1] as any
        const status = Number(last?.status)
        if (!Number.isFinite(status)) continue
        out.push({
            id: String(id),
            name: typeof names?.[id]?.name === 'string' ? names[id].name : null,
            up: status === 1,
            status,
            time: typeof last?.time === 'string' ? last.time : null,
        })
    }
    return out
}

/** Whole status page is up when every known monitor's last heartbeat is up. Pure. */
export function kumaPageUp(beats: KumaHeartbeat[]): boolean | null {
    if (beats.length === 0) return null
    return beats.every((b) => b.up)
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        return await fetch(url, { ...init, signal: controller.signal })
    } finally {
        clearTimeout(timer)
    }
}

export class UptimePlugin {
    private context: PluginContext
    private states = new Map<string, UptimeState>()
    private now: () => number

    constructor(context: PluginContext, deps: { now?: () => number } = {}) {
        this.context = context
        this.now = deps.now ?? Date.now
    }

    public getManifest() {
        const slugProp = {
            type: 'string', title: 'Monitor slug',
            description: 'Monitor id defined in the plugin settings monitors list',
            ui: { component: 'input', type: 'text', placeholder: 'mi-nas' },
            i18n: {
                es: { title: 'Slug del monitor', description: 'Identificador del monitor definido en la lista monitors de ajustes', placeholder: 'mi-nas' },
                en: { title: 'Monitor slug', description: 'Monitor id defined in the plugin settings monitors list', placeholder: 'mi-nas' },
            },
        }
        return {
            id: 'uptime',
            name: 'Website & Uptime Kuma monitors',
            version: '1.0.0',
            description: 'Check websites and public Uptime Kuma status pages; publishes up/down state as variables for flows and looks',
            i18n: {
                es: {
                    name: 'Monitores de sitios y Uptime Kuma',
                    description: 'Comprueba sitios web y páginas públicas de estado de Uptime Kuma; publica el estado up/down como variables para flujos y aspectos',
                    instructions: 'Monitores de disponibilidad (sin cuenta ni clave).\n\n1. En los ajustes del plugin define la lista monitors (JSON): cada monitor http lleva slug, kind "http" y url; cada monitor Kuma lleva slug, kind "kuma", kumaBaseUrl y, si el slug público difiere del local, kumaSlug. intervalSec y expectedStatus son opcionales.\n2. Ejemplo: [{"slug":"nas","kind":"http","url":"https://nas.local.home","intervalSec":60},{"slug":"home","kind":"kuma","kumaBaseUrl":"https://status.example.com"}]\n3. Usa "Comprobar monitor" para una comprobación inmediata y el widget de lista para ver todos. Las variables uptime_<slug>_up/_status/_ms alimentan aspectos y flujos; al cambiar de estado se publica uptime_<slug>_transition.',
                },
                en: {
                    name: 'Website & Uptime Kuma monitors',
                    description: 'Check websites and public Uptime Kuma status pages; publishes up/down state as variables for flows and looks',
                    instructions: 'Availability monitors (no account or key needed).\n\n1. In the plugin settings define the monitors list (JSON): each http monitor carries slug, kind "http" and url; each Kuma monitor carries slug, kind "kuma", kumaBaseUrl and, when the public slug differs from the local one, kumaSlug. intervalSec and expectedStatus are optional.\n2. Example: [{"slug":"nas","kind":"http","url":"https://nas.local.home","intervalSec":60},{"slug":"home","kind":"kuma","kumaBaseUrl":"https://status.example.com"}]\n3. Use "Check monitor" for an immediate probe and the list widget to see them all. The variables uptime_<slug>_up/_status/_ms feed looks and flows; on a state change uptime_<slug>_transition is published.',
                },
            },
            author: 'BunDeck',
            apiVersion: CONTRACT_API_VERSION,
            engine: CONTRACT_ENGINE,
            category: 'integrations',
            permissions: ['http', 'network'],
            settingsSchema: {
                type: 'object',
                properties: {
                    monitors: {
                        type: 'array', title: 'Monitors (JSON list)',
                        description: 'JSON list of monitors: [{slug, kind:"http"|"kuma", url | kumaBaseUrl+kumaSlug, intervalSec?, expectedStatus?}]. Copy the example from the instructions.',
                        items: { type: 'object' },
                        default: [],
                        ui: { component: 'textarea', rows: 6, placeholder: '[{"slug":"nas","kind":"http","url":"https://nas.local.home","intervalSec":60}]' },
                        i18n: {
                            es: { title: 'Monitores (lista JSON)', description: 'Lista JSON de monitores: [{slug, kind:"http"|"kuma", url | kumaBaseUrl+kumaSlug, intervalSec?, expectedStatus?}]. Copia el ejemplo de las instrucciones.', placeholder: '[{"slug":"nas","kind":"http","url":"https://nas.local.home","intervalSec":60}]' },
                            en: { title: 'Monitors (JSON list)', description: 'JSON list of monitors: [{slug, kind:"http"|"kuma", url | kumaBaseUrl+kumaSlug, intervalSec?, expectedStatus?}]. Copy the example from the instructions.', placeholder: '[{"slug":"nas","kind":"http","url":"https://nas.local.home","intervalSec":60}]' },
                        },
                    },
                },
            },
            instructions: 'Availability monitors (no account or key needed).\n\n1. In the plugin settings define the monitors list (JSON): each http monitor carries slug, kind "http" and url; each Kuma monitor carries slug, kind "kuma", kumaBaseUrl and, when the public slug differs from the local one, kumaSlug. intervalSec and expectedStatus are optional.\n2. Example: [{"slug":"nas","kind":"http","url":"https://nas.local.home","intervalSec":60},{"slug":"home","kind":"kuma","kumaBaseUrl":"https://status.example.com"}]\n3. Use "Check monitor" for an immediate probe and the list widget to see them all. The variables uptime_<slug>_up/_status/_ms feed looks and flows; on a state change uptime_<slug>_transition is published.',
            widgets: [
                { id: 'monitors', kind: 'list', title: 'Monitors', description: 'Up/down state of every configured monitor', sourceAction: 'list', refreshMs: 60000 },
            ],
            actions: [
                {
                    id: 'check', name: 'Check monitor', icon: 'Activity',
                    description: 'Probe one monitor now (HTTP or Uptime Kuma) and publish its state variables',
                    i18n: { es: { name: 'Comprobar monitor', description: 'Comprueba un monitor ahora (HTTP o Uptime Kuma) y publica sus variables de estado' }, en: { name: 'Check monitor', description: 'Probe one monitor now (HTTP or Uptime Kuma) and publish its state variables' } },
                    surface: 'control',
                    dynamic: true,
                    pollMs: 60000,
                    timeoutMs: 15000,
                    states: [
                        { value: 'up', label: 'Up', icon: 'Check', i18n: { es: { label: 'Arriba' }, en: { label: 'Up' } } },
                        { value: 'down', label: 'Down', icon: 'TriangleAlert', i18n: { es: { label: 'Caído' }, en: { label: 'Down' } } },
                        { value: 'error', label: 'Error', icon: 'OctagonAlert', i18n: { es: { label: 'Error' }, en: { label: 'Error' } } },
                    ],
                    optionsFrom: { field: 'slug', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: { slug: slugProp },
                        required: ['slug'],
                    },
                },
                {
                    id: 'list', name: 'List monitors', icon: 'ListOrdered',
                    description: 'Health of every known monitor (re-probes only those whose interval elapsed); feeds the list widget and the slug picker',
                    i18n: { es: { name: 'Listar monitores', description: 'Salud de todos los monitores conocidos (recomprueba solo los que cumplieron su intervalo); alimenta el widget de lista y el selector de slug' }, en: { name: 'List monitors', description: 'Health of every known monitor (re-probes only those whose interval elapsed); feeds the list widget and the slug picker' } },
                    dynamic: true,
                    pollMs: 60000,
                    timeoutMs: 30000,
                    schema: { type: 'object', properties: {}, required: [] },
                },
            ],
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('check', this.checkMonitor.bind(this))
        handlers.set('list', this.listMonitors.bind(this))
        return handlers
    }

    private setting(key: string): string | null {
        try {
            const v = this.context.getSetting?.(key)
            return typeof v === 'string' && v.length > 0 ? v : null
        } catch {
            return null
        }
    }

    private monitors(): UptimeMonitor[] {
        return normalizeMonitors(this.setting('monitors'))
    }

    private requireMonitors(): UptimeMonitor[] {
        const list = this.monitors()
        if (list.length === 0) {
            throw new Error('Sin monitores configurados: define la lista "monitors" (JSON) en los ajustes del plugin Uptime (pestaña de ajustes del plugin). Ejemplo: [{"slug":"nas","kind":"http","url":"https://nas.local.home"}].')
        }
        return list
    }

    private async publishVar(name: string, value: boolean | number | string, type: 'bool' | 'numeric' | 'text'): Promise<void> {
        try {
            await getVariableStore().set(name, value, { scope: 'global', scopeId: '', type, source: 'action:uptime' })
        } catch {
            // Best-effort (same pattern as http.api-poll): no store, no block.
        }
    }

    private isDue(monitor: UptimeMonitor): boolean {
        const st = this.states.get(monitor.slug)
        if (!st || st.checkedAt === null) return true
        return this.now() - st.checkedAt >= monitor.intervalSec * 1000
    }

    private recordResult(monitor: UptimeMonitor, next: UptimeState): { state: UptimeState; transition: 'up' | 'down' | null } {
        const prev = this.states.get(monitor.slug)
        this.states.set(monitor.slug, next)
        let transition: 'up' | 'down' | null = null
        if (prev && prev.up !== null && next.up !== null && prev.up !== next.up) {
            transition = next.up ? 'up' : 'down'
        }
        return { state: next, transition }
    }

    private async publishState(monitor: UptimeMonitor, state: UptimeState, transition: 'up' | 'down' | null): Promise<void> {
        if (state.up === null) return
        const names = uptimeVarNames(monitor.slug)
        await this.publishVar(names.up, state.up, 'bool')
        if (state.status !== null) await this.publishVar(names.status, state.status, 'numeric')
        if (state.ms !== null) await this.publishVar(names.ms, state.ms, 'numeric')
        if (transition) await this.publishVar(names.transition, transition === 'up' ? 'down->up' : 'up->down', 'text')
    }

    private probeError(monitor: UptimeMonitor, error: string): { state: UptimeState; transition: null } {
        const prev = this.states.get(monitor.slug)
        const state: UptimeState = {
            slug: monitor.slug,
            kind: monitor.kind,
            up: prev?.up ?? null,
            status: prev?.status ?? null,
            ms: prev?.ms ?? null,
            checkedAt: prev?.checkedAt ?? null,
            error,
        }
        this.states.set(monitor.slug, state)
        return { state, transition: null }
    }

    private errorText(error: any): string {
        if (error instanceof Error && error.name === 'AbortError') return 'sin respuesta (timeout)'
        const msg = error instanceof Error ? error.message : String(error)
        return msg.slice(0, 200)
    }

    private async probeHttp(monitor: UptimeMonitor): Promise<{ up: boolean; status: number; ms: number }> {
        const started = this.now()
        let response = await fetchWithTimeout(monitor.url!, { method: 'HEAD' }, monitor.timeoutMs)
        if (response.status === 405 || response.status === 501) {
            response = await fetchWithTimeout(monitor.url!, { method: 'GET' }, monitor.timeoutMs)
        }
        const ms = Math.max(0, Math.round(this.now() - started))
        return { up: expectedMatches(response.status, monitor.expectedStatus), status: response.status, ms }
    }

    private async probeKuma(monitor: UptimeMonitor): Promise<{ up: boolean; status: number; ms: number }> {
        const started = this.now()
        const base = monitor.kumaBaseUrl!
        const slug = encodeURIComponent(monitor.kumaSlug ?? monitor.slug)
        const response = await fetchWithTimeout(`${base}/api/status-page/heartbeat/${slug}`, { method: 'GET' }, monitor.timeoutMs)
        if (!response.ok) {
            throw new Error(`Uptime Kuma respondió HTTP ${response.status} para el slug "${monitor.kumaSlug ?? monitor.slug}"`)
        }
        const json = await response.json().catch(() => null)
        const beats = parseKumaHeartbeats(json)
        const up = kumaPageUp(beats)
        if (up === null) {
            throw new Error(`Uptime Kuma no devolvió heartbeats para el slug "${monitor.kumaSlug ?? monitor.slug}": comprueba que la página de estado sea pública y el slug exista`)
        }
        const ms = Math.max(0, Math.round(this.now() - started))
        return { up, status: up ? 1 : 0, ms }
    }

    private async probe(monitor: UptimeMonitor): Promise<{ state: UptimeState; transition: 'up' | 'down' | null }> {
        try {
            const r = monitor.kind === 'kuma' ? await this.probeKuma(monitor) : await this.probeHttp(monitor)
            const next: UptimeState = {
                slug: monitor.slug, kind: monitor.kind, up: r.up, status: r.status, ms: r.ms, checkedAt: this.now(),
            }
            const rec = this.recordResult(monitor, next)
            await this.publishState(monitor, rec.state, rec.transition)
            return rec
        } catch (error) {
            return this.probeError(monitor, this.errorText(error))
        }
    }

    private stateOf(monitor: UptimeMonitor, transition: 'up' | 'down' | null): Record<string, any> {
        const st = this.states.get(monitor.slug)
        const up = st?.up ?? null
        return {
            slug: monitor.slug,
            kind: monitor.kind,
            up,
            status: st?.status ?? null,
            ms: st?.ms ?? null,
            checkedAt: st?.checkedAt ?? null,
            ...(st?.error ? { error: st.error } : {}),
            ...(transition ? { transition: transition === 'up' ? 'down->up' : 'up->down' } : {}),
        }
    }

    private async checkMonitor(params: any, _context: any): Promise<any> {
        const monitors = this.requireMonitors()
        const slug = normalizeSlug(params?.slug)
        if (!slug) {
            throw new Error(`La acción uptime.check requiere el parámetro "slug" (uno de: ${monitors.map((m) => m.slug).join(', ')}).`)
        }
        const monitor = monitors.find((m) => m.slug === slug)
        if (!monitor) {
            throw new Error(`Monitor "${slug}" no está en la lista monitors de los ajustes del plugin Uptime. Disponibles: ${monitors.map((m) => m.slug).join(', ')}.`)
        }
        const { transition } = await this.probe(monitor)
        const st = this.states.get(monitor.slug)!
        const state = st.up === true ? 'up' : st.up === false ? 'down' : 'error'
        this.context.log(st.error ? 'warn' : 'info', `uptime ${monitor.slug}: ${state}${st.error ? ` (${st.error})` : ''}`)
        return {
            success: true,
            ...this.stateOf(monitor, transition),
            state,
            value: st.up === null ? 'unknown' : st.up ? 'up' : 'down',
            label: monitor.slug,
            widget: { kind: 'text', value: st.up === null ? 'unknown' : st.up ? 'up' : 'down', label: monitor.slug },
        }
    }

    private async listMonitors(_params: any, _context: any): Promise<any> {
        const monitors = this.requireMonitors()
        for (const monitor of monitors) {
            if (this.isDue(monitor)) await this.probe(monitor)
        }
        const items = monitors.map((m) => {
            const s = this.stateOf(m, null)
            return {
                slug: m.slug,
                kind: m.kind,
                label: m.slug,
                value: s.up === null ? 'unknown' : s.up ? 'up' : 'down',
                up: s.up,
                status: s.status,
                ms: s.ms,
                ...(s.error ? { error: s.error } : {}),
            }
        })
        const upCount = items.filter((i) => i.up === true).length
        const downCount = items.filter((i) => i.up === false).length
        return {
            success: true,
            monitors: items,
            items,
            count: items.length,
            upCount,
            downCount,
            value: `${upCount}/${items.length} up`,
            label: 'monitors',
            options: items.map((i) => ({ value: i.slug, label: `${i.slug} (${i.value})` })),
            widget: { kind: 'list', value: `${upCount}/${items.length} up`, label: 'monitors', items },
        }
    }

    public dispose(): void {
        this.states.clear()
    }
}
