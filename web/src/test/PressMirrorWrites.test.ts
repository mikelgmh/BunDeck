import { describe, it, expect } from 'vitest'
import {
  ensurePressMirror,
  getActionsForKind,
  setActionsForKind,
} from '../composables/usePressActions'

/**
 * Regression: after adding the 1st action (e.g. a Home Assistant entity),
 * adding/deleting/editing/reordering click actions did NOTHING (no error
 * nor anything). Cause: the legacy writers only touched `actions[]` and then
 * normalized with `ensurePressMirror`, which prefers `pressActions.click`
 * when non-empty — the stale mirror resurrected the previous list and
 * silently discarded the edit. Writers must go through
 * `setActionsForKind` (maintains both mirrors). This test pins the contract
 * at the helper level with the same steps the writers follow.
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
    // Legacy writer: filters the control only in actions[] and normalizes.
    const buggy = ensurePressMirror({ ...cfg, actions: [] })
    // The stale mirror (click=[mm]) wins: it looks like nothing was deleted.
    expect(buggy.actions.map((a: any) => a.type)).toEqual(['multimedia.multimedia'])
  })

  it('reemplazar control + añadir: el espejo acompaña (caso del bug reportado)', () => {
    let cfg = draftWith([mm()])
    // ensureControlSlot: removing the control with a synced mirror.
    cfg = setActionsForKind(cfg, 'click', [])
    expect(getActionsForKind(cfg, 'click')).toEqual([])
    expect(cfg.actions).toEqual([])
    // addAction: adds the entity over the effective click list.
    cfg = setActionsForKind(cfg, 'click', [...getActionsForKind(cfg, 'click'), ha()])
    expect(cfg.actions.map((a: any) => a.type)).toEqual(['homeassistant.entity'])
    expect(getActionsForKind(cfg, 'click').map((a: any) => a.type)).toEqual([
      'homeassistant.entity',
    ])
    // And the normalization before saving no longer reverts it.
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
