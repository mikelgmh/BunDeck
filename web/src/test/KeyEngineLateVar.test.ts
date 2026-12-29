import { describe, it, expect } from 'vitest'
import { createKeyEngine } from '../composables/useKeyEngine'
import { upsertRemoteVar, removeVar } from '../composables/useVars'

function makeEngine(dataByPos: Record<number, any>) {
  return createKeyEngine({
    getButton: (pos: number) => (dataByPos[pos] ? { id: `b${pos}` } : undefined) as any,
    getExecData: (pos: number) => dataByPos[pos] ?? null,
    execRemote: async () => {},
    toast: () => {},
    noActionsToast: () => {},
    profileName: () => 'P',
    pageName: () => 'Pg',
    pageId: () => 'pg',
    executing: { value: [] },
  })
}

describe('useKeyEngine resolveDisplay with late-created variables', () => {
  it('a variable created after first render (poll flow) updates title and looks live', () => {
    const engine = makeEngine({
      0: {
        label: 'Glucose {{e2eLateVar}}',
        actions: [],
        rules: [],
        looks: [
          { cond: 'e2eLateVar > 150', t: 'HIGH {{e2eLateVar}}' },
          { cond: 'e2eLateVar <= 150', t: 'ok {{e2eLateVar}}' },
        ],
      },
    })
    try {
      removeVar('e2eLateVar')
    } catch { /* did not exist */ }
    engine.clearDisplayCache()

    // Before the variable exists: unknown placeholder, no look matches.
    const before = engine.resolveDisplay(0)
    expect(String(before?.label ?? '')).toContain('⚠')

    // The daemon poll publishes the variable (WS variable.changed merge).
    upsertRemoteVar('e2eLateVar', 123, 'numeric')
    const after = engine.resolveDisplay(0)
    expect(after?.label).toBe('ok 123')

    // A later value flips the matched look without any reload.
    upsertRemoteVar('e2eLateVar', 200, 'numeric')
    const flipped = engine.resolveDisplay(0)
    expect(flipped?.label).toBe('HIGH 200')
  })
})
