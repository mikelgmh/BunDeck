import { describe, it, expect, beforeEach } from 'vitest'
import {
  vars,
  getVar,
  upsertRemoteVar,
  removeVar,
  importVar,
  daemonTypeToLocal,
  localTypeToDaemon,
  setVarPushSender,
  pushVarToDaemon,
} from '../composables/useVars'
import { presetsFor, presetsForAction, presetOfferFor, mergePresetLooks, isDefaultAppearance, resolvePresetLook, resolvePresetLooks, haDomainOf, haPresetDefFor, upgradeHaLooksForEntity, haVarNameFor, haStateVarFor, availableVarsOf } from '../composables/useExposedVariables'
import { ev } from '../composables/useExpressions'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({ t: (key: string) => key }),
}))

const P = 'sync_'

function clean(name: string) {
  removeVar(name)
}

beforeEach(() => {
  localStorage.clear()
  setVarPushSender(null)
})

describe('sincronía de tipos daemon → web', () => {
  it('mapea tipos daemon a locales', () => {
    expect(daemonTypeToLocal('bool')).toBe('bool')
    expect(daemonTypeToLocal('boolean')).toBe('bool')
    expect(daemonTypeToLocal('numeric')).toBe('num')
    expect(daemonTypeToLocal('num')).toBe('num')
    expect(daemonTypeToLocal('text')).toBe('txt')
    expect(daemonTypeToLocal('color')).toBe('txt')
    expect(daemonTypeToLocal(undefined)).toBe(undefined)
    expect(daemonTypeToLocal('raro')).toBe(undefined)
  })

  it('mapea tipos locales a daemon', () => {
    expect(localTypeToDaemon('bool')).toBe('bool')
    expect(localTypeToDaemon('num')).toBe('numeric')
    expect(localTypeToDaemon('txt')).toBe('text')
  })

  it('un evento con tipo conserva bool (regresión discordMuted)', () => {
    const n = `${P}muted`
    // Antes: el payload venía sin tipo y se guardaba como texto.
    upsertRemoteVar(n, true)
    expect(getVar(n)?.t).toBe('txt')
    expect(ev(`${n} == true`, Object.fromEntries(vars.value.map((v) => [v.n, v.v])))).toBe(false)
    clean(n)

    // Ahora: con tipo del daemon, la condición matchea.
    upsertRemoteVar(n, true, 'bool')
    expect(getVar(n)?.t).toBe('bool')
    expect(getVar(n)?.v).toBe(true)
    const env = Object.fromEntries(vars.value.map((v) => [v.n, v.v]))
    expect(ev(`${n} == true`, env)).toBe(true)
    expect(ev(`${n} == falso`, env)).toBe(false)
    clean(n)
  })

  it('false en bool apaga la condición (vuelve a la base)', () => {
    const n = `${P}back`
    upsertRemoteVar(n, true, 'bool')
    let env = Object.fromEntries(vars.value.map((v) => [v.n, v.v]))
    expect(Boolean(ev(n, env))).toBe(true)
    upsertRemoteVar(n, false, 'bool')
    env = Object.fromEntries(vars.value.map((v) => [v.n, v.v]))
    expect(Boolean(ev(n, env))).toBe(false)
    expect(ev(`${n} == falso`, env)).toBe(true)
    clean(n)
  })

  it('sin tipo en el payload se conserva el tipo local conocido', () => {
    const n = `${P}keep`
    importVar({ n, t: 'bool', v: true })
    // Daemon antiguo / evento sin tipo: no debe degradar a texto.
    upsertRemoteVar(n, true)
    expect(getVar(n)?.t).toBe('bool')
    expect(getVar(n)?.v).toBe(true)
    clean(n)
  })

  it('numérico con tipo matchea comparaciones numéricas', () => {
    const n = `${P}count`
    upsertRemoteVar(n, 5, 'numeric')
    expect(getVar(n)?.t).toBe('num')
    const env = Object.fromEntries(vars.value.map((v) => [v.n, v.v]))
    expect(ev(`${n} > 3`, env)).toBe(true)
    clean(n)
  })
})

