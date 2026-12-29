import { describe, it, expect } from 'vitest'
import {
  sanitizeNavPrefs,
  resolveNav,
  dotsSideOf,
  pageDeltaForSwipe,
  SWIPE_THRESHOLD_PX,
} from '../utils/navigation'

describe('navigation B1 — defaults', () => {
  it('sin preferencias: barra visible en escritorio, lado izquierdo, completa, eje x', () => {
    const r = resolveNav(undefined, undefined)
    expect(r).toMatchObject({ bar: 'show', side: 'left', nav: 'full', slim: false, swipe: 'x', size: 60 })
    // Con barra visible y estilo completo, los dots no aparecen por defecto.
    expect(r.dots).toBe(false)
  })

  it('en mano sin preferencia: la barra nace oculta tras swipe (y con dots)', () => {
    const r = resolveNav({}, {}, { handheld: true })
    expect(r.bar).toBe('swipe')
    expect(r.dots).toBe(true)
  })

  it('una preferencia explícita manda sobre el default de mano', () => {
    expect(resolveNav({ bar: 'show' }, undefined, { handheld: true }).bar).toBe('show')
  })
})

describe('navigation B1 — precedencia campo a campo', () => {
  it('local gana solo en los campos que define; el resto viene del global', () => {
    const r = resolveNav(
      { bar: 'button', side: 'right', size: 76 },
      { side: 'top' },
    )
    expect(r.bar).toBe('button')
    expect(r.side).toBe('top')
    expect(r.size).toBe(76)
  })

  it('sin local, manda el global; valores derivados (slim) fuerzan 48 y dots', () => {
    const r = resolveNav({ nav: 'slim' }, undefined)
    expect(r).toMatchObject({ nav: 'slim', slim: true, size: 48, dots: true })
  })

  it('size explícito gana al derivado slim/full', () => {
    expect(resolveNav({ nav: 'slim', size: 96 }, undefined).size).toBe(96)
    expect(resolveNav({ size: 48 }, { nav: 'slim' }).size).toBe(48)
  })

  it('dots explícito falso se respeta aunque la barra esté oculta', () => {
    expect(resolveNav({ bar: 'swipe', dots: false }, undefined).dots).toBe(false)
  })

  it('dotsAt del local pasa tal cual a la resolución', () => {
    expect(resolveNav({ dotsAt: 'bottom' }, { dotsAt: 'right' }).dotsAt).toBe('right')
    expect(resolveNav({ dotsAt: 'bottom' }, undefined).dotsAt).toBe('bottom')
  })
})

describe('navigation B1 — sanitize de basura (nunca lanza)', () => {
  it('descarta enums fuera de rango, tipos erróneos y size no permitido', () => {
    expect(
      sanitizeNavPrefs({
        bar: 'hidden',
        side: 42,
        nav: 'medium',
        dots: 'yes',
        dotsAt: 'center',
        swipe: 'diagonal',
        size: 'grande',
      }),
    ).toEqual({})
    expect(sanitizeNavPrefs({ size: 55 })).toEqual({})
    expect(sanitizeNavPrefs(null)).toEqual({})
    expect(sanitizeNavPrefs('show')).toEqual({})
    expect(sanitizeNavPrefs(undefined)).toEqual({})
  })

  it('conserva solo los campos válidos y resuelve con defaults en el resto', () => {
    const clean = sanitizeNavPrefs({ bar: 'swipe', side: 'nope', size: 76, dots: true })
    expect(clean).toEqual({ bar: 'swipe', size: 76, dots: true })
    const r = resolveNav(clean, undefined)
    expect(r).toMatchObject({ bar: 'swipe', side: 'left', size: 76, dots: true })
  })
})

describe('navigation B1 — dotsSideOf y swipe', () => {
  it('sin dotsAt explícito, los dots siguen al lado de la barra', () => {
    expect(dotsSideOf({ bar: 'show', side: 'left', swipe: 'x' })).toBe('left')
    expect(dotsSideOf({ bar: 'swipe', side: 'top', swipe: 'x' })).toBe('top')
  })

  it('con swipe en el otro eje, los dots cambian de borde', () => {
    expect(dotsSideOf({ bar: 'swipe', side: 'left', swipe: 'x' })).toBe('bottom')
    expect(dotsSideOf({ bar: 'swipe', side: 'bottom', swipe: 'y' })).toBe('right')
  })

  it('dotsAt explícito siempre manda', () => {
    expect(dotsSideOf({ bar: 'button', side: 'left', swipe: 'x', dotsAt: 'top' })).toBe('top')
  })

  it('pageDeltaForSwipe: umbral, dominancia y dirección en ambos ejes', () => {
    expect(SWIPE_THRESHOLD_PX).toBe(60)
    expect(pageDeltaForSwipe(-80, 0, 'x')).toBe(1)
    expect(pageDeltaForSwipe(80, 0, 'x')).toBe(-1)
    expect(pageDeltaForSwipe(0, -80, 'y')).toBe(1)
    expect(pageDeltaForSwipe(-40, 0, 'x')).toBe(0) // bajo umbral: ruido
    expect(pageDeltaForSwipe(-80, -70, 'x')).toBe(0) // no dominante
    expect(pageDeltaForSwipe(-80, 0, 'y')).toBe(0) // eje equivocado
  })
})
