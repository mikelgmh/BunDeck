import { ref } from 'vue'

export type DeckWidgetKind = 'action' | 'slider' | 'clock' | 'timer'

export interface DeckWidget {
  id: string
  kind: DeckWidgetKind
  /** Posición en celdas del grid (origen 0,0). */
  x: number
  y: number
  /** Tamaño en celdas. */
  w: number
  h: number
  /** Título visible. */
  label?: string
  /** Icono lucide (kebab o PascalCase). */
  icon?: string
  /** Color de texto / acento. */
  color?: string
  /** Fondo propio. */
  bg?: string
  /** Tamaño de letra de la tecla de acción (px, 8–48; como StageBoard). */
  fontSize?: number
  /** action: posición de tecla legacy o id de botón; slider: variable enlazada. */
  buttonPosition?: number | null
  varName?: string
  min?: number
  max?: number
  step?: number
  /** timer: segundos iniciales / modo. */
  seconds?: number
  timerMode?: 'countdown' | 'stopwatch'
  /** clock: formato. */
  clockFormat?: 'HH:MM' | 'HH:MM:SS'
}

export interface DeckLayout {
  id: string
  name: string
  /** Página legacy de la que migra (opcional). */
  pageId?: string | null
  profileId?: string | null
  cols: number
  rows: number
  widgets: DeckWidget[]
}

export const DECK_COLS_DEFAULT = 6
export const DECK_ROWS_DEFAULT = 4
export const DECK_COLS_MAX = 12
export const DECK_ROWS_MAX = 12
/** Límites duros de los steppers de filas/columnas (UI y `changeGridSize`). */
export const GRID_COLS_MIN = 3
export const GRID_COLS_MAX = 8
export const GRID_ROWS_MIN = 2
export const GRID_ROWS_MAX = 6

/** ¿Caben todas las posiciones clásicas en cols×rows?
 *  Reducir el grid no puede dejar teclas fuera (se volverían invisibles). */
export function classicPositionsFit(positions: Array<unknown>, cols: number, rows: number): boolean {
  const c = Math.max(1, Math.floor(Number(cols)) || 1)
  const r = Math.max(1, Math.floor(Number(rows)) || 1)
  const total = c * r
  for (const p of positions ?? []) {
    if (!Number.isInteger(p)) continue
    const n = p as number
    if (n < 0 || n >= total) return false
  }
  return true
}

/** Extensión mínima del grid libre para no dejar widgets fuera.
 *  Sin geometría (tecla clásica) deriva de position con `cols`, igual que
 *  el render (`gsItems` en StageBoard): al reducir columnas, esas teclas se
 *  re-envuelven, así que el límite siempre se calcula con las columnas
 *  candidatas.
 *  OJO: a diferencia del render, aquí NO se acota por arriba: un widget con
 *  x/y fuera del candidato es justo lo que debe bloquear el encogido (el
 *  render/GridStack lo reubicarían, pero el usuario pidió no encoger en ese
 *  caso en vez de reordenar a sus espaldas). */
export function freeContentBounds(
  buttons: Array<{ position?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }>,
  cols: number,
): { cols: number; rows: number } {
  const c = Math.max(1, Math.floor(Number(cols)) || 1)
  let right = 0
  let bottom = 0
  for (const b of buttons ?? []) {
    const pos = (b as any)?.position
    const w = Math.max(1, Math.round(Number((b as any)?.w) || 1))
    const h = Math.max(1, Math.round(Number((b as any)?.h) || 1))
    const rawX = Number.isFinite((b as any)?.x) ? Number((b as any).x) : (Number.isInteger(pos) ? (pos as number) % c : 0)
    const rawY = Number.isFinite((b as any)?.y) ? Number((b as any).y) : (Number.isInteger(pos) ? Math.floor((pos as number) / c) : 0)
    const bx = Math.max(0, Math.floor(rawX))
    const by = Math.max(0, Math.floor(rawY))
    right = Math.max(right, bx + w)
    bottom = Math.max(bottom, by + h)
  }
  return { cols: right, rows: bottom }
}
const LS_KEY = 'bundeck:deck-layouts-v1'

