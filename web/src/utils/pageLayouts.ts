/**
 * pageLayouts — layouts por dispositivo estilo DashHub para páginas LIBRES
 * (Fase 2 del plan item 253). Util pura, sin DOM: la reutilizan StageBoard
 * (uso y edición de layouts) y, en su caso, MobileDeck.
 *
 * Modelo persistido en `page.data.layouts`:
 *   { [clave]: { cols, rows, scroll?, view?, at: { [widgetId]: [x,y,w,h] } } }
 * Claves: slug de nombre de pantalla o tamaño exacto `WxH` (px del viewport).
 * Validación estricta al escribir: daemon/src/page-layouts.ts. Aquí la
 * lectura es DEFENSIVA: datos corruptos o huérfanos nunca rompen el render
 * (se ignoran/recolocan, como `laid()` en DashHub).
 *
 * Adaptación desde el clon DashHub (apps/ui/src/core/layout/):
 * - layoutKey(): elegibles por segregación teléfono/no-teléfono
 *   (`!!scroll === isPhone`), gana nombre de pantalla, luego `WxH` exacto.
 * - laid(): cajas de at[]; ausentes al primer hueco libre, encogiendo
 *   hasta 1×1; sin sitio -> fuera (`leftOut`).
 * - phoneLayout()/stack(): auto-stack en teléfono vertical sin layout.
 *   DashHub trabaja en MEDIAS celdas (STACK_COLS=8, PHONE_ROWS=16); aquí
 *   todo son celdas enteras (STACK_COLS=4, PHONE_ROWS=8) y el plegado
 *   recursivo tipo origami se adapta a su intención: apilar en orden de
 *   documento (y, x) en columnas estrechas con shelf-packing y ensanche
 *   al hueco vecino libre.
 *
 * isPhonePortrait es criterio NUEVO en la casa (no había detección de
 * teléfono reutilizable en web/src): portrait y ancho ≤ 499 px, como
 * DashHub (`w <= 499 && h >= w`).
 */

export interface PageLayoutBox {
  x: number
  y: number
  w: number
  h: number
}

export interface PageLayoutDef {
  cols: number
  rows: number
  scroll?: boolean
  view?: number
  at: Record<string, [number, number, number, number]>
}

export type PageLayoutsMap = Record<string, PageLayoutDef>

export interface LayoutWidgetInput {
  id: string
  x: number
  y: number
  w: number
  h: number
}

export interface ScreenInfo {
  name?: string | null
  width: number
  height: number
  isPhonePortrait?: boolean
}

export interface ResolvedPlacement extends LayoutWidgetInput {}

export interface ResolvedPageLayout {
  cols: number
  rows: number
  scroll: boolean
  view?: number
  placements: ResolvedPlacement[]
  leftOut: string[]
  layoutKey: string | null
  generated: 'auto-stack' | null
}

export const STACK_COLS = 4
export const PHONE_ROWS = 8

const isPlainObject = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

const intOr = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? Math.round(n) : fallback
}

/** Teléfono en vertical estilo DashHub: ancho ≤499 y portrait. */
export function isPhonePortrait(width: number, height: number): boolean {
  return width <= 499 && height >= width
}

export function screenSizeKey(width: number, height: number): string {
  return `${Math.round(width)}x${Math.round(height)}`
}

/** Slug de nombre de pantalla válido como clave (`^[a-z0-9][a-z0-9_-]{0,63}$`). */
export function slugifyScreenName(name: unknown): string | null {
  const raw = String(name ?? '').trim().toLowerCase()
  if (!raw) return null
  const slug = raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug) ? slug : null
}

