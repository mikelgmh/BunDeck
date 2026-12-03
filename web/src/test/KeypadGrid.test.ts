import { describe, expect, it } from 'vitest'
import {
  canonicalLayoutKey,
  defaultLayoutMap17,
  layoutMapToWidgets,
  modelForSize,
  normalizeLayoutMap,
  widgetsBoundingBox,
  widgetsToLayoutMap,
  type KeypadWidget,
} from '../composables/useKeypads'

describe('keypad grid libre: claves canónicas de persistencia', () => {
  it('canonicalLayoutKey es id corto en decimal (formato del daemon)', () => {
    expect(canonicalLayoutKey(83)).toBe('83')
    expect(canonicalLayoutKey(98)).toBe('98')
    // Sin "0x" en mayúsculas: validateKeypadLayout solo acepta
    // decimal 1..1024 o código canónico.
    expect(canonicalLayoutKey(83)).not.toMatch(/0x/i)
  })
})

describe('keypad grid libre: migración del mapa clásico a widgets', () => {
  it('generic-17 4×5 recupera las teclas anchas (0 w=2, + y Enter h=2)', () => {
    const map = normalizeLayoutMap(defaultLayoutMap17())
    const ws = layoutMapToWidgets(map, 4, 5, 'generic-17')
    expect(ws).toHaveLength(17)
    const byUsage = new Map(ws.map((w) => [w.usage, w]))
    expect(byUsage.get(98)).toMatchObject({ x: 0, y: 4, w: 2, h: 1 }) // Numpad0
    expect(byUsage.get(87)).toMatchObject({ x: 3, y: 1, w: 1, h: 2 }) // +
    expect(byUsage.get(88)).toMatchObject({ x: 3, y: 3, w: 1, h: 2 }) // Enter
    expect(byUsage.get(83)).toMatchObject({ x: 0, y: 0, w: 1, h: 1 }) // NumLock
  })

  it('sin modelo pero 4×5 con la plantilla completa también ensancha', () => {
    const dense: Record<string, number> = {}
    const usages = [83, 84, 85, 86, 95, 96, 97, 87, 92, 93, 94, 89, 90, 91, 88, 98, 99]
    usages.forEach((u, i) => { dense[String(u)] = i })
    const ws = layoutMapToWidgets(dense, 4, 5, null)
    const byUsage = new Map(ws.map((w) => [w.usage, w]))
    expect(byUsage.get(98)).toMatchObject({ x: 0, y: 4, w: 2, h: 1 })
    expect(byUsage.get(87)).toMatchObject({ x: 3, y: 1, w: 1, h: 2 })
  })

  it('mapa parcial grabado a mano queda 1×1 en su ancla (sin inventar anchos)', () => {
    const ws = layoutMapToWidgets({ '98': 16, '87': 7, '88': 15 }, 4, 5, null)
    for (const w of ws) expect(w).toMatchObject({ w: 1, h: 1 })
    expect(ws.find((w) => w.usage === 98)).toMatchObject({ x: 0, y: 4 })
  })

  it('otras geometrías no ensanchan (macropad 3×4 todo 1×1)', () => {
    const ws = layoutMapToWidgets({ '98': 0, '87': 1, '88': 2 }, 3, 4, 'macropad-12')
    for (const w of ws) expect(w).toMatchObject({ w: 1, h: 1 })
  })

  it('mapa vacío o nulo → sin widgets', () => {
    expect(layoutMapToWidgets({}, 4, 5, 'generic-17')).toEqual([])
    expect(layoutMapToWidgets(null, 4, 5, 'generic-17')).toEqual([])
  })
})

describe('keypad grid libre: widgets → layout_map persistible', () => {
  const w = (over: Partial<KeypadWidget> & { id: string }): KeypadWidget => ({
    x: 0, y: 0, w: 1, h: 1, usage: null, ...over,
  })

  it('roundtrip del generic-17 conserva anclas y claves decimales', () => {
    const ws = layoutMapToWidgets(normalizeLayoutMap(defaultLayoutMap17()), 4, 5, 'generic-17')
    const { map, cols, rows } = widgetsToLayoutMap(ws)
    expect(cols).toBe(4)
    expect(rows).toBe(5)
    expect(Object.keys(map)).toHaveLength(17)
    // Anclas canónicas del 4×5 (0 w=2 salta la 17; + salta la 11; Enter la 19).
    expect(map['83']).toBe(0)
    expect(map['98']).toBe(16)
    expect(map['99']).toBe(18)
    for (const k of Object.keys(map)) {
      expect(k).toMatch(/^\d+$/)
      expect(Number(k)).toBeGreaterThanOrEqual(1)
      expect(Number(k)).toBeLessThanOrEqual(1024)
    }
  })

  it('el bounding box manda cols/rows (grid libre, no fijo)', () => {
    const { cols, rows } = widgetsToLayoutMap([w({ id: 'a', x: 5, y: 6, usage: 83 })])
    expect(cols).toBe(6)
    expect(rows).toBe(7)
    expect(modelForSize(cols, rows)).toBeNull()
  })

  it('las celdas vacías no se persisten', () => {
    const { map } = widgetsToLayoutMap([
      w({ id: 'a', x: 0, y: 0, usage: 83 }),
      w({ id: 'b', x: 1, y: 0, usage: null }),
    ])
    expect(map).toEqual({ '83': 0 })
  })

  it('choque de ancla: se queda el primero (y,x), sin duplicar posición', () => {
    const { map } = widgetsToLayoutMap([
      w({ id: 'a', x: 0, y: 0, usage: 83 }),
      w({ id: 'b', x: 0, y: 0, usage: 84 }),
    ])
    expect(Object.values(map)).toHaveLength(1)
    expect(new Set(Object.values(map)).size).toBe(1)
  })

  it('bounding box acotado a 12×8', () => {
    expect(widgetsBoundingBox([w({ id: 'a', x: 50, y: 50, usage: 83 })])).toEqual({ cols: 12, rows: 8 })
    expect(widgetsBoundingBox([])).toEqual({ cols: 1, rows: 1 })
  })
})

