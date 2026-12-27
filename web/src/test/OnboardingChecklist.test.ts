import { describe, it, expect, beforeEach } from 'vitest'
import { useOnboardingChecklist } from '../composables/useOnboardingChecklist'

describe('useOnboardingChecklist', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('empieza con los 4 pasos pendientes', () => {
    const { done, doneCount, allDone, total } = useOnboardingChecklist()
    expect(total).toBe(4)
    expect(doneCount.value).toBe(0)
    expect(allDone.value).toBe(false)
    expect(Object.values(done.value)).toEqual([false, false, false, false])
  })

  it('marca pasos y persiste en localStorage', () => {
    const first = useOnboardingChecklist()
    first.set('profile', true)
    first.set('mobile', true)
    expect(first.doneCount.value).toBe(2)
    expect(first.allDone.value).toBe(false)
    // A fresh instance reads what was persisted.
    const second = useOnboardingChecklist()
    expect(second.done.value.profile).toBe(true)
    expect(second.done.value.mobile).toBe(true)
    expect(second.done.value.button).toBe(false)
    expect(JSON.parse(localStorage.getItem('bundeck:onboarding-v1') ?? '{}').profile).toBe(true)
  })

  it('completa los 4 y reinicia', () => {
    const { set, allDone, reset, doneCount } = useOnboardingChecklist()
    for (const id of ['profile', 'button', 'mobile', 'plugin'] as const) set(id, true)
    expect(allDone.value).toBe(true)
    reset()
    expect(allDone.value).toBe(false)
    expect(doneCount.value).toBe(0)
  })
})
