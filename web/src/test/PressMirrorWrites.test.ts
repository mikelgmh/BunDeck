import { describe, it, expect } from 'vitest'
import {
  ensurePressMirror,
  getActionsForKind,
  setActionsForKind,
} from '../composables/usePressActions'

/**
 * Regresión: tras añadir la 1ª acción (p. ej. entidad de Home Assistant),
 * añadir/borrar/editar/reordenar acciones del clic NO hacía nada (ni error
 * ni nada). Causa: los escritores legacy tocaban solo `actions[]` y luego
 * normalizaban con `ensurePressMirror`, que prefiere `pressActions.click`
 * cuando no está vacío — el espejo rancio resucitaba la lista anterior y
 * descartaba la edición en silencio. Los escritores deben pasar por
 * `setActionsForKind` (mantiene ambos espejos). Este test fija el contrato
 * a nivel de helpers con los mismos pasos que siguen los escritores.
 */
const mm = (action = 'playpause') => ({
  id: 'a-mm',
  type: 'multimedia.multimedia',
  parameters: { action },
})
const ha = () => ({
  id: 'a-ha',
  type: 'homeassistant.entity',
  parameters: { entityId: 'light.salon' },
})
const shell = () => ({
  id: 'a-sh',
  type: 'shell.shell',
  parameters: { command: 'echo hi' },
})

const draftWith = (actions: any[]) =>
  ensurePressMirror({ label: '', actions, rules: [], looks: [] })

describe('espejo actions[]/pressActions.click en escrituras', () => {
  it('documenta la trampa: escribir solo actions[] la revierte el espejo', () => {
    const cfg = draftWith([mm()])
    // Escritor legacy: filtra el control solo en actions[] y normaliza.
    const buggy = ensurePressMirror({ ...cfg, actions: [] })
    // El espejo rancio (click=[mm]) gana: parece que no se borró nada.
    expect(buggy.actions.map((a: any) => a.type)).toEqual(['multimedia.multimedia'])
  })

  it('reemplazar control + añadir: el espejo acompaña (caso del bug reportado)', () => {
    let cfg = draftWith([mm()])
    // ensureControlSlot: quitar el control con el espejo sincronizado.
    cfg = setActionsForKind(cfg, 'click', [])
    expect(getActionsForKind(cfg, 'click')).toEqual([])
    expect(cfg.actions).toEqual([])
    // addAction: añadir la entidad sobre la lista efectiva de clic.
    cfg = setActionsForKind(cfg, 'click', [...getActionsForKind(cfg, 'click'), ha()])
    expect(cfg.actions.map((a: any) => a.type)).toEqual(['homeassistant.entity'])
    expect(getActionsForKind(cfg, 'click').map((a: any) => a.type)).toEqual([
      'homeassistant.entity',
    ])
    // Y la normalización previa al guardado ya no lo revierte.
    const saved = ensurePressMirror(cfg)
    expect(saved.actions.map((a: any) => a.type)).toEqual(['homeassistant.entity'])
  })

  it('añadir 2ª acción sobre tecla con 1ª ya guardada (caso del bug reportado)', () => {
    let cfg = draftWith([ha()])
    cfg = setActionsForKind(cfg, 'click', [...getActionsForKind(cfg, 'click'), shell()])
    expect(cfg.actions.map((a: any) => a.type)).toEqual([
      'homeassistant.entity',
      'shell.shell',
    ])
    expect(ensurePressMirror(cfg).actions.map((a: any) => a.type)).toEqual([
      'homeassistant.entity',
      'shell.shell',
    ])
  })

  it('borrar y reordenar mantienen el espejo', () => {
    let cfg = draftWith([ha(), shell()])
    cfg = setActionsForKind(
      cfg,
      'click',
      getActionsForKind(cfg, 'click').filter((_, i) => i !== 0)
    )
    expect(cfg.actions.map((a: any) => a.type)).toEqual(['shell.shell'])
    expect(getActionsForKind(cfg, 'click').map((a: any) => a.type)).toEqual(['shell.shell'])

    cfg = draftWith([ha(), shell()])
    const [first, second] = getActionsForKind(cfg, 'click')
    cfg = setActionsForKind(cfg, 'click', [second, first])
    expect(cfg.actions.map((a: any) => a.type)).toEqual(['shell.shell', 'homeassistant.entity'])
    expect(ensurePressMirror(cfg).actions.map((a: any) => a.type)).toEqual([
      'shell.shell',
      'homeassistant.entity',
    ])
  })

  it('editar parámetros mantiene el espejo', () => {
    let cfg = draftWith([ha()])
    const actions = [...getActionsForKind(cfg, 'click')]
    actions[0] = {
      ...actions[0],
      parameters: { ...actions[0].parameters, entityId: 'switch.cocina' },
    }
    cfg = setActionsForKind(cfg, 'click', actions)
    expect(cfg.actions[0].parameters.entityId).toBe('switch.cocina')
    expect(getActionsForKind(cfg, 'click')[0].parameters.entityId).toBe('switch.cocina')
    expect(ensurePressMirror(cfg).actions[0].parameters.entityId).toBe('switch.cocina')
  })

  it('vaciar la tecla limpia también el espejo (no resucita al guardar)', () => {
    let cfg = draftWith([ha()])
    cfg = setActionsForKind({ ...cfg, rules: [], looks: [] }, 'click', [])
    expect(cfg.actions).toEqual([])
    expect(getActionsForKind(cfg, 'click')).toEqual([])
    expect(ensurePressMirror(cfg).actions).toEqual([])
  })
})
