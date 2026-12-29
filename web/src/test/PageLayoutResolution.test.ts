import { describe, it, expect } from 'vitest'
import {
  resolvePageLayout,
  pageLayoutsOf,
  slugifyScreenName,
  isPhonePortrait,
  snapshotLayout,
  applyItemsToLayout,
  withoutLayoutKey,
  type PageLayoutsMap,
} from '../utils/pageLayouts'

const baseWidgets = [
  { id: 'a', x: 0, y: 0, w: 2, h: 1 },
  { id: 'b', x: 2, y: 0, w: 2, h: 1 },
  { id: 'c', x: 0, y: 1, w: 4, h: 1 },
]

const desktop = { width: 1920, height: 1080 }
const phone = { width: 390, height: 844 }

const at = (...rows: Array<[string, [number, number, number, number]]>) =>
  Object.fromEntries(rows) as Record<string, [number, number, number, number]>

describe('resolvePageLayout: prioridad y segregación (tarea 2)', () => {
  it('gana la clave por nombre de pantalla sobre la WxH exacta', () => {
    const layouts: PageLayoutsMap = {
      'mi-tablet': { cols: 4, rows: 6, at: at(['a', [3, 5, 1, 1]]) },
      '1920x1080': { cols: 8, rows: 4, at: at(['a', [0, 0, 1, 1]]) },
    }
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: { name: 'Mi Tablet', ...desktop } })
    expect(r.layoutKey).toBe('mi-tablet')
    expect(r.cols).toBe(4)
    expect(r.placements.find((p) => p.id === 'a')).toMatchObject({ x: 3, y: 5 })
  })

  it('sin nombre coincidente, gana la WxH exacta', () => {
    const layouts: PageLayoutsMap = {
      '1920x1080': { cols: 8, rows: 4, at: at(['a', [1, 2, 1, 1]]) },
    }
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: desktop })
    expect(r.layoutKey).toBe('1920x1080')
    expect(r.placements.find((p) => p.id === 'a')).toMatchObject({ x: 1, y: 2 })
  })

  it('layout scroll (teléfono) no aplica a tablet/escritorio', () => {
    const layouts: PageLayoutsMap = {
      phone: { cols: 4, rows: 8, scroll: true, at: at(['a', [0, 0, 4, 1]]) },
    }
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: desktop })
    expect(r.layoutKey).toBeNull()
    expect(r.cols).toBe(8)
    expect(r.generated).toBeNull()
  })

  it('layout no-scroll no aplica a teléfono vertical (cae a auto-stack)', () => {
    const layouts: PageLayoutsMap = {
      '390x844': { cols: 4, rows: 8, at: at(['a', [0, 0, 4, 1]]) },
    }
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: phone })
    expect(r.layoutKey).toBeNull()
    expect(r.generated).toBe('auto-stack')
  })

  it('layout scroll por WxH sí aplica en teléfono con ese viewport', () => {
    const layouts: PageLayoutsMap = {
      '390x844': { cols: 4, rows: 8, scroll: true, at: at(['a', [0, 3, 4, 1]]) },
    }
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: phone })
    expect(r.layoutKey).toBe('390x844')
    expect(r.generated).toBeNull()
    expect(r.placements.find((p) => p.id === 'a')).toMatchObject({ x: 0, y: 3 })
  })
})

