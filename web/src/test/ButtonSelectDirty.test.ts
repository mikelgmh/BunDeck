import { describe, it, expect } from 'vitest'

// Faithful replica of the save decision in selectButton/selectPage
// (web/src/composables/useStreamDeck.ts).
//
// Bug: the dirty-check compared the DB ROW against the NORMALIZED draft.
// A key saved with `data: {}` normalizes on selection to a draft
// with every key (`{label:'',...,actions:[]}`), so the next
// selection change always saw "changes" and called saveButtonConfig,
// which with a contentless draft DELETES the intact key (e.g. the 2nd
// "Añadir tecla" in Free mode deleted the 1st one).
// Fix: dirty = current draft vs the SNAPSHOT taken on select/save.

const EMPTY_DRAFT = {
  label: '',
  textTop: '',
  textBottom: '',
  fontSize: 14,
  icon: '',
  iconImage: '',
  emoji: '',
  backgroundColor: '',
  textColor: '#e8e9eb',
  showTitle: true,
  mode: 'seq',
  actions: [],
  rules: [],
  looks: [],
}

const clone = (o: any) => JSON.parse(JSON.stringify(o))

/** Normalization selectButton performs when loading a key. */
function normalizeRow(rowData: any): any {
  return {
    label: rowData?.label || '',
    textTop: rowData?.textTop || '',
    textBottom: rowData?.textBottom || '',
    fontSize: rowData?.fontSize || 14,
    icon: rowData?.icon || '',
    iconImage: typeof rowData?.iconImage === 'string' ? rowData.iconImage : '',
    emoji: rowData?.emoji || '',
    backgroundColor: typeof rowData?.backgroundColor === 'string' ? rowData.backgroundColor : '',
    textColor: rowData?.textColor || '#e8e9eb',
    showTitle: rowData?.showTitle !== false,
    mode: rowData?.mode || 'seq',
    actions: rowData?.actions ? clone(rowData.actions) : [],
    rules: rowData?.rules ? clone(rowData.rules) : [],
    looks: rowData?.looks ? clone(rowData.looks) : [],
  }
}

/** OLD logic (buggy): compares the DB row against the draft. */
function oldShouldSave(rowData: any, draft: any): boolean {
  return JSON.stringify(rowData) !== JSON.stringify(draft)
}

/** NEW logic: compares the draft against the select/save snapshot. */
function makeDraftTracker() {
  let savedJson = ''
  return {
    snapshot(draft: any) {
      savedJson = JSON.stringify(draft)
    },
    shouldSave(draft: any): boolean {
      return JSON.stringify(draft) !== savedJson
    },
  }
}

describe('dirty-check al cambiar de selección (no borrar teclas intactas)', () => {
  it('repro bug: tecla vacía intacta NO dispara guardado (antes sí → DELETE)', () => {
    const rowData = {} // saved with data {}
    const draft = normalizeRow(rowData)
    expect(oldShouldSave(rowData, draft)).toBe(true) // the bug: always dirty

    const tracker = makeDraftTracker()
    tracker.snapshot(draft) // selectButton snapshots on load
    expect(tracker.shouldSave(clone(draft))).toBe(false) // intact → no save
  })

  it('edición real del usuario SÍ dispara guardado', () => {
    const tracker = makeDraftTracker()
    tracker.snapshot(clone(EMPTY_DRAFT))
    const edited = { ...clone(EMPTY_DRAFT), label: 'Hola' }
    expect(tracker.shouldSave(edited)).toBe(true)
  })

  it('tras guardar, el mismo draft ya no está dirty', () => {
    const tracker = makeDraftTracker()
    tracker.snapshot(clone(EMPTY_DRAFT))
    const edited = { ...clone(EMPTY_DRAFT), label: 'Hola' }
    expect(tracker.shouldSave(edited)).toBe(true)
    tracker.snapshot(edited) // saveButtonConfig snapshots on persist
    expect(tracker.shouldSave(clone(edited))).toBe(false)
  })

  it('vaciar una tecla con contenido sigue borrándola (comportamiento deseado)', () => {
    const rowData = { label: 'Con titulo', actions: [] }
    const draft = normalizeRow(rowData)
    const tracker = makeDraftTracker()
    tracker.snapshot(draft)
    // The user clears the title in the inspector:
    const cleared = { ...clone(draft), label: '' }
    expect(tracker.shouldSave(cleared)).toBe(true)
    const hasContent =
      cleared.label?.trim() ||
      (cleared.actions?.length ?? 0) > 0
    expect(!!hasContent).toBe(false) // → saveButtonConfig deletes it: correct
  })

  it('doble "Añadir tecla": la primera sobrevive (escenario e2e deck-layouts)', () => {
    const tracker = makeDraftTracker()
    // First add: button {} + select → snapshot of the empty draft.
    const draft1 = normalizeRow({})
    tracker.snapshot(draft1)
    // Second add: on selection change the draft is still intact → no save.
    expect(tracker.shouldSave(clone(draft1))).toBe(false)
    // The 2nd button is created and selected: snapshot of the new empty draft.
    tracker.snapshot(normalizeRow({}))
    expect(tracker.shouldSave(clone(EMPTY_DRAFT))).toBe(false)
  })
})