function parseLayoutsDef(raw: unknown): PageLayoutDef | null {
  if (!isPlainObject(raw)) return null
  const cols = intOr(raw.cols, 0)
  const rows = intOr(raw.rows, 0)
  if (cols < 1 || cols > 24 || rows < 1 || rows > 64) return null
  const at: PageLayoutDef['at'] = {}
  if (isPlainObject(raw.at)) {
    for (const [id, box] of Object.entries(raw.at)) {
      if (Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        at[id] = [Math.round(box[0]), Math.round(box[1]), Math.round(box[2]), Math.round(box[3])]
      }
    }
  }
  const viewRaw = raw.view !== undefined ? intOr(raw.view, 0) : undefined
  return {
    cols,
    rows,
    ...(raw.scroll === true ? { scroll: true } : {}),
    ...(viewRaw !== undefined && viewRaw >= 1 ? { view: Math.min(viewRaw, rows) } : {}),
    at,
  }
}

/** Extrae `data.layouts` (data puede ser objeto o JSON string de BD) ya saneado. */
export function pageLayoutsOf(data: unknown): PageLayoutsMap {
  let obj: any = data
  if (typeof data === 'string') {
    try { obj = JSON.parse(data); } catch { return {} }
  }
  if (!isPlainObject(obj) || !isPlainObject(obj.layouts)) return {}
  const out: PageLayoutsMap = {}
  for (const [key, def] of Object.entries(obj.layouts)) {
    const parsed = parseLayoutsDef(def)
    if (parsed) out[key] = parsed
  }
  return out
}

function sanitizeWidget(w: LayoutWidgetInput): LayoutWidgetInput | null {
  if (!w || typeof w.id !== 'string' || !w.id) return null
  return {
    id: w.id,
    x: Math.max(0, intOr(w.x, 0)),
    y: Math.max(0, intOr(w.y, 0)),
    w: Math.max(1, intOr(w.w, 1)),
    h: Math.max(1, intOr(w.h, 1)),
  }
}

const rectsOverlap = (a: PageLayoutBox, b: PageLayoutBox): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Primera caja libre (escaneo por filas) de w×h dentro de cols×maxRows. */
function firstFreePlace(
  taken: PageLayoutBox[],
  cols: number,
  maxRows: number,
  w: number,
  h: number,
): PageLayoutBox | null {
  for (let y = 0; y + h <= maxRows; y++) {
    for (let x = 0; x + w <= cols; x++) {
      const box = { x, y, w, h }
      if (!taken.some((b) => rectsOverlap(b, box))) return box
    }
  }
  return null
}

/** Coloca un widget ausente: tamaño propio y encogiendo paso a paso hasta 1×1. */
function placeMissing(
  widget: LayoutWidgetInput,
  taken: PageLayoutBox[],
  cols: number,
  maxRows: number,
): PageLayoutBox | null {
  let w = Math.min(cols, widget.w)
  let h = widget.h
  for (;;) {
    const spot = firstFreePlace(taken, cols, maxRows, w, h)
    if (spot) return spot
    if (w === 1 && h === 1) return null
    // Paso a paso: el lado mayor primero; en empate se reduce el alto
    // (conserva el ancho, más útil en layouts de teléfono).
    if (h >= w && h > 1) h--
    else if (w > 1) w--
    else h--
  }
}

/** Aplica un layout concreto (laid() de DashHub en celdas enteras). */
function applyLayout(
  widgets: LayoutWidgetInput[],
  layout: PageLayoutDef,
): { boxes: Map<string, PageLayoutBox>; leftOut: string[]; rows: number } {
  const boxes = new Map<string, PageLayoutBox>()
  const taken: PageLayoutBox[] = []
  // Fase 1: cajas declaradas en at[] (válidas y sin solape con las ya puestas).
  for (const wgt of widgets) {
    const raw = layout.at[wgt.id]
    if (!raw) continue
    const [x, y, w, h] = raw
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > layout.cols || y + h > layout.rows) continue
    const box = { x, y, w, h }
    if (taken.some((b) => rectsOverlap(b, box))) continue
    boxes.set(wgt.id, box)
    taken.push(box)
  }
  // Fase 2: ausentes (o declarados inválidos/solapados) recolocados.
  const leftOut: string[] = []
  for (const wgt of widgets) {
    if (boxes.has(wgt.id)) continue
    const bottom = taken.reduce((m, b) => Math.max(m, b.y + b.h), 0)
    const maxRows = layout.scroll ? bottom + wgt.h : layout.rows
    const spot = placeMissing(wgt, taken, layout.cols, Math.max(maxRows, 1))
    if (spot) {
      boxes.set(wgt.id, spot)
      taken.push(spot)
    } else {
      leftOut.push(wgt.id)
    }
  }
  const bottom = taken.reduce((m, b) => Math.max(m, b.y + b.h), 0)
  const rows = layout.scroll ? Math.max(layout.rows, bottom) : layout.rows
  return { boxes, leftOut, rows }
}

