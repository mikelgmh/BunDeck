/**
 * clipboard-search.test.ts — historial con búsqueda (query + includeText),
 * lista de slots con filtro y búsqueda unificada desde el deck.
 */
import { describe, it, expect } from 'bun:test'
import { ClipboardPlugin } from '../plugins/clipboard.plugin'

function makePlugin(seed: Record<string, string> = {}) {
    const settings = new Map<string, string>()
    const plugin = new ClipboardPlugin({
        log: () => {},
        getSetting: (k: string) => settings.get(k) ?? null,
        setSetting: (k: string, v: string) => {
            settings.set(k, v)
        },
        deleteSetting: (k: string) => {
            settings.delete(k)
        },
    })
    const handlers = plugin.getActionHandlers()
    const save = handlers.get('save-slot')!
    const seedEntries = Object.entries(seed).map(([slot, text]) => save({ slot, text }, {}))
    return { plugin, handlers, settings, seedEntries }
}

describe('ClipboardPlugin búsqueda desde el deck', () => {
    it('manifiesto v1.1.0 con search + query en history/list-slots', () => {
        const { plugin } = makePlugin()
        const m = plugin.getManifest()
        expect(m.version).toBe('1.1.0')
        const ids = m.actions.map((a: any) => a.id)
        expect(ids).toContain('search')
        const byId = Object.fromEntries(m.actions.map((a: any) => [a.id, a]))
        expect(byId.history.schema.properties.query).toBeDefined()
        expect(byId.history.schema.properties.includeText).toBeDefined()
        expect(byId['list-slots'].schema.properties.query).toBeDefined()
        expect(byId.search.schema.properties.query).toBeDefined()
    })

    it('history filtra por query (insensible a mayúsculas)', async () => {
        const { handlers, seedEntries } = makePlugin({ firma: 'Atentamente, la firma', nota: 'texto neutro' })
        await Promise.all(seedEntries)
        const h = handlers.get('history')!
        const all: any = await h({ limit: 10 }, {})
        expect(all.count).toBe(2)
        const filtered: any = await h({ limit: 10, query: 'FIRMA' }, {})
        expect(filtered.count).toBe(1)
        expect(filtered.entries[0].preview).toMatch(/firma/i)
        expect(filtered.entries[0].text).toBeUndefined()
    })

    it('history con includeText devuelve el texto completo', async () => {
        const { handlers, seedEntries } = makePlugin({ firma: 'Atentamente, Ada' })
        await Promise.all(seedEntries)
        const h = handlers.get('history')!
        const res: any = await h({ limit: 10, includeText: true }, {})
        expect(res.entries[0].text).toBe('Atentamente, Ada')
    })

    it('list-slots filtra por nombre o contenido', async () => {
        const { handlers, seedEntries } = makePlugin({ firma: 'Atentamente, Ada', sql: 'SELECT 1' })
        await Promise.all(seedEntries)
        const l = handlers.get('list-slots')!
        const all: any = await l({}, {})
        expect(all.count).toBe(2)
        const byName: any = await l({ query: 'firm' }, {})
        expect(byName.count).toBe(1)
        expect(byName.slots[0].slot).toBe('firma')
        const byContent: any = await l({ query: 'select' }, {})
        expect(byContent.count).toBe(1)
        expect(byContent.slots[0].slot).toBe('sql')
    })

    it('search une slots e historial y exige query', async () => {
        const { handlers, seedEntries } = makePlugin({ firma: 'Atentamente, Ada' })
        await Promise.all(seedEntries)
        const s = handlers.get('search')!
        await expect(s({ limit: 5 }, {})).rejects.toThrow(/query/)
        const res: any = await s({ query: 'ada', limit: 5, includeText: true }, {})
        expect(res.count).toBeGreaterThanOrEqual(1)
        expect(res.query).toBe('ada')
        expect(res.slotsMatched + res.historyMatched).toBe(res.count)
        expect(res.matches[0].text).toContain('Ada')
    })
})
