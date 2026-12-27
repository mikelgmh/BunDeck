/**
 * useDevices - Logical devices and per-profile screens.
 *
 * - Types + pure checkPageCompatibility rule (mirror of daemon/src/devices.ts).
 * - Store: device list, current-profile assignments and physical HW
 *   state detected (for the "detect first" deck-size step).
 */
import { ref } from 'vue'

export type DeviceKind = 'deck' | 'keypad' | 'phone' | 'tablet' | 'browser'
export type DevicePageLayout = 'classic' | 'gridstack'

/** Device origin (the UI no longer creates devices by hand). */
export type DeviceSource = 'hardware' | 'browser' | 'manual'

/** Capture modes of a keypad (see useKeypads.ts). */
export type KeypadCaptureMode = 'exclusive' | 'shared' | 'hotkey'

export interface LogicalDevice {
  id: string
  name: string
  kind: DeviceKind
  model: string | null
  cols: number | null
  rows: number | null
  hw_path: string | null
  created_at?: number
  updated_at?: number
  /** Effective size resolved by the daemon (individual GET). */
  effectiveSize?: { cols: number; rows: number } | null
  /** Connected now over WS? (daemon unified list). */
  online?: boolean
  /** Origin: detected hardware, accepted browser or inherited row. */
  source?: DeviceSource
  lastSeen?: number | null
  // ---- Keypads (kind 'keypad'; see contract in useKeypads.ts) ----
  hw_vid?: string | null
  hw_pid?: string | null
  hw_serial?: string | null
  capture_mode?: KeypadCaptureMode | null
  swallow?: boolean | null
  layout_model?: string | null
  /** Map usage("0x..")->position; the daemon stores it as JSON. */
  layout_map?: Record<string, number> | null
  // ---- Virtual Deck de usuario (item 241; kind 'deck', id virtual-deck-*) ----
  virtualDeck?: boolean
  virtualModel?: string | null
  enabled?: boolean
  paused?: boolean
  opacityRest?: number
  alwaysOnTop?: boolean
  scale?: string | null
  autostart?: boolean
}

/** ¿Es un Virtual Deck de usuario (item 241)? Nunca el simulador dev
 *  (`virtual-plus-*`, item 234) ni el hardware físico. */
export function isVirtualDeckDeviceId(deviceId: string | null | undefined): boolean {
  const id = String(deviceId ?? '')
  return id.startsWith('virtual-deck-') && id.length > 'virtual-deck-'.length
}

export interface DeckModel {
  id: string
  label: string
  cols: number
  rows: number
  /** Number of physical encoders/dials (absent/0 = no dials). */
  encoders?: number
  /** Number of physical LCD segments/touch strips. */
  lcdSegments?: number
}

export const DECK_MODELS: DeckModel[] = [
  { id: 'mini', label: 'Stream Deck Mini', cols: 3, rows: 2 },
  { id: 'mk2', label: 'Stream Deck MK.2', cols: 5, rows: 3 },
  { id: 'neo', label: 'Stream Deck Neo', cols: 4, rows: 2 },
  { id: 'xl', label: 'Stream Deck XL', cols: 8, rows: 4 },
  // Mirror of daemon/src/devices.ts (lib 7.9.0 DEVICE_MODEL_INFO):
  // + 4x2 with 4 dials and a strip, + XL 9x4 with 6 and a strip, Studio block
  // 16x2 with 2 dials and no strip, Galleon 3x4 with 2 dials.
  { id: 'plus', label: 'Stream Deck +', cols: 4, rows: 2, encoders: 4, lcdSegments: 1 },
  { id: 'plus-xl', label: 'Stream Deck + XL', cols: 9, rows: 4, encoders: 6, lcdSegments: 1 },
  { id: 'studio', label: 'Stream Deck Studio', cols: 16, rows: 2, encoders: 2, lcdSegments: 0 },
  { id: 'galleon-k100', label: 'Galleon K100 SD', cols: 3, rows: 4, encoders: 2, lcdSegments: 1 },
]

/** Catalog model by id (null if it does not exist). */
export function deckModelById(id: string | null | undefined): DeckModel | null {
  if (!id) return null
  return DECK_MODELS.find((m) => m.id === id) ?? null
}