/** Auto-stack para teléfono vertical sin layout (adaptación de stack.ts). */
function autoStack(widgets: LayoutWidgetInput[]): Map<string, PageLayoutBox> {
  const cols = STACK_COLS
  const ordered = [...widgets].sort((a, b) => a.y - b.y || a.x - b.x || a.w - b.w)
  const occupied = new Set<number>()
  const key = (x: number, y: number) => `${x},${y}`
  const freeAt = (x: number, y: number, w: number, h: number) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        if (occupied.has(key(x + dx, y + dy))) return false
      }
    }
    return true
  }
  const out = new Map<string, PageLayoutBox>()
  for (const wgt of ordered) {
    const w = Math.min(cols, Math.max(1, wgt.w))
    const h = Math.max(1, wgt.h)
    let x = 0
    let y = 0
    for (;;) {
      if (x + w > cols) { x = 0; y++; continue }
      if (freeAt(x, y, w, h)) break
      x++
    }
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) occupied.add(key(x + dx, y + dy))
    }
    const box: PageLayoutBox = { x, y, w, h }
    // Ensanche al hueco vecino libre (como el widen de shelve() en DashHub).
    while (box.x + box.w < cols && freeAt(box.x + box.w, box.y, 1, box.h)) {
      for (let dy = 0; dy < box.h; dy++) occupied.add(key(box.x + box.w, box.y + dy))
      box.w++
    }
    out.set(wgt.id, box)
  }
  return out
}

export interface ResolvePageLayoutInput {
  widgets: LayoutWidgetInput[]
  cols: number
  rows: number
  layouts?: PageLayoutsMap | null
  screen: ScreenInfo
  /** Editora: forzar esta clave (solo si existe en layouts). */
  forceKey?: string | null
}

/**
 * Resolución pura por pantalla (orden de reglas de la tarea 2):
 * segregación scroll/no-scroll -> nombre de pantalla -> WxH exacto ->
 * placements del layout (recolocando ausentes) | auto-stack en teléfono |
 * base intacta.
 */
