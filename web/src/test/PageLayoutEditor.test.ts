/**
 * PageLayoutEditor — tarea 5 a nivel BunDeckApp: entrar a editar el layout
 * `phone`, mover un widget (vía layout-change del StageBoard) y verificar
 * el payload guardado: `layouts.phone.at[id]` actualizado en el PUT de
 * página y NINGÚN PUT a /buttons (la base no se toca). Salir restaura la
 * vista base; borrar el layout lo elimina del payload (con confirmación).
 *
 * Montaje completo con daemon simulado (patrón Kiosk.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import StageBoard from '../components/bundeck/StageBoard.vue'

interface FetchCall { url: string; method: string; body: any }
const calls: FetchCall[] = []

const pageRow = {
  id: 'page1', profile_id: 'prof1', name: 'Libre', order_idx: 0, is_folder: 0,
  grid_cols: 8, grid_rows: 4,
  data: JSON.stringify({
    layoutMode: 'gridstack',
    layouts: { phone: { cols: 4, rows: 8, scroll: true, at: { wa: [0, 0, 2, 1], wb: [2, 0, 2, 1] } } },
  }),
}
const buttonRows = [
  { id: 'wa', page_id: 'page1', position: 0, x: 0, y: 0, w: 2, h: 1, data: { label: 'A', actions: [] } },
  { id: 'wb', page_id: 'page1', position: 1, x: 2, y: 0, w: 2, h: 1, data: { label: 'B', actions: [] } },
]

function fetchPayload(url: string): any {
  const u = String(url)
  if (u.endsWith('/config')) return { apiPort: 3001, wsPort: 3003, frontendPort: 3002 }
  if (u.includes('/assignments')) return { assignments: {} }
  if (u.includes('/pages/page1')) return pageRow
  if (u.includes('/pages?profileId=')) return [pageRow]
  if (u.includes('/buttons?pageId=')) return buttonRows
  if (u.includes('/devices/streamdeck/status')) return { isConnected: false }
  if (u.includes('/devices')) return []
  if (u.includes('/plugins/actions')) return []
  if (/\/plugins(\?|$)/.test(u)) return { detailed: [] }
  if (u.includes('/profiles/prof1')) return { id: 'prof1', name: 'P', data: { isDefault: true } }
  if (u.endsWith('/profiles')) return [{ id: 'prof1', name: 'P', data: { isDefault: true, gridCols: 8, gridRows: 4 } }]
  if (u.includes('/settings')) return {}
  if (u.includes('/version')) return { version: '0.0.0-test' }
  if (u.includes('/remote/status')) return { deviceId: 'd', relay: { url: '', status: 'disabled' }, pending: 0, trusted: 0, policy: [] }
  if (u.includes('/remote/devices')) return { devices: [] }
  return {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('BunDeckApp: edición de layout por dispositivo (payload)', () => {
  let origLocation: string

  beforeEach(() => {
    origLocation = window.location.href
    calls.length = 0
    localStorage.clear()
    localStorage.setItem('bundeck:welcome-seen', '1')
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      const method = String(init?.method ?? 'GET').toUpperCase()
      let body: any = null
      if (init?.body) { try { body = JSON.parse(String(init.body)) } catch { body = String(init.body) } }
      calls.push({ url: String(url), method, body })
      // PUT de página: devolver la página actualizada (data como objeto).
      if (method === 'PUT' && String(url).includes('/pages/page1')) {
        return {
          ok: true, status: 200,
          json: async () => ({ ...pageRow, data: body?.data ?? pageRow.data }),
          text: async () => '',
        } as any
      }
      return {
        ok: true, status: 200,
        json: async () => fetchPayload(url),
        text: async () => '',
      } as any
    }))
    try {
      HTMLMediaElement.prototype.play = (async () => {}) as never
      HTMLMediaElement.prototype.pause = (() => {}) as never
    } catch { /* noop */ }
    vi.stubGlobal('WebSocket', class {
      onopen: ((...args: any[]) => void) | null = null
      onclose: ((...args: any[]) => void) | null = null
      onmessage: ((...args: any[]) => void) | null = null
      send() {}
      close() {}
    })
    if (typeof (HTMLDialogElement.prototype as any).showModal !== 'function') {
      ;(HTMLDialogElement.prototype as any).showModal = function (this: any) { this.setAttribute('open', '') }
    }
    if (typeof (HTMLDialogElement.prototype as any).close !== 'function') {
      ;(HTMLDialogElement.prototype as any).close = function (this: any) { this.removeAttribute('open') }
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', origLocation)
  })

  const pagePuts = () => calls.filter((c) => c.method === 'PUT' && c.url.includes('/pages/page1'))
  const buttonPuts = () => calls.filter((c) => c.method === 'PUT' && c.url.includes('/buttons/'))

  it('mover en edición guarda layouts.phone.at y no toca los widgets base; salir y borrar funcionan', async () => {
    const { default: BunDeckApp } = await import('../components/bundeck/BunDeckApp.vue')
    const wrapper = mount(BunDeckApp, { attachTo: document.body })
    await flushPromises(); await flushPromises(); await flushPromises()
    const stage = wrapper.findComponent(StageBoard)
    expect(stage.exists()).toBe(true)
    expect(stage.props('currentPage')?.id).toBe('page1')
    expect(stage.props('editingLayoutKey') ?? null).toBeNull()

    // Entrar a editar el layout phone (ya existe en la página fixture).
    await stage.vm.$emit('layout-edit-start', 'phone')
    await flushPromises()
    expect(stage.props('editingLayoutKey')).toBe('phone')

    // Mover `wa` dentro del layout (como haría el dragstop de GridStack).
    await stage.vm.$emit('layout-change', [{ id: 'wa', x: 1, y: 2, w: 2, h: 1 }])
    await sleep(500)
    await flushPromises()

    const puts = pagePuts()
    expect(puts.length).toBeGreaterThanOrEqual(1)
    const lastData = puts[puts.length - 1].body.data
    expect(lastData.layouts.phone.at.wa).toEqual([1, 2, 2, 1])
    expect(lastData.layouts.phone.at.wb).toEqual([2, 0, 2, 1])
    expect(lastData.layoutMode).toBe('gridstack')
    // La base no se tocó: ningún PUT a /buttons durante la edición.
    expect(buttonPuts()).toHaveLength(0)

    // Salir: vuelve la base (prop null) sin recargar la página.
    await stage.vm.$emit('layout-edit-exit')
    await flushPromises()
    expect(stage.props('editingLayoutKey') ?? null).toBeNull()

    // Borrar el layout: confirmación de la casa y fuera del payload.
    await stage.vm.$emit('layout-delete', 'phone')
    await flushPromises()
    const confirmBtn = wrapper.find('dialog.bd-confirm button.bd-pri')
    expect(confirmBtn.exists()).toBe(true)
    await confirmBtn.trigger('click')
    await flushPromises(); await flushPromises()
    const afterDelete = pagePuts()
    const lastLayouts = afterDelete[afterDelete.length - 1].body.data.layouts
    expect(lastLayouts.phone).toBeUndefined()
    wrapper.unmount()
  }, 20000)
})
