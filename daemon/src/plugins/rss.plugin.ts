/**
 * Native RSS Plugin
 * Refreshes configured RSS 2.0 / Atom feeds and serves the latest
 * items from memory for widgets, looks and flows. No account, no key.
 *
 * No XML library exists in the daemon dependency tree (verified in
 * package.json: no fast-xml-parser / rss-parser), so parsing uses the
 * minimal hand-written parser below: item/entry blocks with title,
 * link, date and summary, CDATA unwrapping and entity decoding, item
 * and byte caps. It is deliberately not a general XML parser.
 *
 * Configuration: the `feeds` plugin setting holds a JSON list
 * (textarea in settings, same pattern as http.api-poll mappings):
 *   [{ "name": "tech-news", "url": "https://example.com/feed.xml",
 *      "intervalSec": 900 }]
 * `name` is the local feed id ([a-z][a-z0-9_-]{0,23}).
 *
 * Polling: no background timers. `refresh` is a dynamic action
 * (pollMs in the manifest): without `feed` it refreshes only feeds
 * whose intervalSec elapsed (or never fetched); with `feed` it
 * forces that one. `latest` serves the in-memory items and fetches
 * once when a feed has never been refreshed.
 *
 * Variables (VariableStore names cannot contain dots, so dotted
 * design names are published with underscores):
 *   rss_<feed>_count        numeric  items currently held
 *   rss_<feed>_latestTitle  text     title of the newest item
 * On a feed error the last published variables and items are kept;
 * the error is reported per feed and never crashes the plugin.
 *
 * Transport: fetch with a 10s timeout and a 2 MB response cap.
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

export const RSS_TIMEOUT_MS = 10000
export const RSS_MAX_BYTES = 2 * 1024 * 1024
export const RSS_MAX_ITEMS = 50
export const RSS_DEFAULT_INTERVAL_SEC = 900
export const RSS_MAX_FEEDS = 50

const NAME_RE = /^[a-z][a-z0-9_-]{0,23}$/

export interface RssFeed {
    name: string
    url: string
    intervalSec: number
}

export interface RssItem {
    title: string
    link: string | null
    date: string | null
    dateRaw: string | null
    summary: string
}

export interface RssFeedState {
    name: string
    items: RssItem[]
    fetchedAt: number | null
    error?: string
}

/** Normalize a feed name (lowercase, [a-z][a-z0-9_-]{0,23}). Null when unusable. Pure. */
export function normalizeFeedName(raw: unknown): string | null {
    const s = String(raw ?? '').trim().toLowerCase()
    return NAME_RE.test(s) ? s : null
}

/** Variable names published for a feed (VariableStore rejects '-'; sanitized to '_'). Pure. */
export function rssVarNames(feed: string): { count: string; latestTitle: string } {
    const clean = String(feed).replace(/[^A-Za-z0-9_]/g, '_')
    return {
        count: `rss_${clean}_count`,
        latestTitle: `rss_${clean}_latestTitle`,
    }
}

/** Accept an array or a JSON string of feeds; skip unusable entries. Pure. */
export function normalizeFeeds(input: unknown): RssFeed[] {
    let list: unknown = input
    if (typeof list === 'string') {
        const s = list.trim()
        if (!s) return []
        try { list = JSON.parse(s) } catch { return [] }
    }
    if (!Array.isArray(list)) return []
    const out: RssFeed[] = []
    const seen = new Set<string>()
    for (const e of list) {
        if (!e || typeof e !== 'object') continue
        const name = normalizeFeedName((e as any).name)
        const url = String((e as any).url ?? '').trim()
        if (!name || seen.has(name) || !/^https?:\/\//i.test(url)) continue
        const intervalRaw = Number((e as any).intervalSec)
        const intervalSec = Number.isFinite(intervalRaw) && intervalRaw >= 60 && intervalRaw <= 86400
            ? Math.round(intervalRaw)
            : RSS_DEFAULT_INTERVAL_SEC
        seen.add(name)
        out.push({ name, url, intervalSec })
        if (out.length >= RSS_MAX_FEEDS) break
    }
    return out
}

// ---------- minimal XML feed parser (RSS 2.0 + Atom) ----------

const NAMED_ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
}