describe('resolvePageLayout: recolocación, encogimiento y leftOut', () => {
  it('ausente en at[] se recoloca en el primer hueco libre sin solapar', () => {
    const layouts: PageLayoutsMap = {
      '1920x1080': { cols: 4, rows: 3, at: at(['a', [0, 0, 4, 1]]) },
    }
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: desktop })
    const byId = Object.fromEntries(r.placements.map((p) => [p.id, p]))
    expect(byId.a).toMatchObject({ x: 0, y: 0, w: 4, h: 1 })
    // b (2x1) y c (4x1) recolocados sin solapar con a ni entre sí.
    const boxes = r.placements
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const A = boxes[i]; const B = boxes[j]
        expect(A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h).toBe(false)
      }
    }
    expect(r.leftOut).toEqual([])
  })

  it('encoge paso a paso hasta 1×1 cuando solo cabe así', () => {
    // Layout 2x2 con 'a' ocupando casi todo: 'b' (2x2) solo cabe 1x1... en
    // realidad no queda ni 1 hueco para 2x2: a ocupa (0,0,2,1),(0,1,1,1) no
    // se puede con una caja; a ocupa (0,0,2,1), b 2x2 no cabe en fila y=1
    // (h=2 sobra): encoge a 2x1 en (0,1).
    const widgets = [
      { id: 'a', x: 0, y: 0, w: 2, h: 1 },
      { id: 'b', x: 0, y: 0, w: 2, h: 2 },
    ]
    const layouts: PageLayoutsMap = {
      '1920x1080': { cols: 2, rows: 2, at: at(['a', [0, 0, 2, 1]]) },
    }
    const r = resolvePageLayout({ widgets, cols: 8, rows: 4, layouts, screen: desktop })
    expect(r.placements.find((p) => p.id === 'b')).toMatchObject({ x: 0, y: 1, w: 2, h: 1 })
  })

  it('sin sitio ni encogiendo va a leftOut (layout lleno, no-scroll)', () => {
    const widgets = [
      { id: 'a', x: 0, y: 0, w: 1, h: 1 },
      { id: 'b', x: 1, y: 0, w: 1, h: 1 },
    ]
    const layouts: PageLayoutsMap = {
      '1920x1080': { cols: 1, rows: 1, at: at(['a', [0, 0, 1, 1]]) },
    }
    const r = resolvePageLayout({ widgets, cols: 8, rows: 4, layouts, screen: desktop })
    expect(r.placements.map((p) => p.id)).toEqual(['a'])
    expect(r.leftOut).toEqual(['b'])
  })

  it('entries corruptos (fuera de bounds / solapados / ids fantasma) no explotan', () => {
    const layouts: PageLayoutsMap = {
      '1920x1080': {
        cols: 2, rows: 2,
        at: at(
          ['a', [0, 0, 2, 1]],
          ['b', [1, 0, 2, 1]], // solapa con a y sobresale (x+w=3>2): se recoloca
          ['fantasma', [0, 1, 1, 1]], // id inexistente: ignorado
        ),
      },
    }
    const r = resolvePageLayout({ widgets: baseWidgets.slice(0, 2), cols: 8, rows: 4, layouts, screen: desktop })
    expect(r.placements.find((p) => p.id === 'a')).toMatchObject({ x: 0, y: 0, w: 2, h: 1 })
    expect(r.placements.find((p) => p.id === 'b')).toMatchObject({ x: 0, y: 1 })
    expect(r.leftOut).toEqual([])
  })
})