describe('push web → daemon', () => {
  it('sin socket no hace nada', () => {
    importVar({ n: `${P}push`, t: 'bool', v: false })
    expect(pushVarToDaemon(`${P}push`)).toBe(false)
    clean(`${P}push`)
  })

  it('envía variable.set con nombre, valor y tipo', () => {
    const sent: unknown[] = []
    setVarPushSender((m) => sent.push(m))
    try {
      importVar({ n: `${P}push2`, t: 'num', v: 7 })
      expect(pushVarToDaemon(`${P}push2`)).toBe(true)
      expect(sent).toEqual([
        { type: 'variable.set', payload: { name: `${P}push2`, value: 7, type: 'numeric' } },
      ])
    } finally {
      setVarPushSender(null)
      clean(`${P}push2`)
    }
  })
})

describe('presets de estado por acción', () => {
  it('discord mute ofrece el par on/off', () => {
    const groups = presetsFor({ actions: [{ id: 'a1', type: 'discord.toggle-mute', parameters: {} }] })
    expect(groups.map((g) => g.varName)).toEqual(['discordMuted'])
    expect(groups[0].on).toMatchObject({ cond: 'discordMuted' })
    expect(groups[0].off).toMatchObject({ cond: 'discordMuted == falso' })
  })

  it('sin acciones con estado no hay presets', () => {
    expect(presetsFor({ actions: [{ id: 'a1', type: 'shell.exec', parameters: {} }] })).toEqual([])
  })

  it('no duplica variables', () => {
    const groups = presetsFor({
      actions: [
        { id: 'a1', type: 'discord.toggle-mute', parameters: {} },
        { id: 'a2', type: 'discord.toggle-mute', parameters: {} },
      ],
    })
    expect(groups.map((g) => g.varName)).toEqual(['discordMuted'])
  })

  it('presetsForAction devuelve el par de una acción', () => {
    const groups = presetsForAction('obs.stream')
    expect(groups.map((g) => g.varName)).toEqual(['obsStreaming'])
    expect(presetsForAction('shell.exec')).toEqual([])
    expect(presetsForAction('')).toEqual([])
  })

  it('HA sin entidad no ofrece preset (nada de variable genérica)', () => {
    for (const params of [undefined, null, {}, { entityId: '' }]) {
      expect(presetsForAction('homeassistant.entity', params as any)).toEqual([])
    }
    expect(presetOfferFor([], 'homeassistant.entity')).toBeNull()
  })

  it('HA con entidad usa variable por entidad (cada botón sigue a la suya)', () => {
    const groups = presetsForAction('homeassistant.entity', { entityId: 'light.salon' })
    expect(groups).toHaveLength(1)
    expect(groups[0].varName).toBe('ha_light_salon')
    expect(groups[0].on).toMatchObject({ cond: 'ha_light_salon', icon: 'Lightbulb' })
    expect(groups[0].off).toMatchObject({ cond: 'ha_light_salon == falso', icon: 'LightbulbOff' })
    const sw = presetsForAction('homeassistant.entity', { entityId: 'switch.cafetera' })[0]
    expect(sw.varName).toBe('ha_switch_cafetera')
    expect(sw.on.cond).toBe('ha_switch_cafetera')
    expect(sw.off.cond).toBe('ha_switch_cafetera == falso')
  })

  it('haVarNameFor es estable, válido y acota a 40 con hash', () => {
    expect(haVarNameFor('light.salon')).toBe('ha_light_salon')
    expect(haVarNameFor('switch.cafetera')).toBe('ha_switch_cafetera')
    expect(haVarNameFor('  Cover.Salon  ')).toBe('ha_cover_salon')
    expect(haVarNameFor('')).toBeNull()
    expect(haVarNameFor(null)).toBeNull()
    expect(haVarNameFor('...')).toBeNull()
    expect(haStateVarFor('light.salon')).toBe('ha_light_salon')
    expect(haStateVarFor('')).toBe('homeassistantOn')
    const longA = haVarNameFor('light.pasillo_habitacion_principal_del_norte_este_oeste_1')!
    const longB = haVarNameFor('light.pasillo_habitacion_principal_del_norte_este_oeste_2')!
    expect(longA.length).toBeLessThanOrEqual(40)
    expect(haVarNameFor('light.pasillo_habitacion_principal_del_norte_este_oeste_1')).toBe(longA)
    expect(longA).not.toBe(longB)
    // Vector pinnado (paridad con el daemon: mismo algoritmo FNV-1a).
    expect(longA).toBe('ha_light_pasillo_habitacion_princ_97b7bc')
  })

  it('HA elige iconos por dominio de la entidad', () => {
    const iconOf = (entityId: string) => presetsForAction('homeassistant.entity', { entityId })[0]
    expect(iconOf('light.salon').on.icon).toBe('Lightbulb')
    expect(iconOf('switch.cafetera').on.icon).toBe('Plug')
    expect(iconOf('switch.cafetera').off.icon).toBe('PlugZap')
    expect(iconOf('fan.techo').on.icon).toBe('Fan')
    expect(iconOf('cover.salon').on.icon).toBe('ChevronsUp')
    expect(iconOf('cover.salon').off.icon).toBe('ChevronsDown')
    expect(iconOf('climate.salon').on.icon).toBe('Thermometer')
    expect(iconOf('binary_sensor.puerta').on.icon).toBe('Eye')
    // Sin on/off (escena, sensor numérico): sin preset.
    expect(presetsForAction('homeassistant.entity', { entityId: 'scene.noche' })).toEqual([])
    expect(presetsForAction('homeassistant.entity', { entityId: 'sensor.t' })).toEqual([])
    expect(haDomainOf('switch.cafetera')).toBe('switch')
    expect(haDomainOf('')).toBe('')
    expect(haPresetDefFor('scene.noche')).toBeNull()
  })

  it('presetsFor de la tecla usa los parámetros (dominio de la entidad)', () => {
    const groups = presetsFor({ actions: [{ id: 'a1', type: 'homeassistant.entity', parameters: { entityId: 'switch.cafetera' } }] })
    expect(groups).toHaveLength(1)
    expect(groups[0].on.icon).toBe('Plug')
    expect(groups[0].off.icon).toBe('PlugZap')
  })

  it('presetOfferFor afina por entidad y sin entidad no hay oferta', () => {
    const offer = presetOfferFor([], 'homeassistant.entity', { entityId: 'cover.salon' })
    expect(offer?.groups[0].on.icon).toBe('ChevronsUp')
    expect(presetOfferFor([], 'homeassistant.entity')).toBeNull()
    expect(presetOfferFor([], 'homeassistant.entity', { entityId: 'scene.noche' })).toBeNull()
  })

  it('availableVarsOf expone la variable por entidad de la tecla', () => {
    const names = (cfg: any) => availableVarsOf(cfg).map((v) => v.name)
    const cfg = { actions: [{ id: 'a1', type: 'homeassistant.entity', parameters: { entityId: 'light.salon' } }] }
    expect(names(cfg)).toContain('homeassistantOn')
    expect(names(cfg)).toContain('ha_light_salon')
    // Sin entidad: solo la legada.
    const bare = { actions: [{ id: 'a1', type: 'homeassistant.entity', parameters: {} }] }
    expect(names(bare)).toContain('homeassistantOn')
    expect(names(bare).some((n) => n.startsWith('ha_'))).toBe(false)
  })

  it('upgradeHaLooksForEntity migra al dominio o retira el par genérico sin on/off', () => {    const t = (k: string) => k
    const generic = [
      { cond: 'homeassistantOn', t: 'bd.presetLightOn', i: 'Lightbulb', c: 2, bg: 0 },
      { cond: 'homeassistantOn == falso', t: 'bd.presetLightOff', i: 'LightbulbOff', c: null, bg: 0 },
    ]
    // Además de iconos/títulos, migra la condición a la variable por entidad
    // (la legada global la comparten todos los botones).
    const upgraded = upgradeHaLooksForEntity(generic, 'switch.cafetera', t)
    expect(upgraded?.[0]).toMatchObject({ cond: 'ha_switch_cafetera', i: 'Plug', t: 'bd.presetSwitchOn' })
    expect(upgraded?.[1]).toMatchObject({ cond: 'ha_switch_cafetera == falso', i: 'PlugZap', t: 'bd.presetSwitchOff' })
    // Par ya por entidad con iconos genéricos: solo mejora iconos/títulos.
    const ownGeneric = [
      { cond: 'ha_switch_cafetera', t: 'bd.presetLightOn', i: 'Lightbulb', c: 2, bg: 0 },
      { cond: 'ha_switch_cafetera == falso', t: 'bd.presetLightOff', i: 'LightbulbOff', c: null, bg: 0 },
    ]
    const upgradedOwn = upgradeHaLooksForEntity(ownGeneric, 'switch.cafetera', t)
    expect(upgradedOwn?.[0]).toMatchObject({ cond: 'ha_switch_cafetera', i: 'Plug' })
    expect(upgradedOwn?.[1]).toMatchObject({ cond: 'ha_switch_cafetera == falso', i: 'PlugZap' })
    // Sin dominio con preset (botón, escena…): el par genérico intacto se
    // retira (no significa nada ahí); light, vacío o personalizado: no toca.
    expect(upgradeHaLooksForEntity(generic, 'scene.noche', t)).toEqual([])
    expect(upgradeHaLooksForEntity(generic, 'button.timbre', t)).toEqual([])
    expect(upgradeHaLooksForEntity(generic, 'sensor.t', t)).toEqual([])
    expect(upgradeHaLooksForEntity(generic, 'light.salon', t)).toBeNull()
    expect(upgradeHaLooksForEntity(generic, '', t)).toBeNull()
    expect(upgradeHaLooksForEntity([], 'switch.cafetera', t)).toBeNull()
    const customized = [
      { cond: 'homeassistantOn', t: 'Mi luz', i: 'Lamp', c: 2, bg: 0 },
      { cond: 'homeassistantOn == falso', t: 'bd.presetLightOff', i: 'LightbulbOff', c: null, bg: 0 },
    ]
    expect(upgradeHaLooksForEntity(customized, 'switch.cafetera', t)).toBeNull()
  })
})