/** Decode XML entities (named + numeric). Pure. */
export function decodeEntities(text: string): string {
    return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
        if (body.startsWith('#x') || body.startsWith('#X')) {
            const code = parseInt(body.slice(2), 16)
            return Number.isFinite(code) ? String.fromCodePoint(code) : whole
        }
        if (body.startsWith('#')) {
            const code = parseInt(body.slice(1), 10)
            return Number.isFinite(code) ? String.fromCodePoint(code) : whole
        }
        return NAMED_ENTITIES[body] ?? whole
    })
}

/**
 * Text content of an XML fragment: CDATA sections are unwrapped raw
 * (no entity decoding inside), the rest is entity-decoded and inner
 * tags stripped. Pure.
 */
export function xmlInnerText(raw: string): string {
    const cdata: string[] = []
    const withoutCdata = String(raw).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, inner: string) => {
        cdata.push(inner)
        return `\u0000${cdata.length - 1}\u0000`
    })
    // Strip tags, decode entities, then strip once more: escaped HTML
    // in summaries (&lt;p&gt;...) becomes real tags after decoding, while
    // CDATA content is still protected by its placeholder at this point.
    const decoded = decodeEntities(withoutCdata.replace(/<[^>]*>/g, '')).replace(/<[^>]*>/g, '')
    return decoded
        .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => cdata[Number(i)] ?? '')
        .replace(/\s+/g, ' ')
        .trim()
}

/** Attribute value in a tag's attribute string. Pure. */
function attrValue(attrs: string, name: string): string | null {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs)
    if (!m) return null
    return decodeEntities(m[1] ?? m[2] ?? '').trim()
}

