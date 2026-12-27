/**
 * files-select.test.ts — GET /api/v1/files/select + open-app/app-list wiring.
 * - The native dialog only exists in a local session: over a tunnel → an honest 501.
 * - The open-app manifest declares a valid optionsFrom (field in schema,
 *   existing sourceAction) and app-list travels with `q` only (forwardParams).
 */
import { describe, it, expect } from 'bun:test'
import { handleFiles } from '../api/files'
import { handlePlugins } from '../api/plugins'
import { markLanContext } from '../http/lan-guard'
import { validateManifest } from '../plugin-system/validator'
import { OpenAppPlugin } from '../plugins/open-app.plugin'

function makePlugin() {
  return new OpenAppPlugin({ log: () => {} })
}

function filesReq(method = 'GET', via: 'tunnel' | null = null) {
  const path = '/api/v1/files/select'
  const req = new Request(`http://localhost:3001${path}`, { method })
  if (via) markLanContext(req, { via, peerIp: null })
  return req
}

async function callFiles(method = 'GET', via: 'tunnel' | null = null) {
  const path = '/api/v1/files/select'
  const req = filesReq(method, via)
  const res = await handleFiles(req, {
    url: new URL(`http://localhost:3001${path}`),
    method,
    path,
    db: {} as any,
    services: {} as any,
  })
  if (!res) throw new Error('sin handler para GET /api/v1/files/select')
  return { status: res.status, body: await res.json().catch(() => null) }
}

describe('GET /api/v1/files/select', () => {
  it('por túnel responde 501 sesión-local (sin abrir diálogo)', async () => {
    const r = await callFiles('GET', 'tunnel')
    expect(r.status).toBe(501)
    expect(r.body?.success).toBe(false)
    expect(String(r.body?.error ?? '')).toMatch(/sesi.n local/i)
  })

  it('método no permitido → 405', async () => {
    const r = await callFiles('POST', null)
    expect(r.status).toBe(405)
  })

  it('sin túnel: en unix 501 honesto; en Windows no cuelga el test', async () => {
    if (process.platform !== 'win32') {
      const r = await callFiles('GET', null)
      expect(r.status).toBe(501)
      expect(r.body?.success).toBe(false)
    } else {
      // On Windows it would open the real dialog: do not call the handler here.
      expect(true).toBe(true)
    }
  })
})

describe('open-app :: optionsFrom path → app-list', () => {
  it('manifest válido: field existe en schema y sourceAction existe', () => {
    const manifest = makePlugin().getManifest() as any
    const v = validateManifest(manifest)
    expect(v.errors).toEqual([])
    expect(v.valid).toBe(true)
    const openApp = manifest.actions.find((a: any) => a.id === 'open-app')
    expect(openApp.optionsFrom).toMatchObject({ field: 'path', sourceAction: 'app-list' })
    expect(openApp.schema.properties.path).toBeDefined()
    const appList = manifest.actions.find((a: any) => a.id === 'app-list')
    expect(appList).toBeDefined()
    expect(appList.schema.properties.q).toBeDefined()
  })

  it('POST /api/v1/plugins/action-options ejecuta solo app-list y solo viaja q', async () => {
    const manifest = makePlugin().getManifest() as any
    const calls: any[] = []
    const services = {
      pluginLoader: {
        getPlugin: (id: string) => (id === 'open-app' ? { manifest, enabled: true } : undefined),
      },
      actionRunner: {
        executeAction: async (a: any) => {
          calls.push(a)
          return { success: true, result: { options: [{ value: 'C:\\x\\a.exe', label: 'A' }], count: 1 } }
        },
      },
    }
    const path = '/api/v1/plugins/action-options'
    const req = new Request(`http://localhost:3001${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginId: 'open-app', actionId: 'open-app', field: 'path', params: { q: 'note', junk: 'no-debe-viajar' } }),
    })
    const res = await handlePlugins(req, {
      url: new URL(`http://localhost:3001${path}`),
      method: 'POST',
      path,
      db: {} as any,
      services: services as any,
    })
    if (!res) throw new Error('sin handler para POST /api/v1/plugins/action-options')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.field).toBe('path')
    expect(calls).toHaveLength(1)
    expect(calls[0].type).toBe('open-app.app-list')
    expect(calls[0].parameters).toEqual({ q: 'note' })
  })
})