export const uid = (p = 'w'): string =>
  `${p}${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`

export function clampWidget(w: DeckWidget, cols: number, rows: number): DeckWidget {
  const cw = Math.min(Math.max(1, Math.round(w.w) || 1), cols)
  const ch = Math.min(Math.max(1, Math.round(w.h) || 1), rows)
  const cx = Math.min(Math.max(0, Math.round(w.x) || 0), Math.max(0, cols - cw))
  const cy = Math.min(Math.max(0, Math.round(w.y) || 0), Math.max(0, rows - ch))
  return { ...w, x: cx, y: cy, w: cw, h: ch }
}

export function rectsOverlap(a: DeckWidget, b: DeckWidget): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/**
 * Duplica un widget (Ctrl+D en el grid): copia con id nuevo, desplazada una
 * celda a la derecha (o debajo si no cabe) dentro del layout. Puede
 * solaparse: el usuario la reubica (igual que el drop nuevo sobre hueco).
 */
export function duplicateWidget(layout: DeckLayout, id: string): DeckLayout {
  const w = layout.widgets.find((x) => x.id === id)
  if (!w) return layout
  const cols = Math.max(1, Math.round(layout.cols) || 1)
  const rows = Math.max(1, Math.round(layout.rows) || 1)
  const others = layout.widgets.filter((o) => o.id !== id)
  const right = clampWidget({ ...w, id: uid('w'), x: w.x + w.w }, cols, rows)
  const blocked = others.some((o) => rectsOverlap(right, o))
  // Bloqueada a la derecha: debajo si cabe; si no, se solapa (el usuario
  // la reubica, igual que el drop nuevo sobre hueco ocupado).
  const copy = blocked && w.y + 2 * w.h <= rows
    ? clampWidget({ ...right, y: w.y + w.h }, cols, rows)
    : right
  return { ...layout, widgets: [...layout.widgets, copy] }
}

/** ¿Cabe el contenido actual en cols×rows tras un resize?
 *  Punto único para steppers, `onGridSizeChange` y tests: en clásico mandan
 *  las posiciones; en libre, la geometría (derivando de position si falta). */
export function gridResizeFits(
  layoutMode: 'classic' | 'gridstack' | 'cells',
  classicPositions: Array<unknown>,
  freeButtons: Array<{ position?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }>,
  cols: number,
  rows: number,
): boolean {
  if (layoutMode !== 'classic') {
    const c = Math.max(1, Math.floor(Number(cols)) || 1)
    const b = freeContentBounds(freeButtons, c)
    return b.cols <= c && b.rows <= Math.max(1, Math.floor(Number(rows)) || 1)
  }
  return classicPositionsFit(classicPositions, cols, rows)
}
/** ¿Cabe el widget en (x,y) sin solapar a otros? */
export function canPlace(widgets: DeckWidget[], candidate: DeckWidget, cols: number, rows: number, ignoreId?: string): boolean {
  const c = clampWidget(candidate, cols, rows)
  // El clamp puede moverlo: si cambió la posición pedida, no cabe ahí.
  if (c.x !== candidate.x || c.y !== candidate.y) return false
  for (const w of widgets) {
    if (w.id === (ignoreId ?? candidate.id)) continue
    if (rectsOverlap(c, w)) return false
  }
  return true
}

/** Primera posición libre para un widget de wxh (barrido por filas). */
export function firstFreeSpot(widgets: DeckWidget[], cols: number, rows: number, ww = 1, wh = 1): { x: number; y: number } | null {
  for (let y = 0; y <= rows - wh; y++) {
    for (let x = 0; x <= cols - ww; x++) {
      const cand: DeckWidget = { id: '__probe__', kind: 'action', x, y, w: ww, h: wh }
      let clash = false
      for (const w of widgets) {
        if (rectsOverlap(cand, w)) { clash = true; break }
      }
      if (!clash) return { x, y }
    }
  }
  return null
}

