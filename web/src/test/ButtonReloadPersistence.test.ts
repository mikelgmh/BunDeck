import { describe, it, expect } from 'vitest'

// W3: position persistence after reload (F5).
// Simulates DB + API + web state with local functions.
// - loadButtons: GET /buttons?pageId → currentButtons = response
//   (the daemon orders by ORDER BY position, daemon/src/db.ts getButtonsByPage).
// - After F5 all Vue state is lost and rebuilt with
//   loadProfiles→loadProfile→loadButtons; positions come from the DB.

interface Row {
  id: string
  pageId: string
  position: number
  label: string
}

interface WebState {
  currentButtons: Row[]
}

// --- local simulation ---

function makeDb(rows: Row[]): Row[] {
  return rows.map((r) => ({ ...r }))
}

// GET /buttons?pageId — daemon: SELECT * WHERE page_id ORDER BY position
function apiGetButtons(db: Row[], pageId: string): Row[] {
  return db
    .filter((r) => r.pageId === pageId)
    .sort((a, b) => a.position - b.position)
    .map((r) => ({ ...r })) // JSON response = copies
}

// PUT /buttons/:id — updates position/data; may fail silently
function apiPutButton(
  db: Row[],
  id: string,
  patch: Partial<Row>,
  opts: { failIds?: string[]; putCount?: { n: number } } = {},
): { success: boolean } {
  if (opts.putCount) opts.putCount.n += 1
  if (opts.failIds?.includes(id)) return { success: false }
  const row = db.find((r) => r.id === id)
  if (!row) return { success: false }
  Object.assign(row, patch)
  return { success: true }
}

// web loadButtons: currentButtons = the GET response
function loadButtons(state: WebState, db: Row[], pageId: string): void {
  state.currentButtons = apiGetButtons(db, pageId)
}

// F5: all Vue state is emptied and reloaded from the DB
function reloadPage(state: WebState, db: Row[], pageId: string): void {
  state.currentButtons = [] // lost state
  // reconstruction: loadProfiles→loadProfile→loadButtons
  loadButtons(state, db, pageId)
}

// Two-button swap: builds newMap id→new position, validates and sends PUTs.
// Returns earlyReturn:true if the map is invalid (0 PUTs, no visible error).
function swapButtons(
  state: WebState,
  db: Row[],
  idA: string,
  idB: string,
  opts: { failIds?: string[]; putCount?: { n: number } } = {},
): { sent: number; earlyReturn: boolean } {
  const a = state.currentButtons.find((b) => b.id === idA)
  const b = state.currentButtons.find((b) => b.id === idB)
  const newMap = new Map<string, number>()
  if (a && b) {
    newMap.set(idA, b.position)
    newMap.set(idB, a.position)
  }
  // validation: invalid map → early return with no visible error
  const positions = [...newMap.values()]
  const valid =
    newMap.size === 2 &&
    positions.every((p) => Number.isInteger(p) && p >= 0) &&
    new Set(positions).size === 2
  if (!valid) return { sent: 0, earlyReturn: true }

  // send: updates the DB via PUT and local state optimistically
  // (the documented bug: success is not checked → silent failure)
  for (const [id, position] of newMap) {
    apiPutButton(db, id, { position }, opts)
    const local = state.currentButtons.find((x) => x.id === id)
    if (local) local.position = position
  }
  // reorders the local view as the grid would after the swap
  state.currentButtons.sort((x, y) => x.position - y.position)
  return { sent: newMap.size, earlyReturn: false }
}

function getButtonAt(state: WebState, position: number): Row | undefined {
  return state.currentButtons.find((b) => b.position === position)
}

function renderGrid(buttons: Row[], slots: number): {
  visible: Row[]
  hidden: Row[]
} {
  const visible = buttons.filter((b) => b.position < slots)
  const hidden = buttons.filter((b) => b.position >= slots)
  return { visible, hidden }
}

function seedPage(n: number, pageId = 'p1'): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `btn-${i}`,
    pageId,
    position: i,
    label: `btn-${i}`,
  }))
}