/** Number of dials of a logical deck (0 if its model has none). Mirror of daemon. */
export function resolveDeckEncoders(device: LogicalDevice | null | undefined): number {
  if (!device || device.kind !== 'deck') return 0
  return deckModelById(device.model)?.encoders ?? 0
}

/** Number of touch-strip segments of a logical deck (0 if none). */
export function resolveDeckLcdSegments(device: LogicalDevice | null | undefined): number {
  if (!device || device.kind !== 'deck') return 0
  return deckModelById(device.model)?.lcdSegments ?? 0
}

/**
 * Does the model bring a segment-per-encoder touch STRIP (item 233)?
 * Stream Deck + / + XL only: Studio has no strip and the
 * Galleon screen (or the Neo infobar) is not an encoder segment.
 */
export function resolveDeckTouchStrip(device: LogicalDevice | null | undefined): boolean {
  if (!device || device.kind !== 'deck') return false
  const id = deckModelById(device.model)?.id
  return id === 'plus' || id === 'plus-xl'
}

export const DEFAULT_DECK_MODEL = 'mk2'

/** Known keypad model (fixed key size). Mirror of daemon/src/devices.ts. */
export interface KeypadModel {
  id: string
  cols: number
  rows: number
}

export const KEYPAD_MODELS: KeypadModel[] = [
  { id: 'generic-17', cols: 4, rows: 5 },
  { id: 'generic-18', cols: 3, rows: 6 },
  { id: 'macropad-12', cols: 3, rows: 4 },
  { id: 'macropad-6', cols: 3, rows: 2 },
  { id: 'fpad-12', cols: 4, rows: 3 },
]

export const DEFAULT_KEYPAD_MODEL = 'generic-17'

/** Effective size of a keypad (cols/rows override > model > 4x5). */
export function resolveKeypadSize(device: Pick<LogicalDevice, 'cols' | 'rows' | 'layout_model'>): { cols: number; rows: number } {
  if (Number.isFinite(device.cols as number) && Number.isFinite(device.rows as number)) {
    return { cols: Number(device.cols), rows: Number(device.rows) }
  }
  const model = KEYPAD_MODELS.find((m) => m.id === (device as any)?.layout_model)
    ?? KEYPAD_MODELS.find((m) => m.id === DEFAULT_KEYPAD_MODEL)!
  return { cols: model.cols, rows: model.rows }
}

export interface CompatView {
  id: string
  name: string
  is_folder: number
  parent_id?: string | null
  grid_cols?: number | null
  grid_rows?: number | null
  data: any
}

export interface CompatResult {
  ok: boolean
  why?: string
  short?: string
}

const DEFAULT_COLS = 5
const DEFAULT_ROWS = 3

function parseData(d: any): Record<string, any> {
  let cur: any = d
  // Tolerates historical double/triple encoding (updatePage re-sent the
  // already-serialized TEXT and each save added a JSON.stringify layer).
  for (let i = 0; i < 5 && typeof cur === 'string'; i++) {
    const t = cur.trim()
    if (!t) return {}
    try {
      cur = JSON.parse(t)
    } catch {
      return {}
    }
  }
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return {}
  return cur
}

export function parseLayoutMode(pageData: any): DevicePageLayout {
  return parseData(pageData)?.layoutMode === 'gridstack' ? 'gridstack' : 'classic'
}

/**
 * Hardware device locking a free page's layout
 * (`data.lockedByDevice = deviceId`): no drag or resize, the layout is
 * dictated by the design chosen in its settings (mirror of daemon/src/devices.ts).
 */
export function pageLockedBy(pageData: any): string | null {
  const d = parseData(pageData)
  const v = (d as any)?.lockedByDevice
  return typeof v === 'string' && v ? v : null
}

export function resolvePageSize(
  page: Pick<CompatView, 'grid_cols' | 'grid_rows'>,
  profileData?: any
): { cols: number; rows: number } {
  const pd = parseData(profileData)
  return {
    cols: page.grid_cols ?? pd.gridCols ?? DEFAULT_COLS,
    rows: page.grid_rows ?? pd.gridRows ?? DEFAULT_ROWS,
  }
}

