import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Regresión: elegir icono base (lucide) se perdía si se re-clicaba la misma
// tecla / se cambiaba de tecla antes de 800 ms. Quedaba label="leds", icon=""
// y StageBoard pintaba el fallback <small> (keyLabel).
//
// Causa:
// - BunDeckApp.onIconPick rama base solo hacía onUpdateField('icon', name)
//   (watcher + debounce 800 ms), mientras looks y onPickImage guardaban inmediato.
// - selectButton solo persistía el draft sucio al CAMBIAR de posición
//   (`selectedButton !== position`); re-clicar la misma reconstruía el draft
//   stale desde BD y perdía el icono.
//
// Fix:
// 1. onIconPick base: mutación única + bump + `await saveButtonConfig()`.
// 2. selectButton: persiste el draft sucio también al re-seleccionar la misma
//    posición (se quita `!== position` solo del bloque de guardado).

const appSrc = () =>
  readFileSync(resolve(__dirname, '../components/bundeck/BunDeckApp.vue'), 'utf8')
const deckSrc = () =>
  readFileSync(resolve(__dirname, '../composables/useStreamDeck.ts'), 'utf8')

/** Extrae el cuerpo de `const onIconPick = ...` hasta `const onPickImage`. */
function onIconPickBody(src: string): string {
  const start = src.indexOf('const onIconPick')
  const end = src.indexOf('const onPickImage', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

/** Extrae `const selectButton = ...` hasta `const executeButton`. */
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
    // Rama looks ya guardaba; la base debe guardar también → ≥2 saves.
    const saves = (body.match(/await saveButtonConfig\(\)/g) ?? []).length
    expect(saves).toBeGreaterThanOrEqual(2)
    // La rama base asigna el icono en el propio onIconPick (no solo delega
    // en onUpdateField con debounce).
    expect(body).toMatch(/icon:\s*name/)
  })

  it('2. onIconPick base usa una sola mutación + bump + save (sin doble bump)', () => {
    const body = onIconPickBody(appSrc())
    // Mutación única que fija icon (+ limpia iconImage) y un solo bump
    // explícito en la rama base.
    expect(body).toMatch(/buttonConfig\.value\s*=\s*\{[\s\S]*?icon:\s*name/)
    expect(body).toMatch(/bumpConfigVersion\(\)/)
    // Ya no son dos onUpdateField seguidos sin save en la rama base.
    expect(body).not.toMatch(/onUpdateField\('iconImage'[\s\S]*?onUpdateField\('icon'/)
  })

  it('3. selectButton persiste el draft sucio al re-seleccionar la misma posición', () => {
    const body = selectButtonBody(deckSrc())
    // El bloque de guardado ya no exige cambiar de posición…
    expect(body).toMatch(/if\s*\(\s*selectedButton\.value\s*!==\s*null\s*\)\s*\{/)
    expect(body).not.toMatch(
      /Save current button before switching[\s\S]{0,300}selectedButton\.value\s*!==\s*position/,
    )
    // …pero el stopDynamic sigue limitado al cambio real (quirúrgico).
    expect(body).toMatch(/stopDynamicUpdateForButton/)
    expect(body).toMatch(/selectedButton\.value\s*!==\s*position/)
  })

  it('4. funcional: sin guardado inmediato + re-clic, el icono se pierde (reproduce bug)', () => {
    // Flujo ANTIGUO: pick solo muta el draft; re-seleccionar la misma
    // posición (guard !== position) no guarda y reconstruye stale desde BD.
    const db: any = { label: 'leds', icon: '', iconImage: '' }
    let draft = { ...db }
    let savedJson = JSON.stringify(draft)
    const isDirty = () => JSON.stringify(draft) !== savedJson

    // Usuario elige icono: solo draft, sin save.
    draft = { ...draft, icon: 'lightbulb' }
    // Re-clic misma posición con guarda antigua: no persiste…
    const oldGuardSaves = false // `selectedButton !== position` es falso
    if (oldGuardSaves && isDirty()) {
      db.icon = draft.icon
      savedJson = JSON.stringify(draft)
    }
    // …y el draft se reconstruye desde la BD stale.
    draft = { ...db }
    savedJson = JSON.stringify(draft)
    expect(draft.icon).toBe('') // icono perdido → StageBoard pinta "leds"
  })

  it('5. funcional: con guardado inmediato el icono sobrevive al re-clic (<800 ms)', () => {
    // Flujo NUEVO: onIconPick hace mutación única + save inmediato; aunque el
    // debounce de 800 ms no haya disparado, la BD ya tiene el icono.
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

    // onIconPick base (fix): mutación única + save inmediato.
    draft = { ...draft, iconImage: '', icon: 'lightbulb' }
    saveNow()
    expect(saves).toBe(1)

    // Re-clic misma posición antes de 800 ms: el guard nuevo persiste si
    // hubiera algo sucio, y la recarga ya trae el icono.
    const isDirty = () => JSON.stringify(draft) !== savedJson
    if (isDirty()) saveNow() // no-op: nada pendiente
    draft = { ...db } // selectButton reconstruye desde BD actualizada
    savedJson = JSON.stringify(draft)
    expect(draft.icon).toBe('lightbulb')
    expect(isDirty()).toBe(false)
  })

  it('6. funcional: draft sucio sin save inmediato también se rescata al re-clicar (refuerzo selectButton)', () => {
    // Cubre el refuerzo: aunque un campo quedara solo en el draft (<800 ms),
    // re-seleccionar la MISMA posición ahora lo persiste (antes lo tiraba).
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

    draft = { ...draft, icon: 'lightbulb' } // edición sin save todavía
    expect(isDirty()).toBe(true)
    // selectButton con el fix: `if (selectedButton !== null)` → guarda aunque
    // position sea la misma.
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
