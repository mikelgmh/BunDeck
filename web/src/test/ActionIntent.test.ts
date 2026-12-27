import { describe, it, expect } from 'vitest'
import { intentTypesFor, looksLikeIntent, matchesActionQueryWithIntent } from '../composables/useActionIntent'
import { matchesActionQuery } from '../composables/useActionPresentation'

const withIntent = (a: any, q: string) => matchesActionQueryWithIntent(a, q, matchesActionQuery)

describe('useActionIntent: búsqueda por intención ES/EN', () => {
  it('mute en español sugiere acciones de micro', () => {
    const types = intentTypesFor('quiero mutear el micro')
    expect(types).toContain('discord.toggle-mute')
    expect(types).toContain('audio-mixer.mic-mute')
  })

  it('mute en inglés también matchea', () => {
    expect(intentTypesFor('mute mic')).toContain('discord.toggle-mute')
  })

  it('luces sugiere acciones del hogar', () => {
    const types = intentTypesFor('quiero encender las luces')
    expect(types).toContain('homeassistant.light')
  })

  it('sin intención devuelve lista vacía', () => {
    expect(intentTypesFor('zxqv kdjf')).toEqual([])
    expect(intentTypesFor('')).toEqual([])
  })

  it('la coincidencia por texto sigue mandando', () => {
    const a = { name: 'Cambiar escena', type: 'obs.scene-switch', group: 'OBS' }
    expect(withIntent(a, 'escena')).toBe(true)
  })

  it('la intención rescata acciones cuyo nombre no matchea', () => {
    // "Conmutar silencio" does not contain "mutear", but the intent does carry it.
    const a = { name: 'Conmutar silencio', type: 'discord.toggle-mute', group: 'Discord' }
    expect(matchesActionQuery(a, 'quiero mutear')).toBe(false)
    expect(withIntent(a, 'quiero mutear')).toBe(true)
  })

  it('una acción ajena a la intención no pasa', () => {
    const a = { name: 'Siguiente evento', type: 'calendar.next-event', group: 'Calendario' }
    expect(withIntent(a, 'quiero mutear')).toBe(false)
  })

  it('looksLikeIntent detecta formulaciones naturales', () => {
    expect(looksLikeIntent('quiero mutear')).toBe(true)
    expect(looksLikeIntent('mute')).toBe(true)
    expect(looksLikeIntent('zxqv kdjf')).toBe(false)
  })

  it('consulta vacía matchea todo (comportamiento de lista completa)', () => {
    const a = { name: 'X', type: 'x.y', group: 'G' }
    expect(withIntent(a, '')).toBe(true)
  })
})
