import { describe, it, expect, beforeEach } from 'vitest'
import {
  suggestIconsForAction, expandIconQuery, iconMatchesNeedles,
  loadIconRecents, pushIconRecent,
} from '../composables/useIconSuggest'

describe('useIconSuggest', () => {
  beforeEach(() => localStorage.clear())

  it('sugiere micro para acciones de mute/discord', () => {
    expect(suggestIconsForAction('discord.toggle-mute')).toContain('Mic')
    expect(suggestIconsForAction('audio-mixer.mic-mute')[0]).toBe('Mic')
  })

  it('sugiere luces para el hogar y relojes para pomodoro', () => {
    expect(suggestIconsForAction('homeassistant.light')).toContain('Lightbulb')
    expect(suggestIconsForAction('timer.start')).toContain('Timer')
  })

  it('tipo vacío o desconocido no sugiere', () => {
    expect(suggestIconsForAction('')).toEqual([])
    expect(suggestIconsForAction('zxqv.unknown')).toEqual([])
  })

  it('la búsqueda entiende español', () => {
    const needles = expandIconQuery('microfono')
    expect(needles).toContain('mic')
    expect(iconMatchesNeedles('MicOff', '', needles)).toBe(true)
    expect(iconMatchesNeedles('Sun', '', needles)).toBe(false)
    // El literal sigue valiendo.
    expect(iconMatchesNeedles('Sun', '', expandIconQuery('sun'))).toBe(true)
    expect(iconMatchesNeedles('Lightbulb', '', expandIconQuery('luz'))).toBe(true)
  })

  it('recientes: apila sin duplicar y con tope', () => {
    pushIconRecent('Mic')
    pushIconRecent('Sun')
    pushIconRecent('Mic')
    expect(loadIconRecents()).toEqual(['Mic', 'Sun'])
    for (let i = 0; i < 20; i++) pushIconRecent(`I${i}`)
    expect(loadIconRecents().length).toBeLessThanOrEqual(12)
  })
})