/** Plan de celda para "Añadir tecla" en modo Libre (1×1).
 *
 *  OJO: solo cuenta la ocupación GEOMÉTRICA (x/y/w/h). `position` es un
 *  orden legacy que queda stale al arrastrar widgets en libre (al mover solo
 *  se persiste x/y/w/h), así que no debe bloquear celdas: si no, un hueco
 *  visible se salta y la tecla cae debajo de la cuadrícula (o el POST choca
 *  con 409 por UNIQUE(page_id, position)).
 *  `position` devuelta es la celda si su slot está libre, o max+1 si el slot
 *  lo retiene un widget movido (siempre única → sin 409). null = sin hueco
 *  en `rows + maxExtraRows` filas.
 */
export interface FreeCellPlan { x: number; y: number; position: number }

/** Recorta una celda de drop a la cuadrícula visible.
 *
 *  Un drop debajo/fuera de la placa (o coordenadas flotantes) daba `y`
 *  enormes que se persistían y el grid libre crecía a decenas de filas con
 *  el stepper marcando 3: los drops apuntan a celdas visibles, así que se
 *  acotan a [0, cols-1] × [0, rows-1]. La extensión bajo el grid sigue
 *  siendo cosa de planFreeCell, no de un drop suelto. */
export function clampDropCell(x: unknown, y: unknown, cols: number, rows: number): { x: number; y: number } {
  const c = Math.max(1, Math.floor(Number(cols)) || 1)
  const r = Math.max(1, Math.floor(Number(rows)) || 1)
  const nx = Number(x)
  const ny = Number(y)
  return {
    x: Math.min(c - 1, Math.max(0, Number.isFinite(nx) ? Math.floor(nx) : 0)),
    y: Math.min(r - 1, Math.max(0, Number.isFinite(ny) ? Math.floor(ny) : 0)),
  }
}

/** Ocupación geométrica compartida por planFreeCell/planFreeWidget. */
function freeOccupancy(
  buttons: Array<{ position?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }>,
  c: number
): { occupied: Set<number>; taken: Set<number>; maxPos: number } {
  const occupied = new Set<number>()
  const taken = new Set<number>()
  let maxPos = -1
  for (const b of buttons ?? []) {
    const pos = (b as any)?.position
    if (Number.isInteger(pos)) {
      taken.add(pos)
      if (pos > maxPos) maxPos = pos
    }
    const w = Math.min(c, Math.max(1, Math.round(Number((b as any)?.w) || 1)))
    // Sin geometría (tecla clásica): deriva de position, como el render.
    const rawX = Number.isFinite((b as any)?.x) ? Number((b as any).x) : (Number.isInteger(pos) ? pos % c : 0)
    const rawY = Number.isFinite((b as any)?.y) ? Number((b as any).y) : (Number.isInteger(pos) ? Math.floor(pos / c) : 0)
    const bx = Math.min(Math.max(0, Math.floor(rawX)), c - w)
    const by = Math.max(0, Math.floor(rawY))
    const bh = Math.max(1, Math.round(Number((b as any)?.h) || 1))
    for (let dy = 0; dy < bh; dy++) {
      for (let dx = 0; dx < w; dx++) {
        occupied.add((by + dy) * c + bx + dx)
      }
    }
  }
  return { occupied, taken, maxPos }
}

export function planFreeCell(
  buttons: Array<{ position?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }>,
  cols: number,
  rows: number,
  maxExtraRows = 50
): FreeCellPlan | null {
  const c = Math.max(1, Math.floor(Number(cols)) || 1)
  const r = Math.max(1, Math.floor(Number(rows)) || 1)
  const { occupied, taken, maxPos } = freeOccupancy(buttons, c)
  for (let y = 0; y < r + maxExtraRows; y++) {
    for (let x = 0; x < c; x++) {
      const cell = y * c + x
      if (occupied.has(cell)) continue
      return { x, y, position: taken.has(cell) ? maxPos + 1 : cell }
    }
  }
  return null
}