describe('resolvePageLayout: auto-stack y base', () => {
  it('teléfono sin layout: auto-stack en orden de documento, scroll, cols estrechas', () => {
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts: {}, screen: phone })
    expect(r.generated).toBe('auto-stack')
    expect(r.scroll).toBe(true)
    expect(r.cols).toBe(4)
    expect(r.leftOut).toEqual([])
    const byId = Object.fromEntries(r.placements.map((p) => [p.id, p]))
    // Orden y/x: a y b en la primera fila (2+2 en 4 cols, con ensanche b
    // puede estirar si hay hueco); c (4x1) debajo a ancho completo.
    expect(byId.a.y).toBe(0)
    expect(byId.c.y).toBeGreaterThan(byId.a.y)
    expect(byId.c.w).toBeLessThanOrEqual(4)
    const overlap = r.placements.some((A, i) =>
      r.placements.some((B, j) => j > i && A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h))
    expect(overlap).toBe(false)
  })

  it('sin layout y no teléfono: base intacta (mock de migración cero)', () => {
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts: {}, screen: desktop })
    expect(r).toMatchObject({ cols: 8, rows: 4, scroll: false, layoutKey: null, generated: null })
    expect(r.placements).toEqual(baseWidgets)
    expect(r.leftOut).toEqual([])
  })

  it('view declarada se conserva si recorta; scroll extiende rows al fondo real', () => {
    const layouts: PageLayoutsMap = {
      phone: { cols: 4, rows: 4, scroll: true, view: 3, at: at(['a', [0, 0, 2, 1]]) },
    }
    const r = resolvePageLayout({ widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: { name: 'Phone', ...phone } })
    expect(r.layoutKey).toBe('phone')
    expect(r.view).toBe(3)
    expect(r.rows).toBeGreaterThanOrEqual(4)
  })

  it('forceKey (editor) aplica el layout sin segregación', () => {
    const layouts: PageLayoutsMap = {
      phone: { cols: 4, rows: 8, scroll: true, at: at(['a', [1, 2, 2, 1]]) },
    }
    const r = resolvePageLayout({
      widgets: baseWidgets, cols: 8, rows: 4, layouts, screen: desktop, forceKey: 'phone',
    })
    expect(r.layoutKey).toBe('phone')
    expect(r.placements.find((p) => p.id === 'a')).toMatchObject({ x: 1, y: 2 })
  })
})

describe('pageLayouts helpers', () => {
  it('isPhonePortrait estilo DashHub (<=499 y portrait)', () => {
    expect(isPhonePortrait(390, 844)).toBe(true)
    expect(isPhonePortrait(499, 499)).toBe(true)
    expect(isPhonePortrait(500, 900)).toBe(false)
    expect(isPhonePortrait(390, 300)).toBe(false)
    expect(isPhonePortrait(768, 1024)).toBe(false)
  })

  it('slugifyScreenName para claves de sesión reales', () => {
    expect(slugifyScreenName('iPad Safari')).toBe('ipad-safari')
    expect(slugifyScreenName('  Mi Móvil!! ')).toBe('mi-movil')
    expect(slugifyScreenName('')).toBeNull()
    expect(slugifyScreenName('---')).toBeNull()
  })

  it('pageLayoutsOf parsea data objeto/string y descarta layouts corruptos', () => {
    const good = { layoutMode: 'gridstack', layouts: { phone: { cols: 4, rows: 8, scroll: true, at: { a: [0, 0, 1, 1] } } } }
    expect(pageLayoutsOf(good).phone).toMatchObject({ cols: 4, rows: 8, scroll: true })
    expect(pageLayoutsOf(JSON.stringify(good)).phone).toMatchObject({ cols: 4, rows: 8 })
    expect(pageLayoutsOf({})).toEqual({})
    expect(pageLayoutsOf(null)).toEqual({})
    expect(pageLayoutsOf('{roto')).toEqual({})
    expect(pageLayoutsOf({ layouts: { mala: { cols: 0, rows: 8, at: {} }, ok: { cols: 2, rows: 2, at: {} } } }).ok).toBeTruthy()
  })

  it('snapshotLayout + applyItemsToLayout + withoutLayoutKey (editor)', () => {
    const snap = snapshotLayout(baseWidgets, 8, 4)
    expect(snap.at).toEqual({ a: [0, 0, 2, 1], b: [2, 0, 2, 1], c: [0, 1, 4, 1] })
    const moved = applyItemsToLayout(snap, [{ id: 'b', x: 5, y: 3, w: 2, h: 1 }])
    expect(moved.at.b).toEqual([5, 3, 2, 1])
    expect(moved.at.a).toEqual([0, 0, 2, 1])
    // Fuera de bounds: ignorado.
    expect(applyItemsToLayout(snap, [{ id: 'b', x: 7, y: 3, w: 2, h: 1 }]).at.b).toEqual([2, 0, 2, 1])
    const layouts: PageLayoutsMap = { phone: snap, '390x844': snap }
    expect(Object.keys(withoutLayoutKey(layouts, 'phone'))).toEqual(['390x844'])
  })
})