export function resolveDeckSize(device: LogicalDevice): { cols: number; rows: number } | null {
  if (device.kind !== 'deck' && device.kind !== 'keypad') return null
  if (Number.isFinite(device.cols as number) && Number.isFinite(device.rows as number)) {
    return { cols: Number(device.cols), rows: Number(device.rows) }
  }
  if (device.kind === 'keypad') return { cols: 4, rows: 5 }
  const model = DECK_MODELS.find((m) => m.id === device.model)
    ?? DECK_MODELS.find((m) => m.id === DEFAULT_DECK_MODEL)!
  return { cols: model.cols, rows: model.rows }
}

export function checkPageCompatibility(
  page: CompatView,
  device: LogicalDevice,
  profileData?: any,
  hwGrid?: { cols: number; rows: number } | null
): CompatResult {
  if (device.kind !== 'deck' && device.kind !== 'keypad') return { ok: true }
  if (parseLayoutMode(page.data) !== 'classic') {
    // Hardware-locked free page ("add screen" on a keypad): only
    // valid for the device locking it and at its exact size.
    if (device.kind === 'keypad' && pageLockedBy(page.data) === device.id) {
      const view = resolvePageSize(page, profileData)
      const want = hwGrid ?? resolveKeypadSize(device)
      if (want && (view.cols !== want.cols || view.rows !== want.rows)) {
        return { ok: false, why: 'size', short: `size ${view.cols}×${view.rows}` }
      }
      return { ok: true }
    }
    return { ok: false, why: 'free-mode', short: 'free-mode' }
  }
  const view = resolvePageSize(page, profileData)
  const want = hwGrid ?? resolveDeckSize(device)
  if (want && (view.cols !== want.cols || view.rows !== want.rows)) {
    return { ok: false, why: 'size', short: `size ${view.cols}×${view.rows}` }
  }
  return { ok: true }
}

export function guessDeckModel(grid: { cols: number; rows: number } | null | undefined): string | null {
  if (!grid) return null
  return DECK_MODELS.find((m) => m.cols === grid.cols && m.rows === grid.rows)?.id ?? null
}

/** Unique name for a new page ("Base", "Base 2", ...). */
export function uniqueScreenName(base: string, taken: Iterable<string>): string {
  const set = new Set(taken)
  if (!set.has(base)) return base
  let i = 2
  while (set.has(`${base} ${i}`)) i++
  return `${base} ${i}`
}

export interface DeviceScreenPagePayload {
  name: string
  order_idx: number
  is_folder: 0
  grid_cols?: number
  grid_rows?: number
  data: Record<string, unknown>
}

/**
 * POST /pages body for a new device screen (same size as
 * the "add screen" flow): keypad -> free locked to that device at its
 * size; deck -> classic at its size; rest -> classic by default.
 * Pure and testable: name uniqueness comes from `takenNames`.
 */
export function buildDeviceScreenPage(
  device: Pick<LogicalDevice, 'id' | 'name' | 'kind' | 'cols' | 'rows' | 'model' | 'layout_model'>,
  takenNames: Iterable<string>,
  order: number,
  hwGrid?: { cols: number; rows: number } | null,
): DeviceScreenPagePayload {
  const fallbackBase = device.kind === 'keypad' ? 'Keypad' : 'Pantalla'
  const raw = typeof device.name === 'string' ? device.name.trim() : ''
  const name = uniqueScreenName(raw || fallbackBase, takenNames)
  if (device.kind === 'keypad') {
    const size = resolveKeypadSize(device as any)
    return {
      name, order_idx: order, is_folder: 0,
      grid_cols: size.cols, grid_rows: size.rows,
      data: { layoutMode: 'gridstack', lockedByDevice: (device as any).id },
    }
  }
  if (device.kind === 'deck') {
    const size = resolveDeckSize(device as unknown as LogicalDevice) ?? hwGrid ?? null
    return {
      name, order_idx: order, is_folder: 0,
      ...(size ? { grid_cols: size.cols, grid_rows: size.rows } : {}),
      data: {},
    }
  }
  return { name, order_idx: order, is_folder: 0, data: {} }
}

