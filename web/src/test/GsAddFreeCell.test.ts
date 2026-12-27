import { describe, it, expect } from 'vitest'
import { planFreeCell } from '../composables/useDeckLayouts'

// Bug: in Free mode, with a visible 1×2 gap, "Añadir tecla" put
// nothing in the gap. Cause: the search also consulted `position`
// (takenPos), a legacy order that goes stale when dragging widgets in free mode
// (moving only persists x/y/w/h). The visible gap was skipped and the key fell
// below the grid — or the POST collided with a 409.
// planFreeCell only looks at geometric occupancy and returns a unique position.

const COLS = 6
const ROWS = 3

/** 6×3 page full except the 1×2 gap at (5,0)-(5,1), with geometry = cell. */
function fullExceptGap() {
  const list: any[] = []
  for (let pos = 0; pos < 18; pos++) {
    if (pos === 5 || pos === 11) continue
    list.push({ id: `b${pos}`, position: pos, x: pos % COLS, y: Math.floor(pos / COLS), w: 1, h: 1, data: {} })
  }
  return list
}

describe('planFreeCell (Añadir tecla en Libre)', () => {
  it('repro bug: hueco 1×2 con positions stale → usa el hueco, no debajo del grid', () => {
    // Two widgets dragged out of the gap but with stale positions (5 and 11).
    const buttons = [
      ...fullExceptGap(),
      { id: 'moved5', position: 5, x: 0, y: 0, w: 1, h: 1, data: {} },
      { id: 'moved11', position: 11, x: 1, y: 0, w: 1, h: 1, data: {} },
    ]
    const spot = planFreeCell(buttons, COLS, ROWS)
    // The old algorithm returned {x:0, y:3, position:18} (below the grid).
    expect(spot).not.toBeNull()
    expect(spot!.x).toBe(5)
    expect(spot!.y).toBe(0)
    // Slot 5 is held by a moved widget → decoupled, unique position.
    expect(spot!.position).toBe(18)
  })

  it('hueco real sin stale → celda del hueco y position = celda', () => {
    const spot = planFreeCell(fullExceptGap(), COLS, ROWS)
    expect(spot).toEqual({ x: 5, y: 0, position: 5 })
  })

  it('grid lleno → extiende una fila debajo, con position única', () => {
    const full: any[] = []
    for (let pos = 0; pos < 18; pos++) {
      full.push({ id: `b${pos}`, position: pos, x: pos % COLS, y: Math.floor(pos / COLS), w: 1, h: 1, data: {} })
    }
    expect(planFreeCell(full, COLS, ROWS)).toEqual({ x: 0, y: 3, position: 18 })
  })

  it('sin hueco dentro del límite → null (gsNoRoom)', () => {
    const full: any[] = []
    for (let pos = 0; pos < 18; pos++) {
      full.push({ id: `b${pos}`, position: pos, x: pos % COLS, y: Math.floor(pos / COLS), w: 1, h: 1, data: {} })
    }
    expect(planFreeCell(full, COLS, ROWS, 0)).toBeNull()
  })

  it('widget 2×2 bloquea sus 4 celdas', () => {
    const buttons = [
      { id: 'big', position: 0, x: 0, y: 0, w: 2, h: 2, data: {} },
      { id: 'b2', position: 2, x: 2, y: 0, w: 1, h: 1, data: {} },
    ]
    const spot = planFreeCell(buttons, 3, 2)
    // Cells 0,1,3,4 taken by the 2×2; 2 taken → first free: (0,1)=cell 3... taken → (1,1)=4 taken → (2,1)=5.
    expect(spot).toEqual({ x: 2, y: 1, position: 5 })
  })

  it('tecla clásica sin x/y deriva su geometría de position', () => {
    const buttons = [{ id: 'legacy', position: 7, data: {} }]
    const spot = planFreeCell(buttons, COLS, ROWS)
    // Cell 7 taken by fallback; first free: 0.
    expect(spot).toEqual({ x: 0, y: 0, position: 0 })
  })

  it('página vacía → origen con position 0', () => {
    expect(planFreeCell([], COLS, ROWS)).toEqual({ x: 0, y: 0, position: 0 })
  })

  it('position nunca colisiona aunque el hueco tenga slot tomado', () => {
    const buttons = [
      ...fullExceptGap(),
      { id: 'moved5', position: 5, x: 0, y: 0, w: 1, h: 1, data: {} },
      { id: 'moved11', position: 11, x: 1, y: 0, w: 1, h: 1, data: {} },
    ]
    const taken = new Set(buttons.map((b) => b.position))
    const spot = planFreeCell(buttons, COLS, ROWS)!
    // With position = cell (5) the POST would 409; with max+1 it does not.
    expect(taken.has(spot.position)).toBe(false)
  })
})