describe('diálogo de presets al añadir acción', () => {
  const DISCORD = [{ cond: 'discordMuted', t: 'Muteado', i: 'MicOff', c: 4, bg: 1 }]
  const EXISTING = [{ cond: 'contador > 1', t: 'X', i: '', c: null, bg: 0 }]

  it('no pregunta sin presets o con todo aplicado', () => {
    expect(presetOfferFor(EXISTING, 'shell.exec')).toBeNull()
    expect(
      presetOfferFor(
        [...DISCORD, { cond: 'discordMuted == falso', t: 'En vivo', i: 'Mic', c: null, bg: 0 }],
        'discord.toggle-mute',
      ),
    ).toBeNull()
  })

  it('sin condiciones previas también propone (el llamador decide auto o diálogo)', () => {
    for (const looks of [[], [null, 'x']]) {
      const offer = presetOfferFor(looks, 'discord.toggle-mute')
      expect(offer?.groups.map((g) => g.varName)).toEqual(['discordMuted'])
      expect(offer?.missing.map((p) => p.cond)).toEqual(['discordMuted', 'discordMuted == falso'])
    }
  })

  it('pregunta cuando faltan presets', () => {
    const offer = presetOfferFor(EXISTING, 'discord.toggle-mute')
    expect(offer?.groups.map((g) => g.varName)).toEqual(['discordMuted'])
    expect(offer?.missing.map((p) => p.cond)).toEqual(['discordMuted', 'discordMuted == falso'])
  })

  it('ignorar lo deja todo; añadir respeta; reemplazar conserva lo manual', () => {
    expect(mergePresetLooks(EXISTING, DISCORD, 'ignore')).toEqual(EXISTING)
    expect(mergePresetLooks(EXISTING, DISCORD, 'add')).toEqual([...EXISTING, ...DISCORD])
    // `replace` only swaps pristine auto-seeds: unmarked (manual/legacy)
    // looks always survive, so the new pair is appended, never destructive.
    expect(mergePresetLooks(EXISTING, DISCORD, 'replace')).toEqual([...EXISTING, ...DISCORD])
  })

  it('añadir no duplica condiciones existentes', () => {
    const both = [...EXISTING, ...DISCORD]
    expect(mergePresetLooks(both, DISCORD, 'add')).toEqual(both)
  })

  it('tolera looks corruptos', () => {
    expect(mergePresetLooks([null, undefined, 42, ...EXISTING], DISCORD, 'add')).toEqual([...EXISTING, ...DISCORD])
  })
})

