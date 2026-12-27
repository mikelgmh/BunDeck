import { describe, it, expect } from 'vitest'

// W5: moving + editing with no bounce (serialized optimistic swap + edit by ID).
// Pure replica of the web flow (useStreamDeck.ts):
//  - buttons carry ACTIONS (shell/http/hotkey) and render in the grid;
//  - moving = drag & drop (Swapy slotItemMap) with chained persistence
//    FIFO; the selection follows the button by ID;
//  - editing after moving resolves the button BY ID (not by the old position);
//  - its own WS echo (mutationId) is ignored so it does not "bounce" back to the old place.

interface Action {
  id: string
  type: string
  parameters: Record<string, unknown>
}

interface Btn {
  id: string
  position: number
  label: string
  actions: Action[]
}

interface WebState {
  currentButtons: Btn[]
  selectedPos: number | null
  selectedId: string | null
}

const shellAction = (command: string): Action => ({ id: `a-${command}`, type: 'shell.shell', parameters: { command } })
const httpAction = (url: string): Action => ({ id: `a-${url}`, type: 'http.http', parameters: { url, method: 'GET' } })
const hotkeyAction = (keys: string): Action => ({ id: `a-${keys}`, type: 'hotkey.hotkey', parameters: { keys } })

function seed(): Btn[] {
  return [
    { id: 'A', position: 0, label: 'Shell', actions: [shellAction('notepad.exe')] },
    { id: 'B', position: 1, label: 'HTTP', actions: [httpAction('http://luz/salon')] },
    { id: 'C', position: 2, label: 'Hotkey', actions: [hotkeyAction('ctrl+s')] },
  ]
}

// --- fixed frontend replicas ---

function getButton(state: WebState, position: number): Btn | undefined {
  return state.currentButtons.find((b) => b.position === position)
}

// Visible grid: slot -> "label[nActions]" (so you SEE them move in the grid)
function renderGrid(state: WebState, slots: number): string[] {
  return Array.from({ length: slots }, (_, i) => {
    const b = getButton(state, i)
    return b ? `${b.label}[${b.actions.length}]` : '·'
  })
}

function selectButton(state: WebState, position: number): void {
  state.selectedPos = position
  state.selectedId = getButton(state, position)?.id ?? null
}

// Swapy slotItemMap: { 'slot-N': 'item-<id>' | 'empty-N' }
function computeUpdates(state: WebState, map: Record<string, string>): Array<{ id: string; newPosition: number }> {
  const updates: Array<{ id: string; newPosition: number }> = []
  for (const b of state.currentButtons) {
    const slot = Object.keys(map).find((s) => map[s] === `item-${b.id}`)
    if (slot) {
      const pos = parseInt(slot.replace('slot-', ''), 10)
      if (Number.isInteger(pos) && b.position !== pos) updates.push({ id: b.id, newPosition: pos })
    }
  }
  return updates
}

// Optimistic swap: applies locally + the selection follows the button by ID
function applyOptimistic(state: WebState, updates: Array<{ id: string; newPosition: number }>): void {
  for (const u of updates) {
    const b = state.currentButtons.find((x) => x.id === u.id)
    if (b) b.position = u.newPosition
  }
  if (state.selectedId) {
    const sel = state.currentButtons.find((b) => b.id === state.selectedId)
    if (sel) state.selectedPos = sel.position
  }
}

// Save by ID: the PUT goes to the edited button even if it changed position
function saveById(state: WebState, db: Map<string, Btn>, patch: Partial<Btn>): { putId: string | null } {
  const editing = state.selectedId
    ? state.currentButtons.find((b) => b.id === state.selectedId)
    : state.selectedPos !== null
      ? getButton(state, state.selectedPos)
      : undefined
  if (!editing) return { putId: null }
  const row = db.get(editing.id)
  if (!row) return { putId: null }
  Object.assign(row, JSON.parse(JSON.stringify(patch)))
  const local = state.currentButtons.find((b) => b.id === editing.id)
  if (local) Object.assign(local, JSON.parse(JSON.stringify(patch)))
  return { putId: editing.id }
}