export function resolvePageLayout(input: ResolvePageLayoutInput): ResolvedPageLayout {
  const widgets = (input.widgets ?? []).map(sanitizeWidget).filter((w): w is LayoutWidgetInput => !!w)
  const baseCols = Math.max(1, intOr(input.cols, 1))
  const baseRows = Math.max(1, intOr(input.rows, 1))
  const layouts = input.layouts ?? {}
  const isPhone = input.screen.isPhonePortrait ?? isPhonePortrait(input.screen.width, input.screen.height)

  // 1) Layout a aplicar (forzado del editor o por nombre > WxH, segregado).
  let layoutKey: string | null = null
  let layout: PageLayoutDef | null = null
  if (input.forceKey && layouts[input.forceKey]) {
    layoutKey = input.forceKey
    layout = layouts[input.forceKey]
  } else {
    const byName = slugifyScreenName(input.screen.name)
    const candidates = [byName, screenSizeKey(input.screen.width, input.screen.height)]
    for (const key of candidates) {
      if (key && layouts[key] && !!layouts[key].scroll === isPhone) {
        layoutKey = key
        layout = layouts[key]
        break
      }
    }
  }

  if (layout) {
    const { boxes, leftOut, rows } = applyLayout(widgets, layout)
    const placements = widgets
      .filter((w) => boxes.has(w.id))
      .map((w) => ({ id: w.id, ...boxes.get(w.id)! }))
    const view = layout.view !== undefined && layout.view < rows ? layout.view : undefined
    return {
      cols: layout.cols,
      rows,
      scroll: !!layout.scroll,
      ...(view !== undefined ? { view } : {}),
      placements,
      leftOut,
      layoutKey,
      generated: null,
    }
  }

  // 2) Teléfono vertical sin layout elegible: auto-stack runtime.
  if (isPhone) {
    const boxes = autoStack(widgets)
    const bottom = [...boxes.values()].reduce((m, b) => Math.max(m, b.y + b.h), 0)
    const rows = Math.max(PHONE_ROWS, bottom)
    const placements = widgets
      .filter((w) => boxes.has(w.id))
      .map((w) => ({ id: w.id, ...boxes.get(w.id)! }))
    return {
      cols: STACK_COLS,
      rows,
      scroll: true,
      ...(rows > PHONE_ROWS ? { view: PHONE_ROWS } : {}),
      placements,
      leftOut: widgets.filter((w) => !boxes.has(w.id)).map((w) => w.id),
      layoutKey: null,
      generated: 'auto-stack',
    }
  }

  // 3) Sin layout y no teléfono: base intacta.
  return {
    cols: baseCols,
    rows: baseRows,
    scroll: false,
    placements: widgets.map((w) => ({ ...w })),
    leftOut: [],
    layoutKey: null,
    generated: null,
  }
}

// --- Helpers del editor (snapshot al crear, merge al soltar, borrado) ----

/** layoutOf() de DashHub: el layout que guarda la página tal como se ve. */
export function snapshotLayout(
  widgets: LayoutWidgetInput[],
  cols: number,
  rows: number,
  opts?: { scroll?: boolean; view?: number },
): PageLayoutDef {
  const at: PageLayoutDef['at'] = {}
  for (const w of widgets) {
    const s = sanitizeWidget(w)
    if (s) at[s.id] = [s.x, s.y, s.w, s.h]
  }
  return {
    cols: Math.max(1, intOr(cols, 1)),
    rows: Math.max(1, intOr(rows, 1)),
    ...(opts?.scroll ? { scroll: true } : {}),
    ...(opts?.view !== undefined ? { view: opts.view } : {}),
    at,
  }
}

/**
 * Fusiona items movidos/redimensionados ({id,x,y,w,h} de GridStack) en el
 * `at` del layout, sin tocar el resto. Entradas fuera de bounds o con ids
 * desconocidos se ignoran (la validación daemon es la autoridad).
 */
export function applyItemsToLayout(
  layout: PageLayoutDef,
  items: Array<{ id: string; x: number; y: number; w: number; h: number }>,
): PageLayoutDef {
  const at: PageLayoutDef['at'] = { ...layout.at }
  for (const it of items ?? []) {
    const x = intOr(it?.x, -1)
    const y = intOr(it?.y, -1)
    const w = intOr(it?.w, 0)
    const h = intOr(it?.h, 0)
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > layout.cols || y + h > layout.rows) continue
    if (typeof it.id !== 'string' || !it.id) continue
    at[it.id] = [x, y, w, h]
  }
  return { ...layout, at }
}

/** Copia de layouts sin la clave indicada (borrado). */
export function withoutLayoutKey(layouts: PageLayoutsMap, key: string): PageLayoutsMap {
  const out: PageLayoutsMap = {}
  for (const [k, v] of Object.entries(layouts ?? {})) {
    if (k !== key) out[k] = v
  }
  return out
}