export interface FreeWidgetPlan { x: number; y: number; position: number; w: number; h: number }

/**
 * Plan de widget libre CON tamaño (w×h en celdas, drawer Fase 1).
 *
 * Como planFreeCell pero buscando un rectángulo completo libre: si hay
 * drop, el origen se acota al grid visible (`[0, cols-w] × [0, rows-h]`)
 * y solo se acepta si el rectángulo no solapa nada; si solapa (o no hay
 * drop), primer hueco en escaneo por filas, extendiendo bajo el grid igual
 * que planFreeCell. `position` sigue la misma regla legacy (celda si está
 * libre, si no max+1 única). w se acota a las columnas de la página.
 */
export function planFreeWidget(
  buttons: Array<{ position?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }>,
  cols: number,
  rows: number,
  w: number,
  h: number,
  drop?: { x: unknown; y: unknown } | null,
  maxExtraRows = 50
): FreeWidgetPlan | null {
  const c = Math.max(1, Math.floor(Number(cols)) || 1)
  const r = Math.max(1, Math.floor(Number(rows)) || 1)
  const ww = Math.min(c, Math.max(1, Math.round(Number(w)) || 1))
  const wh = Math.max(1, Math.round(Number(h)) || 1)
  const { occupied, taken, maxPos } = freeOccupancy(buttons, c)
  const rectFree = (x: number, y: number): boolean => {
    for (let dy = 0; dy < wh; dy++) {
      for (let dx = 0; dx < ww; dx++) {
        if (occupied.has((y + dy) * c + x + dx)) return false
      }
    }
    return true
  }
  const planAt = (x: number, y: number): FreeWidgetPlan => {
    const cell = y * c + x
    return { x, y, position: taken.has(cell) ? maxPos + 1 : cell, w: ww, h: wh }
  }
  if (drop && Number.isFinite(Number(drop.x)) && Number.isFinite(Number(drop.y))) {
    const ox = Math.min(c - ww, Math.max(0, Math.floor(Number(drop.x))))
    const oy = Math.min(Math.max(0, r - wh), Math.max(0, Math.floor(Number(drop.y))))
    // Con filas fijas (celdas, maxExtraRows=0) el rectángulo de drop debe
    // caber ENTERO en las filas declaradas; en libre puede extenderse.
    const dropFits = maxExtraRows > 0 || (oy + wh <= r && ox + ww <= c)
    if (dropFits && rectFree(ox, oy)) return planAt(ox, oy)
  }
  for (let y = 0; y + wh <= r + maxExtraRows; y++) {
    for (let x = 0; x + ww <= c; x++) {
      if (rectFree(x, y)) return planAt(x, y)
    }
  }
  return null
}

/**
 * Plan para páginas CELDAS (filas declaradas fijas): como planFreeWidget
 * pero sin extensión bajo el grid y encogiendo el tamaño paso a paso
 * (lado mayor primero; en empate el alto) hasta 1×1 si el pedido no cabe
 * ni en el drop ni en el primer hueco. null = sin espacio (no crear).
 */
export function planCellsWidget(
  buttons: Array<{ position?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }>,
  cols: number,
  rows: number,
  w: number,
  h: number,
  drop?: { x: unknown; y: unknown } | null,
): FreeWidgetPlan | null {
  const c = Math.max(1, Math.floor(Number(cols)) || 1)
  let ww = Math.min(c, Math.max(1, Math.round(Number(w)) || 1))
  let wh = Math.max(1, Math.round(Number(h)) || 1)
  for (;;) {
    const plan = planFreeWidget(buttons, c, rows, ww, wh, drop, 0)
    if (plan) return plan
    if (ww === 1 && wh === 1) return null
    if (wh >= ww && wh > 1) wh--
    else if (ww > 1) ww--
    else wh--
  }
}

