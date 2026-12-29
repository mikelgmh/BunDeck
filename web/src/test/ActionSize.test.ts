import { describe, it, expect } from 'vitest'
import { resolveActionSize, explicitActionSize, announcedActionSize, actionPreviewKind } from '../utils/actionSize'
import { planFreeWidget, planFreeCell } from '../composables/useDeckLayouts'

describe('resolveActionSize (drawer Fase 1, tarea 1)', () => {
  it('el explícito gana al default de tipo', () => {
    expect(resolveActionSize({ size: { w: 3, h: 2 }, kind: 'slider' })).toEqual({ w: 3, h: 2 })
    expect(resolveActionSize({ size: { w: 2, h: 1 } })).toEqual({ w: 2, h: 1 })
  })

  it('sin explícito manda el default del tipo de widget libre (espejo GPUI)', () => {
    expect(resolveActionSize({ kind: 'slider' })).toEqual({ w: 2, h: 1 })
    expect(resolveActionSize({ widgetKind: 'slider' })).toEqual({ w: 2, h: 1 })
    expect(resolveActionSize({ kind: 'clock' })).toEqual({ w: 1, h: 1 })
    expect(resolveActionSize({ kind: 'timer' })).toEqual({ w: 1, h: 1 })
    expect(resolveActionSize({ kind: 'action' })).toEqual({ w: 1, h: 1 })
  })

  it('acción de plugin sin metadatos (y locales) resuelven 1×1 finito', () => {
    expect(resolveActionSize({})).toEqual({ w: 1, h: 1 })
    expect(resolveActionSize(null)).toEqual({ w: 1, h: 1 })
    expect(resolveActionSize(undefined)).toEqual({ w: 1, h: 1 })
    expect(resolveActionSize({ surface: 'control', component: 'volume-range' })).toEqual({ w: 1, h: 1 })
  })

  it('size mal formado no rompe: cae al default del tipo', () => {
    expect(explicitActionSize({ size: { w: 0, h: 1 } })).toBeNull()
    expect(explicitActionSize({ size: { w: Number.NaN, h: 1 } })).toBeNull()
    expect(explicitActionSize({ size: '2x1' })).toBeNull()
    expect(resolveActionSize({ size: { w: 0, h: 1 }, kind: 'slider' })).toEqual({ w: 2, h: 1 })
  })

  it('kind desconocido se trata como action', () => {
    expect(actionPreviewKind({ kind: 'widget-raro' })).toBe('action')
    expect(actionPreviewKind(null)).toBe('action')
  })

  it('classic anuncia siempre 1×1 aunque el libre resuelva 2×1', () => {
    const adata = { size: { w: 2, h: 1 } }
    expect(announcedActionSize(adata, 'classic')).toEqual({ w: 1, h: 1 })
    expect(announcedActionSize(adata, undefined)).toEqual({ w: 1, h: 1 })
    expect(announcedActionSize(adata, 'gridstack')).toEqual({ w: 2, h: 1 })
  })
})

describe('planFreeWidget (tarea 4: drop libre con tamaño)', () => {
  const COLS = 8
  const ROWS = 4

  it('drop 2×1 (fixture con metadato) crea el plan con ese w/h en la celda de drop', () => {
    const size = resolveActionSize({ size: { w: 2, h: 1 } })
    const plan = planFreeWidget([], COLS, ROWS, size.w, size.h, { x: 3, y: 1 })
    expect(plan).toEqual({ x: 3, y: 1, position: 11, w: 2, h: 1 })
  })

  it('el origen de drop se acota para que el rectángulo quepa en el grid visible', () => {
    const plan = planFreeWidget([], 5, 3, 2, 2, { x: 99, y: 99 })
    expect(plan).toEqual({ x: 3, y: 1, position: 8, w: 2, h: 2 })
  })

  it('si el rectángulo de drop solapa, busca el primer hueco libre del mismo tamaño', () => {
    const buttons = [{ id: 'a', position: 0, x: 1, y: 0, w: 2, h: 1 }]
    const plan = planFreeWidget(buttons, COLS, ROWS, 2, 1, { x: 1, y: 0 })
    // (1,0)-(2,0) ocupados: primer rect 2×1 libre en orden por filas.
    expect(plan).toEqual({ x: 3, y: 0, position: 3, w: 2, h: 1 })
  })

  it('sin drop encuentra el primer rectángulo libre; geometría legacy desde position', () => {
    const buttons = [
      { id: 'a', position: 0, x: null, y: null, w: 1, h: 1 },
      { id: 'b', position: 1, x: null, y: null, w: 1, h: 1 },
    ]
    const plan = planFreeWidget(buttons, 4, 2, 2, 1)
    expect(plan).toEqual({ x: 2, y: 0, position: 2, w: 2, h: 1 })
  })

  it('1×1 sin drop equivale a planFreeCell (Añadir de siempre)', () => {
    const buttons = [{ id: 'a', position: 5, x: 0, y: 0, w: 1, h: 1 }]
    expect(planFreeWidget(buttons, 4, 2, 1, 1)).toMatchObject(planFreeCell(buttons, 4, 2)!)
  })

  it('w se acota a las columnas de la página', () => {
    const plan = planFreeWidget([], 2, 2, 5, 1)
    expect(plan).toEqual({ x: 0, y: 0, position: 0, w: 2, h: 1 })
  })
})