// --- fake server with controllable latency ---

function makeServer(initial: Btn[]) {
  const db = new Map(initial.map((r) => [r.id, JSON.parse(JSON.stringify(r))]))
  const applied: Array<{ order: Array<{ id: string; position: number }>; mutationId: string }> = []
  const broadcasts: Array<{ pageId: string; mutationId: string }> = []
  return {
    db,
    // Each reorder returns a deferred: the test decides the arrival order
    sendReorder(order: Array<{ id: string; position: number }>, mutationId: string) {
      let resolve!: () => void
      const done = new Promise<void>((res) => { resolve = res })
      return {
        done,
        complete() {
          for (const o of order) {
            const row = db.get(o.id)
            if (row) row.position = o.position
          }
          applied.push({ order, mutationId })
          broadcasts.push({ pageId: 'p1', mutationId })
          resolve()
        },
      }
    },
    applied,
    broadcasts,
  }
}

// WS echo: if the mutationId is our pending one, it is ignored (no reload)
function handleReorderBroadcast(
  state: WebState,
  server: ReturnType<typeof makeServer>,
  payload: { pageId: string; mutationId: string },
  pending: Set<string>,
  reloads: { n: number },
): void {
  if (pending.has(payload.mutationId)) {
    pending.delete(payload.mutationId)
    return // own echo: the optimistic state is already current
  }
  reloads.n += 1
  state.currentButtons = [...server.db.values()].map((b) => JSON.parse(JSON.stringify(b)))
}

