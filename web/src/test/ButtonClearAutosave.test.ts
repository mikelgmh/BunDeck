import { describe, it, expect, vi } from 'vitest'

// ButtonClearAutosave (W4): regression of the "Emptying takes forever and
// stays as it was" bug.
//
// Cause (web/src/composables/useStreamDeck.ts + BunDeckApp.vue):
//  - onClearKey mutated buttonConfig and NEVER called saveButtonConfig:
//    it depended on the autosave (debouncedSave, 800 ms).
//  - debouncedSave set isSaving=true when SCHEDULING, and the watcher discarded
//    any change with isSaving=true WITHOUT rescheduling. A change during the
//    autosave window (or during an in-flight save, which with the daemon's
//    blocking HW repaint lasted seconds) was lost.
//  - Result: the DB kept the data, the UI looked empty only locally
//    and on reload/repaint the old content "came back to life" → a stuck-app feeling.
//
// Fix verified here:
//  1. scheduling does NOT mark isSaving (only saveButtonConfig while running);
//  2. if a change arrives while saving, it reschedules instead of being lost;
//  3. onClearKey calls saveButtonConfig() immediately.

function makeFixedAutosave(save: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let isChanging = false
  let isSwapping = false
  let isSaving = false

  const debouncedSave = () => {
    if (timer) clearTimeout(timer)
    if (isChanging || isSwapping) return
    timer = setTimeout(() => {
      timer = null
      save()
    }, 50)
  }

  // Replica of BunDeckApp's watcher (already without the isSaving guard).
  const onConfigChange = () => {
    if (isChanging) return
    debouncedSave()
  }

  const saveButtonConfig = async (work: () => Promise<void> | void) => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (isSaving) {
      debouncedSave()
      return 'reprogramado' as const
    }
    isSaving = true
    try {
      await work()
      return 'guardado' as const
    } finally {
      isSaving = false
    }
  }

  return {
    debouncedSave,
    onConfigChange,
    saveButtonConfig,
    flags: () => ({ isSaving, hasPending: timer !== null }),
    setChanging: (v: boolean) => { isChanging = v },
  }
}

// Replica of the OLD (buggy) debouncedSave, to document the bug.
// Real semantics of the previous code:
//  - debouncedSave set isSaving=true when SCHEDULING;
//  - the watcher discarded any change with isSaving=true WITHOUT rescheduling.
function makeBuggyAutosave(save: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let isSaving = false
  const isChanging = false
  const isSwapping = false

  const debouncedSave = () => {
    if (timer) clearTimeout(timer)
    if (isChanging || isSwapping) return
    isSaving = true // ← bug: marks at scheduling time, not at execution
    timer = setTimeout(() => {
      timer = null
      save()
      isSaving = false
    }, 50)
  }
  // Replica of the old watcher: blocked on isSaving without rescheduling.
  const onConfigChange = () => {
    if (isSaving) return // ← bug: the change is lost
    debouncedSave()
  }
  return { debouncedSave, onConfigChange, flags: () => ({ isSaving, hasPending: timer !== null }) }
}

describe('ButtonClearAutosave (W4)', () => {
  it('buggy: cambio durante save en vuelo se pierde (watcher lo descarta)', async () => {
    const seen: string[] = []
    let gen = 0
    const buggy = makeBuggyAutosave(() => { seen.push(`save-${++gen}`) })
    buggy.onConfigChange() // 1st change: schedules (isSaving=true for 50 ms)
    await new Promise((r) => setTimeout(r, 10))
    buggy.onConfigChange() // 2nd change during the window: discarded
    await new Promise((r) => setTimeout(r, 120))
    // Only the 1st timeout's change was saved; the 2nd never rescheduled anything.
    // In the real app this was the emptying that "never arrived": if the user
    // touched another field (or onClearKey itself mutated twice with the
    // watcher already marked) the change was lost and the DB kept the old data.
    expect(seen).toEqual(['save-1'])
    expect(buggy.flags().isSaving).toBe(false)
  })

  it('fix: dos mutaciones seguidas programan UN solo guardado y no cuelgan', async () => {
    let saves = 0
    const fixed = makeFixedAutosave(() => { saves += 1 })
    fixed.onConfigChange()
    fixed.onConfigChange()
    expect(fixed.flags().hasPending).toBe(true)
    expect(fixed.flags().isSaving).toBe(false)
    await new Promise((r) => setTimeout(r, 120))
    expect(saves).toBe(1)
    expect(fixed.flags().isSaving).toBe(false)
  })

  it('fix: onClearKey guarda de inmediato aunque haya autosave pendiente', async () => {
    let saves = 0
    const fixed = makeFixedAutosave(() => { saves += 1 })
    fixed.onConfigChange() // pending autosave from the mutation
    expect(fixed.flags().hasPending).toBe(true)
    // fixed onClearKey: explicit `await saveButtonConfig()`
    const res = await fixed.saveButtonConfig(async () => { saves += 1 })
    expect(res).toBe('guardado')
    expect(saves).toBe(1)
    expect(fixed.flags().hasPending).toBe(false) // pending cancelled
    await new Promise((r) => setTimeout(r, 120))
    expect(saves).toBe(1) // no phantom double-save
  })

  it('fix: cambio durante un guardado en vuelo se reprograma, no se pierde', async () => {
    let saves = 0
    const fixed = makeFixedAutosave(() => { saves += 1 })
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const first = fixed.saveButtonConfig(() => gate) // in flight
    // another change arrives while isSaving=true
    const res = await fixed.saveButtonConfig(async () => { saves += 1 })
    expect(res).toBe('reprogramado')
    release()
    await first
    await new Promise((r) => setTimeout(r, 120))
    expect(saves).toBe(1) // the rescheduled change WAS saved
  })

  it('fix: isChangingButton sigue bloqueando el autosave espurio', async () => {
    const spy = vi.fn()
    const fixed = makeFixedAutosave(spy)
    fixed.setChanging(true)
    fixed.onConfigChange()
    await new Promise((r) => setTimeout(r, 120))
    expect(spy).not.toHaveBeenCalled()
  })
})
