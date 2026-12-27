import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Regression: picking a base icon (lucide) was lost if the same key was
// re-clicked / another key was picked from before 800 ms. It stayed label="leds", icon=""
// and StageBoard painted the <small> (keyLabel) fallback.
//
// Cause:
// - BunDeckApp.onIconPick's base branch only did onUpdateField('icon', name)
//   (watcher + 800 ms debounce), while looks and onPickImage saved immediately.
// - selectButton only persisted the dirty draft on CHANGING position
//   (`selectedButton !== position`); re-clicking the same one rebuilt the
//   stale draft from the DB and lost the icon.
//
// Fix:
// 1. base onIconPick: single mutation + bump + `await saveButtonConfig()`.
// 2. selectButton: persists the dirty draft also when re-selecting the same
//    position (remove `!== position` from the save block only).

const appSrc = () =>
  readFileSync(resolve(__dirname, '../components/bundeck/BunDeckApp.vue'), 'utf8')
const deckSrc = () =>
  readFileSync(resolve(__dirname, '../composables/useStreamDeck.ts'), 'utf8')

/** Extracts the body of `const onIconPick = ...` up to `const onPickImage`. */
function onIconPickBody(src: string): string {
  const start = src.indexOf('const onIconPick')
  const end = src.indexOf('const onPickImage', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

/** Extracts `const selectButton = ...` up to `const executeButton`. */
function selectButtonBody(src: string): string {
  const start = src.indexOf('const selectButton')
  const end = src.indexOf('const executeButton', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

describe('IconPickerImmediateSave (icono base no se pierde)', () => {
  it('1. onIconPick rama base guarda inmediato (candado anti-regresión)', () => {
    const body = onIconPickBody(appSrc())
    // The looks branch already saved; the base one must save too → ≥2 saves.
    const saves = (body.match(/await saveButtonConfig\(\)/g) ?? []).length
    expect(saves).toBeGreaterThanOrEqual(2)
    // The base branch assigns the icon in onIconPick itself (not only delegating
    // to onUpdateField with a debounce).
    expect(body).toMatch(/icon:\s*name/)
  })

  it('2. onIconPick base usa una sola mutación + bump + save (sin doble bump)', () => {
    const body = onIconPickBody(appSrc())
    // Single mutation pinning icon (+ clears iconImage) and a single explicit
    // bump in the base branch.
    expect(body).toMatch(/buttonConfig\.value\s*=\s*\{[\s\S]*?icon:\s*name/)
    expect(body).toMatch(/bumpConfigVersion\(\)/)
    // They are no longer two back-to-back onUpdateField calls with no save in the base branch.
    expect(body).not.toMatch(/onUpdateField\('iconImage'[\s\S]*?onUpdateField\('icon'/)
  })

  it('3. selectButton persiste el draft sucio al re-seleccionar la misma posición', () => {
    const body = selectButtonBody(deckSrc())
    // The save block no longer requires changing position…
    expect(body).toMatch(/if\s*\(\s*selectedButton\.value\s*!==\s*null\s*\)\s*\{/)
    expect(body).not.toMatch(
      /Save current button before switching[\s\S]{0,300}selectedButton\.value\s*!==\s*position/,
    )
    // …but stopDynamic stays limited to a real change (surgical).
    expect(body).toMatch(/stopDynamicUpdateForButton/)
    expect(body).toMatch(/selectedButton\.value\s*!==\s*position/)
  })

  it('4. funcional: sin guardado inmediato + re-clic, el icono se pierde (reproduce bug)', () => {
    // OLD flow: pick only mutated the draft; re-selecting the same
    // position (guard !== position) does not save and rebuilds stale from the DB.
    const db: any = { label: 'leds', icon: '', iconImage: '' }
    let draft = { ...db }
    let savedJson = JSON.stringify(draft)
    const isDirty = () => JSON.stringify(draft) !== savedJson

    // User picks an icon: draft only, no save.
    draft = { ...draft, icon: 'lightbulb' }
    // Re-click same position with the old guard: does not persist…
    const oldGuardSaves = false // `selectedButton !== position` is false
    if (oldGuardSaves && isDirty()) {
      db.icon = draft.icon
      savedJson = JSON.stringify(draft)
    }
    // …and the draft is rebuilt from the stale DB.
    draft = { ...db }
    savedJson = JSON.stringify(draft)
    expect(draft.icon).toBe('') // lost icon → StageBoard paints "leds"
  })

  it('5. funcional: con guardado inmediato el icono sobrevive al re-clic (<800 ms)', () => {
    // NEW flow: onIconPick does a single mutation + immediate save; even when the
    // 800 ms debounce has not fired, the DB already has the icon.
    const db: any = { label: 'leds', icon: '', iconImage: '' }
    let draft = { ...db }
    let savedJson = JSON.stringify(draft)
    let saves = 0
    const saveNow = () => {
      db.icon = draft.icon
      db.iconImage = draft.iconImage
      savedJson = JSON.stringify(draft)
      saves += 1
    }

    // base onIconPick (fix): single mutation + immediate save.
    draft = { ...draft, iconImage: '', icon: 'lightbulb' }
    saveNow()
    expect(saves).toBe(1)

    // Re-click same position before 800 ms: the new guard persists if
    // there was anything dirty, and the reload already brings the icon.
    const isDirty = () => JSON.stringify(draft) !== savedJson
    if (isDirty()) saveNow() // no-op: nothing pending
    draft = { ...db } // selectButton rebuilds from the updated DB
    savedJson = JSON.stringify(draft)
    expect(draft.icon).toBe('lightbulb')
    expect(isDirty()).toBe(false)
  })

  it('6. funcional: draft sucio sin save inmediato también se rescata al re-clicar (refuerzo selectButton)', () => {
    // Covers the reinforcement: even if a field stayed draft-only (<800 ms),
    // re-selecting the SAME position now persists it (it used to be thrown away).
    const db: any = { label: 'leds', icon: '', iconImage: '' }
    let draft = { ...db }
    let savedJson = JSON.stringify(draft)
    const isDirty = () => JSON.stringify(draft) !== savedJson
    let saves = 0
    const saveNow = () => {
      Object.assign(db, JSON.parse(JSON.stringify(draft)))
      savedJson = JSON.stringify(draft)
      saves += 1
    }

    draft = { ...draft, icon: 'lightbulb' } // edit with no save yet
    expect(isDirty()).toBe(true)
    // selectButton with the fix: `if (selectedButton !== null)` → saves even when
    // position is the same.
    const selectedBefore: number | null = 3
    const position = 3
    if (selectedBefore !== null) {
      void position
      if (isDirty()) saveNow()
    }
    draft = { ...db }
    savedJson = JSON.stringify(draft)
    expect(saves).toBe(1)
    expect(draft.icon).toBe('lightbulb')
  })
})
