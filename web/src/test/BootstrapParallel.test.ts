import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { useStreamDeck } from '../composables/useStreamDeck'

// Regression: boot used to make ~8 RTTs in strict cascade
// (/config → /profiles → settings → profile+pages → settings → buttons
// → plugins last). Now plugins goes in the background from the
// start and settings travel in parallel with their matching list.
// This test fails if loadProfiles becomes sequential again: it requires
// at least 2 fetches in flight at once and every endpoint touched.

const DELAY_MS = 40

function json(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as Response
}

describe('bootstrap paralelo (loadProfiles)', () => {
  let inFlight = 0
  let maxInFlight = 0
  let seen: string[] = []
  let realFetch: typeof fetch | undefined

  const route = (url: string): unknown => {
    if (url.endsWith('/config')) return { wsPort: 3003, apiPort: 3001, frontendPort: 3002 }
    if (url.includes('/api/v1/profiles/')) return { id: 'p1', name: 'P', data: {} }
    if (url.includes('/api/v1/profiles')) return [{ id: 'p1', name: 'P', data: {} }]
    if (url.includes('/api/v1/pages')) return [{ id: 'pg1', profile_id: 'p1', name: 'X', is_folder: 0, data: {} }]
    if (url.includes('/api/v1/buttons')) return [{ id: 'b1', page_id: 'pg1', position: 0, data: {} }]
    if (url.includes('/api/v1/plugins/actions')) {
      return [['shell', { manifest: { id: 'shell' }, enabled: true, actions: [['shell', { dynamic: false }]] }]]
    }
    if (url.includes('/api/v1/plugins')) return { installed: [], loaded: [], detailed: [] }
    if (url.includes('/api/v1/settings')) {
      if (url.includes('current.profile_id')) return { key: 'current.profile_id', value: 'p1' }
      return { key: 'current.page_id', value: 'pg1' }
    }
    if (url.includes('/devices/streamdeck/status')) return { isConnected: false }
    throw new Error(`ruta no mockeada: ${url}`)
  }

  beforeEach(() => {
    inFlight = 0
    maxInFlight = 0
    seen = []
    realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(typeof input === 'string' ? input : input?.url ?? input)
      seen.push(url)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await new Promise((r) => setTimeout(r, DELAY_MS))
        return json(route(url))
      } finally {
        inFlight -= 1
      }
    }) as any
    window.localStorage.clear()
  })

  afterEach(() => {
    if (realFetch) globalThis.fetch = realFetch
    vi.restoreAllMocks()
  })

  it('carga perfil, página, botones y acciones con peticiones en paralelo', async () => {
    const sd = useStreamDeck()
    await sd.loadProfiles()

    // Complete final state despite the parallelism.
    expect(sd.profiles.value).toHaveLength(1)
    expect(sd.currentProfile.value?.id).toBe('p1')
    expect(sd.currentPage.value?.id).toBe('pg1')
    expect(sd.currentButtons.value).toHaveLength(1)
    expect(sd.plugins.value.length).toBeGreaterThan(0)

    // Every boot endpoint was touched (not counting the HW's deferred
    // repaint, which runs on a 1 s setTimeout and is not awaited here).
    const has = (frag: string) => seen.some((u) => u.includes(frag))
    for (const frag of [
      '/config',
      '/api/v1/profiles',
      '/api/v1/pages',
      '/api/v1/buttons',
      '/api/v1/plugins/actions',
      '/api/v1/plugins',
      'current.profile_id',
      'current.page_id',
    ]) {
      expect(has(frag), `falta endpoint: ${frag}`).toBe(true)
    }

    // Real overlap: background plugins + settings in Promise.all.
    expect(maxInFlight).toBeGreaterThanOrEqual(2)

    sd.cleanup()
  })
})
