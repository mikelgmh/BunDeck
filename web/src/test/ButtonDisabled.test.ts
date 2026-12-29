import { describe, it, expect } from 'vitest'
import { isButtonDisabled, withButtonDisabled } from '../utils/buttonState'

describe('buttonState (mantenimiento)', () => {
  it('solo disabled === true desactiva', () => {
    expect(isButtonDisabled({ disabled: true })).toBe(true)
    expect(isButtonDisabled({ disabled: false })).toBe(false)
    expect(isButtonDisabled({})).toBe(false)
    expect(isButtonDisabled(null)).toBe(false)
    expect(isButtonDisabled(undefined)).toBe(false)
    expect(isButtonDisabled({ disabled: 'yes' })).toBe(false)
  })

  it('withButtonDisabled fija y limpia sin mutar', () => {
    const base = { label: 'A', actions: [] }
    const off = withButtonDisabled(base, true)
    expect(off.disabled).toBe(true)
    expect(base).not.toHaveProperty('disabled')
    const on = withButtonDisabled(off, false)
    expect(on).not.toHaveProperty('disabled')
    expect(on.label).toBe('A')
  })
})