/** First `<tag ...>inner</tag>` (or self-closing) in a block. Pure. */
function findTag(block: string, tag: string): { attrs: string; inner: string } | null {
    const selfClosing = new RegExp(`<${tag}\\b([^>]*?)/>`, 'i').exec(block)
    const paired = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}\\s*>`, 'i').exec(block)
    if (paired && (!selfClosing || paired.index <= selfClosing.index)) {
        return { attrs: paired[1] ?? '', inner: paired[2] ?? '' }
    }
    if (selfClosing) return { attrs: selfClosing[1] ?? '', inner: '' }
    return null
}

function firstText(block: string, tags: string[]): string {
    for (const t of tags) {
        const found = findTag(block, t)
        if (found) {
            const text = xmlInnerText(found.inner)
            if (text) return text
        }
    }
    return ''
}

function entryLink(block: string): string | null {
    const linkRe = /<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link\s*>)/gi
    let m: RegExpExecArray | null
    let fallback: string | null = null
    while ((m = linkRe.exec(block)) !== null) {
        const attrs = m[1] ?? ''
        const href = attrValue(attrs, 'href')
        const rel = (attrValue(attrs, 'rel') ?? '').toLowerCase()
        if (href) {
            if (rel === 'alternate' || rel === '') return href
            if (!fallback) fallback = href
            continue
        }
        const text = xmlInnerText(m[2] ?? '')
        if (text) return text
    }
    return fallback
}

function parseItemBlock(block: string): RssItem {
    const title = firstText(block, ['title'])
    const dateRaw = firstText(block, ['pubDate', 'published', 'updated', 'dc:date', 'date'])
    let date: string | null = null
    if (dateRaw) {
        const t = Date.parse(dateRaw)
        if (Number.isFinite(t)) date = new Date(t).toISOString()
    }
    const summaryRaw = firstText(block, ['description', 'summary', 'content:encoded', 'content'])
    return {
        title,
        link: entryLink(block),
        date,
        dateRaw: dateRaw || null,
        summary: summaryRaw.length > 300 ? `${summaryRaw.slice(0, 300).trim()}…` : summaryRaw,
    }
}

/**
 * Parse an RSS 2.0 or Atom document into items (capped). Throws a
 * readable error when the document has no feed root. Pure.
 */
export function parseFeed(xml: unknown, maxItems: number = RSS_MAX_ITEMS): RssItem[] {
    const text = String(xml ?? '')
    if (!/<(rss|feed|channel|rdf)\b/i.test(text)) {
        throw new Error('El documento no parece un feed RSS/Atom válido (sin raíz <rss> ni <feed>): comprueba la URL de la fuente')
    }
    const blocks: string[] = []
    const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi
    let m: RegExpExecArray | null
    while ((m = itemRe.exec(text)) !== null) blocks.push(m[1] ?? '')
    if (blocks.length === 0) {
        const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry\s*>/gi
        while ((m = entryRe.exec(text)) !== null) blocks.push(m[1] ?? '')
    }
    const cap = Number.isFinite(maxItems) && maxItems > 0 ? Math.floor(maxItems) : RSS_MAX_ITEMS
    return blocks.slice(0, cap).map(parseItemBlock)
}

// ---------- transport ----------

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        return await fetch(url, {
            method: 'GET',
            headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5' },
            signal: controller.signal,
        })
    } finally {
        clearTimeout(timer)
    }
}

/** Read a response body up to maxBytes; throws when the cap is exceeded. */
async function readBodyCapped(response: Response, maxBytes: number): Promise<string> {
    const declared = Number(response.headers?.get?.('content-length') ?? NaN)
    if (Number.isFinite(declared) && declared > maxBytes) {
        throw new Error(`La respuesta supera el tope de ${Math.round(maxBytes / 1024)} KB`)
    }
    const body: any = (response as any).body
    if (body && typeof body.getReader === 'function') {
        const reader = body.getReader()
        const chunks: Uint8Array[] = []
        let total = 0
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            total += value?.length ?? 0
            if (total > maxBytes) {
                try { await reader.cancel() } catch { /* best effort */ }
                throw new Error(`La respuesta supera el tope de ${Math.round(maxBytes / 1024)} KB`)
            }
            if (value) chunks.push(value)
        }
        const merged = new Uint8Array(total)
        let offset = 0
        for (const c of chunks) { merged.set(c, offset); offset += c.length }
        return new TextDecoder().decode(merged)
    }
    const text = await response.text()
    if (text.length > maxBytes) throw new Error(`La respuesta supera el tope de ${Math.round(maxBytes / 1024)} KB`)
    return text
}

export class RssPlugin {
    private context: PluginContext
    private states = new Map<string, RssFeedState>()
    private now: () => number

    constructor(context: PluginContext, deps: { now?: () => number } = {}) {
        this.context = context
        this.now = deps.now ?? Date.now
    }

    public getManifest() {
        const feedProp = {
            type: 'string', title: 'Feed name',
            description: 'Feed id defined in the plugin settings feeds list',
            ui: { component: 'input', type: 'text', placeholder: 'tech-news' },
            i18n: {
                es: { title: 'Nombre de la fuente', description: 'Identificador de la fuente definido en la lista feeds de ajustes', placeholder: 'tech-news' },
                en: { title: 'Feed name', description: 'Feed id defined in the plugin settings feeds list', placeholder: 'tech-news' },
            },
        }
        return {
            id: 'rss',
            name: 'RSS feeds',
            version: '1.0.0',
            description: 'Refresh RSS/Atom feeds and show the latest headlines on keys and widgets',
            i18n: {
                es: {
                    name: 'Fuentes RSS',
                    description: 'Actualiza fuentes RSS/Atom y muestra los últimos titulares en teclas y widgets',
                    instructions: 'Fuentes RSS (sin cuenta).\n\n1. En los ajustes del plugin define la lista feeds (JSON): cada fuente lleva name (id local) y url; intervalSec es opcional.\n2. Ejemplo: [{"name":"tech-news","url":"https://example.com/feed.xml","intervalSec":900}]\n3. Usa "Actualizar fuentes" para descargar y el widget de lista para leer los titulares. Las variables rss_<fuente>_count y rss_<fuente>_latestTitle se publican tras cada actualización correcta.',
                },
                en: {
                    name: 'RSS feeds',
                    description: 'Refresh RSS/Atom feeds and show the latest headlines on keys and widgets',
                    instructions: 'RSS feeds (no account needed).\n\n1. In the plugin settings define the feeds list (JSON): each feed carries name (local id) and url; intervalSec is optional.\n2. Example: [{"name":"tech-news","url":"https://example.com/feed.xml","intervalSec":900}]\n3. Use "Refresh feeds" to download and the list widget to read headlines. The variables rss_<feed>_count and rss_<feed>_latestTitle are published after every successful refresh.',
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
                    feeds: {
                        type: 'array', title: 'Feeds (JSON list)',
                        description: 'JSON list of feeds: [{name, url, intervalSec?}]. Copy the example from the instructions.',
                        items: { type: 'object' },
                        default: [],
                        ui: { component: 'textarea', rows: 6, placeholder: '[{"name":"tech-news","url":"https://example.com/feed.xml","intervalSec":900}]' },
                        i18n: {
                            es: { title: 'Fuentes (lista JSON)', description: 'Lista JSON de fuentes: [{name, url, intervalSec?}]. Copia el ejemplo de las instrucciones.', placeholder: '[{"name":"tech-news","url":"https://example.com/feed.xml","intervalSec":900}]' },
                            en: { title: 'Feeds (JSON list)', description: 'JSON list of feeds: [{name, url, intervalSec?}]. Copy the example from the instructions.', placeholder: '[{"name":"tech-news","url":"https://example.com/feed.xml","intervalSec":900}]' },
                        },
                    },
                },
            },
            instructions: 'RSS feeds (no account needed).\n\n1. In the plugin settings define the feeds list (JSON): each feed carries name (local id) and url; intervalSec is optional.\n2. Example: [{"name":"tech-news","url":"https://example.com/feed.xml","intervalSec":900}]\n3. Use "Refresh feeds" to download and the list widget to read headlines. The variables rss_<feed>_count and rss_<feed>_latestTitle are published after every successful refresh.',
            widgets: [
                { id: 'latest', kind: 'list', title: 'Latest headlines', description: 'Newest items of one feed, titles link to the article', sourceAction: 'latest', refreshMs: 300000 },
            ],
            actions: [
                {
                    id: 'refresh', name: 'Refresh feeds', icon: 'RefreshCw',
                    description: 'Download and parse feeds now (one feed when feed is given, otherwise only those due)',
                    i18n: { es: { name: 'Actualizar fuentes', description: 'Descarga y parsea las fuentes ahora (una si se indica feed; si no, solo las que tocan)' }, en: { name: 'Refresh feeds', description: 'Download and parse feeds now (one feed when feed is given, otherwise only those due)' } },
                    dynamic: true,
                    pollMs: 60000,
                    timeoutMs: 30000,
                    states: [
                        { value: 'ok', label: 'OK', icon: 'Check', i18n: { es: { label: 'OK' }, en: { label: 'OK' } } },
                        { value: 'error', label: 'Error', icon: 'TriangleAlert', i18n: { es: { label: 'Error' }, en: { label: 'Error' } } },
                    ],
                    optionsFrom: { field: 'feed', sourceAction: 'feed-list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            feed: {
                                ...feedProp,
                                description: 'Feed to force-refresh now; empty refreshes every due feed',
                                i18n: {
                                    es: { title: 'Nombre de la fuente', description: 'Fuente a actualizar ahora forzando; vacío actualiza solo las que tocan', placeholder: 'tech-news' },
                                    en: { title: 'Feed name', description: 'Feed to force-refresh now; empty refreshes every due feed', placeholder: 'tech-news' },
                                },
                            },
                        },
                        required: [],
                    },
                },
                {
                    id: 'latest', name: 'Latest headlines', icon: 'Rss',
                    description: 'Current items of one feed held in memory (fetches once if never refreshed)',
                    i18n: { es: { name: 'Últimos titulares', description: 'Elementos actuales de una fuente guardados en memoria (descarga una vez si nunca se actualizó)' }, en: { name: 'Latest headlines', description: 'Current items of one feed held in memory (fetches once if never refreshed)' } },
                    dynamic: true,
                    pollMs: 300000,
                    timeoutMs: 15000,
                    optionsFrom: { field: 'feed', sourceAction: 'feed-list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            feed: feedProp,
                            count: {
                                type: 'number', title: 'Item count',
                                description: 'How many headlines to return (1-20, default 5)',
                                minimum: 1, maximum: 20, default: 5,
                                ui: { component: 'input', type: 'number', placeholder: '5' },
                                i18n: {
                                    es: { title: 'Número de titulares', description: 'Cuántos titulares devolver (1-20, por defecto 5)', placeholder: '5' },
                                    en: { title: 'Item count', description: 'How many headlines to return (1-20, default 5)', placeholder: '5' },
                                },
                            },
                        },
                        required: ['feed'],
                    },
                },
                {
                    id: 'feed-list', name: 'List feeds', icon: 'ListOrdered',
                    description: 'Configured feed names as picker options',
                    i18n: { es: { name: 'Listar fuentes', description: 'Nombres de las fuentes configuradas como opciones del selector' }, en: { name: 'List feeds', description: 'Configured feed names as picker options' } },
                    hidden: true,
                    schema: { type: 'object', properties: {}, required: [] },
                },
            ],
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('refresh', this.refreshFeeds.bind(this))
        handlers.set('latest', this.latestItems.bind(this))
        handlers.set('feed-list', this.feedList.bind(this))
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

    private feeds(): RssFeed[] {
        return normalizeFeeds(this.setting('feeds'))
    }

    private requireFeeds(): RssFeed[] {
        const list = this.feeds()
        if (list.length === 0) {
            throw new Error('Sin fuentes RSS configuradas: define la lista "feeds" (JSON) en los ajustes del plugin RSS. Ejemplo: [{"name":"tech-news","url":"https://example.com/feed.xml"}].')
        }
        return list
    }

    private findFeed(feeds: RssFeed[], raw: unknown): RssFeed {
        const name = normalizeFeedName(raw)
        if (!name) {
            throw new Error(`La acción RSS requiere el parámetro "feed" (una de: ${feeds.map((f) => f.name).join(', ')}).`)
        }
        const feed = feeds.find((f) => f.name === name)
        if (!feed) {
            throw new Error(`Fuente RSS "${name}" no está en la lista feeds de los ajustes del plugin RSS. Disponibles: ${feeds.map((f) => f.name).join(', ')}.`)
        }
        return feed
    }

    private async publishState(feed: RssFeed, state: RssFeedState): Promise<void> {
        try {
            const store = getVariableStore()
            const names = rssVarNames(feed.name)
            await store.set(names.count, state.items.length, { scope: 'global', scopeId: '', type: 'numeric', source: 'action:rss' })
            await store.set(names.latestTitle, state.items[0]?.title ?? '', { scope: 'global', scopeId: '', type: 'text', source: 'action:rss' })
        } catch {
            // Best-effort (same pattern as http.api-poll): no store, no block.
        }
    }

    private isDue(feed: RssFeed): boolean {
        const st = this.states.get(feed.name)
        if (!st || st.fetchedAt === null) return true
        return this.now() - st.fetchedAt >= feed.intervalSec * 1000
    }

    private errorText(error: any): string {
        if (error instanceof Error && error.name === 'AbortError') return 'sin respuesta (timeout)'
        const msg = error instanceof Error ? error.message : String(error)
        if (/ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|ETIMEDOUT|fetch failed|network/i.test(msg)) {
            return `No se pudo alcanzar la fuente: ${msg.slice(0, 160)}`
        }
        return msg.slice(0, 200)
    }

    private async refreshFeed(feed: RssFeed): Promise<{ name: string; ok: boolean; count: number; error?: string }> {
        const prev = this.states.get(feed.name)
        try {
            const response = await fetchWithTimeout(feed.url, RSS_TIMEOUT_MS)
            if (!response.ok) {
                throw new Error(`La fuente respondió HTTP ${response.status}: comprueba la URL del feed`)
            }
            const xml = await readBodyCapped(response, RSS_MAX_BYTES)
            const items = parseFeed(xml)
            const state: RssFeedState = { name: feed.name, items, fetchedAt: this.now() }
            this.states.set(feed.name, state)
            await this.publishState(feed, state)
            this.context.log('info', `rss ${feed.name}: ${items.length} elementos actualizados`)
            return { name: feed.name, ok: true, count: items.length }
        } catch (error) {
            const message = this.errorText(error)
            const state: RssFeedState = {
                name: feed.name,
                items: prev?.items ?? [],
                fetchedAt: prev?.fetchedAt ?? null,
                error: message,
            }
            this.states.set(feed.name, state)
            this.context.log('warn', `rss ${feed.name}: error al actualizar (${message})`)
            return { name: feed.name, ok: false, count: state.items.length, error: message }
        }
    }

    private async refreshFeeds(params: any, _context: any): Promise<any> {
        const feeds = this.requireFeeds()
        const rawFeed = typeof params?.feed === 'string' ? params.feed.trim() : ''
        let results: Array<{ name: string; ok: boolean; count: number; error?: string }>
        if (rawFeed) {
            results = [await this.refreshFeed(this.findFeed(feeds, rawFeed))]
        } else {
            results = []
            for (const feed of feeds) {
                if (this.isDue(feed)) results.push(await this.refreshFeed(feed))
            }
        }
        const errors = results.filter((r) => !r.ok)
        const state = errors.length === 0 ? 'ok' : results.length > 0 && errors.length === results.length ? 'error' : 'ok'
        return {
            success: true,
            state,
            feeds: results,
            refreshed: results.filter((r) => r.ok).length,
            errors,
            value: errors.length === 0 ? 'ok' : `${errors.length} feed(s) con error`,
            label: 'rss',
        }
    }

    private async latestItems(params: any, _context: any): Promise<any> {
        const feeds = this.requireFeeds()
        const feed = this.findFeed(feeds, params?.feed)
        let state = this.states.get(feed.name)
        if (!state || state.fetchedAt === null) {
            await this.refreshFeed(feed)
            state = this.states.get(feed.name)
        }
        const countRaw = Number(params?.count)
        const count = Number.isFinite(countRaw) && countRaw >= 1 && countRaw <= 20 ? Math.round(countRaw) : 5
        const items = (state?.items ?? []).slice(0, count)
        const widgetItems = items.map((i) => ({
            title: i.title,
            label: i.title,
            value: i.link ?? '',
            url: i.link,
            date: i.date,
            summary: i.summary,
        }))
        const first = items[0]
        return {
            success: true,
            feed: feed.name,
            count: items.length,
            items,
            ...(state?.error ? { error: state.error } : {}),
            value: first?.title ?? '',
            label: feed.name,
            widget: { kind: 'list', value: first?.title ?? '', label: feed.name, items: widgetItems },
        }
    }

    private async feedList(_params: any, _context: any): Promise<any> {
        const feeds = this.requireFeeds()
        return {
            success: true,
            feeds: feeds.map((f) => f.name),
            options: feeds.map((f) => ({ value: f.name, label: f.name })),
        }
    }

    public dispose(): void {
        this.states.clear()
    }
}