/** Filas declaradas al pasar una libre a celdas: ni una menos que las
 *  ocupadas hoy (ningún widget se pierde por la conversión). */
export function cellsDeclaredRows(
  buttons: Array<{ position?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }>,
  cols: number,
  currentRows: number,
): number {
  const bottom = freeContentBounds(buttons, Math.max(1, Math.floor(Number(cols)) || 1)).rows
  return Math.max(1, Math.floor(Number(currentRows)) || 1, bottom)
}

/** Migración suave: el grid fijo legacy (cols×rows, N teclas) se convierte en un layout. */
export function migrateLegacyGrid(opts: {
  name: string
  cols: number
  rows: number
  usedPositions: number[]
  pageId?: string | null
  profileId?: string | null
}): DeckLayout {
  const { name, cols, rows, usedPositions, pageId = null, profileId = null } = opts
  const widgets: DeckWidget[] = usedPositions.slice(0, cols * rows).map((pos) => ({
    id: uid('w'),
    kind: 'action',
    x: pos % cols,
    y: Math.floor(pos / cols),
    w: 1,
    h: 1,
    buttonPosition: pos
  }))
  return { id: uid('l'), name, pageId, profileId, cols, rows, widgets }
}

function load(): DeckLayout[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) ?? 'null')
    if (Array.isArray(raw)) {
      return raw.filter((l) => l && typeof l.id === 'string' && Array.isArray(l.widgets))
    }
  } catch { /* noop */ }
  return []
}

function persist(layouts: DeckLayout[]) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(layouts))
  } catch { /* noop */ }
}