/** First compatible root page (not a folder, no parent) for a device. */
export function firstCompatibleRoot(
  pages: CompatView[],
  device: LogicalDevice,
  profileData?: any,
  hwGrid?: { cols: number; rows: number } | null
): CompatView | null {
  const roots = pages.filter((p) => p.is_folder === 0 && (p.parent_id ?? null) === null)
  return roots.find((p) => checkPageCompatibility(p, device, profileData, hwGrid).ok) ?? null
}

export interface HwStatus {
  connected: boolean
  grid: { cols: number; rows: number } | null
  /** BunDeck model resolved by the daemon (real modelInfo > guess). */
  modelGuess: string | null
  /** Raw DeviceModelId from the Elgato library, or null with no modelInfo. */
  modelId?: string | null
  numEncoders?: number
  numLcdSegments?: number
}

/** Locked screen snapshot entry (phantom-page cleanup on forget). */
export interface LockedPageSnapshot {
  page: {
    id: string
    profile_id: string
    name: string
    order_idx?: number | null
    is_folder?: number | null
    parent_id?: string | null
    grid_cols?: number | null
    grid_rows?: number | null
    data?: unknown
  }
  buttons: Array<{
    id: string
    position: number
    data?: unknown
    widget_type?: string | null
    kind?: string | null
    x?: number | null
    y?: number | null
    w?: number | null
    h?: number | null
    parent_widget_id?: string | null
  }>
}