describe('ButtonReloadPersistence (W3)', () => {
  it('1. swap OK + reload → posiciones nuevas persisten', () => {
    const db = makeDb(seedPage(4))
    const state: WebState = { currentButtons: [] }
    loadButtons(state, db, 'p1')

    const res = swapButtons(state, db, 'btn-0', 'btn-1')
    expect(res.earlyReturn).toBe(false)
    expect(res.sent).toBe(2)

    reloadPage(state, db, 'p1') // F5

    expect(getButtonAt(state, 0)?.id).toBe('btn-1')
    expect(getButtonAt(state, 1)?.id).toBe('btn-0')
  })

  it('2. PUT fallido silencioso + reload → la posición vieja "resucita"', () => {
    const db = makeDb(seedPage(4))
    const state: WebState = { currentButtons: [] }
    loadButtons(state, db, 'p1')

    // one update fails but the code does not check success: the local view
    // shows the swap while the DB keeps the old position
    const res = swapButtons(state, db, 'btn-0', 'btn-1', {
      failIds: ['btn-1'],
    })
    expect(res.sent).toBe(2)
    // optimistic (stale) view: looks moved
    expect(getButtonAt(state, 0)?.id).toBe('btn-1')

    reloadPage(state, db, 'p1') // F5: the DB rules

    // btn-1 was never persisted → back to position 1, btn-0 stays at 0
    // (or ends up duplicated/inconsistent depending on which PUT failed; what the
    // user perceives as "positions are not saved")
    const pos0 = db.find((r) => r.id === 'btn-0')!.position
    const pos1 = db.find((r) => r.id === 'btn-1')!.position
    expect(pos1).toBe(1) // did not move in the DB
    expect(pos0).toBe(1) // the other one did move → collision after a partial failure
    // after F5 the order is no longer the desired swap [btn-1, btn-0]:
    // two rows sit at position 1 and the old one "resurrects"
    expect(state.currentButtons.map((b) => b.id)).not.toEqual([
      'btn-1',
      'btn-0',
      'btn-2',
      'btn-3',
    ])
    expect(
      state.currentButtons.filter((b) => b.position === 1).map((b) => b.id),
    ).toEqual(expect.arrayContaining(['btn-0', 'btn-1']))
  })

  it('3. newMap inválido (early return, 0 PUTs) + reload → nada cambió', () => {
    const db = makeDb(seedPage(4))
    const state: WebState = { currentButtons: [] }
    loadButtons(state, db, 'p1')
    const putCount = { n: 0 }

    // missing destination id → invalid map → early return with no visible error
    const res = swapButtons(state, db, 'btn-0', 'btn-inexistente', {
      putCount,
    })
    expect(res.earlyReturn).toBe(true)
    expect(res.sent).toBe(0)
    expect(putCount.n).toBe(0)

    reloadPage(state, db, 'p1') // F5

    // "I move it and on reload everything is the same": the DB never received anything
    expect(state.currentButtons.map((b) => b.id)).toEqual([
      'btn-0',
      'btn-1',
      'btn-2',
      'btn-3',
    ])
    expect(state.currentButtons.map((b) => b.position)).toEqual([0, 1, 2, 3])
  })

  it('4. doble fila con misma position → getButton devuelve siempre la primera', () => {
    const db = makeDb([
      { id: 'btn-a', pageId: 'p1', position: 0, label: 'A' },
      { id: 'btn-b', pageId: 'p1', position: 0, label: 'B (duplicada)' },
      { id: 'btn-c', pageId: 'p1', position: 1, label: 'C' },
    ])
    const state: WebState = { currentButtons: [] }
    reloadPage(state, db, 'p1')

    // ORDER BY position returns both with the same position (ambiguous order)
    const atZero = state.currentButtons.filter((b) => b.position === 0)
    expect(atZero).toHaveLength(2)

    // the by-position find/lookup always returns the first:
    // the second stays invisible/an orphan even though it exists in the DB
    expect(getButtonAt(state, 0)?.id).toBe(atZero[0].id)
    expect(state.currentButtons.map((b) => b.id)).toContain('btn-b')
    expect(getButtonAt(state, 0)?.id).not.toBe('btn-b')
  })

  it('5. resize que encoge el grid (15→6) + reload: 4 botones "perdidos" visualmente', () => {
    const db = makeDb(seedPage(10))
    const state: WebState = { currentButtons: [] }
    reloadPage(state, db, 'p1') // F5 brings all 10 from the DB

    expect(state.currentButtons).toHaveLength(10)

    const { visible, hidden } = renderGrid(state.currentButtons, 6)
    expect(visible).toHaveLength(6)
    expect(hidden).toHaveLength(4)
    // they exist in the DB but the grid does not render them
    expect(db).toHaveLength(10)
    expect(hidden.map((b) => b.position)).toEqual([6, 7, 8, 9])
  })

  it('6. edición sin guardar + swap pisa la edición con la data vieja', () => {
    const db = makeDb(seedPage(3))
    const state: WebState = { currentButtons: [] }
    loadButtons(state, db, 'p1')

    // user edits btn-0's label but selectButton has not yet run
    // saveButtonConfig for the previous button: the draft only lives in memory
    const unsavedDraft = { label: 'NUEVO LABEL (sin guardar)' }
    expect(db.find((r) => r.id === 'btn-0')!.label).toBe('btn-0')

    // the swap builds the PUT from currentButtons (stale data, old label)
    const stale = state.currentButtons.find((b) => b.id === 'btn-0')!
    const putPayload = { position: 1, label: stale.label }
    expect(putPayload.label).toBe('btn-0') // carries the old data, not the draft
    apiPutButton(db, 'btn-0', putPayload)
    stale.position = 1

    reloadPage(state, db, 'p1') // F5

    // the edit never reached the DB and the swap's PUT stomped it: lost
    expect(db.find((r) => r.id === 'btn-0')!.label).toBe('btn-0')
    expect(db.find((r) => r.id === 'btn-0')!.label).not.toBe(
      unsavedDraft.label,
    )
  })
})