/** Store singleton: layouts por perfil/página, flag de UI nueva. */
export function useDeckLayouts() {
  const layouts = ref<DeckLayout[]>(load())
  const save = () => persist(layouts.value)

  const getLayout = (id: string): DeckLayout | undefined =>
    layouts.value.find((l) => l.id === id)

  const createLayout = (name: string, init?: Partial<DeckLayout>): DeckLayout => {
    const layout: DeckLayout = {
      id: uid('l'),
      name: name.trim() || `Layout ${layouts.value.length + 1}`,
      pageId: null,
      profileId: null,
      cols: DECK_COLS_DEFAULT,
      rows: DECK_ROWS_DEFAULT,
      widgets: [],
      ...init,
      id: init?.id ?? uid('l'),
      widgets: init?.widgets ?? []
    }
    layouts.value.push(layout)
    save()
    return layout
  }

  const duplicateLayout = (id: string): DeckLayout | null => {
    const src = getLayout(id)
    if (!src) return null
    const copy: DeckLayout = {
      ...JSON.parse(JSON.stringify(src)),
      id: uid('l'),
      name: `${src.name} (copia)`,
      widgets: src.widgets.map((w) => ({ ...w, id: uid('w') }))
    }
    layouts.value.push(copy)
    save()
    return copy
  }

  const deleteLayout = (id: string) => {
    layouts.value = layouts.value.filter((l) => l.id !== id)
    save()
  }

  const renameLayout = (id: string, name: string) => {
    const l = getLayout(id)
    if (!l || !name.trim()) return
    l.name = name.trim()
    save()
  }

  const resizeLayout = (id: string, cols: number, rows: number) => {
    const l = getLayout(id)
    if (!l) return
    l.cols = Math.min(Math.max(1, cols), DECK_COLS_MAX)
    l.rows = Math.min(Math.max(1, rows), DECK_ROWS_MAX)
    l.widgets = l.widgets.map((w) => clampWidget(w, l.cols, l.rows))
    // Si el clamp genera solapes, se conservan (el editor los marca); no se pierde nada.
    save()
  }

  const addWidget = (layoutId: string, kind: DeckWidgetKind, patch?: Partial<DeckWidget>): DeckWidget | null => {
    const l = getLayout(layoutId)
    if (!l) return null
    const ww = Math.max(1, Math.round(patch?.w ?? (kind === 'slider' ? 2 : 1)))
    const wh = Math.max(1, Math.round(patch?.h ?? 1))
    const spot = firstFreeSpot(l.widgets, l.cols, l.rows, ww, wh)
    if (!spot) return null
    const widget: DeckWidget = clampWidget({
      id: uid('w'),
      kind,
      x: spot.x,
      y: spot.y,
      w: ww,
      h: wh,
      ...patch,
      id: patch?.id ?? uid('w')
    } as DeckWidget, l.cols, l.rows)
    // Re-clavar origen al hueco encontrado (ya validado para ww×wh).
    widget.x = spot.x
    widget.y = spot.y
    l.widgets.push(widget)
    save()
    return widget
  }

  const updateWidget = (layoutId: string, widgetId: string, patch: Partial<DeckWidget>): boolean => {
    const l = getLayout(layoutId)
    if (!l) return false
    const w = l.widgets.find((x) => x.id === widgetId)
    if (!w) return false
    Object.assign(w, patch, { id: w.id, kind: patch.kind ?? w.kind })
    const clamped = clampWidget(w, l.cols, l.rows)
    Object.assign(w, clamped)
    save()
    return true
  }

  const moveWidget = (layoutId: string, widgetId: string, x: number, y: number): boolean => {
    const l = getLayout(layoutId)
    if (!l) return false
    const w = l.widgets.find((x) => x.id === widgetId)
    if (!w) return false
    const cand = { ...w, x, y }
    if (!canPlace(l.widgets, cand, l.cols, l.rows, w.id)) return false
    w.x = cand.x
    w.y = cand.y
    save()
    return true
  }

  const resizeWidget = (layoutId: string, widgetId: string, w: number, h: number): boolean => {
    const l = getLayout(layoutId)
    if (!l) return false
    const widget = l.widgets.find((x) => x.id === widgetId)
    if (!widget) return false
    const cand = clampWidget({ ...widget, w, h }, l.cols, l.rows)
    // El tamaño pide más de lo que cabe: rechazar si el clamp lo recorta.
    if (cand.w !== Math.max(1, Math.round(w)) || cand.h !== Math.max(1, Math.round(h))) return false
    if (!canPlace(l.widgets, cand, l.cols, l.rows, widget.id)) return false
    widget.w = cand.w
    widget.h = cand.h
    save()
    return true
  }

  const removeWidget = (layoutId: string, widgetId: string) => {
    const l = getLayout(layoutId)
    if (!l) return
    l.widgets = l.widgets.filter((w) => w.id !== widgetId)
    save()
  }

  const ensureMigrated = (seed: DeckLayout): DeckLayout => {
    const existing = seed.pageId
      ? layouts.value.find((l) => l.pageId === seed.pageId)
      : undefined
    if (existing) return existing
    layouts.value.push(seed)
    save()
    return seed
  }

  return {
    layouts,
    getLayout,
    createLayout,
    duplicateLayout,
    deleteLayout,
    renameLayout,
    resizeLayout,
    addWidget,
    updateWidget,
    moveWidget,
    resizeWidget,
    removeWidget,
    ensureMigrated
  }
}

/** Flag de la UI nueva: 'legacy' (grid fijo) o 'layouts'. Migración suave, sin romper el editor. */
const DECK_UI_KEY = 'bundeck:deck-ui'
export function getDeckUiMode(): 'legacy' | 'layouts' {
  try {
    const v = localStorage.getItem(DECK_UI_KEY)
    if (v === 'layouts' || v === 'legacy') return v
    const env = (import.meta as any)?.env?.VITE_BD_LAYOUTS
    if (env === '1' || env === 'on') return 'layouts'
  } catch { /* noop */ }
  return 'legacy'
}
export function setDeckUiMode(m: 'legacy' | 'layouts') {
  try {
    localStorage.setItem(DECK_UI_KEY, m)
  } catch { /* noop */ }
}
