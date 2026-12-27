import { describe, it, expect } from 'vitest'
import {
  applySingleActionDefaults,
  countDirectActions,
  hasCustomLabel,
  hasCustomVisual,
  isValidButtonIconName,
  resolveActionDefaultIcon,
  resolveActionDefaultLabel,
} from '../composables/useActionDefaults'

const a = (type: string) => ({ id: `x-${type}`, type, parameters: {} })

// Manifests in the store's `plugins` shape: [pid, pdata] pairs.
const pluginsOf = (pid: string, aid: string, adata: any) => [
  [pid, { actions: [[aid, adata]] }],
]
const steam = (override: any = {}) => pluginsOf('steam', 'launch-game', {
  name: 'Lanzar juego',
  icon: 'Gamepad2',
  i18n: {
    es: { name: 'Lanzar juego' },
    en: { name: 'Launch game' },
  },
  ...override,
})
const tOf = (dict: Record<string, string>) => (k: string) => dict[k] ?? k

describe('useActionDefaults (etiqueta + icono automáticos)', () => {
  it('botón vacío + steam.launch-game → icono Gamepad2 y nombre localizado', () => {
    const es = applySingleActionDefaults({ actions: [a('steam.launch-game')] }, {
      type: 'steam.launch-game', plugins: steam(), locale: 'es',
    })
    expect(es.label).toBe('Lanzar juego')
    expect(es.icon).toBe('Gamepad2')

    const en = applySingleActionDefaults({ actions: [a('steam.launch-game')] }, {
      type: 'steam.launch-game', plugins: steam(), locale: 'en',
    })
    expect(en.label).toBe('Launch game')
    expect(en.icon).toBe('Gamepad2')
  })

  it('fallback en cuando falta el locale (misma fuente que la biblioteca)', () => {
    const out = applySingleActionDefaults({ actions: [a('steam.launch-game')] }, {
      type: 'steam.launch-game', plugins: steam(), locale: 'es',
    })
    expect(out.label).toBe('Lanzar juego')
    const onlyEn = applySingleActionDefaults({ actions: [a('x.y')] }, {
      type: 'x.y',
      plugins: pluginsOf('x', 'y', { name: 'Base', icon: 'Zap', i18n: { en: { name: 'EN name' } } }),
      locale: 'es',
    })
    expect(onlyEn.label).toBe('EN name')
  })

  it('respeta la etiqueta puesta por el usuario (label / textTop / textBottom)', () => {
    for (const data of [
      { label: 'Mi juego', actions: [a('steam.launch-game')] },
      { label: '  ', textTop: 'Arriba', actions: [a('steam.launch-game')] },
      { textBottom: 'Abajo', actions: [a('steam.launch-game')] },
    ]) {
      const out: any = applySingleActionDefaults(data, {
        type: 'steam.launch-game', plugins: steam(), locale: 'es',
      })
      // The icon IS inherited; the label stays intact.
      expect(out.icon).toBe('Gamepad2')
      expect(out.label ?? '').toBe((data as any).label ?? '')
    }
    // With its own label the object is reused if there is no icon to inherit either.
    const customBoth: any = { label: 'Mío', icon: 'Play', actions: [a('steam.launch-game')] }
    expect(applySingleActionDefaults(customBoth, {
      type: 'steam.launch-game', plugins: steam(), locale: 'es',
    })).toBe(customBoth)
  })

  it('respeta el visual propio: icon / iconImage (imagen) / emoji', () => {
    const byIcon: any = applySingleActionDefaults(
      { icon: 'Play', actions: [a('steam.launch-game')] },
      { type: 'steam.launch-game', plugins: steam(), locale: 'es' },
    )
    expect(byIcon.icon).toBe('Play')
    expect(byIcon.label).toBe('Lanzar juego')

    const byImage: any = applySingleActionDefaults(
      { iconImage: '/assets/mia.png', actions: [a('steam.launch-game')] },
      { type: 'steam.launch-game', plugins: steam(), locale: 'es' },
    )
    expect(byImage.icon).toBeUndefined()
    expect(byImage.iconImage).toBe('/assets/mia.png')
    expect(byImage.label).toBe('Lanzar juego')

    const byEmoji: any = applySingleActionDefaults(
      { emoji: '🎮', actions: [a('steam.launch-game')] },
      { type: 'steam.launch-game', plugins: steam(), locale: 'es' },
    )
    expect(byEmoji.icon).toBeUndefined()
    expect(byEmoji.label).toBe('Lanzar juego')
  })

  it('segunda acción añadida → no se toca nada (mismo objeto)', () => {
    const data: any = { label: 'Lanzar juego', icon: 'Gamepad2', actions: [a('steam.launch-game'), a('shell.shell')] }
    expect(applySingleActionDefaults(data, {
      type: 'shell.shell', plugins: steam(), locale: 'es',
    })).toBe(data)
  })

  it('sin acciones o tipo desconocido → no se toca', () => {
    const empty: any = { actions: [] }
    expect(applySingleActionDefaults(empty, {
      type: 'steam.launch-game', plugins: steam(), locale: 'es',
    })).toBe(empty)
    const unknown: any = { actions: [a('nope.dunno')] }
    expect(applySingleActionDefaults(unknown, {
      type: 'nope.dunno', plugins: steam(), locale: 'es',
    })).toBe(unknown)
  })

  it('acción sin icono declarado → hereda etiqueta, deja el icono al creador (Zap)', () => {
    const out: any = applySingleActionDefaults({ actions: [a('plain.noicon')] }, {
      type: 'plain.noicon',
      plugins: pluginsOf('plain', 'noicon', { name: 'Sin icono' }),
      locale: 'es',
    })
    expect(out.label).toBe('Sin icono')
    expect(out.icon).toBeUndefined()
  })

  it('icono con formato no válido para la UI → no se hereda', () => {
    expect(isValidButtonIconName('Gamepad2')).toBe(true)
    expect(isValidButtonIconName('si:steam')).toBe(true)
    expect(isValidButtonIconName('no válido!')).toBe(false)
    expect(isValidButtonIconName('')).toBe(false)
    const out: any = applySingleActionDefaults({ actions: [a('x.y')] }, {
      type: 'x.y',
      plugins: pluginsOf('x', 'y', { name: 'Rara', icon: 'no válido!' }),
      locale: 'es',
    })
    expect(out.label).toBe('Rara')
    expect(out.icon).toBeUndefined()
    expect(resolveActionDefaultIcon('x.y', pluginsOf('x', 'y', { name: 'R', icon: 'Gamepad2' }))).toBe('Gamepad2')
    expect(resolveActionDefaultIcon('x.y', pluginsOf('x', 'y', { name: 'R' }))).toBeNull()
  })

  it('acciones locales: icono estático + texto i18n sin hardcodear', () => {
    const t = tOf({ 'bd.varSet': 'Establecer variable', 'bd.varToast': 'Mostrar mensaje' })
    expect(resolveActionDefaultIcon('local.set-var', [])).toBe('Variable')
    expect(resolveActionDefaultLabel({ type: 'local.set-var', plugins: [], locale: 'es', t })).toBe('Establecer variable')
    const out: any = applySingleActionDefaults({ actions: [a('local.toast')] }, {
      type: 'local.toast', plugins: [], locale: 'es', t,
    })
    expect(out).toMatchObject({ label: 'Mostrar mensaje', icon: 'MessageSquare' })
  })

  it('cuenta las listas double/triple/long: 1 en otra lista también hereda; 2 no', () => {
    const one: any = { pressActions: { click: [], double: [a('shell.shell')], triple: [], long: [] } }
    expect(countDirectActions(one)).toBe(1)
    const out: any = applySingleActionDefaults(one, {
      type: 'shell.shell',
      plugins: pluginsOf('shell', 'shell', { name: 'Ejecutar', icon: 'Terminal' }),
      locale: 'es',
    })
    expect(out.label).toBe('Ejecutar')
    expect(out.icon).toBe('Terminal')

    const two: any = { actions: [a('shell.shell')], pressActions: { click: [a('shell.shell')], double: [a('shell.shell')], triple: [], long: [] } }
    expect(countDirectActions(two)).toBe(2)
    expect(applySingleActionDefaults(two, {
      type: 'shell.shell',
      plugins: pluginsOf('shell', 'shell', { name: 'Ejecutar', icon: 'Terminal' }),
      locale: 'es',
    })).toBe(two)
  })

  it('helpers de vacío: blancos cuentan como vacíos', () => {
    expect(hasCustomLabel({ label: '   ', textTop: '', textBottom: '' })).toBe(false)
    expect(hasCustomVisual({ icon: '   ', iconImage: '', emoji: '' })).toBe(false)
    expect(hasCustomLabel(null)).toBe(false)
    expect(hasCustomVisual(undefined)).toBe(false)
  })

  it('superficie viva no hereda: control (widget) ni data (métrica)', () => {
    // pc-vitals.monitor is in the closed controls map even though the
    // fixture does not declare surface: the widget paints the metric and its title.
    const monitor: any = { actions: [a('pc-vitals.monitor')] }
    expect(applySingleActionDefaults(monitor, {
      type: 'pc-vitals.monitor',
      plugins: pluginsOf('pc-vitals', 'monitor', {
        name: 'Monitor PC Metric', icon: 'Activity', dynamic: true,
        surface: 'control', component: 'status-cards',
      }),
      locale: 'es',
    })).toBe(monitor)

    // calendar.countdown is data (dynamic with no widget): the live value is the
    // content; a static sticker would be noise under the countdown.
    const countdown: any = { actions: [a('calendar.countdown')] }
    expect(applySingleActionDefaults(countdown, {
      type: 'calendar.countdown',
      plugins: pluginsOf('calendar', 'countdown', {
        name: 'Cuenta atrás', icon: 'Timer', dynamic: true,
      }),
      locale: 'es',
    })).toBe(countdown)
  })
})
