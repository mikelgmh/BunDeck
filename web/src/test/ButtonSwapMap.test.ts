import { describe, it, expect } from 'vitest'

// Pure logic extracted from web/src/composables/useStreamDeck.ts (handleSwap).
// Real: newMap = event.slotItemMap?.asObject || event.newSlotItemMap?.asObject || event.map
// If newMap is missing or not an object → early return (0 updates, no throw).
// For each button it looks up which slot it is in now (`item-<buttonId>`) and whether it changed
// computes newPosition = parseInt(slot.replace('slot-', '')).
// Empty slots have item `empty-N` and are ignored (no button maps to them).

interface TestButton {
  id: string
  position: number
}

interface PositionUpdate {
  button: TestButton
  newPosition: number
}

/** Resolves the map from a Swapy event (the 3 supported variants). */
function resolveSwapMap(event: any): Record<string, string> | null {
  const newMap = event?.slotItemMap?.asObject ?? event?.newSlotItemMap?.asObject ?? event?.map
  return newMap ?? null
}

/** Computes the pure position updates from the already-resolved map. */
function parseSwapMap(newMap: unknown, buttons: TestButton[]): PositionUpdate[] {
  // Early return: missing or non-object map → 0 updates, no throw
  if (!newMap || typeof newMap !== 'object' || Array.isArray(newMap)) {
    return []
  }
  const map = newMap as Record<string, string>
  const positionUpdates: PositionUpdate[] = []
  for (const button of buttons) {
    const newSlot = Object.keys(map).find((slot) => map[slot] === `item-${button.id}`)
    if (newSlot) {
      const newPosition = parseInt(newSlot.replace('slot-', ''), 10)
      if (button.position !== newPosition) {
        positionUpdates.push({ button, newPosition })
      }
    }
    // No newSlot → orphan button (e.g. slot outside the grid after a resize):
    // generates no update, documented in test 7.
  }
  return positionUpdates
}

/** Full entry point: event → updates (equivalent to handleSwap without a DB). */
function updatesFromEvent(event: any, buttons: TestButton[]): PositionUpdate[] {
  return parseSwapMap(resolveSwapMap(event), buttons)
}

const btn = (id: string, position: number): TestButton => ({ id, position })

describe('ButtonSwapMap (lógica pura de handleSwap)', () => {
  it('1. swap simple 0↔1 con 2 botones genera 2 updates con posiciones cruzadas', () => {
    const buttons = [btn('a', 0), btn('b', 1)]
    const event = { slotItemMap: { asObject: { 'slot-0': 'item-b', 'slot-1': 'item-a' } } }
    const updates = updatesFromEvent(event, buttons)
    expect(updates).toHaveLength(2)
    expect(updates).toContainEqual({ button: buttons[0], newPosition: 1 })
    expect(updates).toContainEqual({ button: buttons[1], newPosition: 0 })
  })

  it('2. mover botón a slot vacío genera 1 update (el otro botón no se toca)', () => {
    const buttons = [btn('a', 0), btn('b', 1)]
    // a moves to slot-2 (empty before); b stays at slot-1.
    // slot-0 is left empty (empty-0).
    const newMap = { 'slot-0': 'empty-0', 'slot-1': 'item-b', 'slot-2': 'item-a' }
    const updates = parseSwapMap(newMap, buttons)
    expect(updates).toHaveLength(1)
    expect(updates[0]).toEqual({ button: buttons[0], newPosition: 2 })
  })

  it('3. sin cambios genera 0 updates', () => {
    const buttons = [btn('a', 0), btn('b', 1)]
    const newMap = { 'slot-0': 'item-a', 'slot-1': 'item-b' }
    expect(parseSwapMap(newMap, buttons)).toEqual([])
  })

  it('4. newMap null/undefined/no-objeto → 0 updates sin throw (early return)', () => {
    const buttons = [btn('a', 0)]
    expect(parseSwapMap(null, buttons)).toEqual([])
    expect(parseSwapMap(undefined, buttons)).toEqual([])
    expect(parseSwapMap('slot-0', buttons)).toEqual([])
    expect(parseSwapMap(42, buttons)).toEqual([])
    expect(parseSwapMap(['item-a'], buttons)).toEqual([])
    // Events with no valid map do not throw either
    expect(updatesFromEvent({}, buttons)).toEqual([])
    expect(updatesFromEvent(null, buttons)).toEqual([])
    expect(updatesFromEvent({ slotItemMap: null, map: 'no-objeto' }, buttons)).toEqual([])
  })

  it('5. slots `empty-N` se ignoran (ningún botón mapea a ellos)', () => {
    const buttons = [btn('a', 0), btn('b', 1)]
    const newMap = {
      'slot-0': 'item-a',
      'slot-1': 'item-b',
      'slot-2': 'empty-0',
      'slot-3': 'empty-1'
    }
    const updates = parseSwapMap(newMap, buttons)
    expect(updates).toEqual([])
    // No update points at an empty slot
    for (const u of updates) {
      expect((newMap as Record<string, string>)[`slot-${u.newPosition}`]).not.toMatch(/^empty-/)
    }
  })

  it('6. ciclo de 3 (0→1, 1→2, 2→0) genera 3 updates correctos', () => {
    const buttons = [btn('a', 0), btn('b', 1), btn('c', 2)]
    const newMap = { 'slot-0': 'item-c', 'slot-1': 'item-a', 'slot-2': 'item-b' }
    const updates = parseSwapMap(newMap, buttons)
    expect(updates).toHaveLength(3)
    expect(updates).toContainEqual({ button: buttons[0], newPosition: 1 })
    expect(updates).toContainEqual({ button: buttons[1], newPosition: 2 })
    expect(updates).toContainEqual({ button: buttons[2], newPosition: 0 })
  })

  it('7. botón en BD pero ausente del mapa (slot fuera de grid tras resize) no genera update (huérfano)', () => {
    const buttons = [btn('a', 0), btn('b', 1), btn('ghost', 14)]
    // After shrinking the grid, the map only covers slot-0..slot-1; ghost no longer appears.
    const newMap = { 'slot-0': 'item-a', 'slot-1': 'item-b' }
    const updates = parseSwapMap(newMap, buttons)
    expect(updates).toEqual([])
    // Documented as an orphan: it is in the DB but has no slot in the map
    const orphans = buttons.filter(
      (b) => !Object.values(newMap).includes(`item-${b.id}`)
    )
    expect(orphans).toEqual([buttons[2]])
  })

  it('extra: acepta las variantes newSlotItemMap.asObject y map', () => {
    const buttons = [btn('a', 0), btn('b', 1)]
    const swapped = { 'slot-0': 'item-b', 'slot-1': 'item-a' }
    expect(updatesFromEvent({ newSlotItemMap: { asObject: swapped } }, buttons)).toHaveLength(2)
    expect(updatesFromEvent({ map: swapped }, buttons)).toHaveLength(2)
  })
})