describe('ButtonSwapFollowEdit (W5)', () => {
  it('1. muevo A(0)→slot 5 con acciones y el grid lo muestra allí', () => {
    const state: WebState = { currentButtons: seed(), selectedPos: null, selectedId: null }
    expect(renderGrid(state, 6)).toEqual(['Shell[1]', 'HTTP[1]', 'Hotkey[1]', '·', '·', '·'])

    const map = { 'slot-0': 'empty-0', 'slot-1': 'item-B', 'slot-2': 'item-C', 'slot-5': 'item-A' }
    const updates = computeUpdates(state, map)
    expect(updates).toEqual([{ id: 'A', newPosition: 5 }])
    applyOptimistic(state, updates)

    // It IS seen moving in the grid, with its actions intact
    expect(renderGrid(state, 6)).toEqual(['·', 'HTTP[1]', 'Hotkey[1]', '·', '·', 'Shell[1]'])
    const moved = getButton(state, 5)
    expect(moved?.id).toBe('A')
    expect(moved?.actions).toEqual([{ id: 'a-notepad.exe', type: 'shell.shell', parameters: { command: 'notepad.exe' } }])
  })

  it('2. muevo A y lo edito: el PUT va al ID de A, no a la posición vieja', () => {
    const server = makeServer(seed())
    const state: WebState = { currentButtons: seed(), selectedPos: null, selectedId: null }

    selectButton(state, 0) // I am editing A
    expect(state.selectedId).toBe('A')

    // Let me drag A to slot 5
    applyOptimistic(state, computeUpdates(state, {
      'slot-0': 'empty-0', 'slot-1': 'item-B', 'slot-2': 'item-C', 'slot-5': 'item-A',
    }))
    // …and the swap persists server-side (A ends up at 5 in the DB)
    server.sendReorder([{ id: 'A', position: 5 }], 'mid-move').complete()
    // The selection FOLLOWS the button: now at 5
    expect(state.selectedPos).toBe(5)
    expect(state.selectedId).toBe('A')

    // I edit (label change + add an action): must go to A's ID
    const { putId } = saveById(state, server.db, {
      label: 'Shell v2',
      actions: [shellAction('notepad.exe'), httpAction('http://backup')],
    } as Partial<Btn>)
    expect(putId).toBe('A')
    // The DB keeps A at its NEW position with the edit and its actions
    const rowA = server.db.get('A')!
    expect(rowA.position).toBe(5)
    expect(rowA.label).toBe('Shell v2')
    expect(rowA.actions).toHaveLength(2)
    // And the grid shows it edited at slot 5, not at 0
    expect(renderGrid(state, 6)[5]).toBe('Shell v2[2]')
    expect(renderGrid(state, 6)[0]).toBe('·')
  })

  it('3. doble movimiento rápido del mismo botón: sin cola el último intent se pierde (rebote)', async () => {
    const server = makeServer(seed())
    // No queue: each swap fires its POST and the network reverses them (the 2nd arrives first)
    const r1 = server.sendReorder([{ id: 'A', position: 5 }], 'mid-1')
    const r2 = server.sendReorder([{ id: 'A', position: 2 }], 'mid-2')
    r2.complete() // the network delivers the LATEST intent first…
    r1.complete() // …and afterwards the FIRST (stale) one stomps it
    await Promise.all([r1.done, r2.done])

    // The DB says A@5 but the user left A at slot 2 → on reload, "it comes back"
    expect(server.db.get('A')!.position).toBe(5)
    const reloaded: WebState = {
      currentButtons: [...server.db.values()].map((b) => ({ ...b })),
      selectedPos: null,
      selectedId: null,
    }
    expect(renderGrid(reloaded, 6)).toEqual(['·', 'HTTP[1]', 'Hotkey[1]', '·', '·', 'Shell[1]'])
    expect(renderGrid(reloaded, 6)[2]).toBe('Hotkey[1]') // C intact…
    expect(renderGrid(reloaded, 6)[5]).toBe('Shell[1]') // …but A bounced back to 5
  })

  it('4. con cola FIFO el último movimiento gana y el grid queda como el usuario', async () => {
    const server = makeServer(seed())
    const state: WebState = { currentButtons: seed(), selectedPos: null, selectedId: null }

    // Serialized chain (like the fix's swapChain): the 2nd is not sent until
    // the 1st finishes → arrival order is start order
    let chain: Promise<void> = Promise.resolve()
    const completions: string[] = []
    const queue = (order: Array<{ id: string; position: number }>, mid: string) => {
      chain = chain.then(async () => {
        const req = server.sendReorder(order, mid)
        req.complete() // instant network but IN ORDER
        await req.done
        completions.push(mid)
      })
      return chain
    }

    // Two quick drags of the SAME button with actions: 0→5 and then 5→2
    applyOptimistic(state, computeUpdates(state, { 'slot-5': 'item-A', 'slot-1': 'item-B', 'slot-2': 'item-C' }))
    const p1 = queue([{ id: 'A', position: 5 }], 'mid-1')
    applyOptimistic(state, computeUpdates(state, { 'slot-2': 'item-A', 'slot-1': 'item-B', 'slot-5': 'empty-5' }))
    const p2 = queue([{ id: 'A', position: 2 }], 'mid-2')
    await Promise.all([p1, p2])

    expect(completions).toEqual(['mid-1', 'mid-2'])
    expect(server.db.get('A')!.position).toBe(2) // the latest intent wins
    // Actions intact after both moves
    expect(server.db.get('A')!.actions).toEqual([shellAction('notepad.exe')])
    // The grid matches what the user sees
    expect(renderGrid(state, 6)).toEqual(['·', 'HTTP[1]', 'Shell[1]', '·', '·', '·'])
  })

  it('5. eco WS propio se ignora (sin rebote); eco ajeno sí recarga', () => {
    const server = makeServer(seed())
    const state: WebState = { currentButtons: seed(), selectedPos: null, selectedId: null }
    const pending = new Set<string>()
    const reloads = { n: 0 }

    // I move A→5 locally (optimistic) and the daemon returns my echo
    applyOptimistic(state, [{ id: 'A', newPosition: 5 }])
    const mid = 'mid-propio'
    pending.add(mid)
    handleReorderBroadcast(state, server, { pageId: 'p1', mutationId: mid }, pending, reloads)
    expect(reloads.n).toBe(0) // no reload: no bounce
    expect(renderGrid(state, 6)[5]).toBe('Shell[1]')

    // Another client moves B→4: its broadcast (without my mutationId) does reload
    server.db.get('B')!.position = 4
    handleReorderBroadcast(state, server, { pageId: 'p1', mutationId: 'mid-ajeno' }, pending, reloads)
    expect(reloads.n).toBe(1)
  })

  it('6. GET viejo que resuelve tras un swap optimista se descarta (guarda de época)', async () => {
    // Replica of loadButtons with an epoch: the response only applies if there were no
    // local optimistic mutations in flight. Without it, the grid
    // "goes back where it was" even though the DB already has the move.
    let epoch = 0
    const bump = () => { epoch += 1 }
    const state: WebState = { currentButtons: seed(), selectedPos: null, selectedId: null }

    // GET fired BEFORE the drag (e.g. a late echo or a foreign reload in flight)
    const capturedEpoch = epoch
    let resolveGet!: (rows: Btn[]) => void
    const getPromise = new Promise<Btn[]>((res) => { resolveGet = res })

    // The user drags A 0→5: immediate optimistic + epoch bump
    applyOptimistic(state, [{ id: 'A', newPosition: 5 }])
    bump()
    expect(renderGrid(state, 6)[5]).toBe('Shell[1]') // it IS seen moved instantly

    // Resolve the old GET (with the PRE-drag positions): it must be discarded
    resolveGet(seed().map((b) => ({ ...b, actions: [...b.actions] })))
    const staleRows = await getPromise
    const applied = capturedEpoch === epoch ? staleRows : null
    expect(applied).toBeNull() // discarded: no bounce
    expect(renderGrid(state, 6)[5]).toBe('Shell[1]') // stays where the user left it
    expect(getButton(state, 5)?.actions).toEqual([shellAction('notepad.exe')])

    // A later reload (current epoch) does apply
    const epoch2 = epoch
    const fresh: Btn[] = [
      { id: 'A', position: 5, label: 'Shell', actions: [shellAction('notepad.exe')] },
      { id: 'B', position: 1, label: 'HTTP', actions: [httpAction('http://luz/salon')] },
      { id: 'C', position: 2, label: 'Hotkey', actions: [hotkeyAction('ctrl+s')] },
    ]
    if (epoch2 === epoch) {
      state.currentButtons = fresh
      if (state.selectedId) {
        const sel = state.currentButtons.find((b) => b.id === state.selectedId)
        state.selectedPos = sel ? sel.position : null
      }
    }
    expect(renderGrid(state, 6)[5]).toBe('Shell[1]')
  })

  it('7. tras recargar, la selección sigue al botón por su ID', () => {
    const state: WebState = { currentButtons: seed(), selectedPos: 0, selectedId: 'A' }
    // The button moved (or the reload brings it at another position)
    const fresh: Btn[] = [
      { id: 'B', position: 0, label: 'HTTP', actions: [httpAction('http://luz/salon')] },
      { id: 'A', position: 5, label: 'Shell', actions: [shellAction('notepad.exe')] },
    ]
    state.currentButtons = fresh
    if (state.selectedId) {
      const sel = state.currentButtons.find((b) => b.id === state.selectedId)
      state.selectedPos = sel ? sel.position : null
      if (!sel) state.selectedId = null
    }
    // The later edit goes to A (position 5), not to slot 0's occupant
    expect(state.selectedPos).toBe(5)
    expect(state.selectedId).toBe('A')
    expect(getButton(state, 0)?.id).toBe('B')
  })
})
