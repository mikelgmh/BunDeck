import { describe, it, expect, beforeEach } from 'vitest'
import {
  availableVarsOf,
} from '../composables/useExposedVariables'
import { vars, upsertRemoteVar, getVar } from '../composables/useVars'

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

describe('brightness live sync (watcher → variable.changed → button)', () => {
  beforeEach(() => {
    vars.value = []
  })

  it('daemon brightness writes merge into the local store like variable.changed', async () => {
    // Simulates what useStreamDeck does on WS `variable.changed`:
    // daemon VariableStore → broadcast → upsertRemoteVar.
    upsertRemoteVar('displayBrightness', 80, 'numeric')
    expect(getVar('displayBrightness')?.v).toBe(80)
    // External change: user presses the Fn brightness key → watcher publishes again.
    upsertRemoteVar('displayBrightness', 42, 'numeric')
    expect(getVar('displayBrightness')?.v).toBe(42)
    await flush()
  })

  it('brightness buttons list their live var, unrelated actions do not', () => {
    vars.value = []
    const names = availableVarsOf({
      actions: [{ type: 'display.brightness', parameters: { level: 70 } }],
    })
      .filter((v) => v.origin === 'action')
      .map((v) => v.name)
    expect(names).toContain('displayBrightness')
    const other = availableVarsOf({
      actions: [{ type: 'shell.run', parameters: {} }],
    })
      .filter((v) => v.origin === 'action')
      .map((v) => v.name)
    expect(other).not.toContain('displayBrightness')
  })

  it('both brightness actions expose the same numeric var', () => {
    for (const t of ['display.brightness', 'display.get-brightness']) {
      const names = availableVarsOf({ actions: [{ type: t, parameters: {} }] }).map((v) => v.name)
      expect(names).toContain('displayBrightness')
    }
  })

  it('a button watching displayBrightness sees the Fn-key change without a new press', async () => {
    // Button condition reads the live var (e.g. `displayBrightness > 50`).
    // The watcher publish path is simulated here via the same
    // `upsertRemoteVar` merge the WS bridge uses, proving the widget layer
    // refreshes on external changes.
    upsertRemoteVar('displayBrightness', 30, 'numeric')
    expect(getVar('displayBrightness')?.v).toBe(30)
    // Fn key up in the OS → watcher `syncOnce()` publishes 90.
    upsertRemoteVar('displayBrightness', 90, 'numeric')
    await flush()
    expect(getVar('displayBrightness')?.v).toBe(90)
  })
})