describe('herencia del icono del botón en presets', () => {
  const t = (k: string) => k
  const groups = presetsForAction('discord.toggle-mute')
  const on = groups[0].on
  const off = groups[0].off

  it('detecta la apariencia de fábrica', () => {
    expect(isDefaultAppearance(null)).toBe(true)
    expect(isDefaultAppearance(undefined)).toBe(true)
    expect(isDefaultAppearance({})).toBe(true)
    expect(isDefaultAppearance({ icon: '', textColor: '', backgroundColor: '', iconImage: '' })).toBe(true)
    expect(isDefaultAppearance({ icon: 'Zap' })).toBe(true)
    expect(isDefaultAppearance({ icon: 'Zap', textColor: '#e8e9eb' })).toBe(true)
    expect(isDefaultAppearance({ icon: 'Zap', textColor: '#E8E9EB' })).toBe(true)
    expect(isDefaultAppearance({ icon: 'Mic' })).toBe(false)
    expect(isDefaultAppearance({ icon: 'Zap', textColor: '#e8b04e' })).toBe(false)
    expect(isDefaultAppearance({ icon: 'Zap', backgroundColor: '#5a2b2b' })).toBe(false)
    expect(isDefaultAppearance({ icon: 'Zap', iconImage: '/assets/x.webp' })).toBe(false)
  })

  it('con apariencia de fábrica usa los iconos de la acción', () => {
    expect(resolvePresetLook(on, false, { icon: 'Zap' }, t)).toMatchObject({ cond: 'discordMuted', i: 'MicOff' })
    expect(resolvePresetLook(off, true, { icon: 'Zap' }, t)).toMatchObject({ cond: 'discordMuted == falso', i: 'Mic' })
  })

  it('con botón personalizado el off hereda su icono y el on no', () => {
    const base = { icon: 'Spotify', textColor: '#86cba5', backgroundColor: '#2b5a3a' }
    expect(resolvePresetLook(off, true, base, t)).toMatchObject({ cond: 'discordMuted == falso', i: 'Spotify' })
    expect(resolvePresetLook(on, false, base, t)).toMatchObject({ cond: 'discordMuted', i: 'MicOff' })
  })

  it('resolvePresetLooks resuelve el par en orden', () => {
    expect(resolvePresetLooks(groups, { icon: 'Zap' }, t).map((l) => [l.cond, l.i])).toEqual([
      ['discordMuted', 'MicOff'],
      ['discordMuted == falso', 'Mic'],
    ])
    expect(resolvePresetLooks(groups, { icon: 'Mic', textColor: '#fff' }, t).map((l) => [l.cond, l.i])).toEqual([
      ['discordMuted', 'MicOff'],
      ['discordMuted == falso', 'Mic'],
    ])
  })
})