export function useDevices(apiBase: () => string) {
  const devices = ref<LogicalDevice[]>([])
  const assignments = ref<Record<string, string>>({})
  const hwStatus = ref<HwStatus>({ connected: false, grid: null, modelGuess: null })
  const loading = ref(false)

  const req = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${apiBase()}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    })
    if (!res.ok) {
      // Keep the body to propagate `details` (the 422 PUT returns
      // { error, details: [{ deviceId, pageId, reason }] } and the toast needs it).
      let detail = ''
      let body: any = null
      try {
        const txt = await res.text()
        try {
          body = JSON.parse(txt)
          detail = String(body?.error ?? txt)
        } catch {
          detail = txt
        }
      } catch { /* noop */ }
      const err: any = new Error(detail || `${path}: ${res.status}`)
      err.status = res.status
      if (body && Array.isArray((body as any)?.details)) {
        err.details = (body as any).details
      } else if (detail) {
        try {
          const d2 = JSON.parse(detail) as any
          if (Array.isArray(d2?.details)) err.details = d2.details
        } catch { /* noop */ }
      }
      throw err
    }
    return res.json().catch(() => ({}))
  }

  const loadDevices = async () => {
    devices.value = await req('/devices')
    return devices.value
  }

  const loadHwStatus = async () => {
    try {
      const st = await req('/devices/streamdeck/status')
      hwStatus.value = {
        connected: !!st.isConnected,
        grid: st.grid ?? null,
        modelGuess: st.modelGuess ?? null,
        modelId: st.modelId ?? null,
        numEncoders: typeof st.numEncoders === 'number' ? st.numEncoders : 0,
        numLcdSegments: typeof st.numLcdSegments === 'number' ? st.numLcdSegments : 0,
      }
    } catch {
      hwStatus.value = { connected: false, grid: null, modelGuess: null }
    }
    return hwStatus.value
  }

  const loadAssignments = async (profileId: string) => {
    const body = await req(`/profiles/${encodeURIComponent(profileId)}/assignments`)
    assignments.value = body.assignments ?? {}
    return { assignments: assignments.value as Record<string, string>, repaired: body.repaired }
  }

  const saveAssignments = async (profileId: string, map: Record<string, string | null>) => {
    const body = await req(`/profiles/${encodeURIComponent(profileId)}/assignments`, {
      method: 'PUT',
      body: JSON.stringify({ assignments: map }),
    })
    assignments.value = body.assignments ?? {}
    return body
  }

  const createDevice = async (input: { name: string; kind: DeviceKind; model?: string | null; cols?: number | null; rows?: number | null } & Partial<Pick<LogicalDevice, 'hw_path' | 'hw_vid' | 'hw_pid' | 'hw_serial' | 'capture_mode' | 'swallow' | 'layout_model' | 'layout_map'>>) => {
    const created = await req('/devices', { method: 'POST', body: JSON.stringify(input) })
    devices.value = [...devices.value, created]
    return created as LogicalDevice
  }

  const updateDevice = async (id: string, patch: Partial<Pick<LogicalDevice, 'name' | 'kind' | 'model' | 'cols' | 'rows' | 'hw_path' | 'hw_vid' | 'hw_pid' | 'hw_serial' | 'capture_mode' | 'swallow' | 'layout_model' | 'layout_map'>>) => {
    const body = await req(`/devices/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(patch) })
    await loadDevices()
    return body
  }

  const deleteDevice = async (id: string) => {
    const body = await req(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE' })
    devices.value = devices.value.filter((d) => d.id !== id)
    return body as { success: boolean; snapshot: any }
  }

  /** Undo deletion: recreates the device with its id, restores its
   *  locked screens (pages + buttons) and then the assignments. */
  const restoreDevice = async (snapshot: {
    device: LogicalDevice
    assignments: Array<{ profileId: string; pageId: string | null }>
    lockedPages?: LockedPageSnapshot[]
  }) => {
    const d = snapshot.device
    await req('/devices', {
      method: 'POST',
      body: JSON.stringify({
        id: d.id, name: d.name, kind: d.kind, model: d.model,
        cols: d.cols, rows: d.rows, hw_path: d.hw_path,
        // Keypad undo must restore the hardware binding too: without it
        // the row comes back as an unlink orphan and the tombstone clear
        // (re-POST by id) would leave the device unusable.
        hw_vid: (d as any).hw_vid ?? null,
        hw_pid: (d as any).hw_pid ?? null,
        hw_serial: (d as any).hw_serial ?? null,
        capture_mode: (d as any).capture_mode ?? undefined,
        swallow: (d as any).swallow ?? undefined,
        layout_model: (d as any).layout_model ?? undefined,
        layout_map: (d as any).layout_map ?? undefined,
      }),
    })
    // Locked screens first: assignments below reference these page ids.
    for (const lp of snapshot.lockedPages ?? []) {
      const pg = lp?.page
      if (!pg?.id || !pg?.profile_id) continue
      try {
        await req('/pages', {
          method: 'POST',
          body: JSON.stringify({
            id: pg.id, profile_id: pg.profile_id, name: pg.name,
            order_idx: pg.order_idx ?? 0, is_folder: pg.is_folder ?? 0,
            parent_id: pg.parent_id ?? null,
            grid_cols: pg.grid_cols ?? null, grid_rows: pg.grid_rows ?? null,
            data: (pg as any).data ?? {},
          }),
        })
      } catch { continue }
      for (const b of lp?.buttons ?? []) {
        if (!b?.id) continue
        try {
          const hasGeometry = b.x !== undefined || b.y !== undefined
            || b.w !== undefined || b.h !== undefined
            || (b as any).widget_type !== undefined || (b as any).kind !== undefined
          await req('/buttons', {
            method: 'POST',
            body: JSON.stringify({
              id: b.id, page_id: pg.id, position: b.position, data: (b as any).data ?? {},
              ...(hasGeometry
                ? {
                  widget_type: (b as any).widget_type ?? (b as any).kind ?? 'action_button',
                  x: b.x ?? null, y: b.y ?? null, w: b.w ?? 1, h: b.h ?? 1,
                  parent_widget_id: (b as any).parent_widget_id ?? null,
                }
                : {}),
            }),
          })
        } catch { /* position taken meanwhile: skip */ }
      }
    }
    for (const a of snapshot.assignments ?? []) {
      if (!a.pageId) continue
      try {
        // Delta: only the restored device. Sending the full map
        // drags stale assignments from other devices and the 422 PUT
        // rejects them wholesale even if this one is valid.
        await req(`/profiles/${encodeURIComponent(a.profileId)}/assignments`, {
          method: 'PUT',
          body: JSON.stringify({ assignments: { [d.id]: a.pageId } }),
        })
      } catch { /* the page may have vanished: ignore */ }
    }
    await loadDevices()
  }

  return {
    devices,
    assignments,
    hwStatus,
    loading,
    loadDevices,
    loadHwStatus,
    loadAssignments,
    saveAssignments,
    createDevice,
    updateDevice,
    deleteDevice,
    restoreDevice,
  }
}
