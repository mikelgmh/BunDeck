import { describe, it, expect } from 'vitest'
import { planCellsWidget, planFreeWidget, cellsDeclaredRows, gridResizeFits } from '../composables/useDeckLayouts'
import { announcedActionSize, resolveActionSize } from '../utils/actionSize'
import { parseLayoutMode } from '../composables/useDevices'

describe('modo cells: parser y defaults (tarea 1)', () => {
  it('cells resuelve celdas; desconocido/ausente sigue classic; libre intacta', () => {
    expect(parseLayoutMode({ layoutMode: 'cells' })).toBe('cells')
    expect(parseLayoutMode(JSON.stringify({ layoutMode: 'cells' }))).toBe('cells')
    expect(parseLayoutMode({ layoutMode: 'gridstack' })).toBe('gridstack')
    expect(parseLayoutMode({})).toBe('classic')
    expect(parseLayoutMode({ layoutMode: 'inventado' })).toBe('classic')
    expect(parseLayoutMode(null)).toBe('classic')
  })

  it('gridResizeFits trata cells como libre (geometría, no positions)', () => {
    const buttons = [{ id: 'a', position: 0, x: 0, y: 0, w: 2, h: 1 }]
    expect(gridResizeFits('cells', [], buttons, 2, 1)).toBe(true)
    expect(gridResizeFits('cells', [], buttons, 1, 1)).toBe(false)
    expect(gridResizeFits('gridstack', [], buttons, 2, 1)).toBe(true)
    expect(gridResizeFits('classic', [9], [], 3, 2)).toBe(false)
  })

  it('el tamaño anunciado en celdas es el resuelto (como en libre), no 1x1', () => {
    const adata = { size: { w: 2, h: 1 } }
    expect(announcedActionSize(adata, 'cells')).toEqual({ w: 2, h: 1 })
    expect(announcedActionSize(adata, 'classic')).toEqual({ w: 1, h: 1 })
    expect(resolveActionSize(adata)).toEqual({ w: 2, h: 1 })
  })
})

describe('planCellsWidget: filas fijas con encogimiento (tarea 4)', () => {
  it('drop 2x1 en celda libre se coloca tal cual', () => {
    const plan = planCellsWidget([], 8, 4, 2, 1, { x: 3, y: 1 })
    expect(plan).toEqual({ x: 3, y: 1, position: 11, w: 2, h: 1 })
  })

  it('drop ocupado/fuera busca el primer hueco al tamaño pedido', () => {
    const buttons = [{ id: 'a', position: 0, x: 0, y: 0, w: 2, h: 1 }]
    const plan = planCellsWidget(buttons, 4, 2, 2, 1, { x: 0, y: 0 })
    expect(plan).toMatchObject({ x: 2, y: 0, w: 2, h: 1 })
  })

  it('sin hueco al tamaño pedido encoge paso a paso hasta caber', () => {
    // Único hueco libre: (1,1) 1x1. Pedido 2x2 -> encoge a 1x1 ahí.
    const buttons = [
      { id: 'a', position: 0, x: 0, y: 0, w: 2, h: 1 },
      { id: 'b', position: 2, x: 0, y: 1, w: 1, h: 1 },
    ]
    const plan = planCellsWidget(buttons, 2, 2, 2, 2)
    expect(plan).toMatchObject({ x: 1, y: 1, w: 1, h: 1 })
  })

  it('página llena: null (no crear) y nunca filas más allá de las declaradas', () => {
    const buttons = [{ id: 'a', position: 0, x: 0, y: 0, w: 2, h: 2 }]
    expect(planCellsWidget(buttons, 2, 2, 1, 1)).toBeNull()
    const plan = planFreeWidget(buttons, 2, 2, 1, 1, null, 0)
    expect(plan).toBeNull()
  })

  it('drop en la última fila no se extiende bajo el grid declarado', () => {
    const plan = planCellsWidget([], 4, 2, 2, 2, { x: 3, y: 1 })
    // Origen acotado para que el 2x2 quepa entero: (2,0).
    expect(plan).toMatchObject({ x: 2, y: 0, w: 2, h: 2 })
  })
})

describe('conversión libre -> celdas: filas declaradas no pierden widgets (tarea 2)', () => {
  it('widget tocando la última fila/columna conservado (rows = fondo ocupado)', () => {
    const buttons = [
      { id: 'a', position: 0, x: 0, y: 0, w: 2, h: 1 },
      { id: 'edge', position: 20, x: 6, y: 3, w: 2, h: 1 },
    ]
    expect(cellsDeclaredRows(buttons, 8, 4)).toBe(4)
    expect(cellsDeclaredRows(buttons, 8, 2)).toBe(4)
  })

  it('widget desbordado bajo el grid actual amplía las declaradas', () => {
    const buttons = [{ id: 'deep', position: 40, x: 0, y: 6, w: 1, h: 2 }]
    expect(cellsDeclaredRows(buttons, 8, 3)).toBe(8)
  })

  it('sin widgets conserva las filas configu­radas', () => {
    expect(cellsDeclaredRows([], 8, 4)).toBe(4)
  })
})
